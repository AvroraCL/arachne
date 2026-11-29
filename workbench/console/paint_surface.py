"""Surface operations on the registered mesh and original UV samples."""
from paint_channels import RGB, DEFAULTS, channel_value
from base64 import b64decode
from gzip import GzipFile
from io import BytesIO
import json
import math
from collections import OrderedDict
from functools import lru_cache
from pathlib import Path

import numpy as np
from paint_kernel import (apply_paint_channel_kernel, brush_coverage_kernel, byte_mask_blur_kernel, paint_face_components_kernel,
                          paint_face_pick_kernel, paint_region_kernel, paint_selection_sampling_kernel,
                          paint_transform_writeback_kernel, pixel_lower_bounds_kernel, pixel_union_kernel, projector_sample_kernels,
                          projector_visibility_kernel, spatial_coverage_kernel, spatial_stamp_bounds_kernel,
                          spatial_stamp_falloff_kernels, spatial_stamp_index_kernel, uv_brush_samples_kernel,
                          uv_selection_coverage_kernels, uv_selection_raster_kernel)
from PIL import Image, ImageFilter


def paint_pixel_indices(affected, ids):
    if (affected.dtype==ids.dtype==np.int32 and affected.flags.carray and ids.flags.carray and
            (native := pixel_lower_bounds_kernel()) is not None):
        return native(affected,ids)
    return np.searchsorted(affected,ids)


def unique_paint_pixels(parts, pixels):
    # Those arrays come from this atlas. A dense bitmap is worthwhile for
    # large batches, while short brush strokes avoid scanning the full atlas.
    if (sum(map(len,parts))*32>=pixels and
            all(part.dtype==np.int32 and part.flags.carray for part in parts) and
            (native := pixel_union_kernel()) is not None):
        return native(parts,pixels)
    return np.unique(np.concatenate(parts))


def iter_strokes(strokes):
    """Decode one lossless block at a time and retain authored stroke order."""
    for item in strokes:
        if 'strokeBlock' not in item:
            yield item
            continue
        try:
            limit = 8 * 1024 * 1024
            with GzipFile(fileobj=BytesIO(b64decode(item['strokeBlock'], validate=True))) as stream:
                data = stream.read(limit + 1)
            if len(data) > limit:
                raise ValueError('oversized block')
            block = json.loads(data)
            if (not isinstance(block, list) or not 1 <= len(block) == item['count'] <= 64 or
                any(not isinstance(stroke, dict) or 'strokeBlock' in stroke for stroke in block)):
                raise ValueError('invalid block')
            if item.get('inverted'):
                for stroke in block:
                    stroke['value'] = 1-stroke['value']
        except (KeyError, OSError, ValueError, EOFError) as error:
            raise ValueError('无法读取压实笔触，原始工程未修改') from error
        yield from block


def drawing_brush_stamps(stroke):
    points = stroke['stamps']
    sections = [0, *stroke.get('breaks', ()), len(points)]
    paths = [points[a:b] for a, b in zip(sections, sections[1:])]
    length = sum(math.hypot(b[0]-a[0], b[1]-a[1]) for path in paths for a, b in zip(path, path[1:]))
    diameter = 2 * stroke['radius']
    # Use document-space spacing at every preview size. Bound raster work for
    # very long strokes with large tips while keeping spacing uniform.
    stamp_budget = max(256, min(16000, 128_000_000 / (diameter * 4096)**2))
    spacing = diameter * stroke['spacing']
    min_spacing = max(1 / 4096, length / stamp_budget)
    sized = stroke.get('pressureMode') in ('size','both')

    def step(pressure):
        return max(min_spacing, spacing * max(.05, pressure) if sized else spacing)

    for path in paths:
        yield path[0]
        remaining = step(path[0][2] if len(path[0]) == 3 else 1)
        for a, b in zip(path, path[1:]):
            dx, dy = b[0]-a[0], b[1]-a[1]
            distance = math.hypot(dx, dy)
            pressure_a = a[2] if len(a) == 3 else 1
            pressure_b = b[2] if len(b) == 3 else 1
            while remaining <= distance:
                t = remaining / distance
                pressure = pressure_a+(pressure_b-pressure_a)*t
                yield (a[0]+dx*t, a[1]+dy*t, pressure)
                remaining += step(pressure)
            remaining -= distance


def brush_offsets(seed, index, scatter, radius):
    value = (seed + 0x9e3779b9 * (index+1)) & 0xffffffff
    value = ((value ^ (value >> 16)) * 0x7feb352d) & 0xffffffff
    value = ((value ^ (value >> 15)) * 0x846ca68b) & 0xffffffff
    value ^= value >> 16
    angle = (value & 0xffff) * (2*math.pi/65536)
    distance = scatter*radius*math.sqrt((value >> 16)/65535)
    return math.cos(angle)*distance, math.sin(angle)*distance


def uv_dabs(stroke, stamps):
    radius,tip = stroke['radius'],stroke.get('tip')
    mode = stroke.get('pressureMode')
    for index,stamp in enumerate(stamps):
        u,y = stamp[:2]
        pressure = stamp[2] if len(stamp)==3 else 1
        if pressure==0:
            continue
        stamp_radius = radius*max(.05,pressure) if mode in ('size','both') else radius
        strength = 1 if mode=='size' else pressure
        if tip and tip['scatter']:
            dx,dy = brush_offsets(tip['seed'],index,tip['scatter'],stamp_radius)
            u += dx
            y += dy
        yield u,1-y,stamp_radius,strength


def grain_coverage(x, y, size, depth):
    # Use the same document-space grain in drafts and final output.
    a = np.floor((x+.5)*(1024/size)).astype(np.uint32)
    b = np.floor((y+.5)*(1024/size)).astype(np.uint32)
    h = a * np.uint32(2246822519) ^ (b[:,None] * np.uint32(3266489917))
    h = (h ^ (h >> 15)) * np.uint32(668265263)
    return 1-depth*((h ^ (h >> 13)) & 255).astype(np.float32)/255


def sample_brush_tip(pixels, x, y):
    height,width = pixels.shape
    u,v = (x*max(width,height)+width-1)*.5, (y*max(width,height)+height-1)*.5
    left,top = np.floor(u).astype(np.int32),np.floor(v).astype(np.int32)
    fx,fy = u-left,v-top
    coverage = np.zeros(left.shape,dtype=np.float32)
    for col,wx in ((left,1-fx),(left+1,fx)):
        for row,wy in ((top,1-fy),(top+1,fy)):
            valid = (col>=0)&(col<width)&(row>=0)&(row<height)
            coverage[valid] += pixels[row[valid],col[valid]]*wx[valid]*wy[valid]
    return coverage


