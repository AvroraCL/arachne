"""Composite a frozen PBR stack in original UV coordinates."""
from paint_channels import CHANNELS, DEFAULTS, LINEAR_BYTES, RGB, SRGB, SRGB_BYTES, channel_value, material_values as base_material_values, sample_texture, write_material_pixels, enabled_base
import base64
import gzip
import hashlib
import json
import math
import sys
import zlib
from pathlib import Path
from functools import lru_cache
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO

import numpy as np
from PIL import Image

from paint_surface import Surface, registered_surface
from paint_kernel import (
    material_atlas_uvs_kernel, material_document_sampler, material_finish_group_kernel, material_layer_uv_kernel,
    material_mask_blend_kernel, material_mask_geometry_kernel,
    material_mask_levels_kernel, material_mask_strokes_kernel, material_mask_tile_kernels,
    material_mix_kernel, material_preview_kernel,
    material_normal_uv_kernel, material_stroke_samples_kernel, read_registration_cache,
)
from fill_projection import projection_geometry, projected_channels, extend_uv_gutter
from paint_mask_generators import preview_generator, smooth
from material_graph import MaterialGraph, MaterialImages, PreviewImages
from image_color_spaces import decode, display_pixels, profiled_copy
from image_documents import embedded_image_assets,document_pixels,document_pixel,framed_composite,framed_pixels,composite_document,clipboard_png,png_bytes,layout_probe,image_selection_sample,image_edge_view,exact_stroke_window,brush_tile,opacity_preview


def color(text):
    return decode(np.array(list(bytes.fromhex(text[1:]))) / 255)


def blend_channel(backdrop, paint, mode):
    if mode == 'multiply':
        return backdrop * paint
    if mode == 'screen':
        return backdrop + paint - backdrop * paint
    if mode == 'overlay':
        return np.where(backdrop <= .5, 2 * backdrop * paint, 1 - 2 * (1 - backdrop) * (1 - paint))
    if mode == 'add':
        return np.minimum(1, backdrop + paint)
    if mode == 'subtract':
        return np.maximum(0, backdrop - paint)
    if mode == 'darken':
        return np.minimum(backdrop, paint)
    if mode == 'lighten':
        return np.maximum(backdrop, paint)
    if mode == 'difference':
        return np.abs(backdrop - paint)
    if mode == 'normalCombine':
        # Whiteout blending preserves the tangent direction of either input
        # when the other is flat.
        base, detail = backdrop * 2 - 1, paint * 2 - 1
        base_xy, detail_xy = base[..., :2], detail[..., :2]
        base_xy = np.where(np.abs(base_xy) <= 1 / 255 + 1e-6, 0, base_xy)
        detail_xy = np.where(np.abs(detail_xy) <= 1 / 255 + 1e-6, 0, detail_xy)
        combined = np.concatenate((base_xy + detail_xy, base[..., 2:] * detail[..., 2:]), axis=-1)
        length = np.linalg.norm(combined, axis=-1, keepdims=True)
        return np.divide(combined, length, out=np.broadcast_to([0., 0., 1.], combined.shape).copy(),
                         where=length > 1e-8) * .5 + .5
    return paint


def sample(field, u, v, kind, repeat=False):
    result = sample_texture(field,u,v,repeat=repeat,srgb=kind in SRGB or kind=='decal',premultiply=kind=='decal')
    if result is not None:
        return result
    h, w = field.shape[:2]
    if repeat:
        x, y = np.mod(u,1)*w-.5, np.mod(v,1)*h-.5
        ix, iy = np.floor(x).astype(int), np.floor(y).astype(int)
        nx, ny = (ix+1)%w, (iy+1)%h
    else:
        x, y = np.clip(u,0,1)*(w-1), np.clip(v,0,1)*(h-1)
        ix, iy = x.astype(int), y.astype(int)
        nx, ny = np.minimum(ix+1,w-1), np.minimum(iy+1,h-1)
    dx, dy = x - ix, y - iy
    if repeat:
        ix, iy = ix%w, iy%h
    if field.ndim == 3:
        dx, dy = dx[:, None], dy[:, None]
    def texel(row, column):
        raw = field[row, column]
        if kind in SRGB:
            return SRGB_BYTES[raw]
        value = LINEAR_BYTES[raw]
        if kind == 'decal':
            value[:, :3] = SRGB_BYTES[raw[:, :3]] * value[:, 3:]
        return value
    return (texel(iy, ix) * (1-dx) + texel(iy, nx) * dx) * (1-dy) + (texel(ny, ix) * (1-dx) + texel(ny, nx) * dx) * dy


def sample_document(field,u,v,name,repeat=False,linear=False):
    if (sample := material_document_sampler()) is not None:
        transfer = SRGB_BYTES if name in SRGB and not linear else LINEAR_BYTES
        result = sample(field,u,v,repeat,transfer,LINEAR_BYTES,name not in RGB)
        if result is not None:
            return result
    h,w=field.shape[:2]
    x,y=(np.mod(u,1)*w-.5,np.mod(v,1)*h-.5) if repeat else (np.clip(u,0,1)*(w-1),np.clip(v,0,1)*(h-1))
    ix,iy=np.floor(x).astype(int),np.floor(y).astype(int);fx,fy=x-ix,y-iy
    alpha=np.zeros(len(u),dtype=np.float32);premult=np.zeros((len(u),3) if name in RGB else len(u),dtype=np.float32)
    for dx,dy,weight in [(0,0,(1-fx)*(1-fy)),(1,0,fx*(1-fy)),(0,1,(1-fx)*fy),(1,1,fx*fy)]:
        col,row=ix+dx,iy+dy
        col,row=(col%w,row%h) if repeat else (np.clip(col,0,w-1),np.clip(row,0,h-1))
        rgba=field[row,col].astype(np.float32)/255;rgb=rgba[:,:3]
        if name in RGB:
            value=decode(rgb) if name in SRGB and not linear else rgb
        else:
            # Match the native sampler's float32 evaluation order independently of BLAS.
            value=rgb[:,0]*np.float32(.299)+rgb[:,1]*np.float32(.587)+rgb[:,2]*np.float32(.114)
        a=rgba[:,3]*weight;alpha+=a;premult+=value*(a[:,None] if name in RGB else a)
    denominator=alpha[:,None] if name in RGB else alpha
    return np.divide(premult,denominator,out=np.zeros_like(premult),where=denominator>0),alpha


