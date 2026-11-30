"""Composite a frozen PBR stack in original UV coordinates."""
from paint_channels import CHANNELS, DEFAULTS, RGB, SRGB, channel_value, material_values as base_material_values, sample_texture, write_material_pixels, enabled_base
import base64
import json
import math
import sys
from pathlib import Path
from functools import lru_cache
from concurrent.futures import ThreadPoolExecutor

import numpy as np

from paint_surface import Surface, registered_surface
from paint_kernel import (
    decal_sample_kernel, document_exr_kernel, live_preview_frame_kernel, material_atlas_kernel,
    material_atlas_uvs_kernel, material_bake_output_kernel, material_document_sampler, material_group_workspace_kernel, material_layer_uv_kernel,
    material_mask_stack_kernel, material_tile_coordinates_kernel,
    material_layer_mix_kernel, material_preview_kernel, material_stack_kernel, preview_wire_kernel,
)
from fill_projection import projection_geometry, projected_channels, extend_uv_gutter
from material_graph import MaterialGraph, MaterialImages, PreviewImages
from image_color_spaces import decode, display_pixels, profiled_copy
from image_documents import embedded_image_assets,document_pixels,document_pixel,finish_document,framed_composite,framed_pixels,composite_document,clipboard_png,png_bytes,layout_probe,image_selection_sample,image_edge_view,exact_stroke_window,brush_tile,opacity_preview


def color(text):
    return decode(np.array(list(bytes.fromhex(text[1:]))) / 255)


def sample(field, u, v, kind, repeat=False, *, flip_v=False):
    return sample_texture(field,u,v,repeat=repeat,srgb=kind in SRGB or kind=='decal',
                          premultiply=kind=='decal',flip_v=flip_v)


def sample_document(field,u,v,name,repeat=False,linear=False,*,flip_v=False):
    sample = material_document_sampler()
    if sample is None:
        raise ValueError('材质文档采样需要新版 Rust 内核，请重新构建工作台')
    return sample(field,u,v,repeat,name in SRGB and not linear,name not in RGB,flip_v=flip_v)


def material_document_pixels(cfg, document_id, size):
    documents = cfg['paint']['imageDocuments']
    document = documents[document_id]
    assets = embedded_image_assets(document['layers'], documents, cfg['assets'], document['colorSpace'])
    return document_pixels(document, assets, size)


def stage_material_documents(cfg):
    """Prepare drawing features still rendered by the existing compositor."""
    destination = Path(cfg['documentSources'])
    manifest = json.loads(destination.read_text(encoding='utf-8'))
    size = 1024 if cfg.get('draft') else 4096
    for index, document_id in enumerate(manifest['pending']):
        space = cfg['paint']['imageDocuments'][document_id]['colorSpace']
        raw = material_document_pixels(cfg, document_id, size)
        height, width = raw.shape[:2]
        file = f'pending-{index}.rgba'
        with destination.with_name(file).open('wb') as output:
            output.write(memoryview(np.ascontiguousarray(raw)).cast('B'))
        manifest['rasters'][document_id] = {'width': width, 'height': height, 'space': space, 'file': file}
    manifest['pending'].clear()
    destination.write_text(json.dumps(manifest), encoding='utf-8')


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


def atlas_uv(ids, shape, *, centers=False):
    height,width = shape
    native = material_atlas_uvs_kernel()
    if native is None:
        raise RuntimeError('材质 UV 坐标需要新版 Rust 内核，请重新构建工作台')
    result = native(ids,width,height,centers)
    if result is None:
        raise ValueError('材质 UV 坐标索引无效')
    return result


