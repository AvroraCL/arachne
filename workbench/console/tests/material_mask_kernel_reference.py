"""Per-operation ctypes callers used to compare the previous mask algorithms."""
from functools import lru_cache
from tests.python_reference.paint_kernel import graph_samples_type, native_paint_library


@lru_cache(maxsize=1)
def surface_mask_noise_kernel():
    from ctypes import POINTER, byref, c_bool, c_float, c_size_t, c_uint32
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_surface_mask_noise_v1',None)
    if solve is None:
        return None
    samples = graph_samples_type()
    ids = np.ctypeslib.ndpointer(dtype=np.intp,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    vector = np.ctypeslib.ndpointer(dtype=np.float32,shape=(3,),flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [POINTER(samples),c_size_t,ids,c_size_t,vector,c_float,c_float,c_float,c_uint32,output]
    solve.restype = c_bool

    def noise(points,indexes,low,scale,threshold,softness,seed):
        if (points.shape[1:]!=(3,) or points.dtype!=np.float32 or not points.flags.aligned
                or low.shape!=(3,) or low.dtype!=np.float32 or indexes.ndim!=1 or indexes.dtype.kind!='i'):
            return None
        rows = np.require(indexes,np.intp,('C','A'))
        low = np.require(low,requirements=('C','A'))
        result = np.empty(len(rows),np.float32)
        coords = samples(points.ctypes.data,*points.strides,0)
        if solve(byref(coords),len(points),rows,len(rows),low,scale,threshold,softness,seed,result):
            return result

    return noise


@lru_cache(maxsize=1)
def material_mask_strokes_kernel():
    from ctypes import c_bool, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_apply_material_mask_strokes_v1',None)
    if solve is None:
        return None
    ids = np.ctypeslib.ndpointer(dtype=np.int32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    weights = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    solve.argtypes = [ids,weights,weights,c_size_t,c_void_p,c_size_t,c_bool,c_void_p,c_bool]
    solve.restype = None

    def apply(coverage,mask,queries):
        affected,alpha,value = mask
        if (coverage.dtype not in (np.float32,np.float64) or coverage.shape!=queries.shape
                or not coverage.flags.carray or not coverage.flags.writeable
                or queries.ndim!=1 or queries.dtype not in (np.int32,np.int64) or not queries.flags.carray
                or affected.ndim!=1 or affected.dtype!=np.int32 or not affected.flags.carray
                or any(field.shape!=affected.shape or field.dtype!=np.float32 or not field.flags.carray
                       for field in (alpha,value))):
            return False
        solve(affected,alpha,value,len(affected),queries.ctypes.data,len(queries),queries.itemsize==8,
              coverage.ctypes.data,coverage.itemsize==8)
        return True

    return apply


@lru_cache(maxsize=1)
def material_mask_tile_kernels():
    from ctypes import POINTER, byref, c_bool, c_size_t, c_void_p
    import numpy as np

    library = native_paint_library()
    gather = getattr(library, 'arachne_gather_material_mask_tile_v1', None)
    restore = getattr(library, 'arachne_restore_material_mask_tile_v1', None)
    if gather is None or restore is None:
        return None
    samples = graph_samples_type()
    gather.argtypes = [c_void_p, c_bool, c_void_p, c_bool, c_size_t, c_void_p, c_size_t,
                       c_void_p, c_void_p, c_void_p]
    gather.restype = c_size_t
    restore.argtypes = [c_void_p, c_bool, c_size_t, c_void_p, POINTER(samples), c_bool]
    restore.restype = None

    def read(coverage, allowed, ids):
        if (ids.ndim != 1 or ids.dtype not in (np.int32, np.int64) or coverage.shape != ids.shape
                or coverage.dtype not in (np.float32, np.float64)
                or not coverage.flags.writeable or allowed.ndim != 1 or allowed.dtype != np.bool_
                or not all(array.flags.carray for array in (ids, coverage, allowed))):
            return None
        eligible = np.empty(len(ids), np.bool_)
        selected = np.empty_like(ids)
        values = np.empty_like(coverage)
        count = gather(ids.ctypes.data, ids.itemsize == 8, coverage.ctypes.data, coverage.itemsize == 8,
                       len(ids), allowed.ctypes.data, len(allowed), eligible.ctypes.data,
                       selected.ctypes.data, values.ctypes.data)
        if count > len(ids):
            return None
        return eligible, selected[:count], values[:count]

    def write(coverage, eligible, values, clear):
        source = samples(values.ctypes.data, values.strides[0], 0, values.itemsize == 8)
        restore(coverage.ctypes.data, coverage.itemsize == 8, len(coverage), eligible.ctypes.data,
                byref(source), clear)

    return read, write


@lru_cache(maxsize=1)
def material_mask_blend_kernel():
    from ctypes import POINTER, byref, c_bool, c_double, c_size_t, c_uint8, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_material_mask_blend_v1',None)
    if solve is None:
        return None
    samples = graph_samples_type()
    solve.argtypes = [POINTER(samples),POINTER(samples),c_size_t,c_double,c_bool,c_uint8,c_void_p]
    solve.restype = c_bool
    modes = {mode:i for i,mode in enumerate(('replace','multiply','add','subtract','max','min'))}

    def blend(previous,value,mode,opacity):
        if previous.dtype not in (np.float32,np.float64) or previous.ndim!=1 or not previous.flags.aligned:
            return None
        if type(opacity) not in (int,float):
            return None
        mode = modes.get(mode,0)
        before = samples(previous.ctypes.data,previous.strides[0],0,previous.itemsize==8)
        other = None
        dtype = previous.dtype
        preweighted = False
        if value is not None:
            if type(value) in (int,float):
                preweighted = mode==0
                value = np.asarray(value*opacity if preweighted else value,dtype=previous.dtype)
            else:
                value = np.asarray(value)
            if (value.dtype not in (np.float32,np.float64) or value.ndim>1 or not value.flags.aligned
                    or value.size not in (1,len(previous))):
                return None
            other = samples(value.ctypes.data,value.strides[0] if value.ndim and value.size!=1 else 0,
                            0,value.itemsize==8)
            dtype = np.result_type(previous,value)
        result = np.empty(len(previous),dtype)
        if solve(byref(before),None if other is None else byref(other),len(previous),opacity,
                 preweighted,mode,result.ctypes.data):
            return result

    return blend


@lru_cache(maxsize=1)
def material_mask_levels_kernel():
    from ctypes import POINTER, byref, c_double, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_material_mask_levels_v1',None)
    if solve is None:
        return None
    samples = graph_samples_type()
    solve.argtypes = [POINTER(samples),c_size_t,c_double,c_double,c_double,c_void_p]
    solve.restype = None

    def levels(previous,black,span,power):
        if previous.dtype not in (np.float32,np.float64) or previous.ndim!=1 or not previous.flags.aligned:
            return None
        if any(type(number) not in (int,float) for number in (black,span,power)):
            return None
        source = samples(previous.ctypes.data,previous.strides[0],0,previous.itemsize==8)
        result = np.empty_like(previous)
        solve(byref(source),len(previous),black,span,power,result.ctypes.data)
        return result

    return levels


@lru_cache(maxsize=1)
def material_mask_geometry_kernel():
    from ctypes import POINTER, byref, c_bool, c_float, c_size_t, c_uint8, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_material_mask_geometry_v1',None)
    if solve is None:
        return None
    samples = graph_samples_type()
    ids = np.ctypeslib.ndpointer(dtype=np.intp,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [POINTER(samples),c_size_t,c_void_p,c_bool,c_size_t,ids,c_size_t,
                      c_uint8,c_bool,c_float,c_float,c_float,c_float,output]
    solve.restype = c_bool

    def geometry(source,owners,indexes,axis,reverse,low,span,center,feather):
        if (source.shape[1:]!=(3,) or source.dtype!=np.float32 or not source.flags.aligned
                or indexes.ndim!=1 or indexes.dtype.kind!='i' or axis not in (0,1,2)):
            return None
        if owners is not None and (owners.ndim!=1 or owners.dtype not in (np.int32,np.int64) or not owners.flags.carray):
            return None
        if owners is None and any(type(number) not in (int,float,np.float32) for number in (low,span)):
            return None
        rows = np.require(indexes,np.intp,('C','A'))
        coords = samples(source.ctypes.data,*source.strides,0)
        result = np.empty(len(rows),np.float32)
        owner_pointer = None if owners is None else owners.ctypes.data
        owner_wide = owners is not None and owners.itemsize==8
        atlas_count = len(source) if owners is None else len(owners)
        if solve(byref(coords),len(source),owner_pointer,owner_wide,atlas_count,rows,len(rows),
                 axis,reverse,low,span,center,feather,result):
            return result

    return geometry


@lru_cache(maxsize=1)
def material_edge_wear_kernel():
    from ctypes import POINTER, byref, c_bool, c_float, c_size_t, c_uint8, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_material_edge_wear_v1',None)
    if solve is None:
        return None
    samples = graph_samples_type()
    ids = np.ctypeslib.ndpointer(dtype=np.intp,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    faces = np.ctypeslib.ndpointer(dtype=np.float32,ndim=3,flags=('C_CONTIGUOUS','ALIGNED'))
    angles = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [POINTER(samples),c_size_t,c_void_p,c_bool,faces,angles,c_size_t,ids,c_size_t,
                      c_uint8,c_float,c_float,c_float,c_bool,output]
    solve.restype = c_bool
    directions = {'convex':0,'concave':1,'both':2}

    def edge_wear(points,owners,triangles,creases,indexes,effect,width,weight_angle):
        if (points.shape[1:]!=(3,) or points.dtype!=np.float32 or not points.flags.aligned
                or owners.shape!=(len(points),) or owners.dtype not in (np.int32,np.int64) or not owners.flags.carray
                or triangles.shape[1:]!=(3,3) or triangles.dtype!=np.float32 or not triangles.flags.carray
                or creases.shape!=(len(triangles),3) or creases.dtype!=np.float32 or not creases.flags.carray
                or indexes.ndim!=1 or indexes.dtype.kind!='i'):
            return None
        rows = np.require(indexes,np.intp,('C','A'))
        result = np.empty(len(rows),np.float32)
        coords = samples(points.ctypes.data,*points.strides,0)
        if solve(byref(coords),len(points),owners.ctypes.data,owners.itemsize==8,triangles,creases,len(triangles),
                 rows,len(rows),directions[effect['edge']],effect['angle'],width,effect['softness'],weight_angle,result):
            return result

    return edge_wear