def coordinates(u, v, layer, shape):
    a = math.radians(layer['rotation'])
    cos, sin = math.cos(a), math.sin(a)
    width, height = shape[1], shape[0]
    scale = layer['scale'] / max(width, height)
    sx,sy = layer.get('uvScale',(1,1))
    scale_x, scale_y = width*scale*sx, height*scale*sy
    native = material_layer_uv_kernel()
    if native is not None:
        mapped = native(u,v,(layer['x'],layer['y']),(scale_x,scale_y),(0,0),cos,sin,True)
        if mapped is not None:
            return mapped
    x, y = u-layer['x'], v-layer['y']
    return ((x*cos+y*sin)/scale_x+.5,(-x*sin+y*cos)/scale_y+.5)


def canvas_decal_bounds(layer, image_shape, shape):
    height, width = shape
    image_height, image_width = image_shape[:2]
    sx, sy = layer.get('uvScale', (1, 1))
    scale = layer['scale'] / (2*max(image_width, image_height))
    half_width = image_width*scale*abs(sx)
    half_height = image_height*scale*abs(sy)
    angle = math.radians(layer['rotation'])
    c, s = abs(math.cos(angle)), abs(math.sin(angle))
    dx, dy = half_width*c + half_height*s, half_width*s + half_height*c
    x, y = layer['x'], 1-layer['y']
    # Round outward. The exact transformed rectangle still rejects its corners.
    return (max(0, math.floor((x-dx)*width-.5)), min(width, math.ceil((x+dx)*width-.5)+1),
            max(0, math.floor((y-dy)*height-.5)), min(height, math.ceil((y+dy)*height-.5)+1))


