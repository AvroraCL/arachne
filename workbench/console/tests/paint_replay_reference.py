"""NumPy reference for ordered sparse paint replay."""
import math
from functools import lru_cache
import numpy as np
from tests.python_reference.paint_channels import RGB, DEFAULTS, channel_value
from tests.python_reference.paint_kernel import _paint_frame_type, native_paint_library
from tests.python_reference.paint_surface import iter_strokes, paint_pixel_indices, unique_paint_pixels


def reindex_paint(affected,paint,combined):
    if not len(affected):
        return combined,{}
    if len(combined)==len(affected):
        return affected,paint
    indices = np.searchsorted(combined,affected)
    expanded = {}
    for name,(alpha,value) in paint.items():
        a = np.zeros(len(combined),dtype=np.float32)
        v = np.zeros((len(combined),value.shape[1]),dtype=np.float32)
        a[indices],v[indices] = alpha,value
        expanded[name] = a,v
    return combined,expanded


def replay_reference(self, samples, channels, color, affected, paint):
    # Each channel has its own stroke opacity and premultiplied value.
    if not samples:
        return affected,paint
    expanding = [ids for stroke,ids,_ in samples if not stroke.get('preserveAlpha')]
    if expanding:
        combined = unique_paint_pixels([affected,*expanding],len(self.allowed))
        affected,paint = reindex_paint(affected,paint,combined)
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
            if lock_alpha:
                premult[ids] = premult[ids]*(1-opacity[:,None])+alpha[ids,None]*opacity[:,None]*value
                continue
            premult[ids] *= 1-opacity[:,None]
            alpha[ids] *= 1-opacity
            if not erase:
                premult[ids] += opacity[:,None]*value
                alpha[ids] += opacity
    return affected,paint


def mask_reference(self, strokes, *, reference=None):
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

    if any('region' in stroke or 'strokeBlock' in stroke for stroke in strokes):
        alpha = np.zeros(len(self.allowed),dtype=np.float32)
        value = np.zeros_like(alpha)
        for stroke in iter_strokes(strokes):
            source = source_for(stroke)
            ids,opacity = sample(stroke, source)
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
        value[ids] = value[ids]*(1-opacity)+stroke['value']*opacity
        alpha[ids] = alpha[ids]*(1-opacity)+opacity
    return affected,alpha,value


def clear_paint_reference(self, affected, paint, stroke):
    selected = self._selection_weights(affected,stroke['clearUV'],stroke)
    keep = selected < 1
    if stroke.get('feather') or 'coverage' in stroke:
        remainder = 1-selected
        paint = {name:(alpha*remainder,value*remainder[:,None]) for name,(alpha,value) in paint.items()}
    return affected[keep],{name:(alpha[keep],value[keep]) for name,(alpha,value) in paint.items()}


def transform_paint_reference(self, affected, paint, transform):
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
    weights = coverage if soft else None
    tiles = []
    columns = np.arange(x0,x1,dtype=np.int32)
    for row in range(y0,y1,64) if x0<x1 else ():
        end = min(row+64,y1)
        rows = np.arange(row,end,dtype=np.int32)
        ids = (rows[:,None]*width+columns).ravel()
        ids = ids[self.allowed[ids]]
        u,v = self._texel_uv(ids)
        u,v = u-cx-dx,v-cy-dy
        src_x,src_y = (u*c+v*s)/sx+cx,(-u*s+v*c)/sy+cy
        if linear:
            present,incoming = sample_uv_paint_reference(self, src_x,src_y,affected,selected,paint,weights)
            if np.any(present):
                tiles.append((ids[present],{name:(a[present],v[present]) for name,(a,v) in incoming.items()}))
        else:
            keep = (src_x>=bounds[0])&(src_x<bounds[2])&(src_y>=bounds[1])&(src_y<bounds[3])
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
    dest = np.concatenate([ids for ids,_ in tiles]) if tiles else np.empty(0,dtype=np.int32)
    combined,paint = reindex_paint(affected,paint,np.union1d(affected,dest))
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
    return combined[used],{name:(a[used],v[used]) for name,(a,v) in paint.items()}

def sample_uv_paint_reference(self, u, v, affected, selected, paint, coverage=None):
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


@lru_cache(maxsize=1)
def paint_selection_sampling_kernel():
    from ctypes import POINTER, Structure, byref, c_float, c_size_t
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_sample_paint_selection_v1',None)
    if solve is None:
        return None
    Frame = _paint_frame_type()
    floats = POINTER(c_float)

    class Plane(Structure):
        _fields_ = [('alpha',floats),('pixels',floats),('components',c_size_t),
                    ('out_alpha',floats),('out_pixels',floats)]

    ids = np.ctypeslib.ndpointer(dtype=np.int32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    coord = np.ctypeslib.ndpointer(dtype=np.float64,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    flags = np.ctypeslib.ndpointer(dtype=np.bool_,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    solve.argtypes = [POINTER(Frame),ids,flags,floats,c_size_t,coord,coord,c_size_t,
                      POINTER(Plane),c_size_t,flags]
    solve.restype = None

    def bind(bounds,affected,selected,paint,coverage):
        frame = Frame(*bounds)
        affected = np.require(affected,np.int32,('C','A'))
        selected = np.require(selected,np.bool_,('C','A'))
        coverage = None if coverage is None else np.require(coverage,np.float32,('C','A'))
        source = {name:(np.require(a,np.float32,('C','A')),np.require(p,np.float32,('C','A')))
                  for name,(a,p) in paint.items()}

        def sample(u,v):
            u = np.require(u,np.float64,('C','A'))
            v = np.require(v,np.float64,('C','A'))
            occupied = np.empty(len(u),dtype=np.bool_)
            result = {}
            planes = (Plane*len(source))()
            for index,(name,(alpha,pixels)) in enumerate(source.items()):
                components = pixels.shape[1]
                out_alpha = np.empty(len(u),dtype=np.float32)
                out_pixels = np.empty((len(u),components),dtype=np.float32)
                result[name] = out_alpha,out_pixels
                planes[index] = Plane(alpha.ctypes.data_as(floats),pixels.ctypes.data_as(floats),components,
                                      out_alpha.ctypes.data_as(floats),out_pixels.ctypes.data_as(floats))
            weights = coverage.ctypes.data_as(floats) if coverage is not None else None
            solve(byref(frame),affected,selected,weights,len(affected),u,v,len(u),planes,len(source),occupied)
            return occupied,result

        return sample

    return bind