@lru_cache(maxsize=2)
def registered_surface(bundle, faces_path, binding):
    with np.load(Path(bundle)/'surfaces.npz') as archive:
        positions = archive['positions'].astype(np.float32)
        valid = archive['uv_valid']
        normals = archive['polygon_normals'][valid].astype(np.float32)
        objects = archive['object_ids'][valid]
        polygons = archive['polygon_ids'][valid]
    with np.load(faces_path) as faces:
        centers = faces['centers']
        protected = faces['projection_excluded'].astype(bool)
    if valid.sum() != len(centers) or not np.allclose(positions[valid].mean(axis=1), centers, atol=2e-5):
        raise ValueError('三维表面与原 UV 登记的三角形不一致')
    return positions, valid, normals, objects, polygons, protected


@lru_cache(maxsize=4)
def face_components(edges_path, count, island):
    with np.load(edges_path) as archive:
        edges = archive['faces']
        seams = archive['seam'] if island else None
    native = paint_face_components_kernel()
    if native is not None:
        labels = native(edges,seams,count)
        if labels is not None:
            return labels
    if seams is not None:
        edges = edges[seams==0]
    parents = list(range(count))

    def root(face):
        while parents[face]!=face:
            parents[face] = parents[parents[face]]
            face = parents[face]
        return face

    for a,b in edges.tolist():
        parents[root(a)] = root(b)
    return np.fromiter((root(i) for i in range(count)),dtype=np.int32,count=count)


def face_bin_index(low, high, bins):
    spans = np.maximum(high-low+1,0)
    counts = spans.prod(axis=1)
    nonempty = np.flatnonzero(counts)
    if not len(nonempty):
        return np.empty(0,dtype=np.intp),np.zeros(bins*bins+1,dtype=np.intp)
    faces = np.repeat(nonempty,counts[nonempty])
    offsets = np.r_[0,np.cumsum(counts[nonempty][:-1])]
    local = np.arange(len(faces))-np.repeat(offsets,counts[nonempty])
    face_x = local % spans[faces,0]+low[faces,0]
    face_y = local // spans[faces,0]+low[faces,1]
    face_bins = face_y*bins+face_x
    face_order = np.argsort(face_bins,kind='stable')
    return faces[face_order],np.searchsorted(face_bins[face_order],np.arange(bins*bins+1))