def canvas_decal_texels(allowed, start, end, width, bounds):
    left, right, bottom, top = bounds
    first, last = max(bottom, start//width), min(top, (end-1)//width+1)
    if first >= last or left >= right:
        return np.empty(0, dtype=np.intp)
    if left == 0 and right == width:
        begin, finish = max(start, first*width), min(end, last*width)
        return np.flatnonzero(allowed[begin:finish]) + begin
    rows, cols = np.nonzero(allowed.reshape(-1,width)[first:last,left:right])
    ids = (rows+first)*width + cols + left
    return ids[(ids>=start)&(ids<end)]


def texture_coords(u, v, tiling):
    if tiling is None:
        return u, v
    angle = math.radians(tiling['rotation'])
    cos, sin = math.cos(angle), math.sin(angle)
    repeat_x = tiling['repeat']
    repeat_y = tiling.get('repeatY',repeat_x)
    offsets = tiling['offsetX'],tiling['offsetY']
    native = material_layer_uv_kernel()
    if native is not None:
        mapped = native(u,v,(.5,.5),(repeat_x,repeat_y),offsets,cos,sin,False)
        if mapped is not None:
            return mapped
    x, y = u-.5, v-.5
    return ((x*cos+y*sin)*repeat_x+.5+offsets[0],(-x*sin+y*cos)*repeat_y+.5+offsets[1])


def rotated_normal(value, angle):
    angle = math.radians(angle)
    cos, sin = math.cos(angle), math.sin(angle)
    native = material_normal_uv_kernel()
    if native is not None:
        mapped = native(value,cos,sin)
        if mapped is not None:
            return mapped
    x, y = (value[:, :2] - .5).T
    result = value.copy()
    result[:, 0] = x*cos+y*sin+.5
    result[:, 1] = -x*sin+y*cos+.5
    return result


def atlas_uv(ids, shape, *, centers=False):
    height,width = shape
    native = material_atlas_uvs_kernel()
    if native is not None:
        result = native(ids,width,height,centers)
        if result is not None:
            return result
    if centers:
        return (ids%width+.5)/width,1-(ids//width+.5)/height
    return (ids%width)/(width-1),1-(ids//width)/(height-1)


@lru_cache(maxsize=2)
def geometry(cache, bundle, material, binding, step, surface_only=False):
    cache, bundle = Path(cache), Path(bundle)
    geo = json.loads((cache/'geometry_report.json').read_bytes())
    if not geo.get('uv_unchanged'):
        raise ValueError('登记缓存未通过原 UV 校验')
    stem = next(m['file'] for m in geo['materials'] if m['name'] == material)
    mapping = read_registration_cache(cache/'mapping'/f'{stem}.npz',
                                      'owner','protected','collision','xyz',step=step,atlas=True)
    owner_grid = mapping.pop('owner')
    owner = owner_grid.ravel()
    shape = owner_grid.shape
    protected, conflict = (mapping.pop(key).ravel().astype(bool,copy=False) for key in ('protected','collision'))
    allowed = (owner >= 0) & ~protected & ~conflict
    xyz = mapping['xyz'].reshape(-1,3)
    del mapping
    valid = uv = None
    if not surface_only:
        # Only legacy fixed-top decals need a second full UV projection atlas.
        # 3D brush/mask/projector references consume the registered Surface.
        view_index = geo['view_names'].index('top')
        faces = read_registration_cache(cache/'mapping/faces.npz','choice','scores')
        cameras = json.loads((bundle/'cameras.json').read_bytes())
        resolved = json.loads((cache/'resolved_config.json').read_bytes())
        view, options = cameras['views']['top'], resolved['designs']['top']
        candidates = np.flatnonzero(allowed)
        candidates = candidates[faces['choice'][owner[candidates]] == view_index]
        scores = faces['scores']
        receiver = np.array(Image.open(bundle/'top/receiver.png').convert('L')) > 127
        protected_view = np.array(Image.open(bundle/'top/protected.png').convert('L')) > 127
        valid = np.zeros(owner.size,dtype=bool)
        uv = np.zeros((owner.size,2),dtype=np.float32)
        for indexes in np.array_split(candidates, max(1, len(candidates)//200000+1)):
            points = xyz[indexes]-np.asarray(cameras['center'])
            u = points@np.asarray(view['right'])/view['span']+.5
            v = points@np.asarray(view['up'])/view['span']+.5
            u = 1-u if options.get('flip_u') else u
            v = v if options.get('flip_v') else 1-v
            finite = np.isfinite(u)&np.isfinite(v)
            indexes,u,v = indexes[finite],u[finite],v[finite]
            x,y = (np.clip(u,0,1)*(receiver.shape[1]-1)).astype(int),(np.clip(v,0,1)*(receiver.shape[0]-1)).astype(int)
            ok = (u>=0)&(u<=1)&(v>=0)&(v<=1)&receiver[y,x]&~protected_view[y,x]
            ok &= scores[owner[indexes],view_index]>=resolved.get('grazing_cos',.2)
            valid[indexes[ok]] = True
            uv[indexes[ok]] = np.column_stack((u[ok],v[ok]))
    positions, triangle_valid, normals, objects, polygons, protected_faces = registered_surface(
        str(bundle),str(cache/'mapping/faces.npz'),binding)
    surface = Surface(positions,triangle_valid,normals,objects,xyz,owner,allowed,live=step>=8,
        polygons=polygons,protected=protected_faces,edges_path=str(cache/'mapping/edges.npz'),uv_shape=shape)
    return surface, protected, conflict, valid, uv, shape


@lru_cache(maxsize=1)
def picking_atlas(cache, material, binding):
    cache = Path(cache)
    geo = json.loads((cache/'geometry_report.json').read_bytes())
    stem = next(m['file'] for m in geo['materials'] if m['name']==material)
    data = read_registration_cache(cache/'mapping'/f'{stem}.npz','owner','collision','protected')
    result = np.where(data.pop('owner')>=0,0,3).astype(np.uint8)
    result[data.pop('collision')>0] = 2
    result[data.pop('protected')>0] = 1
    return result


def at_range(ids, start, end):
    return slice(*np.searchsorted(ids,[start,end]))


def mask_strokes(initial, surface_mask, ids):
    if surface_mask is None or not len(ids):
        return initial
    native = material_mask_strokes_kernel()
    if native is not None and native(initial,surface_mask,ids):
        return initial
    indexes, opacity, value = surface_mask
    span = at_range(indexes,ids[0],ids[-1]+1)
    wanted = indexes[span]
    local = np.searchsorted(ids,wanted)
    match = (local<len(ids))&(ids[np.minimum(local,len(ids)-1)]==wanted)
    selected = local[match]
    initial[selected] = initial[selected]*(1-opacity[span][match])+value[span][match]
    return initial


def blend_mask_value(previous, value, mode):
    if mode=='multiply':
        return previous*value
    if mode=='add':
        return np.minimum(1,previous+value)
    if mode=='subtract':
        return np.maximum(0,previous-value)
    if mode=='max':
        return np.maximum(previous,value)
    if mode=='min':
        return np.minimum(previous,value)
    return value


def mask_effects(coverage, effects, generated, surface, ids, read_anchor=None):
    tile = material_mask_tile_kernels()
    gathered = tile[0](coverage, surface.allowed, ids) if tile is not None else None
    if gathered is None:
        eligible = surface.allowed[ids]
        selected = ids[eligible]
        previous = coverage[eligible]
    else:
        eligible, selected, previous = gathered
    if not len(selected):
        return np.zeros_like(coverage) if generated else coverage
    native = material_mask_blend_kernel()
    levels = material_mask_levels_kernel()
    geometry = material_mask_geometry_kernel()
    for effect in effects:
        kind = effect['kind']
        if kind=='invert':
            value = None
        elif kind=='anchor':
            value = read_anchor(effect, selected)
        elif kind=='levels':
            black,white = effect['black'],effect['white']
            span, power = white-black, 1/effect['gamma']
            value = levels(previous,black,span,power) if levels is not None else None
            if value is None:
                value = np.clip((previous-black)/span,0,1)**power
        elif kind in ('edgeWear','surfaceNoise'):
            value = preview_generator(surface, selected, effect)
        else:
            axis = 'xyz'.index(effect['axis'][-1])
            reverse = effect['axis'].startswith('-')
            center, feather = effect['center'], effect['feather']
            if kind=='height':
                low, high = surface.low[axis], surface.high[axis]
                span = max(1e-6,high-low)
                source, owners = surface.xyz, None
            else:
                low, span = 0, 1
                source, owners = surface.normals, surface.owner
            value = geometry(source,owners,selected,axis,reverse,low,span,center,feather) if geometry is not None else None
            if value is None:
                value = (source[selected,axis]-low)/span if owners is None else (source[owners[selected],axis]+1)*.5
                value = smooth(((1-value if reverse else value)-center)/feather+.5)
        mode, opacity = effect.get('blend'), effect['opacity']
        combined = native(previous,value,mode,opacity) if native is not None else None
        if combined is None:
            value = blend_mask_value(previous,1-previous if kind=='invert' else value,mode)
            combined = previous*(1-opacity)+value*opacity
        previous = combined
    if gathered is None:
        coverage[eligible] = previous
        if generated:
            coverage[~eligible] = 0
    else:
        tile[1](coverage, eligible, previous, generated)
    return coverage


def mask_coverage(prepared, surface, ids, u, v, read_anchor=None):
    image, strokes, base, effects, after, generated = prepared
    coverage = sample(image,u,v,'mask') if image is not None else np.full(len(ids),base,dtype=np.float32)
    if not after:
        coverage = mask_strokes(coverage, strokes, ids)
    if effects:
        coverage = mask_effects(coverage, effects, generated, surface, ids, read_anchor)
    if after and strokes is not None:
        coverage = mask_strokes(coverage, strokes, ids)
        if generated:
            coverage[~surface.allowed[ids]] = 0
    return coverage


def finish_layer_groups(stack, keep, result, written, surface, ids, u, v, read_anchor):
    native = material_finish_group_kernel()
    while len(stack) > keep:
        (_, opacity, mask), backdrop, child_writes = stack.pop()
        coverage = mask_coverage(mask, surface, ids, u, v, read_anchor)
        parent_writes = stack[-1][2] if stack else written
        if native is not None and native(result,backdrop,coverage,child_writes,parent_writes,opacity,mask[-1]):
            continue
        amount = opacity * coverage
        if mask[-1]:
            child_writes |= np.any(result != backdrop, axis=1)
        result[:] = backdrop + (result - backdrop) * amount[:, None]
        parent_writes |= child_writes & (amount > 0)


preview_images = PreviewImages()


def composite(cfg, step, *, live_stride=None):
    with MaterialImages(cfg['assets'], preview=preview_images if step>=8 else None) as material_images:
        return composite_layers(cfg, step, material_images, live_stride)


def composite_layers(cfg, step, material_images, live_stride):
    source, paint = cfg['source'], cfg['paint']
    surface, protected, conflict, valid, uv, shape = geometry(
        source['cacheRun'],source['bundle'],source['material'],cfg['bindingFingerprint'],step)
    legacy_top_bindings = {layer.get('surfaceBinding') for layer in paint['layers']
                           if layer['kind']=='decal' and not layer.get('projector') and layer.get('space')!='uv'}
    def reference_geometry(item):
        key = item.get('surfaceBinding')
        if key is None or key == cfg.get('modelFingerprint','original'):
            return surface, valid, uv
        entry = cfg.get('surfaceSources', {}).get(key)
        if entry is None:
            raise ValueError('绘制表面版本尚未准备')
        reference = entry['source']
        resolved = geometry(reference['cacheRun'], reference['bundle'], reference['material'],
                            entry['bindingFingerprint'], step, surface_only=key not in legacy_top_bindings)
        return resolved[0], resolved[3], resolved[4]

    def stroke_sample(stroke):
        reference, _, _ = reference_geometry(stroke)
        ids, opacity = reference.stroke(stroke)
        keep = surface.allowed[ids]
        return ids[keep], opacity[keep]

    inspect = cfg.get('inspectMask')
    isolated = cfg.get('isolatedLayer')
    # In solo/mask inspection include upstream paint layers as read-only inputs.
    # The saved stack is ordered bottom to top, with each folder before its children.
    wanted = {inspect or isolated} if inspect or isolated else {layer['id'] for layer in paint['layers']}
    if isolated:
        for layer in paint['layers']:
            if layer.get('parentId') in wanted:
                wanted.add(layer['id'])
    anchor_channels = {}
    for layer in reversed(paint['layers']):
        if layer['id'] in wanted and (layer.get('maskEnabled', True) or layer['id']==inspect):
            for effect in layer.get('maskEffects', []):
                if effect['kind']=='anchor' and effect['enabled'] and effect['opacity']:
                    wanted.add(effect['source'])
                    anchor_channels.setdefault(effect['source'], set()).add(effect['channel'])
    layers = []
    fill_graphs = {}
    triplanar = {}
    projection_normals = False
    has_generator = False
    folder_visibility, folder_scopes = {}, {}
    inspected_folder = None
    def art(asset, kind):
        mode = 'RGBA' if kind=='decal' else 'RGB' if kind in RGB else 'L'
        return preview_images.load(cfg['assets'][asset], mode, max_edge=2048) if step>=8 else material_images.load(asset, mode)

    def prepare_mask(layer, inspection):
        if not (layer.get('maskEnabled', True) or inspection):
            return None, None, 1, [], False, False
        image = art(layer['mask'], 'mask') if layer.get('mask') else None
        strokes = surface.mask(layer.get('maskStrokes', []), reference=lambda stroke: reference_geometry(stroke)[0])
        effects = [e for e in layer.get('maskEffects', []) if e['enabled'] and e['opacity']]
        generated = any(e['kind'] in ('height', 'facing', 'edgeWear', 'surfaceNoise', 'anchor') for e in effects)
        return image, strokes, layer.get('maskBase', 1), effects, layer.get('maskStrokeOrder')=='after', generated

    for layer in paint['layers']:
        parent = layer.get('parentId')
        parent_visible = folder_visibility.get(parent, not isolated)
        visible = layer['id']==isolated or (parent_visible and layer['visible'])
        inspection = inspect==layer['id']
        scopes = folder_scopes.get(parent, ()) if parent_visible else ()
        if layer['kind']=='group':
            opacity = layer.get('opacity', 1)
            folder_visibility[layer['id']] = visible and opacity > 0
            if inspection or (not inspect and visible and opacity > 0):
                prepared = prepare_mask(layer, inspection)
                image, strokes, base, effects, _, generated = prepared
                has_generator |= generated
                if inspection:
                    inspected_folder = prepared
                elif opacity != 1 or image is not None or strokes is not None or base != 1 or effects:
                    scopes += ((layer['id'], opacity, prepared),)
            folder_scopes[layer['id']] = scopes
            continue
        input_only = bool(inspect or isolated and not visible) and not inspection
        if input_only:
            if layer['id'] not in anchor_channels or not layer['visible'] or not layer['opacity']:
                continue
        elif not inspection and (not visible or not layer['opacity']):
            continue
        opacity = {name: layer.get('channelOpacity', {}).get(name, 1)
                   for name, enabled in layer['channels'].items() if enabled}
        opacity = {name: value for name, value in opacity.items() if value > 0}
        if not opacity and not inspection:
            continue
        image = art(layer['image'],'decal') if layer['kind']=='decal' else None
        material_id = layer.get('materialId')
        maps = {} if material_id else {name: art(asset_id,name) for name,asset_id in layer.get('maps',{}).items() if name in opacity and name not in layer.get('documentMaps',{})}
        document_sources = {}
        for name,document_id in layer.get('documentMaps',{}).items():
            if name not in opacity:continue
            image_doc=paint['imageDocuments'][document_id]
            if document_id not in document_sources:
                assets=embedded_image_assets(image_doc['layers'],paint['imageDocuments'],cfg['assets'],image_doc['colorSpace'])
                document_sources[document_id]={'raw':document_pixels(image_doc,assets,shape[0])}
            source=document_sources[document_id]
            if name in SRGB and 'display' not in source:
                source['display']=display_pixels(source['raw'],image_doc['colorSpace'])
            maps[name]={'document':source['display' if name in SRGB else 'raw'],'colorSpace':image_doc['colorSpace']}
        mask = prepare_mask(layer, inspection)
        has_generator |= mask[-1]
        projector = layer.get('projector')
        projection_surface, reference_valid, reference_uv = reference_geometry(layer) if image is not None else (surface,valid,uv)
        projection = projection_surface.project(projector,image.shape) if projector else None
        if projection is not None:
            projected_ids, projected_uv = projection
            keep = surface.allowed[projected_ids]
            projection = projected_ids[keep], projected_uv[keep]
        canvas_bounds = canvas_decal_bounds(layer,image.shape,shape) if layer.get('space')=='uv' else None
        strokes = surface.paint(layer.get('strokes',[]),opacity,color,stroke_sample) if layer['kind']=='paint' and not inspection else None
        if material_id and material_id not in fill_graphs and not inspection:
            fill_graphs[material_id] = MaterialGraph(cfg['fillMaterialPlans'][material_id],cfg['assets'],material_images)
        settings = layer.get('fillProjection')
        if not inspection and settings and settings['mode']=='triplanar':
            projected = set(opacity) if material_id else set(maps)
            if projected:
                triplanar[layer['id']] = projected
                projection_normals |= 'normal' in projected
        layers.append((layer,image,mask,maps,opacity,projection,canvas_bounds,strokes,reference_valid,reference_uv,scopes,input_only))
    if triplanar:
        projection_data = projection_geometry(surface, source, projection_normals)
    base = enabled_base(paint)
    graph = MaterialGraph(cfg.get('materialPlan') if not inspect else None,cfg['assets'],material_images)
    combined = np.empty((len(valid),live_stride or 14),dtype=np.uint8)
    if graph.plan and cfg.get('_captureGraphPaint'):
        cfg['_graphPaint'] = np.empty((len(valid),14),dtype=np.uint8)
    written = np.zeros(len(valid),dtype=bool)
    chunk = 32768 if graph.plan or fill_graphs or triplanar else 200000
    mix = material_mix_kernel()
    prepare_strokes = material_stroke_samples_kernel()
    for start in range(0,len(valid),chunk):
        end = min(start+chunk,len(valid))
        base_values = base_material_values(dict(color='#000000',metallic=0,roughness=.5) if inspect else base,color)
        result = np.tile(base_values,(end-start,1))
        chunk_written = written[start:end]
        stack = []
        scope_args = None
        # Keep only the requested scalar channels for this tile. No full-size anchor images.
        anchor_tiles = {}
        def read_anchor(effect, ids):
            tile = anchor_tiles.get((effect['source'],effect['channel']))
            return 0.0 if tile is None else tile[ids-start]

        for layer,image,mask,maps,opacity,projection,canvas_bounds,strokes,reference_valid,reference_uv,scopes,input_only in layers:
            if not input_only and (stack or scopes):
                if scope_args is None:
                    ids = np.arange(start, end)
                    scope_args = (surface, ids, *atlas_uv(ids,shape), read_anchor)
                common = 0
                for opened, required in zip(stack, scopes):
                    if opened[0] is not required:
                        break
                    common += 1
                finish_layer_groups(stack, common, result, chunk_written, *scope_args)
                for scope in scopes[common:]:
                    stack.append((scope, result.copy(), np.zeros(end-start, dtype=bool)))
            layer_writes = stack[-1][2] if stack else chunk_written
            projected = triplanar.get(layer['id'])
            if projection is not None:
                projected_ids, projected_uv = projection
                span = at_range(projected_ids,start,end)
                ids = projected_ids[span]
                u,v = projected_uv[span].T
            elif image is not None:
                if canvas_bounds is not None:
                    ids = canvas_decal_texels(surface.allowed,start,end,shape[1],canvas_bounds)
                    coords = atlas_uv(ids,shape,centers=True)
                else:
                    ids = np.flatnonzero(reference_valid[start:end]&surface.allowed[start:end])+start
                    coords = reference_uv[ids].T
                u,v = coordinates(*coords,layer,image.shape)
                visible = (u>=0)&(u<=1)&(v>=0)&(v<=1)
                ids,u,v = ids[visible],u[visible],v[visible]
            else:
                if projected:
                    ids = np.flatnonzero(surface.allowed[start:end])+start
                elif strokes is None:
                    ids = np.arange(start,end)
                else:
                    stroke_ids,_ = strokes
                    stroke_span = at_range(stroke_ids,start,end)
                    ids = stroke_ids[stroke_span]
                u,v = atlas_uv(ids,shape)
            selected = ids-start
            mask_u,mask_v = atlas_uv(ids,shape) if projection is not None else (u,v)
            coverage = mask_coverage(mask, surface, ids, mask_u, mask_v, read_anchor)
            if layer['id']==inspect:
                result[selected,:3] = decode(coverage[:,None])
                continue
            weight = np.full(len(ids),layer['opacity'],dtype=float)
            if image is not None:
                sampled = sample(image,u,v,'decal')
                alpha = sampled[:,3]
                rgb = np.divide(sampled[:,:3],alpha[:,None],out=np.zeros_like(sampled[:,:3]),where=alpha[:,None]>0)
                weight *= alpha
            else:
                rgb = color(layer['values']['color'])
            weight *= coverage
            if projected or image is not None or mask[-1] and layer['kind']=='fill':
                layer_writes[selected[weight>0]] = True
            material = fill_graphs.get(layer.get('materialId'))
            tiling=layer.get('tiling')
            graph_uv = None
            if material and not projected and tiling is not None:
                gu, gv = texture_coords(*atlas_uv(ids,shape,centers=True),tiling)
                graph_uv = np.column_stack((gu, 1-gv))
            material_values = material.evaluate(result[selected],ids,shape[1],shape[0],graph_uv) if material and not projected else None
            map_u,map_v=texture_coords(u,v,tiling) if maps and not projected else (u,v)
            if projected:
                def read_plane(index, plane_u, plane_v):
                    if material:
                        picked = selected[index]
                        fields = material.evaluate(result[picked],ids[index],shape[1],shape[0],np.column_stack((plane_u,plane_v)))
                        return {key:fields[:,CHANNELS[key]] for key in projected}
                    samples = {}
                    for key in projected:
                        texture = maps[key]
                        if isinstance(texture,dict):
                            samples[key] = sample_document(texture['document'],plane_u,1-plane_v,key,repeat=True,linear=texture['colorSpace']=='linear')
                        else:
                            samples[key] = sample(texture,plane_u,1-plane_v,key,repeat=True)
                    return samples
                plane_values,plane_alpha = projected_channels(surface,projection_data,ids,layer['fillProjection'],projected,read_plane)
            for name,col in CHANNELS.items():
                value = rgb if name=='color' else channel_value(name,layer['values'].get(name,DEFAULTS[name]),color)
                if name not in opacity:
                    continue
                channel_weight = weight * opacity[name]
                if strokes is not None:
                    if name not in strokes[1]:
                        continue
                    requested = anchor_channels.get(layer['id'], ()) if name=='color' else ()
                    if input_only and not requested:
                        continue
                    stroke_alpha,premult = (part[stroke_span] for part in strokes[1][name])
                    sampled = prepare_strokes(stroke_alpha,premult,channel_weight,selected,end-start,requested) if prepare_strokes is not None else None
                    if sampled is not None:
                        value,tiles = sampled
                    else:
                        value = np.divide(premult,stroke_alpha[:,None],out=np.zeros_like(premult),where=stroke_alpha[:,None]>0)
                        channel_weight *= stroke_alpha
                        tiles = {}
                        for channel in requested:
                            tile = np.zeros(end-start, dtype=np.float32)
                            tile[selected] = channel_weight if channel=='coverage' else channel_weight*(value @ [0.2126,0.7152,0.0722])
                            tiles[channel] = tile
                    for channel,tile in tiles.items():
                        anchor_tiles[layer['id'],channel] = tile
                    if name not in RGB:
                        value = value[:,0]
                    if input_only:
                        continue
                    layer_writes[selected[channel_weight>0]] = True
                elif material_values is not None or projected and name in projected:
                    value = plane_values[name] if projected else material_values[:,col]
                    if projected and name in plane_alpha:
                        channel_weight *= plane_alpha[name]
                    if not projected and name=='normal' and tiling and tiling['rotation']:
                        value = rotated_normal(value, tiling['rotation'])
                    overlay=maps.get(name) if material else None
                    if isinstance(overlay,dict):
                        drawing,alpha=sample_document(overlay['document'],u,v,name,linear=overlay['colorSpace']=='linear')
                        alpha=alpha[:,None] if name in RGB else alpha
                        value=value*(1-alpha)+drawing*alpha
                elif name in maps:
                    texture=maps[name]
                    if isinstance(texture,dict):
                        value,document_alpha=sample_document(texture['document'],map_u,map_v,name,repeat=tiling is not None,linear=texture['colorSpace']=='linear')
                        channel_weight*=document_alpha
                    else:value = sample(texture,map_u,map_v,name,repeat=tiling is not None)
                    if name=='normal' and tiling and tiling['rotation']:
                        value = rotated_normal(value, tiling['rotation'])
                blend = layer.get('blend','normal') if name=='color' else layer.get('channelBlend',{}).get(name,'normal')
                if mix is not None and mix(result,selected,channel_weight,col,value,blend):
                    continue
                backdrop = result[selected,col]
                if blend!='normal':
                    value = blend_channel(backdrop,value,blend)
                alpha = channel_weight[:,None] if name in RGB else channel_weight
                result[selected,col] = backdrop*(1-alpha)+value*alpha
        if stack:
            finish_layer_groups(stack, 0, result, chunk_written, *scope_args)
        if inspected_folder is not None:
            ids = np.arange(start, end)
            u,v = atlas_uv(ids,shape)
            result[:, :3] = decode(mask_coverage(inspected_folder, surface, ids, u, v, read_anchor)[:, None])
        if graph.plan:
            if '_graphPaint' in cfg:
                write_material_pixels(result,cfg['_graphPaint'][start:end],normalize=False)
            result = graph.evaluate(result,np.arange(start,end),shape[1],shape[0])
        write_material_pixels(result,combined[start:end],normalize=True)
    if triplanar and not inspect:
        buffers = [combined]
        if '_graphPaint' in cfg:
            buffers.append(cfg['_graphPaint'])
        # Same UV width in the live atlas and the final 4K maps (two preview
        # texels at 256px). Coverage diagnostics continue to describe writes on geometry.
        extend_uv_gutter(surface.owner,surface.allowed,protected,conflict,shape,32//step,*buffers)
    assert not np.any(written & (protected|conflict|~surface.allowed))
    surface_scope = bool(triplanar) or has_generator or any(layer.get('projector') or layer.get('space')=='uv' or
                                         layer['kind']=='paint' for layer in paint['layers'])
    eligible = surface.allowed if surface_scope or cfg.get('uvGuide') else valid
    masks = (protected,conflict,written,eligible)
    if live_stride is not None:
        return combined,shape,masks
    return combined.reshape((*shape,14))[::-1],masks


def main(cfg):
    out = Path(cfg['out'])
    draft = cfg.get('draft',False)
    render_view = cfg.get('renderView',False)
    cfg['_captureGraphPaint'] = not render_view or bool(cfg.get('materialPlan'))
    combined, (protected,conflict,written,valid) = composite(cfg,4 if draft else 1)
    shape = combined.shape[:2]
    base = enabled_base(cfg['paint'])
    out.mkdir(parents=True,exist_ok=False)
    names = {('f_16xl_BaseColor.png' if name=='color' else 'f_16xl_'+name+'.png'):combined[:,:,part] for name,part in CHANNELS.items()}
    files = {}
    for name,pixels in names.items():
        Image.fromarray(pixels).save(out/name)
        files[name] = hashlib.sha256((out/name).read_bytes()).hexdigest()
    graph_files = {}
    if '_graphPaint' in cfg:
        original = cfg.pop('_graphPaint').reshape((*shape,14))[::-1]
        for channel,part in CHANNELS.items():
            name = 'node-paint-'+channel+'.png'
            Image.fromarray(original[:,:,part]).save(out/name)
            graph_files[name] = hashlib.sha256((out/name).read_bytes()).hexdigest()
    if not render_view:
        Image.new('RGB',(shape[1],shape[0]),base['color']).save(out/'base.png')
        for name in CHANNELS:
            if name!='color':
                value=base.get(name,DEFAULTS[name])
                Image.new('RGB' if name in RGB else 'L',(shape[1],shape[0]),value if name in RGB else round(value*255)).save(out/f'base-{name}.png')
        status = diagnostic_codes(protected,conflict,written)
        palette = np.array([[0,0,0],[232,92,72],[235,169,60],[63,215,182]],dtype=np.uint8)
        Image.fromarray(palette[status].reshape((*shape,3))[::-1]).save(out/'coverage.png')
    report = {**({'bakeFingerprint':cfg['bakeFingerprint']} if cfg.get('bakeFingerprint') else {}),
              **({'modelFingerprint':cfg['modelFingerprint']} if cfg.get('modelFingerprint') else {}),
              **({'materialFingerprint':cfg['materialFingerprint'],'graphSourceFiles':graph_files} if cfg.get('materialFingerprint') else {}),
              'activeChannels':cfg.get('activeChannels',list(CHANNELS)),
              'revision':cfg['revision'],'bindingFingerprint':cfg['bindingFingerprint'],'files':files,
              'assetFingerprints':list(cfg['assets']),'resolution':list(shape),'draft':draft,'uv_unchanged':True,
              'writtenTexels':int(written.sum()),'eligibleTexels':int(valid.sum()),'protectedTexelsWritten':int((written&protected).sum()),
              'conflictTexelsWritten':int((written&conflict).sum()),'conflictTexels':int(conflict.sum())}
    (out/'report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')


def diagnostic_codes(protected,conflict,written):
    status = np.zeros(len(written),dtype=np.uint8)
    status[protected] = 1
    status[conflict] = 2
    status[written] = 3
    return status


def uv_layout(cfg):
    source = cfg['source']
    cache = Path(source['cacheRun'])
    report = json.loads((cache/'geometry_report.json').read_bytes())
    if not report.get('uv_unchanged') or source.get('uvSha256',report['uv_before_sha256'])!=report['uv_before_sha256']:
        raise ValueError('UV 参考与登记模型的原 UV 不一致')
    stem = next(item['file'] for item in report['materials'] if item['name']==source['material'])
    data = read_registration_cache(cache/'mapping'/f'{stem}.npz','owner','protected','collision')
    # Raster coordinates in the image editor are top-down.
    used = (data.pop('owner')[::-1].reshape(1024,4,1024,4)>=0).any(axis=(1,3))
    protected,conflict = (data[name][::-1].reshape(1024,4,1024,4).any(axis=(1,3))
                          for name in ('protected','collision'))
    del data
    padded = np.pad(used,1,constant_values=False)
    inside = padded[1:-1,:-2]&padded[1:-1,2:]&padded[:-2,1:-1]&padded[2:,1:-1]
    pixels = np.zeros((1024,1024,4),dtype=np.uint8)
    pixels[used & ~inside] = (167,219,253,234)
    pixels[protected] = (244,170,68,105)
    pixels[conflict] = (253,100,115,112)
    return png_bytes(pixels)


def move_tile_pixels(jobs):
    # Both small windows are independent snapshots of the same revision.
    # Share the warm worker process and bound concurrent compositing to two.
    def render(pair):
        pixels = []
        for task in pair:
            tile = live_pixels(task)
            if not tile or tile[0]!=87:
                return None
            pixels.append(memoryview(tile)[1:])
        return pixels

    with ThreadPoolExecutor(max_workers=2) as executor:
        pairs = list(executor.map(render,jobs))
    if any(pair is None for pair in pairs):
        return b''
    stream = BytesIO()
    with gzip.GzipFile(fileobj=stream,mode='wb',compresslevel=1,mtime=0) as compressed:
        for pair in pairs:
            for plane in pair:
                compressed.write(plane)
    return stream.getvalue()


def live_pixels(cfg):
    if cfg.get('uvLayout'):
        return uv_layout(cfg)
    if 'imageMoveTiles' in cfg:
        return move_tile_pixels(cfg['imageMoveTiles'])
    if cfg.get('imageDocumentId'):
        doc=cfg['paint']['imageDocuments'][cfg['imageDocumentId']]
        layers = doc['layers']
        clip_base = cfg.get('imageSelectionSample',{}).get('alphaInput',{}).get('base')
        if clip_base:
            layers = layers + clip_base
        cfg={**cfg,'assets':embedded_image_assets(layers,cfg.get('embeddedDocuments',{}),cfg['assets'],doc['colorSpace'])}
        if 'imageOpacityPlanes' in cfg:
            return opacity_preview(doc,cfg['assets'],cfg['imageOpacityPlanes'])
        if 'imageLayoutProbe' in cfg:
            return json.dumps(layout_probe(doc,cfg['assets'],cfg['liveResolution'],cfg['imageLayoutProbe'])).encode()
        if 'imageEdgeView' in cfg:
            return image_edge_view(doc,cfg['assets'],cfg['liveResolution'],cfg['imageEdgeView'])
        if 'imageSelectionSample' in cfg:
            return image_selection_sample(doc,cfg['assets'],cfg['imageSelectionSample'],cfg['liveResolution'])
        if cfg.get('isolatedImageLayer'):doc={**doc,'layers':[l for l in doc['layers'] if l['id']==cfg['isolatedImageLayer']]}
        if cfg.get('imageBrushTile'):
            return brush_tile(doc,cfg['assets'],cfg['imageBrushTile'])
        if cfg.get('imageWindow'):
            window = exact_stroke_window(doc,cfg['assets'],cfg['imageWindow'],cfg.get('imageInspectMask'))
            if window is not None:
                return b'W'+window.tobytes()
            if cfg.get('imageWindowOnly'):
                return b''
        if cfg.get('imageThumbnail'):
            pixels=framed_composite(doc,cfg['assets'],cfg['imageViewSize'],cfg.get('imageInspectMask'))
            return memoryview(np.ascontiguousarray(pixels)).cast('B')
        if cfg.get('imageProof'):
            proof=cfg['imageProof']
            pixels=(document_pixel(doc,cfg['assets'],proof['point']) if 'point' in proof else
                    framed_composite(doc,cfg['assets'],cfg['imageViewSize']))
            profile=cfg['exportProfile']
            return profiled_copy(pixels,doc['colorSpace'],base64.b64decode(profile['data']),profile['mode'],profile['intent'],proof,black_point=profile.get('blackPoint',False))
        if cfg.get('clipboardRegion'):
            pixels=composite_document(doc,cfg['assets'],cfg['liveResolution'],cfg.get('imageInspectMask'))
            return clipboard_png(pixels,cfg['clipboardRegion'],doc['colorSpace'],cfg['assets'])
        target = cfg.get('imageViewSize') or ([doc.get('width',4096),doc.get('height',4096)] if cfg.get('exportDocument') else None)
        if target and cfg['liveResolution']==4096:
            pixels=framed_composite(doc,cfg['assets'],target,cfg.get('imageInspectMask'),resolution=4096)
        else:
            pixels=composite_document(doc,cfg['assets'],cfg['liveResolution'],cfg.get('imageInspectMask'))
            if target:
                pixels=framed_pixels(pixels,doc,target=target)
        if cfg.get('exportExr'):
            from image_exr import write_document_exr
            write_document_exr(cfg['exportExrFile'],pixels,doc['colorSpace'],cfg['exportExr'])
            return b''
        if cfg.get('exportProfile'):
            profile=cfg['exportProfile']
            return profiled_copy(pixels,doc['colorSpace'],base64.b64decode(profile['data']),profile['mode'],profile['intent'],black_point=profile.get('blackPoint',False))
        if cfg.get('imagePng'):
            return png_bytes(pixels,doc['colorSpace'],cfg.get('exportColorSpace'))
        # Row reversal leaves a strided view. Copy rows once into a contiguous
        # buffer and let stdout/base64 consume it without another bytes copy.
        return memoryview(np.ascontiguousarray(pixels)).cast('B')
    step = 4096//cfg.get('liveResolution',256)
    if (finish := material_preview_kernel()) is not None:
        stride = 15 if cfg.get('liveFormat')=='pbr8' else 6
        packed,shape,(protected,conflict,written,eligible) = composite(cfg,step,live_stride=stride)
        return finish(packed,shape,protected,conflict,written,eligible if cfg.get('uvGuide') else None)
    pixels,(protected,conflict,written,eligible) = composite(cfg,step)
    codes = diagnostic_codes(protected,conflict,written)
    if cfg.get('uvGuide'):
        codes[eligible] |= 4
    codes = codes.reshape(pixels.shape[:2])[::-1]
    parts=[pixels[:,:,:5],codes[:,:,None]]
    if cfg.get('liveFormat')=='pbr8':parts.append(pixels[:,:,5:])
    return np.concatenate(parts,axis=2).tobytes()


def interactive():
    for line in sys.stdin:
        request = json.loads(line)
        try:
            cfg = request['config']
            if 'pickUv' in cfg:
                source = cfg['source']
                atlas = picking_atlas(source['cacheRun'],source['material'],cfg['bindingFingerprint'])
                u,v = cfg['pickUv']
                height,width = atlas.shape
                data = bytes([atlas[min(height-1,int((1-v)*height)),min(width-1,int(u*width))]])
            else:
                data = live_pixels(cfg)
            reply = {}
            if request.get('compressWindow') and cfg.get('imageWindow') and len(data) >= 1024**2:
                # Probe three scanline fragments before compressing a large, often mostly empty tile.
                sample = b''.join(data[i:i+4096] for i in (0, len(data)//2, len(data)-4096))
                if len(zlib.compress(sample, 1)) < len(sample)//2:
                    data = zlib.compress(data, 1)
                    reply['deflated'] = True
            reply['pixels'] = base64.b64encode(data).decode('ascii')
        except Exception as error:
            reply = {'error':str(error)}
        print(json.dumps({'id':request['id'],**reply}),flush=True)


if __name__=='__main__':
    if sys.argv[1]=='--live-detail':
        config = json.loads(sys.stdin.buffer.read())
        try:
            sys.stdout.buffer.write(live_pixels(config))
        except ValueError as error:
            print(str(error), file=sys.stderr)
            sys.exit(1)
    elif sys.argv[1]=='--interactive':
        interactive()
    else:
        main(json.loads(Path(sys.argv[1]).read_bytes()))
