"""NumPy compatibility checks for clone, healing and spot repair."""
from functools import lru_cache

import numpy as np
from tests.python_reference.image_color_spaces import decode
from tests.python_reference.image_raster_tools import spot_occupied_ids
from tests.python_reference.paint_kernel import native_paint_library, _packed_repair_source, _repair_image_type
from tests.paint_replay_reference import reindex_paint, sample_uv_paint_reference


@lru_cache(maxsize=1)
def clone_sampling_kernel():
    from ctypes import POINTER, byref, c_bool, c_size_t
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_sample_clone_source_v2', None)
    if solve is None:
        return None
    Image = _repair_image_type()
    coordinates = np.ctypeslib.ndpointer(dtype=np.float64, ndim=1, flags=('C_CONTIGUOUS','ALIGNED'))
    pixels = np.ctypeslib.ndpointer(dtype=np.float32, ndim=2, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [POINTER(Image),coordinates,coordinates,c_size_t,pixels]
    solve.restype = c_bool

    def sample(source, height, width, u, v, space=None):
        dtype = np.uint8 if space is not None else np.float32
        shape = (height,width,4) if space is not None else (height*width,4)
        if (source.shape != shape or source.dtype != dtype or
                source.strides[-2:] != (source.itemsize*4,source.itemsize) or not source.flags.aligned):
            return None
        if u.dtype != np.float64 or v.dtype != np.float64 or u.shape != v.shape or u.ndim != 1:
            return None
        image = Image.packed(source,space) if space is not None else Image(
            source.ctypes.data,source.strides[0]*width,width,height,None,0)
        u = np.require(u,np.float64,('C','A'))
        v = np.require(v,np.float64,('C','A'))
        result = np.empty((len(u),4),dtype=np.float32)
        assert solve(byref(image),u,v,len(u),result)
        return result[:,3], result[:,:3]

    return sample


@lru_cache(maxsize=1)
def heal_tone_kernel():
    from ctypes import POINTER, byref, c_bool, c_double, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_heal_tone_v2',None)
    if solve is None:
        return None
    Image = _repair_image_type()

    offset_type = c_double*2
    coordinates = np.ctypeslib.ndpointer(dtype=np.float64,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    weights = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [POINTER(Image),POINTER(Image),POINTER(offset_type),c_void_p,c_bool,
                      coordinates,coordinates,c_size_t,weights,c_void_p]
    solve.restype = c_bool

    def bind(source,backdrop,offset,correction):
        foreground,background = (_packed_repair_source(image[0]) for image in (source,backdrop))
        if (foreground is None or background is None or correction.shape!=(3,) or
                correction.dtype not in (np.float32,np.float64)):
            return None
        shift = offset_type(*offset)
        source_space,backdrop_space = source[1],backdrop[1]
        correction = np.require(correction,requirements=('C','A'))
        wide = correction.dtype==np.float64

        def sample(u,v):
            if u.dtype!=np.float64 or v.dtype!=np.float64 or u.ndim!=1 or u.shape!=v.shape:
                return None
            u = np.require(u,requirements=('C','A'))
            v = np.require(v,requirements=('C','A'))
            alpha = np.empty(len(u),dtype=np.float32)
            color = np.empty((len(u),3),dtype=correction.dtype)
            assert solve(byref(Image.packed(foreground,source_space)),byref(Image.packed(background,backdrop_space)),
                         byref(shift),correction.ctypes.data,wide,u,v,len(u),alpha,color.ctypes.data)
            return alpha,color

        return sample

    return bind


@lru_cache(maxsize=1)
def spot_repair_kernel():
    from ctypes import POINTER, byref, c_bool, c_double, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_spot_repair_v2',None)
    if solve is None:
        return None
    Image = _repair_image_type()
    coordinates = np.ctypeslib.ndpointer(dtype=np.float64,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    weights = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    colors = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [POINTER(Image),c_void_p,c_size_t,c_size_t,c_double,
                      coordinates,coordinates,c_size_t,weights,colors]
    solve.restype = c_bool

    def bind(pixels,space,occupied,radius):
        source = _packed_repair_source(pixels)
        if source is None or occupied.ndim!=2 or occupied.dtype!=np.bool_ or not occupied.flags.carray:
            return None
        mask_h,mask_w = occupied.shape

        def sample(u,v):
            if u.dtype!=np.float64 or v.dtype!=np.float64 or u.ndim!=1 or u.shape!=v.shape:
                return None
            u = np.require(u,requirements=('C','A'))
            v = np.require(v,requirements=('C','A'))
            alpha = np.empty(len(u),dtype=np.float32)
            premult = np.empty((len(u),3),dtype=np.float32)
            assert solve(byref(Image.packed(source,space)),occupied.ctypes.data,
                         mask_w,mask_h,radius,u,v,len(u),alpha,premult)
            return alpha,premult

        return sample

    return bind


def clone_layer_reference(surface, affected, paint, stroke, source=None, *, backdrop=None):
    if source is None and (not len(affected) or 'color' not in paint):
        return affected, paint
    if stroke.get('preserveAlpha') and not len(affected):
        return affected, paint
    ids, brush = surface.stroke(stroke)
    if not len(ids):
        return affected, paint
    healing = healing_inputs(surface,stroke,source,backdrop) if stroke['clone'].get('kind') else None
    samples = clone_sample_batches(surface,affected,paint,stroke,source,healing,ids,brush)
    if not samples:
        return affected, paint
    preserve = bool(stroke.get('preserveAlpha'))
    if not preserve:
        targets = samples[0][0] if len(samples)==1 else np.concatenate([tile[0] for tile in samples])
        merged = np.unique(np.concatenate((affected,targets))) if len(affected) else targets
        affected, paint = reindex_paint(affected,paint,merged)
    if 'color' not in paint:
        paint['color'] = (np.zeros(len(affected), dtype=np.float32), np.zeros((len(affected), 3), dtype=np.float32))
    alpha, premult = paint['color']
    for targets, opacity, color in samples:
        index = np.searchsorted(affected, targets)
        if preserve:
            index = np.minimum(len(affected)-1, index)
            keep = affected[index] == targets
            index, opacity, color = index[keep], opacity[keep], color[keep]
            premult[index] = premult[index]*(1-opacity[:, None])+color*alpha[index, None]
        else:
            premult[index] = premult[index]*(1-opacity[:, None])+color
            alpha[index] = alpha[index]*(1-opacity)+opacity
    return affected, paint


def clone_sample_batches(surface, affected, paint, stroke, source, healing, ids, brush):
    dx, dy = stroke['clone']['offset']
    if source is None:
        active_color = paint['color']
        selected = active_color[0]>0
    samples = []
    # Sample the entire stroke before writing any pixel. When source and
    # destination overlap, the brush cannot pick up its own new pixels.
    for start in range(0, len(ids), 131072):
        end = start+131072
        batch, coverage = ids[start:end], brush[start:end]
        u, v = surface._texel_uv(batch)
        if healing is not None:
            alpha, premult = healing(u,v)
        elif source is None:
            _, sampled = sample_uv_paint_reference(surface,u+dx,v+dy,affected,selected,{'color':active_color})
            alpha, premult = sampled['color']
        else:
            alpha, premult = sample_clone_source(surface, source, u+dx, v+dy)
        keep = alpha > 0
        if np.any(keep):
            weight = coverage[keep]
            samples.append((batch[keep], alpha[keep]*weight, premult[keep]*weight[:, None]))
    return samples


def sample_bilinear(height, width, pixels, u, v):
    x, y = u*width-.5, (1-v)*height-.5
    left, top = np.floor(x).astype(int), np.floor(y).astype(int)
    fx, fy = x-left, y-top
    result = np.zeros((len(u), 4), dtype=np.float32)
    for col, wx in ((left, 1-fx), (left+1, fx)):
        for row, wy in ((top, 1-fy), (top+1, fy)):
            valid = (col>=0)&(col<width)&(row>=0)&(row<height)
            result[valid] += pixels(row[valid],col[valid]) * (wx[valid]*wy[valid])[:, None]
    return result[:, 3], result[:, :3]


def sample_clone_source(surface, source, u, v):
    height,width = surface.uv_shape
    if (native := clone_sampling_kernel()) is not None and (sample := native(source,height,width,u,v)) is not None:
        return sample
    return sample_bilinear(height,width,lambda row,col:source[row*width+col],u,v)


def sample_repair_source(source,u,v):
    pixels,space = source
    height,width = pixels.shape[:2]
    if (native := clone_sampling_kernel()) is not None and (sample := native(pixels,height,width,u,v,space)) is not None:
        return sample
    table = decode(np.arange(256,dtype=np.float32)/255,space)

    def premultiply(row,col):
        hits = pixels[row,col]
        alpha = hits[:,3].astype(np.float32)/255
        return np.column_stack((table[hits[:,:3]]*alpha[:,None],alpha))

    return sample_bilinear(height,width,premultiply,u,1-v)


def healing_inputs(surface, stroke, source, backdrop):
    kind = stroke['clone']['kind']
    radius = stroke['radius']
    if kind == 'heal':
        stamps = np.array([stamp[:2] for stamp in stroke['stamps']])
        dx,dy = stroke['clone']['offset']
        phase = np.linspace(0, 2*np.pi, 24, endpoint=False)
        ring = np.column_stack((np.cos(phase),np.sin(phase)))*radius*1.5
        center = np.mean(stamps,axis=0)
        u,v = (center+ring).T
        sampled_alpha,sampled = sample_repair_source(source,u+dx,v+dy)
        target_alpha,target = sample_repair_source(backdrop,u,v)
        valid = (sampled_alpha>.1)&(target_alpha>.1)
        correction = np.median(target[valid]/target_alpha[valid,None]-sampled[valid]/sampled_alpha[valid,None],axis=0) if valid.any() else np.zeros(3)
        native = heal_tone_kernel()
        correct = native(source,backdrop,(dx,dy),correction) if native is not None else None

        def heal(u,v):
            if correct is not None and (result := correct(u,v)) is not None:
                return result
            alpha,premult = sample_repair_source(source,u+dx,v+dy)
            target_alpha,_ = sample_repair_source(backdrop,u,v)
            rgb = np.divide(premult,alpha[:,None],out=np.zeros_like(premult),where=alpha[:,None]>0)
            # Restore local tone while preserving the sampled detail.
            weight = np.minimum(alpha,target_alpha)
            return weight,np.clip(rgb+correction,0,1)*weight[:,None]
        return heal

    # Find clean pixels on opposite sides of the stroke. Prefer the pair with
    # similar color, which follows existing stripes and edges where possible.
    ids = spot_occupied_ids(surface,stroke)
    height,width = surface.uv_shape
    occupied = np.zeros((height,width),dtype=bool)
    occupied.flat[ids] = True
    pixels,space = source
    source_h,source_w = pixels.shape[:2]
    native = spot_repair_kernel()
    sample = native(pixels,space,occupied,radius) if native is not None else None
    table = decode(np.arange(256,dtype=np.float32)/255,space)

    def nearby(u,v,dx,dy):
        color = np.zeros((len(u),3),dtype=np.float32)
        reach = np.zeros(len(u),dtype=np.float32)
        for step in (1,1.5,2.25,3.5,5):
            x,y = u+dx*step,v+dy*step
            col,row = np.floor(x*width).astype(int),np.floor((1-y)*height).astype(int)
            indices = np.flatnonzero((reach==0)&(col>=0)&(col<width)&(row>=0)&(row<height))
            indices = indices[~occupied[row[indices],col[indices]]]
            hits = pixels[np.floor(y[indices]*source_h).astype(int).clip(0,source_h-1),
                          np.floor(x[indices]*source_w).astype(int).clip(0,source_w-1)]
            visible = hits[:,3]>=26
            indices = indices[visible]
            color[indices] = table[hits[visible,:3]]
            reach[indices] = step
            if np.all(reach>0):
                break
        return color,reach

    def spot(u,v):
        if sample is not None and (result := sample(u,v)) is not None:
            return result
        alpha,_ = sample_repair_source(source,u,v)
        score = np.full(len(u),np.inf,dtype=np.float32)
        result = np.zeros((len(u),3),dtype=np.float32)
        for x,y in ((1,0),(0,1),(.707,.707),(.707,-.707)):
            c,d = nearby(u,v,x*radius,y*radius)
            e,f = nearby(u,v,-x*radius,-y*radius)
            good = (d>0)&(f>0)
            cost = np.linalg.norm(c-e,axis=1)+.012*(d+f)
            keep = good&(cost<score)
            score[keep] = cost[keep]
            result[keep] = (c[keep]*f[keep,None]+e[keep]*d[keep,None])/(d[keep]+f[keep])[:,None]
        weight = alpha*np.isfinite(score)
        return weight,result*weight[:,None]
    return spot