def projector_visibility(triangles, coords):
    """Find orthographic occluders at the original UV sample positions.

    Partition the projector plane into bins to find possible occluders.
    Barycentric tests use the sample ray, not the center of the bin.
    """
    native = projector_visibility_kernel()
    if native is not None:
        visible = native(triangles, coords)
        if visible is not None:
            return visible
    bins = 64 if len(coords)>500000 else 32
    low = np.maximum(np.floor((triangles[:,:,:2].min(axis=1)+.5)*bins).astype(int),0)
    high = np.minimum(np.floor((triangles[:,:,:2].max(axis=1)+.5)*bins).astype(int),bins-1)
    faces,face_offsets = face_bin_index(low,high,bins)
    if not len(faces):
        return np.ones(len(coords),dtype=bool)
    xy = np.clip(np.floor((coords[:,:2]+.5)*bins).astype(int),0,bins-1)
    sample_bins = xy[:,1]*bins+xy[:,0]
    sample_order = np.argsort(sample_bins)
    sample_offsets = np.searchsorted(sample_bins[sample_order],np.arange(bins*bins+1))
    visible = np.ones(len(coords),dtype=bool)

    for cell in np.flatnonzero(np.diff(sample_offsets)):
        candidates = faces[face_offsets[cell]:face_offsets[cell+1]]
        samples = sample_order[sample_offsets[cell]:sample_offsets[cell+1]]
        a,b,c = triangles[candidates].transpose(1,0,2)
        den = (b[:,1]-c[:,1])*(a[:,0]-c[:,0])+(c[:,0]-b[:,0])*(a[:,1]-c[:,1])
        valid = np.abs(den)>1e-12
        a,b,c,den = a[valid],b[valid],c[valid],den[valid]
        if not len(den):
            continue
        chunk = max(1,120000//len(den))
        for start in range(0,len(samples),chunk):
            ids = samples[start:start+chunk]
            x,y,z = coords[ids].T[:,:,None]
            dx,dy = x-c[:,0],y-c[:,1]
            wa = ((b[:,1]-c[:,1])*dx+(c[:,0]-b[:,0])*dy)/den
            wb = ((c[:,1]-a[:,1])*dx+(a[:,0]-c[:,0])*dy)/den
            wc = 1-wa-wb
            depth = wa*a[:,2]+wb*b[:,2]+wc*c[:,2]
            blocked = (wa>=-1e-6)&(wb>=-1e-6)&(wc>=-1e-6)&(depth>z+.0002)
            visible[ids] = ~blocked.any(axis=1)
    return visible


class Surface:
    paint_batch_size = 8
    paint_batch_pixels = 0

    def __init__(self, positions, valid, normals, objects, xyz, owner, allowed, live=False, *,
                 polygons=None, protected=None, edges_path=None, uv_shape=None):
        self.positions = positions
        self.low = positions.min(axis=(0,1))
        self.high = positions.max(axis=(0,1))
        self.target_triangles = positions[valid]
        self.normals = normals
        self.objects = objects
        self.polygons = polygons
        self.protected = protected
        self.edges_path = edges_path
        self.xyz = xyz
        self.owner = owner
        self.allowed = allowed
        self.uv_shape = uv_shape
        index_dtype = np.int32 if owner.size <= np.iinfo(np.int32).max else np.intp
        self.ids = np.flatnonzero(allowed).astype(index_dtype, copy=False)
        self.live = live
        self.order = None
        self.bounds = None
        self.hit_index = None
        self.projections = OrderedDict()
        self.strokes = OrderedDict()
        self.brush_prefix = None
        self.uv_selection_cache = None

    def project(self, projector, image_shape):
        if not self.live:
            return self._project(projector,image_shape)
        key = (tuple(projector['center']),tuple(projector['normal']),tuple(projector['up']),
               projector['size'],projector['depth'],projector['rotation'],tuple(image_shape[:2]))
        if key not in self.projections:
            self.projections[key] = self._project(projector,image_shape)
            if len(self.projections)>12:
                self.projections.popitem(last=False)
        else:
            self.projections.move_to_end(key)
        return self.projections[key]

    def _project(self, projector, image_shape):
        center = np.asarray(projector['center'], dtype=np.float32)
        normal = np.asarray(projector['normal'], dtype=np.float32)
        up = np.asarray(projector['up'], dtype=np.float32)
        normal /= np.linalg.norm(normal)
        right = np.cross(up, normal)
        right /= np.linalg.norm(right)
        up = np.cross(normal, right)
        angle = math.radians(projector['rotation'])
        right, up = right*math.cos(angle)+up*math.sin(angle), up*math.cos(angle)-right*math.sin(angle)
        height, width = image_shape[:2]
        extent = projector['size'] * np.array([width,height],dtype=np.float32) / max(width,height)
        basis = np.stack([right/extent[0],-up/extent[1],normal],axis=1)
        kernels = projector_sample_kernels()
        if kernels is not None and self.positions.dtype == np.float32:
            facing = np.einsum('ij,j->i',self.normals,normal)>.15
            prepared = kernels[0](self.ids,self.owner,self.xyz,facing,center)
            if prepared is not None:
                ids, offsets = prepared
                if not len(ids):
                    return np.empty(0,ids.dtype), np.empty((0,2),dtype=np.float32)
                # The original matrix batch preserves rounding on decal edges.
                coords = offsets @ basis
                del prepared, offsets
                result = kernels[1](ids,coords,(self.positions-center) @ basis,projector['depth'])
                if result is not None:
                    return result
        ids = self.ids[np.einsum('ij,j->i',self.normals[self.owner[self.ids]],normal)>.15]
        coords = (self.xyz[ids]-center) @ basis
        inside = (np.abs(coords[:,:2])<=.5).all(axis=1)&(np.abs(coords[:,2])<=projector['depth'])
        ids, coords = ids[inside], coords[inside]
        if not len(ids):
            return ids, coords[:,:2]
        triangles = (self.positions-center) @ basis
        visible = projector_visibility(triangles,coords)
        return ids[visible], coords[visible,:2]+.5

    def stroke(self, stroke):
        if 'rect' in stroke:
            return self._rect_stroke(stroke)
        if stroke.get('uv'):
            tip = stroke.get('tip')
            key = ('uv', stroke['radius'], stroke['hardness'], stroke['opacity'],
                   tuple(stroke.get('clip', ())), self._selection_cache_key(stroke),
                   stroke.get('feather', 0),
                   stroke.get('flow'), stroke.get('spacing'), stroke.get('pressureMode'), tuple(stroke.get('breaks', ())),
                   tuple(tip.get(key) for key in ('angle','roundness','scatter','grain','seed','tipAsset','textureAsset')) if tip else None,
                   tuple(map(tuple, stroke['stamps'])))
            return self._uv_stroke(stroke, key)
        if not self.live:
            return self._region(stroke) if 'region' in stroke else self._stroke(stroke)
        key = (stroke['region'],tuple(stroke['hit']),stroke['opacity']) if 'region' in stroke else (
            stroke['radius'],stroke['hardness'],stroke['opacity'],stroke.get('mirrorX',False),tuple(map(tuple,stroke['stamps'])))
        if key not in self.strokes:
            self.strokes[key] = self._region(stroke) if 'region' in stroke else self._stroke(stroke,key)
            if len(self.strokes)>128:
                self.strokes.popitem(last=False)
        else:
            self.strokes.move_to_end(key)
        return self.strokes[key]

    def _uv_pixel_rect(self, rect):
        height, width = self.uv_shape
        left, top, right, bottom = rect
        min_col,max_col = (math.ceil(edge*width-.5) for edge in (left,right))
        min_row,max_row = (height-math.ceil(edge*height-.5) for edge in (bottom,top))
        return min_row,max_row,min_col,max_col

    @staticmethod
    def _selection_key(shape):
        regions = shape.get('regions')
        if regions is None:
            polygon = shape.get('polygon')
            regions = [[polygon]] if polygon is not None else []
        return tuple(tuple(tuple(map(tuple, ring)) for ring in region) for region in regions)

    def _selection_cache_key(self, shape):
        return (shape['coverage'],) if 'coverage' in shape else self._selection_key(shape)

    def _selection_bytes(self, rect, shape):
        return self._selection_tile(rect,shape).astype(np.uint8)*255

    def _selection_tile(self, rect, shape):
        regions = self._selection_key(shape)
        key = tuple(rect),regions
        if self.uv_selection_cache is not None and self.uv_selection_cache[0] == key:
            return self.uv_selection_cache[1]
        height,width = self.uv_shape
        raster, col_offset, row_offset = getattr(self,'uv_window',(width,0,0))
        row0,row1,col0,col1 = self._uv_pixel_rect(rect)
        rasterize = uv_selection_raster_kernel() if regions else None
        if rasterize is not None:
            mask = rasterize(regions,raster,col_offset,row_offset,row0,row1,col0,col1)
            if mask is not None:
                self.uv_selection_cache = key,mask
                return mask
        mask = np.full((row1-row0,col1-col0), not regions, dtype=bool)
        # Each polygon uses even-odd fill for its outer contour and holes.
        # Multiple polygons contribute to the same selection.
        for region in regions:
            rings = [np.asarray(ring) for ring in region]
            x,y = np.concatenate(rings).T
            next_x,next_y = np.concatenate([np.roll(ring,-1,axis=0) for ring in rings]).T
            first_row = max(row0, raster-math.ceil(y.max()*raster-.5)-row_offset)
            last_row = min(row1, raster-math.ceil(y.min()*raster-.5)-row_offset)
            for row in range(first_row,last_row):
                v = 1-(row+row_offset+.5)/raster
                crossed = (y>v)!=(next_y>v)
                xs = x[crossed]+(v-y[crossed])*(next_x[crossed]-x[crossed])/(next_y[crossed]-y[crossed])
                columns = np.clip(np.ceil(np.sort(xs)*raster-.5).astype(int)-col_offset,col0,col1)-col0
                for left,right in zip(columns[::2],columns[1::2]):
                    mask[row-row0,left:right] = True
        self.uv_selection_cache = key,mask
        return mask

    def _selection_contains(self, ids, rect, shape):
        if 'polygon' not in shape and 'regions' not in shape and 'coverage' not in shape:
            return self._inside_uv(*self._texel_uv(ids),rect)
        width = self.uv_shape[1]
        row0,row1,col0,col1 = self._uv_pixel_rect(rect)
        rows,cols = np.divmod(ids,width)
        in_tile = (rows>=row0)&(rows<row1)&(cols>=col0)&(cols<col1)
        mask = self._selection_tile(rect,shape)
        result = in_tile.copy()
        result[in_tile] = mask[rows[in_tile]-row0,cols[in_tile]-col0]
        return result

    def _selection_bounds(self, rect, shape):
        row0, row1, col0, col1 = self._uv_pixel_rect(rect)
        if not shape.get('feather'):
            return row0, row1, col0, col1
        height, width = self.uv_shape
        pad = math.ceil(3 * shape['feather'] * width / 4096) + 1
        return max(0, row0-pad), min(height, row1+pad), max(0, col0-pad), min(width, col1+pad)

    def _feathered_selection(self, rect, shape):
        key = tuple(rect), self._selection_cache_key(shape), shape['feather']
        previous = getattr(self, 'uv_feather_cache', None)
        if previous and previous[0] == key:
            return previous[1]
        row0, row1, col0, col1 = self._selection_bounds(rect, shape)
        inner_row0, inner_row1, inner_col0, inner_col1 = self._uv_pixel_rect(rect)
        pixels = np.zeros((row1-row0, col1-col0), dtype=np.uint8)
        pixels[inner_row0-row0:inner_row1-row0, inner_col0-col0:inner_col1-col0] = self._selection_bytes(rect,shape)
        radius = shape['feather'] * self.uv_shape[1] / 4096
        native = byte_mask_blur_kernel()
        softened = native(pixels,radius) if native is not None else np.asarray(
            Image.fromarray(pixels).filter(ImageFilter.GaussianBlur(radius)))
        self.uv_feather_cache = key, softened
        return softened

    def _selection_mask(self, rect, shape, ids=None):
        if shape.get('feather'):
            row0,row1,col0,col1 = self._selection_bounds(rect,shape)
            width = self.uv_shape[1]
            if ids is not None and (not len(ids) or ids.max()<row0*width or ids.min()>=row1*width):
                return np.empty((0,0),dtype=np.uint8),(0,0,0,0),True
            mask = self._feathered_selection(rect,shape)
            return mask,(col0,col1,row0,row1),True
        row0,row1,col0,col1 = self._uv_pixel_rect(rect)
        window = col0,col1,row0,row1
        if 'coverage' in shape:
            return self._selection_bytes(rect,shape),window,True
        if 'polygon' in shape or 'regions' in shape:
            return self._selection_tile(rect,shape),window,False
        return None,window,False

    def _selection_weights(self, ids, rect, shape):
        native = uv_selection_coverage_kernels()
        if native is not None:
            height,width = self.uv_shape
            raster_x,ox,oy = getattr(self,'uv_window',(width,0,0))
            raster_y = raster_x if hasattr(self,'uv_window') else height
            weights = native[0](ids,rect,(width,height,raster_x,raster_y,ox,oy),self._selection_mask(rect,shape,ids))
            if weights is not None:
                return weights
        if not shape.get('feather'):
            if 'coverage' in shape:
                row0,row1,col0,col1 = self._uv_pixel_rect(rect)
                rows,cols = np.divmod(ids,self.uv_shape[1])
                keep = (rows>=row0)&(rows<row1)&(cols>=col0)&(cols<col1)
                weights = np.zeros(len(ids),dtype=np.float32)
                tile = self._selection_bytes(rect,shape)
                weights[keep] = tile[rows[keep]-row0,cols[keep]-col0]/255
                return weights
            return self._selection_contains(ids, rect, shape)
        row0, row1, col0, col1 = self._selection_bounds(rect, shape)
        rows, cols = np.divmod(ids, self.uv_shape[1])
        in_tile = (rows>=row0)&(rows<row1)&(cols>=col0)&(cols<col1)
        coverage = np.zeros(len(ids), dtype=np.float32)
        if np.any(in_tile):
            mask = self._feathered_selection(rect, shape)
            coverage[in_tile] = mask[rows[in_tile]-row0, cols[in_tile]-col0] / 255
        return coverage

    def _rect_stroke(self, stroke):
        height, width = self.uv_shape
        selection = self._selection_mask(stroke['rect'],stroke)
        native = uv_selection_coverage_kernels()
        if native is not None:
            result = native[1](width,height,self.allowed,selection,stroke['opacity'])
            if result is not None:
                return result
        mask,(min_col,max_col,min_row,max_row),weighted = selection
        tile = self.allowed.reshape(height,width)[min_row:max_row,min_col:max_col]
        if mask is not None:
            tile = tile & (mask>0)
        rows, cols = np.nonzero(tile)
        ids = ((rows+min_row)*width+cols+min_col).astype(np.int32)
        opacity = np.full(len(ids),stroke['opacity'],dtype=np.float32)
        if weighted:
            opacity *= mask[rows, cols] / 255
        return ids, opacity

    def _uv_stroke(self, stroke, key):
        if self.live and key in self.strokes:
            self.strokes.move_to_end(key)
            return self.strokes[key]
        height, width = self.uv_shape
        raster, col_offset, row_offset = getattr(self,'uv_window',(width,0,0))
        radius = stroke['radius']
        weights = None
        stamps = stroke['stamps']
        flow = stroke.get('flow')
        opacity = stroke['opacity']
        tip = stroke.get('tip')
        footprint = math.sqrt(2) if tip and tip.get('tipAsset') else 1
        extent = radius * (footprint + tip['scatter']) if tip else radius
        custom_tip = self.brush_image(tip['tipAsset'],True) if tip and 'tipAsset' in tip else None
        texture = self.brush_image(tip['textureAsset'],False) if tip and 'textureAsset' in tip and tip['grain'] else None
        if flow is None and self.live and self.brush_prefix is not None:
            previous, known = self.brush_prefix
            count = len(previous[-1])
            if key[:-1] == previous[:-1] and key[-1][:count] == previous[-1]:
                stamps, weights = stamps[count:], known.copy()
        min_row,max_row,min_col,max_col = self._selection_bounds(stroke.get('clip', (0,0,1,1)), stroke)
        row_origin,col_origin = 0,0
        if not self.live:
            # A 4K brush normally touches a small part of the atlas. Only
            # allocate that tile; live previews retain a reusable full buffer.
            points = np.array([stamp[:2] for stamp in stamps])
            low_x,low_y = points.min(axis=0)
            high_x,high_y = points.max(axis=0)
            min_col = max(min_col,math.floor((low_x-extent)*raster)-col_offset)
            max_col = min(max_col,math.ceil((high_x+extent)*raster)-col_offset)
            min_row = max(min_row,math.floor((1-high_y-extent)*raster)-row_offset)
            max_row = min(max_row,math.ceil((1-low_y+extent)*raster)-row_offset)
            if min_col>=max_col or min_row>=max_row:
                return np.empty(0,dtype=np.int32),np.empty(0,dtype=np.float32)
            row_origin,col_origin = min_row,min_col
            weights = np.zeros((max_row-min_row,max_col-min_col),dtype=np.float32)
        elif weights is None:
            weights = np.zeros((height,width),dtype=np.float32)
        native = brush_coverage_kernel()
        if native is not None:
            clip = min_col+col_offset, min_row+row_offset, max_col+col_offset, max_row+row_offset
            native(weights,stamps,raster,col_origin+col_offset,row_origin+row_offset,clip,
                   footprint,stroke,custom_tip,texture)
        else:
            if tip:
                radians = math.radians(tip['angle'])
                c,s = math.cos(radians),math.sin(radians)
            dabs = uv_dabs(stroke, drawing_brush_stamps(stroke) if flow is not None else stamps)
            for u,v,stamp_radius,strength in dabs:
                pad = stamp_radius*footprint
                left, right = max(min_col, math.floor((u-pad)*raster)-col_offset), min(max_col, math.ceil((u+pad)*raster)-col_offset)
                bottom, top = max(min_row, math.floor((v-pad)*raster)-row_offset), min(max_row, math.ceil((v+pad)*raster)-row_offset)
                if left>=right or bottom>=top:
                    continue
                xs = (np.arange(left,right,dtype=np.float32)+col_offset+.5)/raster-u
                ys = (np.arange(bottom,top,dtype=np.float32)+row_offset+.5)/raster-v
                if custom_tip is not None:
                    a,b = (c*xs-s*ys[:,None])/stamp_radius, -(s*xs+c*ys[:,None])/(tip['roundness']*stamp_radius)
                    falloff = sample_brush_tip(custom_tip,a,b)
                elif tip and tip['roundness'] < 1:
                    distance = np.hypot(c*xs-s*ys[:,None],(s*xs+c*ys[:,None])/tip['roundness'])/stamp_radius
                else:
                    distance = np.hypot(xs,ys[:,None])/stamp_radius
                tile = weights[bottom-row_origin:top-row_origin,left-col_origin:right-col_origin]
                if custom_tip is None:
                    falloff = np.clip((1-distance)/max(.001,1-stroke['hardness']),0,1)
                if tip and tip['grain']:
                    x,y = np.arange(left,right)+col_offset,np.arange(bottom,top)+row_offset
                    if texture is None:
                        falloff *= grain_coverage(x,y,raster,tip['grain'])
                    else:
                        tx = np.floor((x+.5)*4096/raster).astype(int)%texture.shape[1]
                        ty = np.floor((raster-y-.5)*4096/raster).astype(int)%texture.shape[0]
                        falloff *= 1-tip['grain']*(1-texture[ty[:,None],tx])
                if flow is None:
                    np.maximum(tile, falloff*(opacity*strength), out=tile)
                else:
                    tile += (1-tile)*falloff*(flow*strength)
        result = self._uv_brush_samples(weights, (col_origin,row_origin), stroke, 1 if flow is None else opacity)
        if self.live:
            self.brush_prefix = key, weights
            self.strokes[key] = result
            if len(self.strokes)>128:
                self.strokes.popitem(last=False)
        return result

    def _uv_brush_samples(self, weights, origin, stroke, opacity):
        shaped = 'polygon' in stroke or 'regions' in stroke or 'coverage' in stroke or stroke.get('feather')
        emit = uv_brush_samples_kernel()
        if emit is not None:
            selection = self._selection_mask(stroke['clip'],stroke) if shaped else None
            samples = emit(weights,self.uv_shape,origin,self.allowed,selection,opacity)
            if samples is not None:
                return samples

        flat = weights.ravel()
        if self.live:
            ids = np.flatnonzero((flat>0) & self.allowed).astype(np.int32)
            coverage = 1
            if shaped:
                coverage = self._selection_weights(ids,stroke['clip'],stroke)
                keep = coverage>0
                ids, coverage = ids[keep], coverage[keep]
            return ids,flat[ids]*coverage*opacity
        local = np.flatnonzero(flat>0)
        rows,cols = np.divmod(local,weights.shape[1])
        col_origin,row_origin = origin
        ids = (rows+row_origin)*self.uv_shape[1]+cols+col_origin
        eligible = self.allowed[ids]
        coverage = 1
        if shaped:
            coverage = self._selection_weights(ids,stroke['clip'],stroke)
            eligible &= coverage>0
            coverage = coverage[eligible]
        alpha = flat[local[eligible]]*coverage*opacity
        return ids[eligible].astype(np.int32),alpha

    def _prepare_hit_bounds(self):
        triangles = self.target_triangles
        low,high = self.bounds = triangles.min(axis=1),triangles.max(axis=1)
        if len(triangles)<1024:
            return
        origin = low.min(axis=0)
        span = high.max(axis=0)-origin
        axes = np.argsort(span)[-2:]
        origin,span = origin[axes],span[axes]
        for bins in (64,32,16,8):
            factor = bins/np.maximum(span,1e-8)
            lo = np.clip(np.floor((low[:,axes]-origin)*factor).astype(int),0,bins-1)
            hi = np.clip(np.floor((high[:,axes]-origin)*factor).astype(int),0,bins-1)
            if (hi-lo+1).prod(axis=1).sum()<=8*len(triangles):
                faces,offsets = face_bin_index(lo,hi,bins)
                self.hit_index = axes,origin,factor,bins,faces,offsets
                break

    def _hit_candidates(self, low, high):
        axes,origin,factor,bins,faces,offsets = self.hit_index
        x0,y0 = np.clip(np.floor((low[axes]-origin)*factor).astype(int),0,bins-1)
        x1,y1 = np.clip(np.floor((high[axes]-origin)*factor).astype(int),0,bins-1)
        cells = [faces[offsets[row*bins+x0]:offsets[row*bins+x1+1]] for row in range(y0,y1+1)]
        # Stable face order preserves the original tie-break at coincident faces.
        return cells[0] if x0==x1 and y0==y1 else np.unique(np.concatenate(cells))

    def hit_face(self, point, normal, tolerance=.0005):
        triangles = self.target_triangles
        if self.bounds is None:
            self._prepare_hit_bounds()
        lo,hi = self.bounds
        low,high = point-tolerance,point+tolerance
        if self.hit_index is None:
            ids = np.flatnonzero(((lo<=high)&(hi>=low)).all(axis=1))
        else:
            ids = self._hit_candidates(low,high)
            ids = ids[((lo[ids]<=high)&(hi[ids]>=low)).all(axis=1)]
        if not len(ids):
            return None
        facing = self.normals[ids] @ normal
        native = paint_face_pick_kernel()
        if native is not None:
            hit = native(triangles,ids,facing,point,tolerance)
            if hit is not None:
                return hit if hit >= 0 else None
        a,b,c = triangles[ids].transpose(1,0,2)
        x,y,p = b-a,c-a,point-a
        cross = np.cross(x,y)
        squared = np.einsum('ij,ij->i',cross,cross)
        valid = squared>1e-20
        denominator = np.where(valid,squared,1)
        u = np.einsum('ij,ij->i',np.cross(p,y),cross)/denominator
        v = np.einsum('ij,ij->i',np.cross(x,p),cross)/denominator
        distance = np.abs(np.einsum('ij,ij->i',p,cross))/np.sqrt(denominator)
        valid &= (u>=-.01)&(v>=-.01)&(u+v<=1.01)&(distance<tolerance)&(facing>.6)
        if not valid.any():
            return None
        return ids[valid][np.argmin(distance[valid]+(1-facing[valid])*.0005)]

    def _region_faces(self, stroke):
        point,normal = np.asarray(stroke['hit'],dtype=np.float32).reshape(2,3)
        face = self.hit_face(point,normal/np.linalg.norm(normal))
        if face is None or self.protected[face]:
            return None
        region = stroke['region']
        if region=='triangle':
            return face,None,None
        if region=='polygon':
            return face,self.polygons,self.objects
        return face,face_components(self.edges_path,len(self.objects),region=='island'),None

    def _region(self, stroke):
        selection = self._region_faces(stroke)
        if selection is None:
            return np.empty(0,dtype=np.int32),np.empty(0,dtype=np.float32)
        face,groups,objects = selection
        owners = self.owner[self.ids]
        match = owners==face if groups is None else groups[owners]==groups[face]
        if objects is not None:
            match &= objects[owners]==objects[face]
        ids = self.ids[match].astype(np.int32)
        return ids,np.full(len(ids),stroke['opacity'],dtype=np.float32)

    def _brush_hits(self, stroke, stamps):
        reflection = np.array([-1,1,1],dtype=np.float32)
        tolerance = min(.02,stroke['radius']*.15)
        for stamp in stamps:
            pressure = stamp[6] if len(stamp)==7 else 1
            if pressure==0:
                continue
            point = np.asarray(stamp[:3],dtype=np.float32)
            normal = np.asarray(stamp[3:6],dtype=np.float32)
            normal /= np.linalg.norm(normal)
            hit = self.hit_face(point,normal)
            if hit is None:
                continue
            yield point,normal,hit,pressure
            if not stroke.get('mirrorX') or (abs(point[0])<.0005 and abs(normal[0])<.001):
                continue
            point,normal = point*reflection,normal*reflection
            hit = self.hit_face(point,normal,tolerance)
            if hit is None or (self.protected is not None and self.protected[hit]):
                continue
            a,b,c = self.target_triangles[hit]
            plane = np.cross(b-a,c-a)
            plane /= np.linalg.norm(plane)
            yield point-np.dot(point-a,plane)*plane,normal,hit,pressure

    def _stroke(self, stroke, key=None):
        supported = (self.ids.dtype==np.int32 and self.ids.flags.carray and self.xyz.dtype==np.float32
                     and self.xyz.shape==(len(self.allowed),3) and self.xyz.flags.carray)
        index = spatial_stamp_index_kernel() if supported else None
        if self.order is None:
            if index is None:
                self.order = self.ids[np.argsort(self.xyz[self.ids,0])]
                self.x = self.xyz[self.order,0]
            else:
                self.order = index[0](self.xyz,self.ids)
        stamps, weights = stroke['stamps'], {}
        bound = spatial_stamp_bounds_kernel() if supported and index is None else None
        integers = (np.int32,np.int64)
        falloff = spatial_stamp_falloff_kernels() if (
            supported and self.owner.dtype in integers and self.objects.dtype in integers
            and self.objects.flags.carray and self.normals.dtype==np.float32) else None
        record = spatial_coverage_kernel() if key is None and supported else None
        slots = order = maxima = None
        written = 0
        if key is not None and self.brush_prefix is not None:
            previous, known_weights = self.brush_prefix
            count = len(previous[-1])
            if key[:-1]==previous[:-1] and key[-1][:count]==previous[-1]:
                stamps, weights = stamps[count:], known_weights.copy()
        radius = stroke['radius']
        softness = max(.001,1-stroke['hardness'])
        for point,normal,hit,pressure in self._brush_hits(stroke,stamps):
            hit_object = self.objects[hit]
            if index is not None:
                ids, offsets = index[1](self.xyz,self.order,point,radius)
            else:
                lo,hi = np.searchsorted(self.x,[point[0]-radius,point[0]+radius])
                ids = self.order[lo:hi]
                if bound is None:
                    offsets = self.xyz[ids]-point
                    in_box = (np.abs(offsets[:,1:])<radius).all(axis=1)
                    ids, offsets = ids[in_box], offsets[in_box]
                else:
                    ids, offsets = bound(self.xyz,ids,point,radius)
            # Keep the existing dot-product batches for rounding at cutoff faces.
            depths = offsets @ normal
            if falloff is None:
                distance = np.linalg.norm(offsets,axis=1)/radius
                keep = (distance<1)&(np.abs(depths)<radius*.43)
                ids, distance = ids[keep], distance[keep]
            else:
                ids, distance = falloff[0](ids,offsets,depths,radius)
            face = self.owner[ids]
            facing = self.normals[face] @ normal
            strength = stroke['opacity']*pressure
            if falloff is None:
                keep = (facing>.25)&(self.objects[face]==hit_object)
                selected, alpha = ids[keep], np.clip((1-distance[keep])/softness,0,1)*strength
            else:
                selected, alpha = falloff[1](ids,face,self.objects,hit_object,distance,facing,softness,strength)
            if record is not None and len(selected):
                if slots is None:
                    slots = np.zeros(len(self.allowed),dtype=np.uint32)
                    order = np.empty(len(self.allowed),dtype=np.int32)
                    maxima = np.empty(len(self.allowed),dtype=np.float32)
                written = record(slots,len(slots),order,maxima,written,selected,alpha,len(selected))
            else:
                for i,a in zip(selected,alpha):
                    weights[i] = max(weights.get(i,0),a)
        if slots is not None:
            return order[:written].copy(), maxima[:written].copy()
        if key is not None:
            self.brush_prefix = key,weights
        return np.fromiter(weights.keys(),dtype=np.int32), np.fromiter(weights.values(),dtype=np.float32)

    def paint(self, strokes, channels, color, sampler=None, raster_edit=None, convert=None, initial=None):
        affected, paint = initial if initial is not None else (np.empty(0,dtype=np.int32), {})
        sample = sampler or self.stroke
        batch = []
        batch_pixels = 0
        for source in iter_strokes(strokes):
            stroke = convert(source) if convert else source
            transform = stroke.get('transformUV')
            clear = stroke.get('clearUV')
            raster = raster_edit is not None and ('flood' in stroke or 'clone' in stroke)
            if transform is None and clear is None and not raster:
                ids, opacity = sample(stroke)
                batch.append((stroke, ids, opacity))
                batch_pixels += len(ids)
                if len(batch) == self.paint_batch_size or self.paint_batch_pixels and batch_pixels >= self.paint_batch_pixels:
                    affected, paint = self._paint_strokes(batch, channels, color, affected, paint)
                    batch = []
                    batch_pixels = 0
                continue
            affected, paint = self._paint_strokes(batch, channels, color, affected, paint)
            if clear is not None:
                selected = self._selection_weights(affected,clear,stroke)
                keep = selected < 1
                if stroke.get('feather') or 'coverage' in stroke:
                    remainder = 1-selected
                    for alpha,value in paint.values():
                        alpha *= remainder
                        value *= remainder[:,None]
                affected, paint = self._subset_paint(affected, paint, keep)
            elif transform is not None:
                affected, paint = self._transform_paint(affected, paint, transform)
            else:
                affected, paint = raster_edit(affected, paint, stroke)
            batch = []
            batch_pixels = 0
        return self._paint_strokes(batch, channels, color, affected, paint)

    def _expand_paint(self, affected, paint, extra):
        if not len(affected):
            return extra, {}
        return self._reindex_paint(affected,paint,unique_paint_pixels([affected,extra],len(self.allowed)))

    @staticmethod
    def _reindex_paint(affected,paint,combined):
        if not len(affected):
            return combined,{}
        if len(combined) == len(affected):
            return affected, paint
        indices = paint_pixel_indices(combined,affected)
        expanded = {}
        for name,(alpha,value) in paint.items():
            a = np.zeros(len(combined),dtype=np.float32)
            v = np.zeros((len(combined),value.shape[1]),dtype=np.float32)
            a[indices],v[indices] = alpha,value
            expanded[name] = a,v
        return combined, expanded

    def _paint_strokes(self, samples, channels, color, affected, paint):
        # Each channel has its own stroke opacity and premultiplied value.
        if not samples:
            return affected,paint
        expanding = [ids for stroke,ids,_ in samples if not stroke.get('preserveAlpha')]
        if expanding:
            combined = unique_paint_pixels([affected,*expanding],len(self.allowed))
            affected,paint = self._reindex_paint(affected,paint,combined)
        apply = apply_paint_channel_kernel()
        for stroke, ids, opacity in samples:
            if not len(ids) or not len(affected):
                continue
            if stroke.get('preserveAlpha'):
                lookup = np.minimum(len(affected)-1, paint_pixel_indices(affected,ids))
                found = affected[lookup] == ids
                ids, opacity = lookup[found], opacity[found]
            else:
                ids = paint_pixel_indices(affected,ids)
            for name, enabled in stroke['channels'].items():
                if not enabled or name not in channels:
                    continue
                count = 3 if name in RGB else 1
                if name not in paint:
                    paint[name] = (np.zeros(len(affected),dtype=np.float32),
                                   np.zeros((len(affected),count),dtype=np.float32))
                alpha, premult = paint[name]
                lock_alpha = bool(stroke.get('preserveAlpha'))
                erase = not lock_alpha and stroke['erase']
                value = None if erase else channel_value(name,stroke['values'].get(name,DEFAULTS[name]),color)
                if apply is not None and apply(alpha,premult,ids,opacity,value,erase,lock_alpha):
                    continue
                if lock_alpha:
                    premult[ids] = premult[ids]*(1-opacity[:,None])+alpha[ids,None]*opacity[:,None]*value
                    continue
                premult[ids] *= 1-opacity[:,None]
                alpha[ids] *= 1-opacity
                if not erase:
                    premult[ids] += opacity[:,None]*value
                    alpha[ids] += opacity
        return affected,paint

    def _texel_uv(self, ids):
        height,width = self.uv_shape
        return (ids%width+.5)/width, 1-(ids//width+.5)/height

    @staticmethod
    def _inside_uv(x, y, rect):
        left,top,right,bottom = rect
        return (x>=left)&(x<right)&(y>=top)&(y<bottom)

    @staticmethod
    def _subset_paint(ids, paint, keep):
        return ids[keep],{name:(alpha[keep],value[keep]) for name,(alpha,value) in paint.items()}

    def _transform_paint(self, affected, paint, transform):
        if not len(affected) or not paint:
            return affected,paint
        height,width = self.uv_shape
        raster_x,ox,oy = getattr(self,'uv_window',(width,0,0))
        raster_y = raster_x if hasattr(self,'uv_window') else height
        left,top,right,bottom = transform['rect']
        cx,cy = transform.get('pivot', ((left+right)/2,(top+bottom)/2))
        sx,sy = transform['scale']
        dx,dy = transform['offset']
        angle = math.radians(transform['angle'])
        c,s = math.cos(angle),math.sin(angle)
        soft = bool(transform.get('feather') or transform.get('coverage'))
        linear = transform.get('interpolation') == 'linear'
        bounds = (0,0,1,1) if soft else (left,top,right,bottom)
        native = paint_selection_sampling_kernel()
        prepared = None
        if native is not None:
            prepared = native((width,height,raster_x,raster_y,ox,oy),affected,None,paint,None,
                              transform=((cx,cy),(dx,dy),(sx,sy),c,s,bounds),allowed=self.allowed,
                              linear=linear,selection=self._selection_mask(transform['rect'],transform,affected))
        if prepared is not None:
            selected,coverage,window,tile = prepared
            if selected is None:
                return affected,paint
            x0,x1,y0,y1 = window
        else:
            x,y = self._texel_uv(affected)
            coverage = self._selection_weights(affected,transform['rect'],transform)
            ink = np.logical_or.reduce([alpha>0 for alpha,_ in paint.values()])
            selected = (coverage>0) & ink
            if not np.any(selected):
                return affected,paint

            pad = 1 if linear else .5
            ax,bx = x[selected].min()-pad/raster_x,x[selected].max()+pad/raster_x
            ay,by = y[selected].min()-pad/raster_y,y[selected].max()+pad/raster_y
            corners = [((u-cx)*sx*c-(v-cy)*sy*s+cx+dx,(u-cx)*sx*s+(v-cy)*sy*c+cy+dy)
                       for u in (ax,bx) for v in (ay,by)]
            cols,rows = zip(*corners)
            x0,x1 = max(0,math.floor(min(cols)*raster_x)-ox),min(width,math.ceil(max(cols)*raster_x)-ox)
            y0,y1 = max(0,math.floor((1-max(rows))*raster_y)-oy),min(height,math.ceil((1-min(rows))*raster_y)-oy)
            tile = None
        weights = coverage if soft else None
        tiles = []
        if tile is None:
            columns = np.arange(x0,x1,dtype=np.int32)
        for row in range(y0,y1,64) if x0<x1 else ():
            end = min(row+64,y1)
            if tile is not None:
                ids,incoming = tile(x0,x1,row,end)
                if len(ids):
                    tiles.append((ids,incoming))
                continue
            rows = np.arange(row,end,dtype=np.int32)
            ids = (rows[:,None]*width+columns).ravel()
            ids = ids[self.allowed[ids]]
            u,v = self._texel_uv(ids)
            u,v = u-cx-dx,v-cy-dy
            src_x,src_y = (u*c+v*s)/sx+cx,(-u*s+v*c)/sy+cy
            if linear:
                present,incoming = self._sample_uv_paint(src_x,src_y,affected,selected,paint,weights)
                if np.any(present):
                    tiles.append((ids[present],{name:(a[present],v[present]) for name,(a,v) in incoming.items()}))
            else:
                keep = self._inside_uv(src_x, src_y, bounds)
                cols = (src_x*raster_x).astype(int)-ox
                rows = np.minimum(raster_y-1,((1-src_y)*raster_y).astype(int))-oy
                keep &= (cols>=0)&(cols<width)&(rows>=0)&(rows<height)
                src = (rows[keep]*width+cols[keep]).astype(np.int32)
                index = np.minimum(len(affected)-1,paint_pixel_indices(affected,src))
                found = (affected[index]==src)&selected[index]
                if np.any(found):
                    lookup = index[found]
                    weight = coverage[lookup] if soft else np.ones(len(lookup), dtype=np.float32)
                    tiles.append((ids[keep][found],{name:(a[lookup]*weight,v[lookup]*weight[:,None]) for name,(a,v) in paint.items()}))
        writeback = paint_transform_writeback_kernel()
        if writeback is not None:
            result = writeback(affected,paint,tiles,None if transform.get('copy') else selected,coverage)
            if result is not None:
                return result
        dest = np.concatenate([ids for ids,_ in tiles]) if tiles else np.empty(0,dtype=np.int32)
        combined,paint = self._expand_paint(affected,paint,dest)
        if not transform.get('copy'):
            removed = paint_pixel_indices(combined,affected[selected])
            remainder = 1-coverage[selected].astype(np.float32)
            for alpha,value in paint.values():
                alpha[removed] *= remainder
                value[removed] *= remainder[:,None]
        for ids,tile in tiles:
            dst = paint_pixel_indices(combined,ids)
            for name,(alpha,value) in paint.items():
                incoming_alpha,incoming_value = tile[name]
                value[dst] = value[dst]*(1-incoming_alpha[:,None])+incoming_value
                alpha[dst] = alpha[dst]*(1-incoming_alpha)+incoming_alpha
        used = np.logical_or.reduce([alpha>0 for alpha,_ in paint.values()])
        return self._subset_paint(combined, paint, used)

    def _uv_paint_sampler(self, affected, selected, paint):
        if (native := paint_selection_sampling_kernel()) is not None:
            height,width = self.uv_shape
            raster_x,ox,oy = getattr(self,'uv_window',(width,0,0))
            raster_y = raster_x if hasattr(self,'uv_window') else height
            sample = native((width,height,raster_x,raster_y,ox,oy),affected,selected,paint,None)
            if sample is not None:
                return sample
        return lambda u,v: self._sample_uv_paint(u,v,affected,selected,paint)

    def _sample_uv_paint(self, u, v, affected, selected, paint, coverage=None):
        # Interpolate premultiplied material values against transparent pixels
        # beyond the selection, so rotations cannot pull colors across the cut.
        height,width = self.uv_shape
        raster_x,ox,oy = getattr(self,'uv_window',(width,0,0))
        raster_y = raster_x if hasattr(self,'uv_window') else height
        x,y = u*raster_x-.5-ox,(1-v)*raster_y-.5-oy
        left,bottom = np.floor(x).astype(int),np.floor(y).astype(int)
        fx,fy = x-left,y-bottom
        samples = {name:(np.zeros(len(u),dtype=np.float32),
                         np.zeros((len(u),value.shape[1]),dtype=np.float32))
                   for name,(_,value) in paint.items()}
        present = np.zeros(len(u),dtype=bool)
        for col,wx in ((left,1-fx),(left+1,fx)):
            for row,wy in ((bottom,1-fy),(bottom+1,fy)):
                weight = wx*wy
                valid = np.flatnonzero((weight>1e-6)&(col>=0)&(col<width)&(row>=0)&(row<height))
                ids = (row[valid]*width+col[valid]).astype(np.int32)
                lookup = np.minimum(len(affected)-1,paint_pixel_indices(affected,ids))
                found = (affected[lookup]==ids)&selected[lookup]
                target,source = valid[found],lookup[found]
                contribution = weight[target].astype(np.float32)
                if coverage is not None:
                    contribution *= coverage[source]
                present[target] = True
                for name,(alpha,value) in paint.items():
                    a,premult = samples[name]
                    a[target] += alpha[source]*contribution
                    premult[target] += value[source]*contribution[:,None]
        return present,samples

    def mask(self, strokes, *, reference=None):
        if not strokes:
            return None
        def source_for(stroke):
            return self if reference is None else reference(stroke)
        def sample(stroke, source):
            ids, opacity = source.stroke(stroke)
            if source is self:
                return ids, opacity
            keep = self.allowed[ids]
            return ids[keep], opacity[keep]

        apply = apply_paint_channel_kernel()
        if any('region' in stroke or 'strokeBlock' in stroke for stroke in strokes):
            alpha = np.zeros(len(self.allowed),dtype=np.float32)
            value = np.zeros_like(alpha)
            fill = paint_region_kernel()
            for stroke in iter_strokes(strokes):
                source = source_for(stroke)
                if fill is not None and 'region' in stroke:
                    selection = source._region_faces(stroke)
                    allowed = self.allowed if source is not self else None
                    if selection is None or fill(alpha,value,source.ids,source.owner,allowed,selection,
                                                 stroke['opacity'],stroke['value']):
                        continue
                ids,opacity = sample(stroke, source)
                if apply is not None and apply(alpha,value[:,None],ids,opacity,stroke['value']):
                    continue
                value[ids] = value[ids]*(1-opacity)+stroke['value']*opacity
                alpha[ids] = alpha[ids]*(1-opacity)+opacity
            affected = np.flatnonzero(alpha).astype(np.int32)
            return affected,alpha[affected],value[affected]
        samples = [(stroke,*sample(stroke,source_for(stroke))) for stroke in strokes]
        affected = unique_paint_pixels([ids for _,ids,_ in samples],len(self.allowed))
        alpha = np.zeros(len(affected),dtype=np.float32)
        value = np.zeros_like(alpha)
        for stroke, ids, opacity in samples:
            ids = paint_pixel_indices(affected,ids)
            if apply is not None and apply(alpha,value[:,None],ids,opacity,stroke['value']):
                continue
            value[ids] = value[ids]*(1-opacity)+stroke['value']*opacity
            alpha[ids] = alpha[ids]*(1-opacity)+opacity
        return affected,alpha,value
