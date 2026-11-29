"""Per-node NumPy and Rust comparisons used by material regression tests."""
import math
from functools import lru_cache

import numpy as np
from image_color_spaces import decode, encode
from paint_channels import CHANNELS, LINEAR_BYTES, RGB, SRGB, SRGB_BYTES
from paint_kernel import graph_samples_type, material_normal_uv_kernel, native_paint_library


@lru_cache(maxsize=1)
def material_graph_texture_kernel():
    from ctypes import POINTER, byref, c_bool, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_sample_graph_texture_v1',None)
    if solve is None:
        return None
    samples = graph_samples_type()
    table = np.ctypeslib.ndpointer(dtype=np.float32,shape=(256,),flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float64,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [c_void_p,c_size_t,c_size_t,POINTER(samples),c_size_t,table,table,output]
    solve.restype = c_bool

    def sample(image,uv,color,linear):
        if (image.dtype!=np.uint8 or image.shape[2:]!=(4,) or min(image.shape[:2])<1
                or uv.shape[1:]!=(2,) or uv.dtype not in (np.float32,np.float64) or not uv.flags.aligned):
            return None
        height,width,_ = image.shape
        source = np.ascontiguousarray(image)
        coords = samples(uv.ctypes.data,*uv.strides,uv.itemsize==8)
        result = np.empty((len(uv),5),np.float64)
        if solve(source.ctypes.data,width,height,byref(coords),len(uv),color,linear,result):
            return result

    return sample


@lru_cache(maxsize=1)
def material_texel_uvs_kernel():
    from ctypes import c_int64, c_size_t
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_material_texel_uvs_v1',None)
    if solve is None:
        return None
    indices = np.ctypeslib.ndpointer(dtype=np.int64,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float64,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [indices,c_size_t,c_int64,c_int64,output]
    solve.restype = None

    def uvs(ids,width,height):
        if ids.dtype!=np.int64 or ids.ndim!=1 or width<=0 or height<=0:
            return None
        ids = np.require(ids,requirements=('C','A'))
        result = np.empty((len(ids),2),np.float64)
        solve(ids,len(ids),width,height,result)
        return result

    return uvs


@lru_cache(maxsize=1)
def material_uv_mapping_kernel():
    from ctypes import POINTER, byref, c_double, c_size_t
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_material_map_uvs_v1',None)
    if solve is None:
        return None
    samples = graph_samples_type()
    output = np.ctypeslib.ndpointer(dtype=np.float64,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [POINTER(samples),c_size_t,c_double,c_double,c_double,c_double,output]
    solve.restype = None

    def map_uvs(uv,scale,degrees,x,y):
        if (uv.shape[1:]!=(2,) or uv.dtype not in (np.float32,np.float64)
                or not uv.flags.aligned or np.result_type(uv,scale)!=uv.dtype):
            return None
        source = samples(uv.ctypes.data,*uv.strides,uv.itemsize==8)
        result = np.empty((len(uv),2),np.float64)
        solve(byref(source),len(uv),scale,degrees,x,y,result)
        return result

    return map_uvs


@lru_cache(maxsize=1)
def material_surface_kernel():
    from ctypes import POINTER, Structure, c_bool, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_material_surface_v1',None)
    if solve is None:
        return None
    samples = graph_samples_type()

    class Input(Structure):
        _fields_ = [('samples',samples),('components',c_size_t)]

    solve.argtypes = [POINTER(Input),c_size_t,c_size_t,c_size_t,c_void_p,c_bool]
    solve.restype = None
    kinds = {np.dtype(dtype):i for i,dtype in enumerate((np.float32,np.float64,np.int64))}

    def pack(paint,values):
        if paint.ndim!=2 or paint.dtype not in (np.float32,np.float64):
            return None
        count,width = paint.shape
        views = []
        inputs = []
        for part,value in values:
            value = np.asarray(value)
            shape = (count,part.stop-part.start) if isinstance(part,slice) else (count,)
            if value.dtype not in kinds or not value.flags.aligned:
                return None
            if value.shape==shape:
                row_stride = value.strides[0]
            elif value.shape==shape[1:]:
                row_stride = 0
            else:
                return None
            views.append(value)
            components = shape[1] if len(shape)==2 else 1
            inputs.append(Input(samples(value.ctypes.data,row_stride,
                                        value.strides[-1] if components>1 else 0,kinds[value.dtype]),components))
        if sum(i.components for i in inputs)!=width or width==0:
            return None
        result = np.empty((count,width),paint.dtype)
        solve((Input*len(inputs))(*inputs),len(inputs),count,width,result.ctypes.data,paint.itemsize==8)
        return result

    return pack


@lru_cache(maxsize=1)
def material_math_kernel():
    from ctypes import POINTER, c_bool, c_size_t, c_uint8, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_material_math_v1',None)
    if solve is None:
        return None
    samples = graph_samples_type()
    solve.argtypes = [POINTER(samples),c_size_t,c_uint8,c_uint8,c_void_p]
    solve.restype = c_bool
    kinds = {np.dtype(dtype):i for i,dtype in enumerate((np.float32,np.float64,np.int64))}
    operations = {name:i for i,name in enumerate(('add','subtract','multiply','divide','minimum','maximum'))}

    def math(a,b,operation):
        division = operation=='divide'
        dtype = np.dtype(np.float64) if division else np.result_type(a,b)
        # Division originally broadcasts first, turning authored Python
        # constants into strong NumPy scalars. Other ops use weak promotion.
        a,b = (np.asarray(value,dtype=dtype if not division and type(value) in (int,float) else None)
               for value in (a,b))
        if (dtype not in kinds or operation not in operations or
                any(v.ndim>1 or v.dtype not in kinds or not v.flags.aligned for v in (a,b))):
            return None
        lengths = {a.size,b.size}-{1}
        if len(lengths)>1:
            return None
        count = next(iter(lengths),1)
        inputs = (samples*2)(*(samples(v.ctypes.data,v.strides[0] if v.ndim and v.size!=1 else 0,0,kinds[v.dtype])
                               for v in (a,b)))
        result = np.empty(count,dtype)
        if not solve(inputs,count,operations[operation],kinds[dtype],result.ctypes.data):
            return None
        if a.ndim or b.ndim:
            return result
        return result.reshape(()) if division else result[0]

    return math


@lru_cache(maxsize=1)
def material_color_mix_kernel():
    from ctypes import POINTER, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_mix_material_colors_v1',None)
    if solve is None:
        return None

    samples = graph_samples_type()
    solve.argtypes = [POINTER(samples),c_size_t,c_void_p]
    solve.restype = None

    def mix(a,b,factor):
        a,b,factor = (np.asarray(value) for value in (a,b,factor))
        if (a.ndim not in (1,2) or b.ndim not in (1,2) or a.shape[-1]!=3 or b.shape[-1]!=3 or factor.ndim>1
                or any(value.dtype not in (np.float32,np.float64) or not value.flags.aligned for value in (a,b,factor))):
            return None
        sizes = {len(a) if a.ndim==2 else 1,len(b) if b.ndim==2 else 1,factor.size}-{1}
        if len(sizes)>1:
            return None
        count = next(iter(sizes),1)
        left,right = (samples(value.ctypes.data,value.strides[0] if value.ndim==2 and len(value)!=1 else 0,
                              value.strides[-1],value.itemsize==8) for value in (a,b))
        weight = samples(factor.ctypes.data,factor.strides[0] if factor.ndim and factor.size!=1 else 0,0,factor.itemsize==8)
        dtype = np.float64 if left.kind or right.kind or weight.kind else np.float32
        result = np.empty((count,3),dtype)
        solve((samples*3)(left,right,weight),count,result.ctypes.data)
        return result[0] if a.ndim==b.ndim==1 and factor.ndim==0 else result

    return mix


@lru_cache(maxsize=1)
def material_combine_rgb_kernel():
    from ctypes import POINTER, c_size_t, c_uint8, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_combine_material_rgb_v1',None)
    if solve is None:
        return None
    samples = graph_samples_type()
    solve.argtypes = [POINTER(samples),c_size_t,c_uint8,c_void_p]
    solve.restype = None
    kinds = {np.dtype(dtype):kind for kind,dtype in enumerate((np.float32,np.float64,np.int64))}

    def combine(red,green,blue):
        planes = tuple(np.asarray(value) for value in (red,green,blue))
        if any(part.ndim>1 or part.dtype not in kinds or not part.flags.aligned for part in planes):
            return None
        sizes = {part.size for part in planes}-{1}
        if len(sizes)>1:
            return None
        count = next(iter(sizes),1)
        dtype = np.result_type(*planes)
        result = np.empty((count,3),dtype)
        inputs = (samples*3)(*(samples(part.ctypes.data,part.strides[0] if part.ndim and part.size!=1 else 0,
                                      0,kinds[part.dtype]) for part in planes))
        solve(inputs,count,kinds[dtype],result.ctypes.data)
        return result if any(part.ndim for part in planes) else result[0]

    return combine


@lru_cache(maxsize=1)
def material_ramp_kernel():
    from ctypes import c_bool, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_material_ramp_v1',None)
    if solve is None:
        return None
    rgb = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    solve.argtypes = [c_void_p,c_size_t,c_bool,c_void_p,c_size_t,rgb,c_void_p,c_bool]
    solve.restype = None
    # Match the installed NumPy build's multiply-add rounding for stop
    # interpolation. This midpoint separates the fused and unfused results.
    fused = np.interp(.193,[0.0,.91],[.25,.75]) != (.75-.25)/.91*.193+.25

    def ramp(factor,positions,colors):
        factor = np.asarray(factor)
        if factor.ndim>1 or factor.dtype not in (np.float32,np.float64):
            return None
        scalar = factor.ndim==0
        factor = np.require(factor,requirements=('C','A')).reshape(-1)
        output_dtype = np.float64 if positions is not None else factor.dtype
        result = np.empty((len(factor),3),output_dtype)
        solve(factor.ctypes.data,len(factor),factor.dtype==np.float64,
              None if positions is None else positions.ctypes.data,len(colors),colors,result.ctypes.data,fused)
        return result[0] if scalar else result

    return ramp


@lru_cache(maxsize=1)
def material_noise_kernel():
    from ctypes import c_double, c_size_t
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_material_noise_v1',None)
    if solve is None:
        return None
    coords = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    scale = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [coords,c_size_t,scale,c_size_t,c_double,c_double,output]
    solve.restype = None

    def noise(uv,scale,detail,roughness):
        if not 0<=detail<=15 or not 0<=roughness<=1:
            return None
        uv = np.require(uv,np.float32,('C','A'))
        scale = np.require(scale,np.float32,('C','A')).reshape(-1)
        if uv.shape[1:]!=(2,) or len(scale) not in (1,len(uv)):
            return None
        result = np.empty(len(uv),np.float32)
        solve(uv,len(uv),scale,len(scale),detail,roughness,result)
        return result

    return noise


@lru_cache(maxsize=1)
def material_wave_kernel():
    from ctypes import c_size_t, c_uint8
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_material_wave_v1',None)
    if solve is None:
        return None
    coords = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    scalar = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [coords,c_size_t,scalar,c_size_t,scalar,c_size_t,c_uint8,c_uint8,output]
    solve.restype = None
    patterns = {'bands-x':0,'bands-y':1,'diagonal':2,'rings':3}
    profiles = {'sine':0,'triangle':1,'saw':2}

    def wave(uv,scale,phase,pattern,profile):
        uv = np.require(uv,np.float32,('C','A'))
        scale = np.require(scale,np.float32,('C','A')).reshape(-1)
        phase = np.require(phase,np.float32,('C','A'))
        if uv.shape[1:]!=(2,) or phase.ndim>1:
            return None
        if len(scale) not in (1,len(uv)) or phase.size not in (1,len(uv)):
            return None
        result = np.empty(len(uv),np.float32)
        solve(uv,len(uv),scale,len(scale),phase.reshape(-1),phase.size,patterns[pattern],profiles[profile],result)
        return result

    return wave


def sample_graph_texture(image,uv,srgb):
    if (sample := material_graph_texture_kernel()) is not None:
        return sample(image,uv,SRGB_BYTES if srgb else LINEAR_BYTES,LINEAR_BYTES)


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



def decal_coordinates(u,v,layer,shape):
    angle = math.radians(layer['rotation'])
    cos,sin = math.cos(angle),math.sin(angle)
    height,width = shape[:2]
    scale = layer['scale']/max(width,height)
    sx,sy = layer.get('uvScale',(1,1))
    x,y = u-layer['x'],v-layer['y']
    return ((x*cos+y*sin)/(width*scale*sx)+.5,(-x*sin+y*cos)/(height*scale*sy)+.5)



def spatial_decal(surface,projector,image_shape,*,saved_precision=False):
    from paint_surface import projector_visibility

    center = np.asarray(projector['center'],dtype=np.float32)
    normal = np.asarray(projector['normal'],dtype=np.float32)
    up = np.asarray(projector['up'],dtype=np.float32)
    def norm(vector):
        if not saved_precision:
            return np.linalg.norm(vector)
        xx,yy,zz = vector*vector
        return np.sqrt((xx+zz)+yy)
    normal /= norm(normal)
    right = np.cross(up,normal)
    right /= norm(right)
    up = np.cross(normal,right)
    angle = math.radians(projector['rotation'])
    right,up = right*math.cos(angle)+up*math.sin(angle),up*math.cos(angle)-right*math.sin(angle)
    height,width = image_shape[:2]
    extent = projector['size']*np.array([width,height],np.float32)/max(width,height)
    basis = np.stack([right/extent[0],-up/extent[1],normal],axis=1)
    faces = surface.normals[surface.owner[surface.ids]]

    def contract(left,right,short=False):
        # Promote the contribution of each fused multiply-add, then round
        # once. The short path rounds the last product before summing.
        x,y,z = np.moveaxis(left,-1,0)
        a,b,c = right
        xy = np.float32(x*a + y.astype(np.float64)*b)
        return xy+z*c if short else np.float32(xy+z.astype(np.float64)*c)

    def transform(points):
        local = points-center
        if not saved_precision:
            return local@basis
        vector = local[...,None,:]
        result = contract(vector,basis,short=points.ndim==3)
        if points.ndim==2 and 1<len(points)<2048 and len(points)%4:
            tail=len(points)%4
            result[-tail:]=contract(vector[-tail:],basis,short=True)
        return result

    facing = contract(faces,normal) if saved_precision else np.einsum('ij,j->i',faces,normal)
    ids = surface.ids[facing>.15]
    coords = transform(surface.xyz[ids])
    inside = (np.abs(coords[:,:2])<=.5).all(axis=1)&(np.abs(coords[:,2])<=projector['depth'])
    ids,coords = ids[inside],coords[inside]
    if not len(ids):
        return ids,coords[:,:2]
    visible = projector_visibility(transform(surface.positions),coords)
    return ids[visible],coords[visible,:2]+.5


def sample_material_reference(field, u, v, kind, repeat=False):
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


def sample_document_reference(field,u,v,name,repeat=False,linear=False):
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


def extend_uv_gutter_reference(owner, allowed, protected, conflict, shape, radius, *buffers):
    height,width = shape
    empty = ((owner < 0) & ~protected & ~conflict).reshape(shape)
    near = np.zeros(shape,bool)
    near[1:] |= empty[:-1]
    near[:-1] |= empty[1:]
    near[:,1:] |= empty[:,:-1]
    near[:,:-1] |= empty[:,1:]
    frontier = np.flatnonzero(near.ravel() & allowed)
    available = empty.ravel()
    for _ in range(radius):
        if not len(frontier):
            break
        y,x = np.divmod(frontier,width)
        outer = []
        for dy,dx in ((0,1),(0,-1),(1,0),(-1,0),(1,1),(1,-1),(-1,1),(-1,-1)):
            inside = (x+dx>=0)&(x+dx<width)&(y+dy>=0)&(y+dy<height)
            donor = frontier[inside]
            dest = donor+dy*width+dx
            keep = available[dest]
            donor,dest = donor[keep],dest[keep]
            available[dest] = False
            for pixels in buffers:
                pixels[dest] = pixels[donor]
            outer.append(dest)
        frontier = np.concatenate(outer)


def normalize_normals(result):
    normal=result[:,5:8]*2-1
    length=np.linalg.norm(normal,axis=1,keepdims=True)
    normal=np.divide(normal,length,out=np.tile([0.,0.,1.],(len(result),1)),where=length>1e-8)
    result[:,5:8]=normal*.5+.5

def pack_material_reference(source, destination, *, normalize):
    working = source.copy()
    stride = destination.shape[1]
    if normalize and stride!=6:
        normalize_normals(working)
    for name in SRGB:
        part = CHANNELS[name]
        working[:,part] = encode(np.clip(working[:,part],0,1))
    packed = np.rint(np.clip(working,0,1)*255)
    if stride==14:
        destination[:] = packed
    else:
        destination[:,:5] = packed[:,:5]
        destination[:,5] = 0
        if stride==15:
            destination[:,6:] = packed[:,5:]