@lru_cache(maxsize=2)
def geometry(cache, bundle, material, binding, step, surface_only=False):
    cache, bundle = Path(cache), Path(bundle)
    load = material_atlas_kernel()
    if load is None:
        raise RuntimeError('读取材质 UV 图集需要新版 Rust 内核，请重新构建工作台')
    owner,xyz,ids,allowed,protected,conflict,valid,uv,shape = load(cache,bundle,material,step,surface_only)
    mesh = registered_surface(
        str(bundle),str(cache/'mapping/faces.npz'),binding)
    surface = Surface(mesh,xyz,owner,allowed,ids,live=step>=8,
        edges_path=str(cache/'mapping/edges.npz'),uv_shape=shape)
    return surface, protected, conflict, valid, uv, shape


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
    plan = material_stack_kernel()
    if plan is None:
        raise RuntimeError('缺少材质图层栈的 Rust 内核，请重新构建工作台。')
    planned = plan(paint['layers'],inspect,cfg.get('isolatedLayer'))
    layers = []
    fill_graphs = {}
    triplanar = {}
    projection_normals = False
    has_generator = False
    folder_scopes = [()] * len(planned)
    groups = {}
    inspected_folder = None
    def art(asset, kind):
        mode = 'RGBA' if kind=='decal' else 'RGB' if kind in RGB else 'L'
        return preview_images.load(cfg['assets'][asset], mode, max_edge=2048) if step>=8 else material_images.load(asset, mode)

    compile_masks = material_mask_stack_kernel()
    if compile_masks is None:
        raise RuntimeError('缺少材质蒙版栈原生内核，请重新构建原生组件或更新桌面版')
    masks = compile_masks(surface)
    unmasked = masks.compile(None, None, 1, [], False)

    def prepare_mask(layer, enabled, effects):
        if not enabled:
            return unmasked
        image = art(layer['mask'], 'mask') if layer.get('mask') else None
        strokes = surface.mask(layer.get('maskStrokes', []), reference=lambda stroke: reference_geometry(stroke)[0])
        return masks.compile(image, strokes, layer.get('maskBase', 1), effects, layer.get('maskStrokeOrder')=='after')

    for index,(layer, entry) in enumerate(zip(paint['layers'], planned)):
        action,parent,mask_enabled,effects,opacity,anchors = entry
        if action=='skip':
            continue
        scopes = folder_scopes[parent] if parent>=0 else ()
        if action in ('group','inspectGroup'):
            prepared = prepare_mask(layer,mask_enabled,effects)
            has_generator |= prepared.generated
            if action=='inspectGroup':
                inspected_folder = prepared
            else:
                amount = layer.get('opacity',1)
                if amount != 1 or prepared.active:
                    scopes += (index,)
                    groups[index] = (amount,prepared)
            folder_scopes[index] = scopes
            continue
        inspection = action=='inspect'
        input_only = action=='anchor'
        image = art(layer['image'],'decal') if layer['kind']=='decal' else None
        material_id = layer.get('materialId')
        maps = {} if material_id else {name: art(asset_id,name) for name,asset_id in layer.get('maps',{}).items() if name in opacity and name not in layer.get('documentMaps',{})}
        document_sources = {}
        for name,document_id in layer.get('documentMaps',{}).items():
            if name not in opacity:continue
            image_doc=paint['imageDocuments'][document_id]
            if document_id not in document_sources:
                document_sources[document_id]={'raw':material_document_pixels(cfg,document_id,shape[0])}
            raster=document_sources[document_id]
            if name in SRGB and 'display' not in raster:
                raster['display']=display_pixels(raster['raw'],image_doc['colorSpace'])
            maps[name]={'document':raster['display' if name in SRGB else 'raw'],'colorSpace':image_doc['colorSpace']}
        mask = prepare_mask(layer,mask_enabled,effects)
        has_generator |= mask.generated
        projector = layer.get('projector')
        projection_surface, reference_valid, reference_uv = reference_geometry(layer) if image is not None else (surface,valid,uv)
        projection = projection_surface.project(projector,image.shape) if projector else None
        # An updated model can exclude some receivers of a historic projection.
        if projection is not None and projection_surface is not surface:
            projected_ids, projected_uv = projection
            keep = surface.allowed[projected_ids]
            projection = projected_ids[keep], projected_uv[keep]
        decal = None
        if image is not None and projection is None:
            build_decal = decal_sample_kernel()
            if build_decal is None:
                raise RuntimeError('平面贴花需要新版 Rust 内核，请重新构建工作台')
            decal = build_decal(layer,image.shape,shape,surface.allowed,reference_valid,reference_uv)
        strokes = surface.paint(layer.get('strokes',[]),opacity,color,stroke_sample) if layer['kind']=='paint' and not inspection else None
        if material_id and material_id not in fill_graphs and not inspection:
            fill_graphs[material_id] = MaterialGraph(cfg['fillMaterialPlans'][material_id],cfg['assets'],material_images)
        settings = layer.get('fillProjection')
        if not inspection and settings and settings['mode']=='triplanar':
            projected = set(opacity) if material_id else set(maps)
            if projected:
                triplanar[layer['id']] = projected
                projection_normals |= 'normal' in projected
        layers.append((layer,image,mask,maps,opacity,projection,decal,strokes,np.asarray(scopes,dtype=np.uintp),input_only,anchors))
    if triplanar:
        projection_data = projection_geometry(surface, source, projection_normals)
    base = dict(color='#000000',metallic=0,roughness=.5) if inspect else enabled_base(paint)
    base_values = base_material_values(base,color)
    graph = MaterialGraph(cfg.get('materialPlan') if not inspect else None,cfg['assets'],material_images)
    combined = np.empty((len(valid),live_stride or 14),dtype=np.uint8)
    if graph.plan and cfg.get('_captureGraphPaint'):
        cfg['_graphPaint'] = np.empty((len(valid),14),dtype=np.uint8)
    written = np.zeros(len(valid),dtype=bool)
    chunk = 32768 if graph.plan or fill_graphs or triplanar else 200000
    mix_layer = material_layer_mix_kernel()
    workspace = material_group_workspace_kernel()
    collect_tile = material_tile_coordinates_kernel()
    if mix_layer is None or workspace is None or collect_tile is None:
        raise RuntimeError('缺少材质图层合成的 Rust 内核，请重新构建工作台。')
    groups_workspace = workspace()
    working = np.empty((min(chunk,len(valid)),len(base_values)),np.float32)
    root_scope = np.empty(0,np.uintp)
    for start in range(0,len(valid),chunk):
        end = min(start+chunk,len(valid))
        result = working[:end-start]
        groups_workspace.seed(result,base_values)
        chunk_written = layer_writes = written[start:end]
        grouped = False
        scope_args = None
        dense = eligible_tile = None
        # Keep only the requested scalar channels for this tile.
        anchor_tiles = {}

        def dense_tile():
            nonlocal dense
            if dense is None:
                dense = collect_tile(shape,start,end)
            return dense

        def group_mask(index):
            opacity,mask = groups[index]
            return mask(*scope_args),opacity,mask.generated

        for layer,image,mask,maps,opacity,projection,decal,strokes,scopes,input_only,anchors in layers:
            if not input_only and (grouped or len(scopes)):
                if scope_args is None:
                    ids,_,u,v,_ = dense_tile()
                    scope_args = (ids,u,v,anchor_tiles,start)
                layer_writes = groups_workspace.move(result,chunk_written,scopes,group_mask)
                grouped = bool(len(scopes))
            projected = triplanar.get(layer['id'])
            if projection is not None:
                projected_ids, projected_uv = projection
                ids,selected,mask_u,mask_v,span = collect_tile(shape,start,end,indices=projected_ids)
                u,v = projected_uv[span].T
            elif decal is not None:
                ids,selected,u,v = decal(start,end)
            elif projected:
                if eligible_tile is None:
                    eligible_tile = collect_tile(shape,start,end,allowed=surface.allowed)
                ids,selected,u,v,_ = eligible_tile
            elif strokes is not None:
                ids,selected,u,v,stroke_span = collect_tile(shape,start,end,indices=strokes[0])
            else:
                ids,selected,u,v,_ = dense_tile()
            if projection is None:
                mask_u,mask_v = u,v
            coverage = mask(ids, mask_u, mask_v, anchor_tiles, start)
            if layer['id']==inspect:
                result[selected,:3] = decode(coverage[:,None])
                continue
            decal_alpha = None
            if image is not None:
                sampled = sample(image,u,v,'decal')
                decal_alpha, rgb = sampled[:,3], sampled[:,:3]
            else:
                rgb = color(layer['values']['color'])
            mark_coverage = bool(projected or image is not None or mask.generated and layer['kind']=='fill')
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
                            samples[key] = sample_document(texture['document'],plane_u,plane_v,key,repeat=True,linear=texture['colorSpace']=='linear',flip_v=True)
                        else:
                            samples[key] = sample(texture,plane_u,plane_v,key,repeat=True,flip_v=True)
                    return samples
                plane_values,plane_alpha = projected_channels(surface,projection_data,ids,layer['fillProjection'],projected,read_plane)
            inputs = []
            requested = ()
            rotation = tiling['rotation'] if tiling else 0
            for name,col in CHANNELS.items():
                if name not in opacity:
                    continue
                alpha = overlay = overlay_alpha = None
                normalize_ink = rotate = False
                if strokes is not None:
                    if name not in strokes[1]:
                        continue
                    wants_anchor = anchors if name=='color' else ()
                    if input_only and not wants_anchor:
                        continue
                    alpha,premult = (part[stroke_span] for part in strokes[1][name])
                    value = premult if name in RGB else premult[:,0]
                    normalize_ink = True
                    if wants_anchor:
                        requested = wants_anchor
                elif material_values is not None or projected and name in projected:
                    value = plane_values[name] if projected else material_values[:,col]
                    alpha = plane_alpha.get(name) if projected else None
                    rotate = not projected and name=='normal' and bool(rotation)
                    texture = maps.get(name) if material else None
                    if isinstance(texture,dict):
                        overlay,overlay_alpha = sample_document(texture['document'],u,v,name,linear=texture['colorSpace']=='linear')
                elif name in maps:
                    texture = maps[name]
                    if isinstance(texture,dict):
                        value,alpha = sample_document(texture['document'],map_u,map_v,name,repeat=tiling is not None,linear=texture['colorSpace']=='linear')
                    else:
                        value = sample(texture,map_u,map_v,name,repeat=tiling is not None)
                    # Preserve rotation on textured channels outside the projected set.
                    rotate = name=='normal' and bool(rotation)
                else:
                    value = rgb if name=='color' else channel_value(name,layer['values'].get(name,DEFAULTS[name]),color)
                    normalize_ink = image is not None and name=='color'
                blend = layer.get('blend','normal') if name=='color' else layer.get('channelBlend',{}).get(name,'normal')
                inputs.append((col,value,blend,opacity[name],alpha,overlay,overlay_alpha,normalize_ink,rotate))
            tiles = mix_layer(result,layer_writes,selected,coverage,layer['opacity'],decal_alpha,mark_coverage,inputs,
                              strokes=strokes is not None,input_only=input_only,rotation=rotation,requested=requested)
            for channel,tile in tiles.items():
                anchor_tiles[layer['id'],channel] = tile
        if grouped:
            groups_workspace.move(result,chunk_written,root_scope,group_mask)
        if inspected_folder is not None:
            ids,_,u,v,_ = dense_tile()
            result[:, :3] = decode(inspected_folder(ids, u, v, anchor_tiles, start)[:, None])
        if graph.plan:
            if '_graphPaint' in cfg:
                write_material_pixels(result,cfg['_graphPaint'][start:end],normalize=False)
            result = graph.evaluate(result,dense_tile()[0],shape[1],shape[0])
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
    save = material_bake_output_kernel()
    if save is None:
        raise RuntimeError('缺少材质烘焙输出原生内核，请重新构建原生组件或更新桌面版')
    draft = cfg.get('draft',False)
    render_view = cfg.get('renderView',False)
    cfg['_captureGraphPaint'] = not render_view or bool(cfg.get('materialPlan'))
    combined, masks = composite(cfg,4 if draft else 1)
    base = []
    for name, value in enabled_base(cfg['paint']).items():
        base.extend(bytes.fromhex(value[1:]) if name in RGB else (round(value*255),))
    inputs = {name:cfg[name] for name in ('bakeFingerprint','modelFingerprint','materialFingerprint') if cfg.get(name)}
    inputs.update(out=cfg['out'],renderView=render_view,base=base,draft=draft,
                  revision=cfg['revision'],bindingFingerprint=cfg['bindingFingerprint'],
                  assetFingerprints=list(cfg['assets']),activeChannels=cfg.get('activeChannels',list(CHANNELS)))
    # Undo the display row order without copying the shared UV buffer.
    save(combined[::-1],cfg.pop('_graphPaint',None),masks,inputs)


def move_tile_pixels(jobs):
    # Both small windows are independent snapshots of the same revision.
    # Share the warm worker process and bound concurrent compositing to two.
    def render(pair):
        windows = []
        for task in pair:
            tile = live_pixels(task,raw_window=True)
            if not isinstance(tile,np.ndarray):
                return None
            windows.append(tile)
        return windows

    with ThreadPoolExecutor(max_workers=2) as executor:
        pairs = list(executor.map(render,jobs))
    if any(pair is None for pair in pairs):
        return b''
    return preview_wire_kernel()[1]([tile for pair in pairs for tile in pair],compressed=True)


def live_pixels(cfg,*,raw_window=False):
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
                return window if raw_window else preview_wire_kernel()[1]([window])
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
        size,mask_id = cfg['liveResolution'],cfg.get('imageInspectMask')
        output_space = cfg.get('exportColorSpace')
        png = cfg.get('imagePng') and not cfg.get('exportExr') and not cfg.get('exportProfile')
        if target and size==4096:
            pixels = framed_composite(doc,cfg['assets'],target,mask_id,resolution=size,png=png,output_space=output_space)
            if png:
                return pixels
        elif not mask_id and (target or png):
            pixels = finish_document(doc,cfg['assets'],size,target,png=png,output_space=output_space)
            if png:
                return pixels
        else:
            pixels = composite_document(doc,cfg['assets'],size,mask_id)
            if target:
                pixels = framed_pixels(pixels,doc,target=target)
        if cfg.get('exportExr'):
            write_document_exr = document_exr_kernel()
            if write_document_exr is None:
                raise RuntimeError('缺少 OpenEXR 写入内核，请重新构建原生组件或更新桌面版')
            write_document_exr(cfg['exportExrFile'],pixels,doc['colorSpace'],cfg['exportExr'])
            return b''
        if cfg.get('exportProfile'):
            profile=cfg['exportProfile']
            return profiled_copy(pixels,doc['colorSpace'],base64.b64decode(profile['data']),profile['mode'],profile['intent'],black_point=profile.get('blackPoint',False))
        if cfg.get('imagePng'):
            return png_bytes(pixels,doc['colorSpace'],output_space)
        # Row reversal leaves a strided view. Copy rows once into a contiguous
        # buffer and let stdout consume it without another bytes copy.
        return memoryview(np.ascontiguousarray(pixels)).cast('B')
    step = 4096//cfg.get('liveResolution',256)
    finish = material_preview_kernel()
    if finish is None:
        raise RuntimeError('实时材质图集需要新版 Rust 内核，请重新构建工作台')
    stride = 15 if cfg.get('liveFormat')=='pbr8' else 6
    packed,shape,(protected,conflict,written,eligible) = composite(cfg,step,live_stride=stride)
    return finish(packed,shape,protected,conflict,written,eligible if cfg.get('uvGuide') else None)


def interactive():
    write = live_preview_frame_kernel()
    if write is None:
        raise RuntimeError('实时预览需要新版 Rust 内核，请重新构建工作台')
    for line in sys.stdin.buffer:
        request = json.loads(line)
        try:
            cfg = request['config']
            data = live_pixels(cfg)
        except Exception as error:
            write(sys.stdout.buffer,request['id'],str(error).encode('utf-8','replace'),error=True)
        else:
            write(sys.stdout.buffer,request['id'],data,window=bool(cfg.get('imageWindow')))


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
    elif sys.argv[1]=='--stage-material-documents':
        stage_material_documents(json.loads(Path(sys.argv[2]).read_bytes()))
    else:
        main(json.loads(Path(sys.argv[1]).read_bytes()))
