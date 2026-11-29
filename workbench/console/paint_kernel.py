"""Load Arachne’s native drawing kernels and borrow NumPy buffers."""
import math
import os
import sys
from functools import lru_cache
from pathlib import Path

# Shared with the C ABI in native-paint/composite.rs.
BLEND_MODE_CODES = {name:index for index,name in enumerate((
    'normal','multiply','screen','overlay','hardLight','softLight','darken','lighten','colorDodge','colorBurn',
    'linearDodge','linearBurn','difference','exclusion','subtract','divide','color','luminosity','hue','saturation',
))}


@lru_cache(maxsize=1)
def native_paint_library():
    from ctypes import CDLL

    name = {'darwin':'libarachne_paint.dylib', 'win32':'arachne_paint.dll'}.get(sys.platform, 'libarachne_paint.so')
    configured = os.environ.get('ARACHNE_PAINT_KERNEL')
    file = Path(configured).resolve() if configured else Path(__file__).with_name(name)
    if not configured and not file.is_file():
        # A source checkout can run before the optional development build.
        return None

    return CDLL(str(file))


@lru_cache(maxsize=1)
def glb_binary_kernels():
    from ctypes import (POINTER, Structure, byref, c_bool, c_char_p,
                        c_size_t, c_uint8, c_uint32, c_void_p, create_string_buffer)
    from errno import EEXIST
    import numpy as np

    library = native_paint_library()
    ranges = getattr(library, 'arachne_glb_ranges_v1', None)
    write = getattr(library, 'arachne_write_glb_v1', None)
    read = getattr(library, 'arachne_glb_accessor_v1', None)
    if ranges is None or write is None or read is None:
        return None

    class Accessor(Structure):
        _fields_ = [(field,c_size_t) for field in ('view_start','view_size','offset','count','columns','stride')] + [
            ('component',c_uint32),('normalized',c_bool)]

    bounds = c_size_t*2
    ranges.argtypes, ranges.restype = [c_void_p,c_size_t,bounds], c_uint8
    write.argtypes = [c_char_p,c_void_p,c_size_t,c_void_p,c_size_t,c_void_p,c_size_t]
    write.restype = c_size_t
    read.argtypes = [c_void_p,c_size_t,POINTER(Accessor),c_void_p,c_size_t]
    read.restype = c_uint8
    exists = c_size_t(-1).value
    types = {5120:'i1',5121:'u1',5122:'<i2',5123:'<u2',5125:'<u4',5126:'<f4'}

    def buffer(data):
        return data if isinstance(data,bytes) else np.frombuffer(data,np.uint8).ctypes.data_as(c_void_p)

    def chunks(data):
        result = bounds()
        status = ranges(buffer(data),len(data),result)
        if status:
            raise ValueError((
                '登记模型不是有效的 GLB 2.0',
                'GLB 场景数据无效',
                '请使用不依赖外部文件的登记 GLB',
            )[status-1])
        return tuple(result)

    def save(path, json, binary):
        filename = os.fsdecode(path)
        if '\0' in filename:
            raise ValueError('GLB 文件路径包含空字符')
        error = create_string_buffer(512)
        count = write(filename.encode('utf-8'),json,len(json),buffer(binary),len(binary),error,len(error))
        if count == exists:
            raise FileExistsError(EEXIST,os.strerror(EEXIST),filename)
        if count:
            raise OSError('写入 GLB 失败：'+error.raw[:count].decode('utf-8','replace'))

    def accessor(binary, entry, view, columns):
        component = entry['componentType']
        if component not in types:
            raise ValueError('GLB 顶点数据的分量类型无效')
        dtype = np.dtype(types[component])
        count = entry['count']
        start, size, offset = view.get('byteOffset',0), view['byteLength'], entry.get('byteOffset',0)
        stride = view.get('byteStride',dtype.itemsize*columns)
        numeric = (start,size,offset,count,stride)
        if (any(type(value) is not int or not 0<=value<=sys.maxsize for value in numeric)
                or not 1<=count<=3_000_000):
            raise ValueError('GLB 顶点数据越界')
        normalized = bool(entry.get('normalized')) and dtype.kind in 'iu'
        values = np.empty((count,columns),np.float64 if normalized else dtype)
        spec = Accessor(start,size,offset,count,columns,stride,component,normalized)
        status = read(buffer(binary),len(binary),byref(spec),values.ctypes.data,values.nbytes)
        if status == 1:
            raise ValueError('GLB 顶点数据越界')
        if status == 2:
            raise ValueError('GLB 顶点数据包含无效数值')
        return values

    return chunks, save, accessor


@lru_cache(maxsize=1)
def glb_scene_kernel():
    from ctypes import (POINTER, Structure, byref, c_bool, c_char_p, c_double, c_size_t, c_ssize_t,
                        c_void_p, create_string_buffer)
    import numpy as np

    library = native_paint_library()
    parse = getattr(library,'arachne_plan_glb_scene_v1',None)
    release = getattr(library,'arachne_release_glb_scene_v1',None)
    if parse is None or release is None:
        return None

    class Node(Structure):
        _fields_ = [('id',c_size_t),('parent',c_ssize_t),('local',c_double*16)]

    class Primitive(Structure):
        _fields_ = [(name,c_size_t) for name in ('node','mesh','primitive','position')] + [
            (name,c_ssize_t) for name in ('indices','uv','normal','material')]

    class Bindings(Structure):
        _fields_ = [('roots',POINTER(c_size_t)),('root_count',c_size_t),
                    ('nodes',POINTER(Node)),('node_count',c_size_t),
                    ('primitives',POINTER(Primitive)),('primitive_count',c_size_t),
                    ('fallback',c_ssize_t),('triangle_count',c_size_t)]

    parse.argtypes = [c_char_p,c_size_t,c_bool,POINTER(Bindings),c_void_p,c_size_t]
    parse.restype = c_void_p
    release.argtypes, release.restype = [c_void_p], None

    def plan(metadata, registration):
        view = Bindings()
        error = create_string_buffer(512)
        handle = parse(metadata,len(metadata),registration,byref(view),error,len(error))
        if not handle:
            raise ValueError(error.value.decode('utf-8','replace'))
        try:
            roots = view.roots[:view.root_count]
            nodes = [(node.id,node.parent,np.array(node.local).reshape(4,4))
                     for node in view.nodes[:view.node_count]]
            fields = [key for key,_ in Primitive._fields_]
            primitives = [tuple(getattr(primitive,key) for key in fields)
                          for primitive in view.primitives[:view.primitive_count]]
            return nodes,primitives,roots,view.fallback,view.triangle_count
        finally:
            release(handle)

    return plan


@lru_cache(maxsize=1)
def glb_topology_kernel():
    from ctypes import POINTER, Structure, c_char_p, c_size_t, c_void_p, create_string_buffer
    import numpy as np

    write = getattr(native_paint_library(),'arachne_write_glb_topology_v1',None)
    if write is None:
        return None

    class Primitive(Structure):
        _fields_ = [('mesh',c_size_t),('part',c_size_t),('accessor',c_size_t),
                    ('positions',c_void_p),('vertices',c_size_t),('faces',c_size_t)]

    write.argtypes = [c_char_p,c_char_p,c_char_p,c_size_t,POINTER(Primitive),c_size_t,c_void_p,c_size_t]
    write.restype = c_size_t

    def save(path, digest, metadata, primitives):
        arrays = []
        entries = (Primitive*len(primitives))()
        for i, primitive in enumerate(primitives):
            mesh, part = map(int,primitive['key'].split(':'))
            points = np.require(primitive['positions'],np.float64,('C','A'))
            if points.shape != (len(points),3):
                raise ValueError('GLB 建模拓扑顶点缓冲区无效')
            entries[i] = Primitive(mesh,part,primitive['position_accessor'],points.ctypes.data,
                                   len(points),len(primitive['indices']))
            arrays.append(points)
        error = create_string_buffer(1024)
        size = write(str(path).encode(),digest.encode(),metadata,len(metadata),
                     entries,len(entries),error,len(error))
        if size:
            raise ValueError('写入 GLB 建模拓扑失败：'+error.raw[:size].decode(errors='replace'))

    return save


@lru_cache(maxsize=1)
def glb_mesh_export_kernel():
    from ctypes import POINTER, Structure, addressof, c_bool, c_char, c_char_p, c_float, c_size_t, c_uint8, c_void_p
    import numpy as np

    pack = getattr(native_paint_library(),'arachne_pack_glb_meshes_v1',None)
    if pack is None:
        return None
    vector = c_float*3

    class Mesh(Structure):
        _fields_ = [('positions',c_void_p),('vertices',c_size_t),('indices',c_void_p),('faces',c_size_t),
                    ('accessor',c_size_t),('bytes',c_void_p),('low',vector),('high',vector),('keep_groups',c_bool)]

    pack.argtypes = [c_char_p,c_size_t,POINTER(Mesh),c_size_t]
    pack.restype = c_uint8

    def append(metadata, primitives, binary):
        if not primitives:
            return []
        original = len(binary)
        end = original + (-original % 4)
        offsets, arrays = [], []
        meshes = (Mesh*len(primitives))()
        for index, part in enumerate(primitives):
            positions = np.require(part['positions'],np.float64,('C','A'))
            indices = np.require(part['indices'],np.uint32,('C','A'))
            if positions.shape!=(len(positions),3) or indices.shape!=(len(indices),3):
                raise ValueError('GLB 建模导出的顶点或三角索引缓冲区无效')
            meshes[index] = Mesh(positions.ctypes.data,len(positions),indices.ctypes.data,len(indices),
                                 part['position_accessor'])
            arrays.append((positions, indices))
            offsets.append(end)
            end += len(positions) * 24
        binary.extend(bytearray(end-original))
        target = (c_char*(end-original)).from_buffer(binary,original)
        address = addressof(target)
        for offset, mesh in zip(offsets,meshes):
            mesh.bytes = address + offset - original
        status = pack(metadata,len(metadata),meshes,len(meshes))
        del target
        if status:
            del binary[original:]
            message = 'GLB 建模拓扑标记无效' if status==2 else '建模结果包含无效顶点或法线'
            raise ValueError(message)
        return [(offset,mesh.vertices,list(mesh.low),list(mesh.high),mesh.keep_groups) for offset,mesh in zip(offsets,meshes)]

    return append


@lru_cache(maxsize=1)
def glb_transform_kernel():
    import json
    from ctypes import (POINTER, Structure, byref, c_bool, c_char_p,
                        c_size_t, c_uint8, c_void_p)
    import numpy as np

    library = native_paint_library()
    compose = getattr(library,'arachne_glb_compose_worlds_v1',None)
    replay = getattr(library,'arachne_glb_replay_edits_v1',None)
    if compose is None or replay is None:
        return None

    class Hierarchy(Structure):
        _fields_ = [('local',c_void_p),('parents',c_void_p),('keys',c_void_p),('count',c_size_t)]

    class Mesh(Structure):
        _fields_ = [('positions',c_void_p),('count',c_size_t),('node_row',c_size_t),('changed',c_bool)]

    compose.argtypes, compose.restype = [c_void_p,c_void_p,c_size_t,c_void_p], c_bool
    replay.argtypes = [c_char_p,c_size_t,POINTER(Hierarchy),POINTER(Mesh),c_size_t]
    replay.restype = c_uint8

    def worlds(local, parents):
        output = np.zeros_like(local)
        if not compose(local.ctypes.data,parents.ctypes.data,len(local),output.ctypes.data):
            raise ValueError('GLB 物体层级顺序无效')
        return output

    def edit(local, parents, keys, mesh_rows, primitives, steps):
        hierarchy = Hierarchy(local.ctypes.data,parents.ctypes.data,keys.ctypes.data,len(local))
        meshes = (Mesh*len(primitives))()
        for i, (row, part) in enumerate(zip(mesh_rows,primitives)):
            positions = part['positions']
            if (positions.shape!=(len(positions),3) or positions.dtype!=np.float64
                    or not positions.flags.carray):
                raise ValueError('GLB 建模顶点缓冲区无效')
            meshes[i] = Mesh(positions.ctypes.data,len(positions),row,False)
        history = json.dumps(steps,separators=(',',':')).encode()
        status = replay(history,len(history),byref(hierarchy),meshes,len(meshes))
        if status == 1:
            raise ValueError('GLB 建模命令或目标索引无效')
        if status == 2:
            raise ValueError('GLB 建模变换无法求解')
        for part, mesh in zip(primitives,meshes):
            if mesh.changed:
                part['normals'] = None

    return worlds, edit


@lru_cache(maxsize=1)
def inverse_grid_kernel():
    from ctypes import c_size_t
    import numpy as np

    library = native_paint_library()
    if library is None:
        return None
    solve = library.arachne_inverse_smooth_grid_v1
    vector = np.ctypeslib.ndpointer(dtype=np.float64, ndim=1, flags=('C_CONTIGUOUS','ALIGNED'))
    cells = np.ctypeslib.ndpointer(dtype=np.float64, ndim=5, flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float64, ndim=1, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    flags = np.ctypeslib.ndpointer(dtype=np.bool_, ndim=1, flags=('C_CONTIGUOUS','WRITEABLE'))
    solve.argtypes = [vector,c_size_t,vector,c_size_t,cells,vector,vector,c_size_t,output,output,flags]
    solve.restype = None

    def bind(u_knots,v_knots,coefficients):
        u_knots = np.require(u_knots,np.float64,('C','A'))
        v_knots = np.require(v_knots,np.float64,('C','A'))
        coefficients = np.require(coefficients,np.float64,('C','A'))
        if (u_knots.ndim!=1 or v_knots.ndim!=1 or min(len(u_knots),len(v_knots))<2 or
            coefficients.shape!=(len(v_knots)-1,len(u_knots)-1,4,4,2)):
            raise ValueError('平滑网格系数尺寸无效')

        def project(x,y):
            x = np.require(x,np.float64,('C','A'))
            y = np.require(y,np.float64,('C','A'))
            if x.ndim!=1 or x.shape!=y.shape:
                raise ValueError('变形采样坐标尺寸无效')
            u,v = np.empty_like(x),np.empty_like(y)
            valid = np.empty(x.shape,dtype=np.bool_)
            solve(u_knots,len(u_knots),v_knots,len(v_knots),coefficients,x,y,len(x),u,v,valid)
            return u,v,valid

        return project

    return bind


@lru_cache(maxsize=1)
def brush_coverage_kernel():
    from ctypes import POINTER, Structure, byref, c_double, c_size_t, c_ssize_t, c_uint32, c_uint8
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_rasterize_uv_brush_v1',None)
    if solve is None:
        return None

    class Brush(Structure):
        _fields_ = [(name,c_size_t) for name in ('width','height','raster','left','bottom')] + [
            (name,c_ssize_t) for name in ('clip_left','clip_bottom','clip_right','clip_top')] + [
            (name,c_double) for name in ('footprint','softness','gain','roundness','cos','sin','grain')]

    class Stroke(Structure):
        _fields_ = [('radius',c_double),('spacing',c_double),('scatter',c_double),('seed',c_uint32),
                    ('pressure_mode',c_uint8)]

    class ImageView(Structure):
        _fields_ = [(name,c_size_t) for name in ('width','height')]

    points_pointer = np.ctypeslib.ndpointer(dtype=np.float64,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    breaks_pointer = np.ctypeslib.ndpointer(dtype=np.uintp,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    image_pointer = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [POINTER(Brush),POINTER(Stroke),points_pointer,c_size_t,breaks_pointer,c_size_t,
                      POINTER(ImageView),image_pointer,POINTER(ImageView),image_pointer,output]
    solve.restype = None
    empty_image = np.empty((0,0),np.float32)

    def accumulate(weights,stamps,raster,left,bottom,clip,footprint,stroke,custom_tip,texture):
        points = np.asarray([(p[0],p[1],p[2] if len(p)==3 else 1.) for p in stamps],dtype=np.float64).reshape(-1,3)
        flow = stroke.get('flow')
        breaks = stroke.get('breaks',()) if flow is not None else ()
        if breaks and any(not a<b<len(points) for a,b in zip((0,*breaks),breaks)):
            raise ValueError('笔触断点无效')
        breaks = np.asarray(breaks,dtype=np.uintp)
        tip = stroke.get('tip') or {}
        radians = math.radians(tip.get('angle',0))
        height,width = weights.shape
        gain = stroke['opacity'] if flow is None else flow
        brush = Brush(width,height,raster,left,bottom,*clip,footprint,max(.001,1-stroke['hardness']),gain,
                      tip.get('roundness',1),math.cos(radians),math.sin(radians),tip.get('grain',0))
        path = Stroke(stroke['radius'],stroke['spacing'] if flow is not None else 0,tip.get('scatter',0),
                      tip.get('seed',0),{'size':1,'both':2}.get(stroke.get('pressureMode'),0))
        custom_tip = empty_image if custom_tip is None else np.require(custom_tip,np.float32,('C','A'))
        texture = empty_image if texture is None else np.require(texture,np.float32,('C','A'))
        solve(byref(brush),byref(path),points,len(points),breaks,len(breaks),byref(ImageView(*custom_tip.shape[::-1])),custom_tip,
              byref(ImageView(*texture.shape[::-1])),texture,weights)

    return accumulate


@lru_cache(maxsize=1)
def uv_brush_samples_kernel():
    from ctypes import POINTER, c_bool, c_float, c_size_t, c_void_p
    import numpy as np

    emit = getattr(native_paint_library(),'arachne_emit_uv_brush_v1',None)
    if emit is None:
        return None
    Frame, Window = c_size_t*6, c_size_t*4
    emit.argtypes = [POINTER(Frame),c_void_p,c_void_p,c_void_p,POINTER(Window),c_bool,c_float,
                     c_void_p,c_void_p,c_size_t]
    emit.restype = c_size_t
    no_window = Window(0,0,0,0)

    def samples(weights,atlas_shape,origin,allowed,selection,opacity):
        atlas_height,atlas_width = atlas_shape
        height,width = weights.shape
        left,bottom = origin
        area = atlas_height*atlas_width
        if (not width or not height or area>2147483647 or
                not (0<=left<=atlas_width-width and 0<=bottom<=atlas_height-height) or
                allowed.shape!=(area,) or allowed.dtype!=np.bool_ or
                weights.dtype!=np.float32 or not weights.flags.carray):
            return None
        allow_all = allowed.strides==(0,) and allowed[0]
        if not allow_all and not allowed.flags.c_contiguous:
            allowed = np.ascontiguousarray(allowed)
        mask,window,weighted = selection if selection is not None else (None,None,False)
        if mask is not None:
            data = _uv_selection_mask_array(mask,window,weighted)
            if data is None:
                return None
        else:
            data = None
        args = (Frame(atlas_width,atlas_height,left,bottom,width,height),weights.ctypes.data,
                None if allow_all else allowed.ctypes.data,data.ctypes.data if data is not None else None,
                Window(*window) if data is not None else no_window,weighted,opacity)
        count = emit(*args,None,None,0)
        ids = np.empty(count,dtype=np.int32)
        alphas = np.empty(count,dtype=np.float32)
        if count:
            emit(*args,ids.ctypes.data,alphas.ctypes.data,count)
        return ids,alphas

    return samples


@lru_cache(maxsize=1)
def connected_area_kernel():
    from ctypes import c_size_t
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_connected_area_v1', None)
    if solve is None:
        return None
    mask = np.ctypeslib.ndpointer(dtype=np.bool_, ndim=2, flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.bool_, ndim=2, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [mask,c_size_t,c_size_t,c_size_t,c_size_t,output]
    solve.restype = None

    def fill(matching, row, column):
        height, width = matching.shape
        if not (0 <= row < height and 0 <= column < width):
            raise IndexError('连续选区的起点超出图像')
        matching = np.ascontiguousarray(matching, dtype=np.bool_)
        reached = np.zeros((height,width),dtype=np.bool_)
        solve(matching,width,height,row,column,reached)
        return reached

    return fill


@lru_cache(maxsize=1)
def sparse_flood_kernel():
    from ctypes import POINTER, c_bool, c_float, c_int32, c_size_t, c_uint8, c_void_p
    import numpy as np
    from image_color_spaces import GRAY_SPACES, transfer_parameters

    solve = getattr(native_paint_library(),'arachne_sparse_flood_matches_v1',None)
    if solve is None:
        return None
    ids = np.ctypeslib.ndpointer(dtype=np.int32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    alpha = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    rgb = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    result = np.ctypeslib.ndpointer(dtype=np.bool_,ndim=2,flags=('C_CONTIGUOUS','WRITEABLE'))
    bounds_type,params_type = c_size_t*4,c_float*3
    solve.argtypes = [ids,alpha,rgb,c_size_t,c_size_t,POINTER(bounds_type),c_int32,c_uint8,
                      c_uint8,POINTER(params_type),c_bool,c_void_p,c_void_p,result]
    solve.restype = None

    def match(affected,alpha,premult,width,bounds,seed,tolerance,space):
        count = len(affected)
        if (affected.dtype!=np.int32 or alpha.dtype!=np.float32 or premult.dtype!=np.float32 or
                alpha.shape!=(count,) or premult.shape!=(count,3) or
                not all(item.flags.carray for item in (affected,alpha,premult))):
            return None
        top,bottom,left,right = bounds
        if not (0<=top<bottom and 0<=left<right<=width and 0<=tolerance<=255):
            raise ValueError('油漆桶填充范围或容差无效')
        kind,*params = transfer_parameters(space,True)
        gray = space in GRAY_SPACES
        codes,boundaries = srgb_quantization() if kind==1 else (None,None)
        output = np.empty((bottom-top,right-left),dtype=np.bool_)
        solve(affected,alpha,premult,count,width,bounds_type(*bounds),seed,tolerance,
              kind,params_type(*params),gray,None if codes is None else codes.ctypes.data,
              None if boundaries is None else boundaries.ctypes.data,output)
        return output

    return match


@lru_cache(maxsize=1)
def bucket_coverage_kernel():
    from ctypes import POINTER, c_bool, c_float, c_size_t, c_void_p
    import numpy as np

    library = native_paint_library()
    resolve = getattr(library,'arachne_bucket_region_v1',None)
    write = getattr(library,'arachne_write_bucket_region_v1',None)
    if resolve is None or write is None:
        return None
    tile_type = c_size_t*5
    resolve.argtypes = [c_void_p,c_void_p,c_size_t,c_size_t,c_size_t,c_size_t,c_void_p]
    resolve.restype = c_size_t
    write.argtypes = [c_void_p,c_void_p,POINTER(tile_type),c_float,c_bool,c_void_p,c_void_p,c_size_t]
    write.restype = None

    def fill(matching,selection,weighted,width,top,left,row,column,opacity,contiguous):
        height,tile_width = matching.shape
        if matching.dtype!=np.bool_ or not matching.flags.carray:
            return None
        if selection is not None:
            if selection.shape!=matching.shape or selection.dtype!=(np.uint8 if weighted else np.bool_):
                return None
            selection = np.require(selection,requirements=('C','A'))
        if not (0<=row<height and 0<=column<tile_width and 0<=left<=width-tile_width and
                top>=0 and (top+height)*width<=np.iinfo(np.int32).max):
            raise ValueError('油漆桶选区或起点超出像素层')
        mask = selection.ctypes.data if selection is not None else None
        reached = np.zeros_like(matching) if contiguous else None
        count = resolve(matching.ctypes.data,mask,tile_width,height,row,column,
                        reached.ctypes.data if reached is not None else None)
        ids = np.empty(count,dtype=np.int32)
        weights = np.empty(count,dtype=np.float32)
        if count:
            region = reached if reached is not None else matching
            write(region.ctypes.data,mask,tile_type(tile_width,height,width,top,left),opacity,weighted,
                  ids.ctypes.data,weights.ctypes.data,count)
        return ids,weights

    return fill


@lru_cache(maxsize=1)
def color_selection_kernel():
    from ctypes import POINTER, c_size_t, c_ssize_t, c_uint8
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_color_selection_v1', None)
    if solve is None:
        return None
    rgba = np.ctypeslib.ndpointer(dtype=np.uint8, ndim=3, flags=('ALIGNED',))
    output = np.ctypeslib.ndpointer(dtype=np.uint8, ndim=2, flags=('C_CONTIGUOUS','WRITEABLE'))
    solve.argtypes = [rgba,c_size_t,c_size_t,c_ssize_t,c_size_t,c_size_t,POINTER(c_size_t),c_uint8,c_uint8,output]
    solve.restype = None

    def select(pixels,x,y,frame,tolerance,soft,contiguous):
        height,width,channels = pixels.shape
        left,top,right,bottom = frame
        if (channels!=4 or not (0<=x<width and 0<=y<height) or
            not (0<=left<=right<=width and 0<=top<=bottom<=height) or not 0<=tolerance<=255):
            raise ValueError('颜色选区取样坐标或容差无效')
        coverage = np.zeros((height,width),dtype=np.uint8)
        mode = 2 if soft else int(contiguous)
        if pixels.strides[1:]!=(4,1) or pixels.strides[0]%4:
            pixels = np.ascontiguousarray(pixels)
        solve(pixels,width,height,pixels.strides[0]//4,x,y,(c_size_t*4)(*frame),tolerance,mode,coverage)
        return coverage

    return select


@lru_cache(maxsize=1)
def selection_morphology_kernel():
    from ctypes import c_bool, c_size_t, c_ssize_t
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_selection_morphology_v1', None)
    if solve is None:
        return None
    source = np.ctypeslib.ndpointer(dtype=np.uint8, ndim=2, flags=('ALIGNED',))
    output = np.ctypeslib.ndpointer(dtype=np.uint8, ndim=2, flags=('C_CONTIGUOUS','WRITEABLE'))
    solve.argtypes = [source,c_size_t,c_size_t,c_ssize_t,c_size_t,c_bool,output]
    solve.restype = None

    def morph(pixels,radius,expand):
        height,width = pixels.shape
        if not (height and width and radius >= 0):
            raise ValueError('选区尺寸或修改半径无效')
        if pixels.strides[1]!=1:
            pixels = np.ascontiguousarray(pixels)
        result = np.zeros((height,width),dtype=np.uint8)
        solve(pixels,width,height,pixels.strides[0],radius,expand,result)
        return result

    return morph


@lru_cache(maxsize=1)
def guided_edge_kernel():
    from ctypes import POINTER, c_bool, c_double, c_size_t, c_ssize_t, c_uint8, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_guided_edge_v1', None)
    if solve is None:
        return None
    rgba = np.ctypeslib.ndpointer(dtype=np.uint8,ndim=3)
    coverage = np.ctypeslib.ndpointer(dtype=np.uint8,ndim=2,flags=('WRITEABLE',))
    solve.argtypes = [rgba,c_ssize_t,coverage,c_ssize_t,c_size_t,c_size_t,POINTER(c_void_p),
                      POINTER(c_uint8),c_uint8,c_size_t,c_double]
    solve.restype = c_bool

    def refine(tile,crop,masks,anchors,anchored,blur):
        height,width = crop.shape
        if not (height and width and crop.strides[1]==1 and abs(crop.strides[0])>=width
                and tile.shape==(height,width,4) and all(mask.shape==crop.shape for mask in masks)):
            raise ValueError('修边图像和选区尺寸不一致')
        if tile.strides[1:]!=(4,1) or tile.strides[0]%4:
            tile = np.ascontiguousarray(tile)
        masks = [np.ascontiguousarray(mask,dtype=np.uint8) for mask in masks]
        planes = (c_void_p*5)(*(mask.ctypes.data for mask in masks))
        swatches = (c_uint8*8)(*(value for anchor in anchors for value in anchor))
        return solve(tile,tile.strides[0]//4,crop,crop.strides[0],width,height,
                     planes,swatches,anchored,*blur)

    return refine


@lru_cache(maxsize=1)
def edge_inspection_kernel():
    from ctypes import c_size_t, c_ssize_t, c_uint8, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_inspect_edge_v1',None)
    if solve is None:
        return None
    output = np.ctypeslib.ndpointer(dtype=np.uint8,ndim=3,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [c_void_p,c_ssize_t,c_void_p,c_ssize_t,c_size_t,c_size_t,c_uint8,output]
    solve.restype = None
    modes = {'black':0,'white':1,'overlay':2,'coverage':3}

    def inspect(pixels,mask,view):
        mask = np.asarray(mask,dtype=np.uint8)
        if mask.strides[1]!=1:
            mask = np.ascontiguousarray(mask)
        height,width = mask.shape
        if not width or not height:
            raise ValueError('边缘检查图像为空')
        if view=='coverage':
            source,stride = None,0
        else:
            pixels = np.asarray(pixels,dtype=np.uint8)
            if pixels.shape!=(height,width,4):
                raise ValueError('边缘检查图像与选区尺寸不一致')
            if pixels.strides[1:]!=(4,1) or pixels.strides[0]%4!=0:
                pixels = np.ascontiguousarray(pixels)
            source,stride = pixels.ctypes.data,pixels.strides[0]//4
        result = np.empty((height,width,4),dtype=np.uint8)
        solve(mask.ctypes.data,mask.strides[0],source,stride,width,height,modes[view],result)
        return result

    return inspect


@lru_cache(maxsize=1)
def edge_color_kernel():
    from ctypes import c_float, c_size_t
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_clean_edge_colors_v1', None)
    if solve is None:
        return None
    rgba = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    vector = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    solve.argtypes = [rgba,vector,c_size_t,vector,c_float]
    solve.restype = None

    def clean(pixels,coverage,background,amount):
        if (pixels.dtype!=np.float32 or not pixels.flags.carray or pixels.shape!=(len(coverage),4)
                or coverage.dtype!=np.float32 or background.dtype!=np.float32 or background.shape!=(3,)):
            return False
        solve(pixels,np.require(coverage,requirements=('C','A')),len(pixels),
              np.require(background,requirements=('C','A')),amount)
        return True

    return clean


@lru_cache(maxsize=1)
def gaussian_blur_kernel():
    from ctypes import c_double, c_size_t
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_gaussian_blur_v1', None)
    if solve is None:
        return None
    pixels = np.ctypeslib.ndpointer(dtype=np.float32, ndim=3, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [pixels,c_size_t,c_size_t,c_size_t,c_size_t,c_double]
    solve.restype = None

    def blur(image, half, edge):
        solve(image,*image.shape,half,edge)

    return blur


@lru_cache(maxsize=1)
def spatial_composite_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_float, c_size_t, c_ssize_t, c_uint8
    import numpy as np
    from image_color_spaces import GRAY_SPACES, transfer_parameters

    solve = getattr(native_paint_library(), 'arachne_spatial_composite_v1', None)
    if solve is None:
        return None
    class Options(Structure):
        _fields_ = [('encode',c_float*3),('decode',c_float*3),('opacity',c_float),('amount',c_float),
                    ('threshold',c_float),('kind',c_uint8),('gray',c_bool),('mode',c_uint8),
                    ('clipped',c_bool),('sharpen',c_bool)]

    target = np.ctypeslib.ndpointer(dtype=np.float32,ndim=3,flags=('ALIGNED','WRITEABLE'))
    source = np.ctypeslib.ndpointer(dtype=np.float32,ndim=3,flags=('ALIGNED',))
    weights = POINTER(c_float)
    solve.argtypes = [target,c_ssize_t,source,c_ssize_t,c_size_t,c_size_t,weights,POINTER(Options)]
    solve.restype = None

    def prepare(params,mode,space,clipped,opacity):
        kind,*encode = transfer_parameters(space,True)
        _,*decode = transfer_parameters(space,False)
        sharpen = params['type']=='unsharpMask'
        options = Options((c_float*3)(*encode),(c_float*3)(*decode),opacity,
                          params.get('amount',0)/100,params.get('threshold',0)/255,
                          kind,space in GRAY_SPACES,BLEND_MODE_CODES[mode],clipped,sharpen)

        def composite(back,blurred,coverage):
            if (back.dtype!=np.float32 or blurred.dtype!=np.float32 or
                    back.shape!=blurred.shape or back.shape[-1:]!=(4,) or
                    back.strides[1:]!=(16,4) or blurred.strides[1:]!=(16,4) or
                    back.strides[0]%16 or blurred.strides[0]%16):
                return False
            height,width = back.shape[:2]
            if coverage is not None:
                if coverage.dtype!=np.float32 or coverage.size!=width*height:
                    return False
                coverage = np.require(coverage,requirements=('C','A'))
            solve(back,back.strides[0]//16,blurred,blurred.strides[0]//16,width,height,
                  None if coverage is None else coverage.ctypes.data_as(weights),byref(options))
            return True

        return composite

    return prepare


@lru_cache(maxsize=1)
def composite_tile_kernel():
    from ctypes import POINTER, c_bool, c_float, c_size_t, c_uint8
    import numpy as np

    library = native_paint_library()
    solve = getattr(library, 'arachne_composite_tile_v2', None)
    count_modes = len(BLEND_MODE_CODES) if solve is not None else 4
    if solve is None:
        solve = getattr(library, 'arachne_composite_tile_v1', None)
    if solve is None:
        return None
    target = np.ctypeslib.ndpointer(dtype=np.float32, ndim=2, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    source = np.ctypeslib.ndpointer(dtype=np.float32, ndim=2, flags=('C_CONTIGUOUS','ALIGNED'))
    indices = np.ctypeslib.ndpointer(dtype=np.intp, ndim=1, flags=('C_CONTIGUOUS','ALIGNED'))
    weights = POINTER(c_float)
    solve.argtypes = [target,c_size_t,indices,source,c_size_t,c_float,weights,c_uint8,c_bool]
    solve.restype = None

    def composite(result, ids, pixels, opacity, mode, clipped):
        operation = BLEND_MODE_CODES.get(mode, count_modes)
        if operation >= count_modes:
            return False
        args = _composite_buffers(result,ids,pixels,opacity)
        if args is None:
            return False
        ids,pixels,scalar,mask = args
        pointer = None if mask is None else mask.ctypes.data_as(weights)
        solve(result,len(result),ids,pixels,len(ids),scalar,pointer,operation,clipped)
        return True

    return composite


def _composite_buffers(result,ids,pixels,opacity):
    import numpy as np

    if not (result.dtype==pixels.dtype==np.float32 and result.flags.carray and
            result.shape[1:]==(4,) and pixels.shape==(len(ids),4)):
        return None
    if isinstance(opacity,np.ndarray):
        if opacity.shape!=(len(ids),1) or opacity.dtype!=np.float32:
            return None
        mask,scalar = np.require(opacity,requirements=('C','A')),0.
    elif type(opacity) in (int,float,np.float32):
        mask,scalar = None,opacity
    else:
        return None
    return np.require(ids,np.intp,('C','A')),np.require(pixels,requirements=('C','A')),scalar,mask


@lru_cache(maxsize=1)
def composite_tone_tile_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_float, c_size_t, c_ssize_t, c_uint8
    import numpy as np
    from image_color_spaces import GRAY_SPACES, transfer_parameters

    solve = getattr(native_paint_library(), 'arachne_composite_tone_tile_v1', None)
    if solve is None:
        return None
    class Options(Structure):
        _fields_ = [('transfer',c_float*3),('source',c_uint8*4),('backdrop',c_uint8*4),
                    ('kind',c_uint8),('gray',c_bool)]

    target = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    source = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    indices = np.ctypeslib.ndpointer(dtype=np.intp,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    weights = POINTER(c_float)
    solve.argtypes = [target,c_size_t,indices,source,c_size_t,c_float,weights,c_uint8,
                      c_bool,POINTER(Options),c_ssize_t]
    solve.restype = c_float

    def composite(result,ids,pixels,opacity,mode,clipped,tone,space,sample):
        operation = BLEND_MODE_CODES.get(mode)
        args = _composite_buffers(result,ids,pixels,opacity)
        if operation is None or args is None:
            return None
        ids,pixels,scalar,mask = args
        kind,*transfer = transfer_parameters(space,True)
        options = Options((c_float*3)(*transfer),(c_uint8*4)(*tone['source']),
                          (c_uint8*4)(*tone['backdrop']),kind,space in GRAY_SPACES)
        pointer = None if mask is None else mask.ctypes.data_as(weights)
        return solve(result,len(result),ids,pixels,len(ids),scalar,pointer,operation,
                     clipped,byref(options),-1 if sample is None else sample)

    return composite


@lru_cache(maxsize=1)
def blend_rgb_kernel():
    from ctypes import c_size_t, c_uint8
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_blend_rgb_v1', None)
    if solve is None:
        return None
    rgb = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [rgb,rgb,c_size_t,c_uint8,output]
    solve.restype = None

    def blend(base,source,mode):
        code = BLEND_MODE_CODES.get(mode)
        if (code is None or base.dtype!=source.dtype or base.dtype!=np.float32 or
                base.shape!=source.shape or base.shape[-1:]!=(3,)):
            return None
        out = np.zeros((base.size//3,3),dtype=np.float32)
        a,b = (np.require(array,requirements=('C','A')).reshape(-1,3) for array in (base,source))
        solve(a,b,len(out),code,out)
        return out.reshape(base.shape)

    return blend


@lru_cache(maxsize=1)
def material_mix_kernel():
    from ctypes import POINTER, byref, c_bool, c_float, c_size_t, c_uint8, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_material_mix_v1', None)
    if solve is None:
        return None
    target = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    indices = np.ctypeslib.ndpointer(dtype=np.intp,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    weights = np.ctypeslib.ndpointer(dtype=np.float64,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    solve.argtypes = [target,c_size_t,indices,weights,c_size_t,c_size_t,c_size_t,
                      c_void_p,c_bool,c_bool,c_uint8,POINTER(c_float)]
    solve.restype = None
    modes = {name:BLEND_MODE_CODES[name] for name in
             ('normal','multiply','screen','overlay','subtract','darken','lighten','difference')}
    modes.update(add=BLEND_MODE_CODES['linearDodge'],normalCombine=20)

    def mix(result,ids,weight,column,value,mode):
        operation = modes.get(mode)
        if (operation is None or result.dtype!=np.float32 or result.shape[1:]!=(14,) or
                not result.flags.carray or weight.dtype!=np.float64 or weight.shape!=(len(ids),)):
            return False
        first,components = (column.start,column.stop-column.start) if isinstance(column,slice) else (column,1)
        if not (0<=first<=14-components and components in (1,3)) or operation==20 and components!=3:
            return False
        # A material slider is a Python scalar. Against a f32 layer NumPy
        # uses f32 for the blend, but the final double-weighted mix is f64.
        weak = type(value) in (float,int)
        dtype = (np.float32 if operation!=0 else np.float64) if weak else None
        complement = c_float(1-value) if weak and components==1 and mode=='overlay' else None
        value = np.asarray(value,dtype=dtype)
        constant = value.shape==(() if components==1 else (3,))
        if ((not constant and value.shape!=((len(ids),) if components==1 else (len(ids),3)))
                or value.dtype not in (np.float32,np.float64)):
            return False
        value = np.require(value,requirements=('C','A'))
        ids = np.require(ids,np.intp,('C','A'))
        weight = np.require(weight,requirements=('C','A'))
        solve(result,len(result),ids,weight,len(ids),first,components,value.ctypes.data,
              value.dtype==np.float64,constant,operation,None if complement is None else byref(complement))
        return True

    return mix


@lru_cache(maxsize=1)
def material_finish_group_kernel():
    from ctypes import c_bool, c_double, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_material_finish_group_v1',None)
    if solve is None:
        return None
    solve.argtypes = [c_void_p,c_void_p,c_void_p,c_void_p,c_void_p,c_size_t,c_double,c_bool,c_bool]
    solve.restype = None

    def finish(result,backdrop,coverage,child,parent,opacity,generated):
        count = len(result)
        if (any(tile.shape!=(count,14) or tile.dtype!=np.float32 or not tile.flags.carray for tile in (result,backdrop))
                or any(flags.shape!=(count,) or flags.dtype!=np.bool_ or not flags.flags.carray for flags in (child,parent))
                or coverage.shape!=(count,) or coverage.dtype not in (np.float32,np.float64) or not coverage.flags.carray
                or type(opacity) not in (int,float)):
            return False
        solve(result.ctypes.data,backdrop.ctypes.data,coverage.ctypes.data,child.ctypes.data,parent.ctypes.data,
              count,opacity,coverage.itemsize==8,generated)
        return True

    return finish


@lru_cache(maxsize=1)
def material_stroke_samples_kernel():
    from ctypes import c_bool, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_prepare_material_strokes_v1',None)
    if solve is None:
        return None
    solve.argtypes = [c_void_p,c_void_p,c_void_p,c_size_t,c_size_t,c_void_p,c_void_p,c_size_t,c_void_p,c_void_p]
    solve.restype = c_bool

    def prepare(alpha,premult,weight,selection,tile_size,channels):
        count = len(alpha)
        if (alpha.dtype!=np.float32 or alpha.shape!=(count,) or not alpha.flags.carray
                or premult.dtype!=np.float32 or premult.shape not in ((count,1),(count,3)) or not premult.flags.carray
                or weight.dtype!=np.float64 or weight.shape!=(count,) or not weight.flags.carray):
            return None
        if channels and (premult.shape[1]!=3 or selection.shape!=(count,) or selection.dtype not in (np.int32,np.int64)):
            return None
        samples = np.empty_like(premult)
        tiles = {name:np.zeros(tile_size,np.float32) for name in channels}
        selection = np.require(selection,np.intp,('C','A')) if tiles else None
        def pointer(name):
            return tiles[name].ctypes.data if name in tiles else None
        if solve(alpha.ctypes.data,premult.ctypes.data,weight.ctypes.data,count,premult.shape[1],samples.ctypes.data,
                 None if selection is None else selection.ctypes.data,tile_size,pointer('coverage'),pointer('luminance')):
            return samples,tiles

    return prepare


@lru_cache(maxsize=1)
def material_pixels_kernel():
    from ctypes import c_bool, c_size_t
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_pack_material_v2', None)
    if solve is None:
        return None
    pixels = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.uint8,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    table = np.ctypeslib.ndpointer(dtype=np.uint8,shape=(4097,),flags=('C_CONTIGUOUS','ALIGNED'))
    edges = np.ctypeslib.ndpointer(dtype=np.float32,shape=(256,),flags=('C_CONTIGUOUS','ALIGNED'))
    solve.argtypes = [pixels,output,c_size_t,c_size_t,table,edges,c_bool]
    solve.restype = None
    codes,boundaries = srgb_quantization()

    def pack(source,destination,normalize_normals):
        if (source.dtype!=np.float32 or source.shape[1:]!=(14,) or not source.flags.c_contiguous
                or len(destination)!=len(source) or destination.shape[1:] not in ((6,),(14,),(15,))):
            return False
        solve(source,destination,len(source),destination.shape[1],codes,boundaries,normalize_normals)
        return True

    return pack


@lru_cache(maxsize=1)
def material_preview_kernel():
    from ctypes import c_size_t, c_void_p
    import numpy as np

    finish = getattr(native_paint_library(), 'arachne_finish_material_preview_v1', None)
    if finish is None:
        return None
    data = np.ctypeslib.ndpointer(dtype=np.uint8,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    mask = np.ctypeslib.ndpointer(dtype=np.bool_,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    finish.argtypes = [data,c_size_t,c_size_t,c_size_t,mask,mask,mask,c_void_p]
    finish.restype = None

    def preview(pixels,shape,protected,conflict,written,eligible):
        height,width = shape
        count,stride = pixels.shape
        masks = (protected,conflict,written) if eligible is None else (protected,conflict,written,eligible)
        if stride not in (6,15) or width<1 or height<1 or count!=width*height or any(m.shape!=(count,) for m in masks):
            raise ValueError('材质预览缓冲区尺寸不匹配')
        guide = None if eligible is None else np.require(eligible,np.bool_,('C','A'))
        finish(pixels,width,height,stride,protected,conflict,written,None if guide is None else guide.ctypes.data)
        return memoryview(pixels).cast('B')

    return preview


@lru_cache(maxsize=1)
def point_adjustment_kernel():
    from ctypes import POINTER, c_double, c_float, c_size_t, c_uint8
    import numpy as np

    library = native_paint_library()
    solve = getattr(library, 'arachne_adjust_rgb_v2', None)
    extended = solve is not None
    if solve is None:
        solve = getattr(library, 'arachne_adjust_rgb_v1', None)
    if solve is None:
        return None
    rgb = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    floats = POINTER(c_float)
    solve.argtypes = [rgb,output,c_size_t,c_uint8,POINTER(c_double),POINTER(floats)]
    solve.restype = None

    def prepare(operation,values=(),curves=None):
        if operation>6 and not extended:
            return None
        parameters = (c_double*len(values))(*values)

        def run(pixels):
            if pixels.dtype!=np.float32 or pixels.ndim!=2 or pixels.shape[1]!=3:
                return None
            luts = None if curves is None else (floats*4)(
                *(table.ctypes.data_as(floats) if table is not None else None for table in curves))
            result = np.zeros(pixels.shape,dtype=np.float32)
            solve(np.require(pixels,requirements=('C','A')),result,len(pixels),operation,parameters,luts)
            return result

        return run

    return prepare


@lru_cache(maxsize=1)
def adjustment_layer_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_double, c_float, c_size_t, c_ssize_t, c_uint8
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_adjust_layer_v1', None)
    if solve is None:
        return None

    class Options(Structure):
        _fields_ = [('encode',c_float*3),('decode',c_float*3),('opacity',c_float),('kind',c_uint8),
                    ('gray',c_bool),('blend',c_uint8)]

    target = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    floats,indices = POINTER(c_float),POINTER(c_ssize_t)
    solve.argtypes = [target,c_size_t,indices,floats,c_size_t,POINTER(Options),c_uint8,
                      POINTER(c_double),POINTER(floats)]
    solve.restype = None

    def prepare(operation,values,curves,kind,encode,decode,gray,blend,opacity):
        parameters = (c_double*len(values))(*values)
        options = Options((c_float*3)(*encode),(c_float*3)(*decode),opacity,kind,gray,BLEND_MODE_CODES[blend])

        def apply(result,ids=None,weights=None):
            if result.dtype!=np.float32 or not result.flags.carray or result.shape[1:]!=(4,):
                return False
            if ids is not None:
                if weights.dtype!=np.float32:
                    return False
                weights = np.require(weights,requirements=('C','A'))
                ids = np.require(ids,np.intp,('C','A'))
            luts = None if curves is None else (floats*4)(
                *(table.ctypes.data_as(floats) if table is not None else None for table in curves))
            solve(result,len(result),ids.ctypes.data_as(indices) if ids is not None else None,
                  weights.ctypes.data_as(floats) if weights is not None else None,0 if ids is None else len(ids),
                  byref(options),operation,parameters,luts)
            return True

        return apply

    return prepare


@lru_cache(maxsize=1)
def curve_lut_kernel():
    from ctypes import c_size_t
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_curve_lut_v1', None)
    if solve is None:
        return None
    points = np.ctypeslib.ndpointer(dtype=np.float64,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [points,c_size_t,output]
    solve.restype = None

    def generate(knots):
        knots = np.asarray(knots,dtype=np.float64,order='C')
        if (knots.ndim!=2 or knots.shape[1]!=2 or len(knots)<2 or knots[0,0]!=0 or knots[-1,0]!=255
                or not np.all(knots[1:,0]>knots[:-1,0])):
            raise ValueError('曲线横轴需从 0 到 255 递增')
        lut = np.zeros(4096,dtype=np.float32)
        solve(knots,len(knots),lut)
        return lut

    return generate


@lru_cache(maxsize=1)
def transfer_rgb_kernel():
    from ctypes import c_bool, c_float, c_size_t, c_uint8
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_color_transfer_v1', None)
    if solve is None:
        return None
    vector = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [vector,output,c_size_t,c_uint8,c_bool,c_bool,c_float,c_float,c_float]
    solve.restype = None

    def transfer(pixels,kind,encoding,gray,a,b,exponent):
        source = np.require(pixels,requirements=('C','A')).reshape(-1)
        result = np.empty_like(source)
        solve(source,result,source.size,kind,encoding,gray,a,b,exponent)
        return result.reshape(pixels.shape)

    return transfer


@lru_cache(maxsize=1)
def pixel_lower_bounds_kernel():
    from ctypes import c_size_t
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_pixel_lower_bounds_v1', None)
    if solve is None:
        return None
    ids = np.ctypeslib.ndpointer(dtype=np.int32, ndim=1, flags=('C_CONTIGUOUS','ALIGNED'))
    slots = np.ctypeslib.ndpointer(dtype=np.intp, ndim=1, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [ids,c_size_t,ids,c_size_t,slots]
    solve.restype = None

    def lookup(table, queries):
        indices = np.empty(len(queries),dtype=np.intp)
        solve(table,len(table),queries,len(queries),indices)
        return indices

    return lookup


@lru_cache(maxsize=1)
def pixel_union_kernel():
    from ctypes import POINTER, Structure, c_int32, c_size_t
    import numpy as np

    library = native_paint_library()
    mark = getattr(library, 'arachne_mark_pixel_union_v1', None)
    if mark is None:
        return None
    collect = library.arachne_read_pixel_union_v1
    ids = POINTER(c_int32)

    class PixelBatch(Structure):
        _fields_ = [('ids', ids), ('length', c_size_t)]

    bitmap_pointer = np.ctypeslib.ndpointer(dtype=np.uint64, ndim=1, flags=('C_CONTIGUOUS','ALIGNED'))
    output_pointer = np.ctypeslib.ndpointer(dtype=np.int32, ndim=1, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    mark.argtypes = [POINTER(PixelBatch),c_size_t,bitmap_pointer,c_size_t]
    mark.restype = c_size_t
    collect.argtypes = [bitmap_pointer,c_size_t,output_pointer,c_size_t]
    collect.restype = None

    def union(parts, pixels):
        bitmap = np.zeros((pixels+63)//64,dtype=np.uint64)
        batches = (PixelBatch*len(parts))(*(PixelBatch(part.ctypes.data_as(ids),len(part)) for part in parts))
        count = mark(batches,len(batches),bitmap,len(bitmap))
        output = np.empty(count,dtype=np.int32)
        collect(bitmap,len(bitmap),output,count)
        return output

    return union


@lru_cache(maxsize=1)
def srgb_quantization():
    import numpy as np
    from image_color_spaces import encode

    def quantize(linear):
        return np.rint(np.clip(encode(linear,'srgb'),0,1)*255).astype(np.uint8)

    # Search the actual float32 conversion boundaries. A discretized gamma
    # curve alone would round colors differently at bin edges.
    codes = quantize(np.arange(4097,dtype=np.float32)/4096)
    low = np.zeros(255,dtype=np.uint32)
    high = np.full_like(low,np.float32(1).view(np.uint32))
    desired = np.arange(1,256,dtype=np.uint8)
    while np.any(low<high):
        mid = (low+high)//2
        below = quantize(mid.view(np.float32))<desired
        low = np.where(below,mid+1,low)
        high = np.where(below,high,mid)
    boundaries = np.concatenate((low.view(np.float32),np.array([np.inf],dtype=np.float32)))
    return codes,boundaries

@lru_cache(maxsize=1)
def srgb_encoding_kernel():
    from ctypes import c_size_t
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_encode_srgb_v1', None)
    if solve is None:
        return None
    codes,boundaries = srgb_quantization()
    pixels = np.ctypeslib.ndpointer(dtype=np.float32, ndim=2, flags=('C_CONTIGUOUS','ALIGNED'))
    table = np.ctypeslib.ndpointer(dtype=np.uint8, shape=(4097,), flags=('C_CONTIGUOUS','ALIGNED'))
    edges = np.ctypeslib.ndpointer(dtype=np.float32, shape=(256,), flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.uint8, ndim=2, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [pixels,c_size_t,table,edges,output]
    solve.restype = None

    def pack(source):
        packed = np.empty(source.shape,dtype=np.uint8)
        solve(source,len(source),codes,boundaries,packed)
        return packed

    return pack


@lru_cache(maxsize=1)
def document_encoding_kernel():
    from ctypes import POINTER, c_bool, c_float, c_size_t, c_uint8
    import numpy as np
    from image_color_spaces import GRAY_SPACES, transfer_parameters

    solve = getattr(native_paint_library(),'arachne_encode_working_rgba_v1',None)
    if solve is None:
        return None
    srgb = srgb_encoding_kernel()
    params_type = c_float*3
    rgba = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.uint8,ndim=2,flags=('C_CONTIGUOUS','WRITEABLE'))
    solve.argtypes = [rgba,c_size_t,c_uint8,POINTER(params_type),c_bool,output]
    solve.restype = None

    def pack(pixels,space):
        kind,*params = transfer_parameters(space,True)
        if kind==1 and srgb is not None:
            return srgb(pixels)
        result = np.empty(pixels.shape,dtype=np.uint8)
        solve(pixels,len(pixels),kind,params_type(*params),space in GRAY_SPACES,result)
        return result

    return pack


@lru_cache
def _rgba_decode_tables(space):
    import numpy as np
    from image_color_spaces import GRAY_SPACES, decode
    alpha = np.arange(256,dtype=np.float32)/255
    return np.ascontiguousarray(decode(alpha,space),dtype=np.float32),alpha,space in GRAY_SPACES


@lru_cache(maxsize=1)
def rgba_decoding_kernel():
    from ctypes import c_bool, c_size_t, c_ssize_t, c_void_p
    import numpy as np
    solve = getattr(native_paint_library(), 'arachne_decode_rgba_v2', None)
    if solve is None:
        return None

    table = np.ctypeslib.ndpointer(dtype=np.float32, shape=(256,), flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32, ndim=3, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [c_void_p,c_ssize_t,c_size_t,c_size_t,c_size_t,c_size_t,table,table,c_bool,c_bool,output]
    solve.restype = None
    def unpack(pixels,space,size=None):
        if pixels.shape[2:]!=(4,) or not pixels.size or pixels.dtype!=np.uint8:
            return None
        source_h,source_w = pixels.shape[:2]
        width,height = source_w,source_h
        step = 1
        if size is not None:
            step = source_h//size
            if step<2 or (size-1)*step+step//2>=min(source_w,source_h):
                return None
            width=height=size
        if pixels.strides[1:]!=(4,1):
            pixels = np.ascontiguousarray(pixels)
        result = np.empty((height,width,4),dtype=np.float32)
        color,alpha,gray = _rgba_decode_tables(space)
        solve(pixels.ctypes.data,pixels.strides[0],source_w,width,height,step,
              color,alpha,gray,size is not None,result)
        return result

    return unpack


@lru_cache(maxsize=1)
def document_exr_kernel():
    from ctypes import c_bool, c_char_p, c_float, c_size_t, c_ssize_t, c_void_p, create_string_buffer
    import numpy as np

    write = getattr(native_paint_library(),'arachne_write_document_exr_v1',None)
    if write is None:
        return None
    dimensions = c_size_t*2
    table = np.ctypeslib.ndpointer(dtype=np.float32,shape=(256,),flags=('C_CONTIGUOUS','ALIGNED'))
    matrix,primaries = c_float*9,c_float*8
    write.argtypes = [c_char_p,c_size_t,c_void_p,c_ssize_t,dimensions,c_bool,
                      table,matrix,primaries,c_char_p,c_size_t,c_void_p,c_size_t]
    write.restype = c_size_t

    def export(destination,pixels,linear,settings):
        if pixels.dtype!=np.uint8 or pixels.ndim!=3 or pixels.shape[2]!=4 or min(pixels.shape[:2])<1:
            return False
        try:
            path = os.fsdecode(destination).encode('utf-8')
        except UnicodeEncodeError:
            return False
        if pixels.strides[1:]!=(4,1):
            pixels = np.ascontiguousarray(pixels)
        height,width = pixels.shape[:2]
        color_id = settings['space'].encode('ascii')
        error = create_string_buffer(512)
        count = write(path,len(path),pixels.ctypes.data,pixels.strides[0],dimensions(width,height),
                      settings['bitDepth']==16,np.ascontiguousarray(linear,dtype=np.float32),
                      matrix(*settings['matrix']),primaries(*settings['primaries']),
                      color_id,len(color_id),error,len(error))
        if count:
            raise OSError('写入 OpenEXR 失败：'+error.raw[:count].decode('utf-8','replace'))
        return True

    return export


@lru_cache(maxsize=1)
def bicubic_resize_kernel():
    from ctypes import c_float, c_size_t, c_ssize_t, c_uint8, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_bicubic_resize_v1',None)
    if solve is None:
        return None
    shape = c_size_t*2
    bounds = c_float*4
    solve.argtypes = [c_void_p,c_ssize_t,shape,shape,bounds,c_uint8,c_void_p]
    solve.restype = None

    def resize(pixels,target,box=None):
        if pixels.dtype!=np.uint8 or pixels.ndim not in (2,3) or pixels.shape[2:] not in ((),(4,)):
            return None
        height,width = pixels.shape[:2]
        out_w,out_h = target
        box = (0,0,width,height) if box is None else tuple(box)
        left,top,right,bottom = box
        if min(out_w,out_h)<1 or not (0<=left<right<=width and 0<=top<bottom<=height):
            return None
        if (out_w,out_h)==(width,height) and box==(0,0,width,height):
            return pixels
        channels = 1 if pixels.ndim==2 else 4
        strides = (1,) if channels==1 else (4,1)
        if pixels.strides[1:]!=strides:
            pixels = np.ascontiguousarray(pixels)
        output = np.empty((out_h,out_w)+pixels.shape[2:],dtype=np.uint8)
        solve(pixels.ctypes.data,pixels.strides[0],shape(width,height),shape(out_w,out_h),
              bounds(*box),channels,output.ctypes.data)
        return output

    return resize


@lru_cache(maxsize=1)
def document_raster_kernel():
    from ctypes import Structure, byref, c_bool, c_char_p, c_size_t, c_uint8, c_uint32, c_void_p, string_at
    import numpy as np
    from PIL import Image
    from image_color_spaces import convert_image, input_space_from_tags, png_cicp_space

    library = native_paint_library()
    solve = getattr(library,'arachne_decode_document_raster_v3',None)
    if solve is None:
        return None
    open_raster = library.arachne_open_document_raster_v1
    close_raster = library.arachne_close_document_raster_v1
    read_bytes = getattr(library,'arachne_decode_document_bytes_v1',None)

    class Tags(Structure):
        _fields_ = [('width',c_uint32),('height',c_uint32),('cicp',c_uint8*4),('flags',c_uint8),
                    ('profile',c_void_p),('profile_length',c_size_t)]

    table = np.ctypeslib.ndpointer(dtype=np.float32,shape=(256,),flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32,ndim=3,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    crop = c_uint32*4
    extent = c_uint32*2
    open_raster.argtypes = [c_char_p,c_size_t,c_void_p]
    open_raster.restype = c_void_p
    close_raster.argtypes = [c_void_p]
    close_raster.restype = None
    solve.argtypes = [c_void_p,crop,extent,table,table,c_bool,c_bool,output]
    solve.restype = c_uint8
    if read_bytes is not None:
        rgba = np.ctypeslib.ndpointer(dtype=np.uint8,ndim=3,flags=('C_CONTIGUOUS','WRITEABLE'))
        read_bytes.argtypes = [c_void_p,crop,c_uint32,rgba]
        read_bytes.restype = c_uint8
        decode_centers = library.arachne_decode_rgba_centers_v1
        decode_centers.argtypes = [c_void_p,c_size_t,table,table,c_bool,output]
        decode_centers.restype = None

    def load(file,side,space,window=None,*,authored=False,straight=False):
        if not isinstance(file,(str,bytes,os.PathLike)):
            return None
        try:
            path = os.fsdecode(file).encode('utf-8')
        except UnicodeEncodeError:
            return None
        tags = Tags()
        reader = open_raster(path,len(path),byref(tags))
        if not reader:
            return None
        try:
            if window:
                x,y,width = window
                height = width
            else:
                x,y,width,height = 0,0,tags.width,tags.height
            if side is not None and (side<1 or width!=height or not (width==side or width>=2*side)):
                return None
            if x<0 or y<0 or x+width>tags.width or y+height>tags.height:
                return None
            source = string_at(tags.profile,tags.profile_length) if tags.profile_length else None
            srgb,linear,cicp = (bool(tags.flags & bit) for bit in (1,2,4))
            named = png_cicp_space(tags.cicp,source or srgb) if cicp and space!='linear' and not authored else None
            transfer,conversion = input_space_from_tags(space,source,named,srgb,linear,authored)
            box = crop(x,y,width,height)
            corrupt = '置入图像 PNG 数据损坏' if side is None else '像素快照 PNG 数据损坏'
            if straight or conversion is not None:
                if read_bytes is None:
                    return None
                reduced = side is not None and side<height and not straight
                # ICC operates on straight per-pixel colors before bilinear mixing.
                # Only send the four sampled colors per preview pixel to LittleCMS.
                shape = (side,side*4,4) if reduced else (height,width,4)
                pixels = np.empty(shape,dtype=np.uint8)
                status = read_bytes(reader,box,side if reduced else 0,pixels)
                if status==2:
                    raise ValueError(corrupt)
                if status!=1:
                    return None
                if conversion is not None:
                    pixels = np.asarray(convert_image(Image.fromarray(pixels),*conversion))
                if straight:
                    return pixels,transfer
                if reduced:
                    result = np.empty((side,side,4),dtype=np.float32)
                    color,alpha,gray = _rgba_decode_tables(transfer)
                    decode_centers(pixels.ctypes.data,side,color,alpha,gray,result)
                    return result
                unpack = rgba_decoding_kernel()
                return unpack(pixels if side is None else pixels[::-1],transfer)
            out_width,out_height = (width,height) if side is None else (side,side)
            result = np.empty((out_height,out_width,4),dtype=np.float32)
            color,alpha,gray = _rgba_decode_tables(transfer)
            status = solve(reader,box,extent(out_width,out_height),
                           color,alpha,gray,side is not None,result)
            if status==2:
                raise ValueError(corrupt)
            return result if status==1 else None
        finally:
            close_raster(reader)

    return load


def material_texture_axes(u,v):
    import numpy as np

    if (u.dtype not in (np.float32,np.float64) or v.dtype not in (np.float32,np.float64)
            or u.ndim!=1 or v.shape!=u.shape):
        return None
    u,v = (np.require(axis,requirements=('C','A')) for axis in (u,v))
    precision = (u.itemsize==8)|((v.itemsize==8)<<1)
    return u,v,precision


@lru_cache(maxsize=1)
def material_texture_kernel():
    from ctypes import c_bool, c_size_t, c_uint8, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_sample_texture_v1', None)
    if solve is None:
        return None
    table = np.ctypeslib.ndpointer(dtype=np.float32,shape=(256,),flags=('C_CONTIGUOUS','ALIGNED'))
    pixels = np.ctypeslib.ndpointer(dtype=np.float64,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [c_void_p,c_size_t,c_size_t,c_size_t,c_void_p,c_void_p,c_size_t,
                      c_uint8,c_uint8,c_bool,table,table,pixels]
    solve.restype = c_bool

    def sample(image,u,v,mode,color,linear,*,premultiply=False):
        if image.dtype!=np.uint8 or image.ndim not in (2,3) or min(image.shape[:2])<1:
            return None
        channels = 1 if image.ndim==2 else image.shape[2]
        if channels not in (1,3,4) or mode not in (0,1,2) or premultiply and channels!=4:
            return None
        axes = material_texture_axes(u,v)
        if axes is None:
            return None
        u,v,flags = axes
        height,width = image.shape[:2]
        source = np.ascontiguousarray(image)
        output = np.empty((len(u),)+image.shape[2:],dtype=np.float64)
        if solve(source.ctypes.data,width,height,channels,u.ctypes.data,v.ctypes.data,
                 len(u),flags,mode,premultiply,color,linear,output):
            return output

    return sample


@lru_cache(maxsize=1)
def graph_samples_type():
    from ctypes import Structure, c_ssize_t, c_uint8, c_void_p

    class Samples(Structure):
        _fields_ = [('samples',c_void_p),('row_stride',c_ssize_t),('channel_stride',c_ssize_t),('kind',c_uint8)]

    return Samples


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
def material_atlas_uvs_kernel():
    from ctypes import c_bool, c_int64, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_material_atlas_uvs_v1',None)
    if solve is None:
        return None
    solve.argtypes = [c_void_p,c_size_t,c_bool,c_int64,c_int64,c_bool,c_void_p,c_void_p]
    solve.restype = None

    def uvs(ids,width,height,centers):
        if (ids.ndim!=1 or ids.dtype not in (np.int32,np.int64) or not ids.flags.carray
                or min(width,height)<(1 if centers else 2)):
            return None
        u,v = np.empty(len(ids),np.float64),np.empty(len(ids),np.float64)
        solve(ids.ctypes.data,len(ids),ids.itemsize==8,width,height,centers,u.ctypes.data,v.ctypes.data)
        return u,v

    return uvs


@lru_cache(maxsize=1)
def material_layer_uv_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_double, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_material_layer_uv_v1',None)
    if solve is None:
        return None
    samples = graph_samples_type()

    class Transform(Structure):
        _fields_ = [('origin',c_double*2),('scale',c_double*2),('offset',c_double*2),('cos',c_double),('sin',c_double)]

    solve.argtypes = [POINTER(samples),c_size_t,POINTER(Transform),c_bool,c_void_p,c_void_p]
    solve.restype = None

    def map_axes(u,v,origin,scale,offset,cos,sin,decal):
        if (u.dtype not in (np.float32,np.float64) or u.dtype!=v.dtype or u.ndim!=1 or v.shape!=u.shape
                or not u.flags.aligned or not v.flags.aligned):
            return None
        axes = (samples*2)(*(samples(a.ctypes.data,a.strides[0],0,a.itemsize==8) for a in (u,v)))
        transform = Transform((c_double*2)(*origin),(c_double*2)(*scale),(c_double*2)(*offset),cos,sin)
        out_u,out_v = np.empty_like(u),np.empty_like(v)
        solve(axes,len(u),byref(transform),decal,out_u.ctypes.data,out_v.ctypes.data)
        return out_u,out_v

    return map_axes


@lru_cache(maxsize=1)
def material_normal_uv_kernel():
    from ctypes import POINTER, byref, c_double, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_material_normal_uv_v1',None)
    if solve is None:
        return None
    samples = graph_samples_type()
    solve.argtypes = [POINTER(samples),c_size_t,c_double,c_double,c_void_p]
    solve.restype = None

    def rotate(value,cos,sin):
        if value.shape[1:]!=(3,) or value.dtype not in (np.float32,np.float64) or not value.flags.aligned:
            return None
        source = samples(value.ctypes.data,*value.strides,value.itemsize==8)
        result = np.empty(value.shape,value.dtype)
        solve(byref(source),len(value),cos,sin,result.ctypes.data)
        return result

    return rotate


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
def normal_atlas_kernel():
    from ctypes import Structure, POINTER, byref, c_bool, c_double, c_size_t, c_void_p
    from weakref import finalize
    import numpy as np

    library = native_paint_library()
    solve = getattr(library,'arachne_bake_normal_atlas_v2',None)
    prepare = getattr(library,'arachne_prepare_normal_high_v1',None)
    release = getattr(library,'arachne_release_normal_high_v1',None)
    if solve is None or prepare is None or release is None:
        return None
    prepare.argtypes, prepare.restype = [c_void_p,c_size_t], c_void_p
    release.argtypes, release.restype = [c_void_p], None

    class FloatArray(Structure):
        _fields_ = [('data', c_void_p), ('wide', c_bool)]

    class HighMesh(Structure):
        _fields_ = [('triangles', c_void_p), ('shading', c_void_p), ('face_count', c_size_t),
                    ('index', c_void_p)]

    class LowMesh(Structure):
        _fields_ = [('triangles', c_void_p), ('shading', FloatArray), ('uv', FloatArray),
                    ('tangents', c_void_p), ('face_count', c_size_t)]

    class Atlas(Structure):
        _fields_ = [('ids', c_void_p), ('valid_count', c_size_t), ('owners', c_void_p), ('positions', FloatArray),
                    ('width', c_size_t), ('height', c_size_t), ('pixels', c_void_p)]

    solve.argtypes = [POINTER(HighMesh), POINTER(LowMesh), POINTER(Atlas), c_double, c_double]
    solve.restype = c_size_t
    invalid = c_size_t(-1).value

    def contiguous(data, dtype=None):
        return np.require(data, dtype, ('C', 'A'))

    def floats(data):
        if data.dtype not in (np.float32, np.float64):
            raise ValueError('法线烘焙缓存的浮点格式不受支持')
        return FloatArray(data.ctypes.data, data.dtype == np.float64)

    def bind(triangles, shading):
        points = np.require(triangles,np.float64,('C','A','W'))
        high_shade = contiguous(shading,np.float32)
        if points.shape!=(len(points),3,3) or high_shade.shape!=points.shape:
            raise ValueError('高模三角面与着色法线尺寸不一致')
        index = prepare(points.ctypes.data,len(points))
        if not index:
            raise ValueError('高模中没有有效的三角面')

        def bake(surface, shading, uv, tangents, front, rear):
            high = HighMesh(points.ctypes.data,high_shade.ctypes.data,len(points),index)
            low_triangles = contiguous(surface.target_triangles, np.float32)
            shading, uv = contiguous(shading), contiguous(uv)
            if tangents is not None:
                tangents = contiguous(tangents, np.float32)
            ids = contiguous(surface.ids, np.int32)
            owners = contiguous(surface.owner, np.int32)
            xyz = contiguous(surface.xyz)
            height, width = surface.uv_shape
            face_count = len(low_triangles)
            if (low_triangles.shape != (face_count, 3, 3) or shading.shape != low_triangles.shape
                    or uv.shape != (face_count, 3, 2) or owners.shape != (height*width,)
                    or xyz.shape != (height*width, 3) or ids.ndim != 1
                    or tangents is not None and tangents.shape != (face_count, 3, 4)):
                raise ValueError('法线烘焙缓存的像素与三角面尺寸不一致')
            low = LowMesh(low_triangles.ctypes.data, floats(shading), floats(uv),
                          tangents.ctypes.data if tangents is not None else None, face_count)
            pixels = np.empty((height, width, 3), np.uint8)
            atlas = Atlas(ids.ctypes.data, len(ids), owners.ctypes.data, floats(xyz), width, height, pixels.ctypes.data)
            hits = solve(byref(high), byref(low), byref(atlas), front, rear)
            if hits == invalid:
                raise ValueError('法线烘焙缓存的像素与三角面索引不一致')
            return pixels, hits
        finalize(bake,release,index)
        return bake
    return bind


@lru_cache(maxsize=1)
def registration_guides_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_double, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_rasterize_registration_guides_v1', None)
    if solve is None:
        return None
    point = c_double * 3

    class Camera(Structure):
        _fields_ = [('center', point), ('right', point), ('up', point), ('direction', point), ('location', point),
                    ('span', c_double), ('power', c_double), ('cutoff', c_double), ('flip_u', c_bool), ('flip_v', c_bool)]

    class Buffers(Structure):
        _fields_ = [('side', c_size_t), ('images', c_void_p), ('owner', c_void_p), ('depth', c_void_p)]

    solve.argtypes = [c_void_p, c_void_p, c_void_p, c_void_p, c_void_p, c_size_t, POINTER(Camera), POINTER(Buffers)]
    solve.restype = c_bool

    def raster(points, shading, normals, protected, valid_uv, meta, view, options, res, power, cutoff):
        count = len(points)
        if (points.shape != (count, 3, 3) or shading.shape != points.shape or normals.shape != (count, 3)
                or protected.shape != (count,) or valid_uv.shape != (count,)):
            raise ValueError('投影导引的三角面、法线与保护区尺寸不一致')
        points, shading, normals = (np.require(array, np.float64, ('C', 'A')) for array in (points, shading, normals))
        protected, valid_uv = (np.require(array, np.uint8, ('C', 'A')) for array in (protected, valid_uv))
        camera = Camera(point(*meta['center']), point(*view['right']), point(*view['up']), point(*view['dir']),
                        point(*view['cam_loc']), view['span'], power, cutoff,
                        options.get('flip_u', False), options.get('flip_v', False))
        images = np.zeros((5, res, res), np.uint8)
        owner = np.full((res, res), -1, np.int32)
        depth = np.empty((res, res), np.float32)
        buffers = Buffers(res, images.ctypes.data, owner.ctypes.data, depth.ctypes.data)
        if not solve(points.ctypes.data, shading.ctypes.data, normals.ctypes.data, protected.ctypes.data,
                     valid_uv.ctypes.data, count, byref(camera), byref(buffers)):
            raise ValueError('投影相机位于模型内部或背面，请将相机移到模型前方')
        return dict(zip(('silhouette', 'facing', 'protected', 'receiver', 'layout_guide'), images)), dict(owner=owner, depth=depth)

    return raster


@lru_cache(maxsize=1)
def registration_view_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_double, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_registration_view_v1',None)
    if solve is None:
        return None
    point = c_double*3

    class View(Structure):
        _fields_ = [(name,point) for name in ('center','right','up','direction','location')] + [
            ('span',c_double),('cutoff',c_double)]

    class Buffers(Structure):
        _fields_ = [(name,c_void_p) for name in ('valid','normals','centers','excluded')] + [
            ('count',c_size_t)] + [(name,c_void_p) for name in ('scores','candidates','partial')]

    solve.argtypes = [c_void_p,c_size_t,POINTER(View),POINTER(Buffers)]
    solve.restype = c_bool

    def project(points, valid, normals, centers, excluded, center, view, cutoff):
        count = len(centers)
        if (points.shape!=(len(points),3,3) or valid.shape!=(len(points),)
                or normals.shape!=(count,3) or centers.shape!=(count,3) or excluded.shape!=(count,)):
            raise ValueError('投影采样的原 UV 面和三角面缓冲区不一致')
        points = np.require(points,np.float64,('C','A'))
        valid = np.require(valid,np.bool_,('C','A'))
        normals = np.require(normals,np.float64,('C','A'))
        centers = np.require(centers,np.float32,('C','A'))
        excluded = np.require(excluded,np.bool_,('C','A'))
        frame = View(point(*center),point(*view['right']),point(*view['up']),point(*view['dir']),
                     point(*view['cam_loc']),view['span'],cutoff)
        scores = np.zeros(count,np.float32)
        candidates = np.zeros(count,np.uint8)
        partial = np.zeros_like(candidates)
        buffers = Buffers(valid.ctypes.data,normals.ctypes.data,centers.ctypes.data,excluded.ctypes.data,
                          count,scores.ctypes.data,candidates.ctypes.data,partial.ctypes.data)
        if not solve(points.ctypes.data,len(points),byref(frame),byref(buffers)):
            raise ValueError('投影采样的原 UV 面和三角面数量不一致')
        return {**view,'cam_loc':list(frame.location)}, scores, candidates, partial

    return project


@lru_cache(maxsize=1)
def registration_topology_kernels():
    from ctypes import c_bool, c_float, c_size_t, c_void_p
    import numpy as np

    library = native_paint_library()
    weld = getattr(library, 'arachne_registration_edges_v1', None)
    choose = getattr(library, 'arachne_choose_registration_views_v1', None)
    if weld is None or choose is None:
        return None
    weld.argtypes = [c_void_p, c_void_p, c_void_p, c_void_p, c_void_p, c_size_t, c_void_p, c_void_p]
    weld.restype = c_size_t
    choose.argtypes = [c_void_p, c_void_p, c_size_t, c_size_t, c_void_p, c_size_t, c_bool, c_float, c_void_p]
    choose.restype = c_bool

    def adjacency(points, uv, normals, objects, materials):
        count = len(points)
        if (points.shape != (count, 3, 3) or uv.shape != (count, 3, 2) or normals.shape != (count, 3)
                or objects.shape != (count,) or materials.shape != (count,)):
            raise ValueError('原 UV 拓扑的三角面和材质尺寸不一致')
        points, uv, normals = (np.require(array, np.float64, ('C', 'A')) for array in (points, uv, normals))
        objects = np.require(objects, np.int32, ('C', 'A'))
        materials = np.require(materials, np.int32, ('C', 'A'))
        capacity = count * 3 // 2
        pairs = np.empty((capacity, 2), np.int32)
        seams = np.empty(capacity, np.uint8)
        used = weld(points.ctypes.data, uv.ctypes.data, normals.ctypes.data, objects.ctypes.data,
                    materials.ctypes.data, count, pairs.ctypes.data, seams.ctypes.data)
        return pairs[:used], seams[:used]

    def select_views(scores, candidates, edges, mode, margin):
        if scores.ndim != 2 or candidates.shape != scores.shape or edges.shape[1:] != (2,):
            raise ValueError('投影视图的候选和相邻面尺寸不一致')
        scores = np.require(scores, np.float32, ('C', 'A'))
        candidates = np.require(candidates, np.uint8, ('C', 'A'))
        edges = np.require(edges, np.int32, ('C', 'A'))
        count, view_count = scores.shape
        choices = np.zeros(count, np.int16)
        if not choose(scores.ctypes.data, candidates.ctypes.data, count, view_count,
                      edges.ctypes.data, len(edges), mode == 'adjacency', margin, choices.ctypes.data):
            raise ValueError('无法根据相邻面选择有效的投影视图')
        return choices

    return adjacency,select_views


@lru_cache(maxsize=1)
def registration_cache_writer():
    from ctypes import POINTER, Structure, c_bool, c_char_p, c_size_t, c_void_p, create_string_buffer
    import numpy as np

    write = getattr(native_paint_library(), 'arachne_write_registration_npz_v1', None)
    if write is None:
        return None

    class Array(Structure):
        _fields_ = [('name', c_char_p), ('dtype', c_char_p), ('shape', POINTER(c_size_t)),
                    ('ndim', c_size_t), ('fortran_order', c_bool), ('data', c_void_p), ('size', c_size_t)]

    write.argtypes = [c_char_p, POINTER(Array), c_size_t, c_void_p, c_size_t]
    write.restype = c_size_t

    def save(destination, **arrays):
        buffers = []
        entries = (Array*len(arrays))()
        for i, (name, value) in enumerate(arrays.items()):
            array = np.asarray(value)
            if array.dtype.kind not in 'biufc':
                raise ValueError('模型缓存只支持数值数组')
            if not (array.flags.c_contiguous or array.flags.f_contiguous):
                array = np.ascontiguousarray(array)
            buffers.append(array)
            entries[i] = Array(name.encode('utf-8'), array.dtype.str.encode('ascii'),
                               (c_size_t*array.ndim)(*array.shape), array.ndim,
                               array.flags.f_contiguous and not array.flags.c_contiguous,
                               array.ctypes.data, array.nbytes)
        path = os.fsdecode(destination).encode('utf-8')
        error = create_string_buffer(512)
        count = write(path, entries, len(entries), error, len(error))
        if count:
            raise ValueError('写入模型缓存失败：'+error.raw[:count].decode('utf-8', 'replace'))

    return save


@lru_cache(maxsize=1)
def registration_cache_reader():
    from ctypes import CFUNCTYPE, POINTER, c_bool, c_char_p, c_size_t, c_void_p, create_string_buffer
    import numpy as np

    read = getattr(native_paint_library(), 'arachne_read_registration_npz_v1', None)
    if read is None:
        return None

    allocate = CFUNCTYPE(c_void_p, c_size_t, c_char_p, POINTER(c_size_t), c_size_t, c_bool, c_size_t)
    read.argtypes = [c_char_p, POINTER(c_char_p), c_size_t, c_size_t, c_bool, allocate, c_void_p, c_size_t]
    read.restype = c_size_t

    def load(path, *names, step=1, atlas=False):
        if step < 1:
            raise ValueError('原 UV 缓存采样间隔必须为正整数')
        arrays = {}
        failure = None

        @allocate
        def array_buffer(index, dtype, dimensions, ndim, fortran, size):
            nonlocal failure
            try:
                array = np.zeros(tuple(dimensions[:ndim]), dtype=dtype.decode('ascii'), order='F' if fortran else 'C')
                if array.nbytes != size:
                    raise ValueError('模型缓存数组的存储大小不一致')
                arrays[names[index]] = array
                return array.ctypes.data
            except (ValueError, TypeError, OverflowError, MemoryError) as error:
                failure = error
                return None

        members = (c_char_p*len(names))(*(name.encode('utf-8') for name in names))
        error = create_string_buffer(512)
        count = read(os.fsdecode(path).encode('utf-8'), members, len(names), step, atlas,
                     array_buffer, error, len(error))
        if failure is not None:
            raise failure
        if count:
            raise ValueError(f'无法读取模型缓存 {os.path.basename(path)}：'+error.raw[:count].decode('utf-8', 'replace'))
        return arrays

    return load


def read_registration_cache(path, *names, step=1, atlas=False):
    load = registration_cache_reader()
    if load is None:
        raise ValueError('读取模型缓存需要新版 Rust 内核，请重新构建原生库或更新桌面版')
    return load(path, *names, step=step, atlas=atlas)


@lru_cache(maxsize=1)
def registration_surface_kernel():
    from collections import namedtuple
    from ctypes import (POINTER, Structure, byref, c_bool, c_double, c_int32,
                        c_size_t, c_uint8, c_void_p)
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_registration_surface_v2', None)
    if solve is None:
        return None

    matrix = c_double*12
    point = c_double*3

    class Region(Structure):
        _fields_ = [('low',point),('high',point)]

    class Primitive(Structure):
        _fields_ = [('positions', c_void_p), ('position_count', c_size_t), ('indices', c_void_p),
                    ('face_count', c_size_t), ('normals', c_void_p), ('uv', c_void_p),
                    ('world', matrix), ('object', c_int32), ('material', c_int32),
                    ('protected',c_bool), ('regions',POINTER(Region)), ('region_count',c_size_t)]

    fields = ('points','shading','normals','uv','objects','polygons','materials','valid','protected','centers')
    class Buffers(Structure):
        _fields_ = [(name,c_void_p) for name in (*fields,'usable')]

    Surface = namedtuple('RegistrationSurface', (*fields,'material_ids','eligible_materials'))

    solve.argtypes = [POINTER(Primitive), c_size_t, c_size_t, POINTER(Buffers)]
    solve.restype = c_uint8

    def assemble(primitives, worlds, nodes, settings, frames_only=False):
        active = settings.get('registered_objects')
        if active is not None:
            included = set(active)
            primitives = [part for part in primitives if nodes[part['node']]['name'] in included]
        excluded_objects = set(settings.get('projection_exclude_objects',[]))
        excluded_materials = set(settings.get('projection_exclude_materials',[]))
        regions = [(set(region.get('objects') or []),Region(point(*region['min']),point(*region['max'])))
                   for region in settings.get('projection_exclude_regions',[])]
        node_regions = {}
        if regions:
            for key, node in nodes.items():
                matches = [bounds for names, bounds in regions if not names or node['name'] in names]
                if matches:
                    node_regions[key] = (Region*len(matches))(*matches)
        material_ids = {}
        descriptors = (Primitive*len(primitives))()
        count = sum(len(part['indices']) for part in primitives)
        inputs = []
        for i, part in enumerate(primitives):
            positions = np.require(part['positions'],np.float64,('C','A'))
            indices = np.require(part['indices'],np.uint32,('C','A'))
            normals = part['normals']
            uv = None if frames_only else part['uv']
            normals = np.require(normals,np.float64,('C','A')) if normals is not None else None
            uv = np.require(uv,np.float64,('C','A')) if uv is not None else None
            vertices = len(positions)
            if (positions.shape!=(vertices,3) or indices.shape!=(len(indices),3)
                    or normals is not None and normals.shape!=(vertices,3)
                    or uv is not None and uv.shape!=(vertices,2)):
                raise ValueError('GLB 顶点、三角索引、法线或 UV 尺寸不一致')
            node = part['node']
            label = part['label']
            material = material_ids.setdefault(label,len(material_ids))
            protected = label in excluded_materials or nodes[node]['name'] in excluded_objects
            bounds = node_regions.get(node)
            descriptors[i] = Primitive(positions.ctypes.data,vertices,indices.ctypes.data,len(indices),
                normals.ctypes.data if normals is not None else None, uv.ctypes.data if uv is not None else None,
                matrix(*worlds[node][:3].ravel()),node,material,protected,bounds,
                len(bounds) if bounds is not None else 0)
            inputs.append((positions, indices, normals, uv))

        points = np.empty((count,3,3),np.float64)
        shading = np.empty_like(points)
        results = (points,shading)
        if not frames_only:
            normals = np.empty((count,3),np.float64)
            uv = np.empty((count,3,2),np.float64)
            results += (normals,uv,np.empty(count,np.int32),np.empty(count,np.int32),np.empty(count,np.int32),
                        np.empty(count,np.bool_),np.empty(count,np.bool_),np.empty((count,3),np.float32))
        usable = np.empty(len(primitives),np.bool_) if not frames_only else None
        buffers = Buffers(*(array.ctypes.data for array in results))
        if usable is not None:
            buffers.usable = usable.ctypes.data
        status = solve(descriptors,len(descriptors),count,byref(buffers))
        if status == 1:
            raise ValueError('GLB 表面三角索引超出顶点或面数范围')
        if status == 2:
            raise ValueError('GLB 物体变换无法用于法线计算')
        if frames_only:
            return results
        eligible = list(dict.fromkeys(part['label'] for part, valid in zip(primitives,usable) if valid))
        return Surface(*results,material_ids,eligible)

    return assemble


@lru_cache(maxsize=1)
def registration_tangent_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_double, c_int32, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_registration_tangents_v1',None)
    if solve is None:
        return None
    matrix = c_double*12

    class Part(Structure):
        _fields_ = [('vectors',c_void_p),('vertex_count',c_size_t),('indices',c_void_p),
                    ('triangle_count',c_size_t),('selected',c_void_p),('selected_count',c_size_t),
                    ('polygon_start',c_int32),('world',matrix)]

    solve.argtypes = [POINTER(Part),c_void_p,c_void_p,c_size_t]
    solve.restype = c_bool

    def scatter(tangents, indices, selected, polygons, start, world, frames):
        tangents = np.require(tangents,np.float64,('C','A'))
        indices = np.require(indices,np.uint32,('C','A'))
        selected = np.require(selected,np.uintp,('C','A'))
        polygons = np.require(polygons,np.int32,('C','A'))
        if (tangents.shape!=(len(tangents),4) or indices.shape!=(len(indices),3)
                or polygons.ndim!=1 or selected.ndim!=1 or frames.shape!=(len(polygons),3,4)
                or frames.dtype!=np.float32 or not frames.flags.carray):
            raise ValueError('低模切线缓存的缓冲区格式不一致')
        part = Part(tangents.ctypes.data,len(tangents),indices.ctypes.data,len(indices),
                    selected.ctypes.data,len(selected),start,matrix(*world[:3].ravel()))
        if not solve(byref(part),polygons.ctypes.data,frames.ctypes.data,len(frames)):
            raise ValueError('低模 TANGENT 与顶点、面编号或手性不一致')

    return scatter


@lru_cache(maxsize=1)
def registration_atlas_kernel():
    from ctypes import POINTER, Structure, byref, c_size_t, c_uint8, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_rasterize_registration_atlas_v1', None)
    if solve is None:
        return None

    class Atlas(Structure):
        _fields_ = [('size', c_size_t), ('owner', c_void_p), ('xyz', c_void_p),
                    ('protected', c_void_p), ('collision', c_void_p)]

    solve.argtypes = [c_void_p, c_void_p, c_void_p, c_size_t, c_void_p, c_size_t, POINTER(Atlas)]
    solve.restype = c_uint8

    def rasterize(points, uv, flags, selection, protected=None, collision=None):
        size = 4096
        shape = (size, size)
        points = np.require(points, np.float64, ('C', 'A'))
        uv = np.require(uv, np.float64, ('C', 'A'))
        flags = np.require(flags, np.uint8, ('C', 'A'))
        selection = np.require(selection, np.int32, ('C', 'A'))
        protected = np.zeros(shape, np.uint8) if protected is None else np.require(protected, np.uint8, ('C', 'A', 'W'))
        collision = np.zeros(shape, np.uint8) if collision is None else np.require(collision, np.uint8, ('C', 'A', 'W'))
        face_count = len(points)
        if (points.shape != (face_count, 3, 3) or uv.shape != (face_count, 3, 2) or flags.shape != (face_count,)
                or selection.ndim != 1 or protected.shape != shape or collision.shape != shape):
            raise ValueError('原 UV 缓存的三角面或像素尺寸不一致')
        owner = np.empty(shape, np.int32)
        xyz = np.empty((*shape, 3), np.float32)
        atlas = Atlas(size, owner.ctypes.data, xyz.ctypes.data, protected.ctypes.data, collision.ctypes.data)
        status = solve(points.ctypes.data, uv.ctypes.data, flags.ctypes.data, face_count,
                       selection.ctypes.data, len(selection), byref(atlas))
        if status == 0:
            raise ValueError('目标材质没有可烘焙的 UV 像素')
        if status == 2:
            raise ValueError('原 UV 缓存引用了无效的三角面')
        return dict(owner=owner, xyz=xyz, collision=collision, protected=protected)

    return rasterize


@lru_cache(maxsize=1)
def mesh_id_palette_kernel():
    from ctypes import POINTER, Structure, byref, c_char_p, c_size_t, c_void_p, create_string_buffer
    import numpy as np

    library = native_paint_library()
    vertex = getattr(library, 'arachne_vertex_id_palette_v1', None)
    object_id = getattr(library, 'arachne_object_id_palette_v1', None)
    if vertex is None or object_id is None:
        return None

    class Surface(Structure):
        _fields_ = [('texels', c_void_p), ('texel_count', c_size_t), ('owners', c_void_p), ('pixel_count', c_size_t),
                    ('nodes', c_void_p), ('polygons', c_void_p), ('face_count', c_size_t)]

    vertex.argtypes = [c_char_p, POINTER(Surface), c_void_p, c_void_p, c_size_t]
    vertex.restype = c_size_t
    object_id.argtypes = [c_void_p, c_size_t, c_void_p]
    object_id.restype = None

    def palette(surface, file=None):
        nodes = np.require(surface.objects, np.int32, ('C', 'A')).ravel()
        output = np.empty((len(nodes), 3), np.uint8)
        if file is None:
            object_id(nodes.ctypes.data, len(nodes), output.ctypes.data)
            return output
        filename = os.fsdecode(file)
        if '\0' in filename:
            raise ValueError('登记模型路径包含空字符')
        ids = np.require(surface.ids, np.int32, ('C', 'A'))
        owners = np.require(surface.owner, np.int32, ('C', 'A'))
        polygons = np.require(surface.polygons, np.int32, ('C', 'A'))
        if ids.ndim != 1 or owners.ndim != 1 or polygons.shape != nodes.shape:
            raise ValueError('网格烘焙缓存的像素与三角面索引不一致')
        inputs = Surface(ids.ctypes.data, len(ids), owners.ctypes.data, len(owners),
                         nodes.ctypes.data, polygons.ctypes.data, len(nodes))
        error = create_string_buffer(512)
        length = vertex(filename.encode('utf-8'), byref(inputs), output.ctypes.data, error, len(error))
        if length:
            raise ValueError(error.raw[:length].decode('utf-8', 'replace'))
        return output

    return palette


@lru_cache(maxsize=1)
def mesh_atlases_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_float, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_bake_mesh_atlases_v1', None)
    if solve is None:
        return None

    class Atlas(Structure):
        _fields_ = [('width', c_size_t), ('height', c_size_t), ('ids', c_void_p), ('count', c_size_t),
                    ('owners', c_void_p), ('points', c_void_p), ('color', c_void_p), ('curvature', c_void_p)]

    solve.argtypes = [POINTER(Atlas), c_void_p, c_void_p, c_void_p, c_size_t, c_float]
    solve.restype = c_bool

    def bake(surface, angles, palette, crease_width):
        height, width = surface.uv_shape
        triangles = np.require(surface.target_triangles, np.float32, ('C', 'A'))
        angles = np.require(angles, np.float32, ('C', 'A'))
        palette = np.require(palette, np.uint8, ('C', 'A'))
        ids = np.require(surface.ids, np.int32, ('C', 'A'))
        owners = np.require(surface.owner, np.int32, ('C', 'A'))
        points = np.require(surface.xyz, np.float32, ('C', 'A'))
        count = len(triangles)
        if (triangles.shape != (count, 3, 3) or angles.shape != (count, 3) or palette.shape != (count, 3)
                or ids.ndim != 1 or owners.shape != (height*width,) or points.shape != (height*width, 3)):
            raise ValueError('网格烘焙缓存的像素与三角面尺寸不一致')
        colors = np.empty((height, width, 4), np.uint8)
        curvature = np.empty((height, width), np.uint8)
        atlas = Atlas(width, height, ids.ctypes.data, len(ids), owners.ctypes.data, points.ctypes.data,
                      colors.ctypes.data, curvature.ctypes.data)
        if not solve(byref(atlas), triangles.ctypes.data, angles.ctypes.data, palette.ctypes.data, count, crease_width):
            raise ValueError('网格烘焙缓存的像素与三角面索引不一致')
        return colors, curvature
    return bake


@lru_cache(maxsize=1)
def ambient_occlusion_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_bake_ao_atlas_v1', None)
    if solve is None:
        return None

    class Atlas(Structure):
        _fields_ = [('width', c_size_t), ('height', c_size_t), ('ids', c_void_p), ('count', c_size_t),
                    ('owners', c_void_p), ('positions', c_void_p), ('pixels', c_void_p)]

    solve.argtypes = [c_void_p, c_size_t, c_void_p, c_size_t, POINTER(Atlas)]
    solve.restype = c_bool

    def bake(surface):
        height, width = surface.uv_shape
        triangles = np.require(surface.positions, np.float32, ('C', 'A'))
        normals = np.require(surface.normals, np.float32, ('C', 'A'))
        ids = np.require(surface.ids, np.int32, ('C', 'A'))
        owners = np.require(surface.owner, np.int32, ('C', 'A'))
        positions = np.require(surface.xyz, np.float32, ('C', 'A'))
        if (triangles.shape != (len(triangles), 3, 3) or normals.shape != (len(normals), 3)
                or ids.ndim != 1 or owners.shape != (width*height,) or positions.shape != (width*height, 3)):
            raise ValueError('网格烘焙缓存的像素与三角面尺寸不一致')
        pixels = np.empty((height, width), np.uint8)
        atlas = Atlas(width, height, ids.ctypes.data, len(ids), owners.ctypes.data, positions.ctypes.data, pixels.ctypes.data)
        if not solve(triangles.ctypes.data, len(triangles), normals.ctypes.data, len(normals), byref(atlas)):
            raise ValueError('网格烘焙缓存的像素与三角面索引不一致')
        return pixels
    return bake


@lru_cache(maxsize=1)
def projector_visibility_kernel():
    from ctypes import c_size_t
    import numpy as np

    library = native_paint_library()
    f32, f64 = np.dtype(np.float32), np.dtype(np.float64)
    symbols = {
        (f32, f32): 'arachne_projector_visibility_v1',
        (f64, f64): 'arachne_projector_visibility_f64_v1',
        (f64, f32): 'arachne_projector_visibility_f64_f32_v1',
        (f32, f64): 'arachne_projector_visibility_f32_f64_v1',
    }
    flags = np.ctypeslib.ndpointer(dtype=np.bool_, ndim=1, flags=('C_CONTIGUOUS','WRITEABLE'))
    kernels = {}
    for (triangle_type, point_type), symbol in symbols.items():
        solve = getattr(library, symbol, None)
        if solve is None:
            return None
        triangles = np.ctypeslib.ndpointer(dtype=triangle_type, ndim=3, flags=('C_CONTIGUOUS','ALIGNED'))
        points = np.ctypeslib.ndpointer(dtype=point_type, ndim=2, flags=('C_CONTIGUOUS','ALIGNED'))
        solve.argtypes = [triangles, c_size_t, points, c_size_t, flags]
        solve.restype = None
        kernels[triangle_type, point_type] = solve

    def visibility(triangles, points):
        solve = kernels.get((triangles.dtype, points.dtype))
        if triangles.shape[1:] != (3, 3) or points.shape[1:] != (3,) or solve is None:
            raise ValueError('投影遮挡的三角面与采样点缓冲区格式不一致')
        triangles = np.require(triangles, requirements=('C','A'))
        points = np.require(points, requirements=('C','A'))
        visible = np.empty(len(points), dtype=np.bool_)
        solve(triangles, len(triangles), points, len(points), visible)
        return visible

    return visibility


@lru_cache(maxsize=1)
def projector_sample_kernels():
    from ctypes import c_bool, c_float, c_size_t, c_void_p
    import numpy as np

    library = native_paint_library()
    gather = getattr(library, 'arachne_projector_receivers_v1', None)
    clip = getattr(library, 'arachne_projector_uvs_v1', None)
    if gather is None or clip is None:
        return None
    gather.argtypes = [c_void_p, c_size_t, c_bool, c_void_p, c_bool, c_void_p,
                       c_size_t, c_void_p, c_size_t, c_void_p, c_void_p, c_void_p]
    gather.restype = c_size_t
    clip.argtypes = [c_void_p, c_size_t, c_bool, c_void_p, c_void_p, c_size_t, c_float, c_void_p, c_void_p]
    clip.restype = c_size_t
    indexes = (np.int32, np.int64)

    def receivers(ids, owners, points, facing, center):
        if (ids.ndim != 1 or ids.dtype not in indexes or owners.ndim != 1 or owners.dtype not in indexes
                or points.shape != (len(owners),3) or points.dtype != np.float32
                or facing.ndim != 1 or facing.dtype != np.bool_ or center.shape != (3,) or center.dtype != np.float32
                or not all(array.flags.carray for array in (ids, owners, points, facing, center))):
            return None
        selected = np.empty_like(ids)
        offsets = np.empty((len(ids),3),dtype=np.float32)
        used = gather(ids.ctypes.data, len(ids), ids.itemsize == 8, owners.ctypes.data, owners.itemsize == 8,
                      points.ctypes.data, len(points), facing.ctypes.data, len(facing), center.ctypes.data,
                      selected.ctypes.data, offsets.ctypes.data)
        if used > len(ids):
            return None
        return selected[:used], offsets[:used]

    def coordinates(ids, points, triangles, depth):
        if (ids.ndim != 1 or ids.dtype not in indexes or points.shape != (len(ids),3)
                or triangles.shape[1:] != (3,3) or points.dtype != np.float32 or triangles.dtype != np.float32
                or not all(array.flags.carray for array in (ids, points, triangles))):
            return None
        selected = np.empty_like(ids)
        uv = np.empty((len(ids),2),dtype=np.float32)
        used = clip(ids.ctypes.data, len(ids), ids.itemsize == 8, points.ctypes.data,
                    triangles.ctypes.data, len(triangles), depth, selected.ctypes.data, uv.ctypes.data)
        if used < len(ids):
            # Compact results own their buffers. In-place resizing caused
            # rising RSS on repeated large projections on macOS.
            selected = selected[:used].copy()
            uv = uv[:used].copy()
        return selected,uv

    return receivers,coordinates


@lru_cache(maxsize=1)
def paint_face_pick_kernel():
    from ctypes import c_bool, c_float, c_int64, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_pick_paint_face_v1',None)
    if solve is None:
        return None
    solve.argtypes = [c_void_p,c_size_t,c_void_p,c_size_t,c_bool,c_void_p,c_void_p,c_float]
    solve.restype = c_int64

    def pick(triangles, ids, facing, point, tolerance):
        if (triangles.shape[1:] != (3,3) or triangles.dtype != np.float32 or ids.ndim != 1
                or ids.dtype not in (np.int32,np.int64) or facing.shape != ids.shape or facing.dtype != np.float32
                or point.shape != (3,) or point.dtype != np.float32
                or not all(array.flags.carray for array in (triangles,ids,facing,point))):
            return None
        return solve(triangles.ctypes.data,len(triangles),ids.ctypes.data,len(ids),ids.itemsize==8,
                     facing.ctypes.data,point.ctypes.data,tolerance)

    return pick


@lru_cache(maxsize=1)
def paint_face_components_kernel():
    from ctypes import c_bool, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_paint_face_components_v1',None)
    if solve is None:
        return None
    solve.argtypes = [c_void_p,c_void_p,c_size_t,c_void_p,c_size_t]
    solve.restype = c_bool

    def components(edges, seams, count):
        if (edges.shape[1:] != (2,) or edges.dtype != np.int32 or not edges.flags.carray
                or count > np.iinfo(np.int32).max or count < 0):
            return None
        if seams is not None and (seams.shape != (len(edges),) or seams.dtype not in (np.uint8,np.bool_)
                                  or not seams.flags.carray):
            return None
        parents = np.zeros(count,dtype=np.int32)
        if solve(edges.ctypes.data,seams.ctypes.data if seams is not None else None,len(edges),parents.ctypes.data,count):
            return parents
        return None

    return components


@lru_cache(maxsize=1)
def paint_region_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_float, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_apply_paint_region_v1',None)
    if solve is None:
        return None

    class Region(Structure):
        _fields_ = [('face',c_size_t),('groups',c_void_p),('objects',c_void_p),('faces',c_size_t),
                    ('permitted',c_void_p),('opacity',c_float),('ink',c_float)]

    target = np.ctypeslib.ndpointer(dtype=np.float32, ndim=1, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [target,target,c_size_t,c_void_p,c_size_t,c_void_p,c_bool,POINTER(Region)]
    solve.restype = None

    def apply(alpha,value,ids,owners,permitted,selection,opacity,ink):
        if (ids.ndim != 1 or ids.dtype != np.int32 or owners.dtype not in (np.int32,np.int64)
                or owners.shape != alpha.shape or value.shape != alpha.shape
                or not ids.flags.carray or not owners.flags.carray):
            return False
        if permitted is not None and (permitted.dtype != np.bool_ or permitted.shape != alpha.shape
                                     or not permitted.flags.carray):
            return False
        face, groups, objects = selection
        if groups is not None:
            groups = np.require(groups,np.int64,('C','A'))
            if not 0 <= face < len(groups):
                return False
        if objects is not None:
            objects = np.require(objects,np.int64,('C','A'))
            if objects.shape != groups.shape:
                return False
        region = Region(face,groups.ctypes.data if groups is not None else None,
                        objects.ctypes.data if objects is not None else None,len(groups) if groups is not None else 0,
                        permitted.ctypes.data if permitted is not None else None,opacity,ink)
        solve(alpha,value,len(alpha),ids.ctypes.data,len(ids),owners.ctypes.data,owners.itemsize==8,byref(region))
        return True

    return apply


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
def material_crease_angles_kernel():
    from ctypes import c_bool, c_float, c_size_t
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_material_crease_angles_v1',None)
    if solve is None:
        return None
    triangles = np.ctypeslib.ndpointer(dtype=np.float32,ndim=3,flags=('C_CONTIGUOUS','ALIGNED'))
    normals = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    objects = np.ctypeslib.ndpointer(dtype=np.int64,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    vector = np.ctypeslib.ndpointer(dtype=np.float32,shape=(3,),flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [triangles,normals,objects,c_size_t,vector,c_float,output]
    solve.restype = c_bool

    def creases(positions,axes,object_ids,low,tolerance,result):
        count = len(positions)
        if (positions.shape!=(count,3,3) or axes.shape!=(count,3) or low.shape!=(3,)
                or any(array.dtype!=np.float32 for array in (positions,axes,low))
                or object_ids.shape!=(count,) or object_ids.dtype.kind!='i' or result.shape!=(count,3)):
            return False
        positions,axes,low = (np.require(array,requirements=('C','A')) for array in (positions,axes,low))
        object_ids = np.require(object_ids,np.int64,('C','A'))
        return solve(positions,axes,object_ids,count,low,tolerance,result)

    return creases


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


@lru_cache(maxsize=1)
def uv_gutter_kernel():
    from ctypes import POINTER, Structure, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_extend_uv_gutter_v1',None)
    if solve is None:
        return None

    class Atlas(Structure):
        _fields_ = [('pixels',c_void_p),('channels',c_size_t)]

    owners = np.ctypeslib.ndpointer(dtype=np.int32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    mask = np.ctypeslib.ndpointer(dtype=np.bool_,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    solve.argtypes = [owners,mask,mask,mask,c_size_t,c_size_t,c_size_t,POINTER(Atlas),c_size_t]
    solve.restype = None

    def extend(owner,allowed,protected,conflict,shape,radius,buffers):
        height,width = shape
        count = width*height
        if owner.dtype!=np.int32 or any(a.shape!=(count,) or not a.flags.c_contiguous
                                        for a in (owner,allowed,protected,conflict)):
            return False
        if any(a.dtype!=np.uint8 or a.ndim!=2 or len(a)!=count or not a.flags.carray for a in buffers):
            return False
        if any(np.may_share_memory(a,b) for i,a in enumerate(buffers) for b in buffers[:i]):
            return False
        atlases = (Atlas*len(buffers))(*(Atlas(a.ctypes.data,a.shape[1]) for a in buffers))
        solve(owner,allowed,protected,conflict,width,height,radius,atlases,len(buffers))
        return True

    return extend


@lru_cache(maxsize=1)
def fill_geometry_kernel():
    from ctypes import c_size_t, c_void_p
    import numpy as np

    library = native_paint_library()
    project = getattr(library,'arachne_fill_geometry_v1',None)
    weight_axes = getattr(library,'arachne_fill_axis_weights_v1',None)
    normalize = getattr(library,'arachne_normalize_fill_weights_v1',None)
    read_axis = getattr(library,'arachne_fill_axis_samples_v1',None)
    if any(fn is None for fn in (project,weight_axes,normalize,read_axis)):
        return None
    project.argtypes = [c_void_p,c_void_p,c_size_t,*([c_void_p]*4),c_size_t,c_void_p,c_size_t,*([c_void_p]*4)]
    project.restype = None
    weight_axes.argtypes = [c_void_p,c_void_p,c_void_p,c_size_t,c_void_p,c_void_p,c_void_p,c_size_t,c_void_p,c_void_p,c_size_t]
    weight_axes.restype = None
    normalize.argtypes = [c_void_p,c_void_p,c_size_t]
    normalize.restype = None
    read_axis.argtypes = [c_void_p,c_void_p,c_void_p,c_size_t,c_size_t,*([c_void_p]*5)]
    read_axis.restype = c_size_t

    def pointer(array):
        return None if array is None else array.ctypes.data

    def frame(surface,geometry,ids,basis,scale,blend,normal_map):
        shading,gradients,tangents,handed = geometry
        triangles,positions,owners = surface.target_triangles,surface.xyz,surface.owner
        fields = (triangles,positions,shading,gradients)
        if normal_map:
            fields += (tangents,handed)
        center = (surface.high+surface.low)*.5
        if (owners.dtype!=np.int32 or not owners.flags.carray or center.dtype!=np.float32
                or any(a.dtype!=np.float32 or not a.flags.c_contiguous for a in fields)):
            return None
        ids = np.require(ids,np.intp,('C','A'))
        count = len(ids)
        points,normals,weights = (np.empty((count,3),np.float32) for _ in range(3))
        tangent,bitangent = (np.empty_like(normals),np.empty_like(normals)) if normal_map else (None,None)
        project(pointer(positions),pointer(owners),len(positions),pointer(triangles),pointer(gradients),pointer(shading),
                pointer(tangents if normal_map else None),len(triangles),pointer(ids),count,pointer(center),
                pointer(points),pointer(normals),pointer(tangent))
        # Keep the existing platform's matrix rounding and SIMD power path.
        coordinates = (points @ basis)/(max(np.max(surface.high-surface.low),1e-12)*scale)
        normals = normals @ basis
        if normal_map:
            tangent = tangent @ basis
        confidence = np.empty_like(weights) if blend else None
        weight_axes(pointer(normals),pointer(weights),pointer(confidence),count,pointer(tangent),pointer(bitangent),
                    pointer(owners),len(positions),pointer(ids),pointer(handed if normal_map else None),len(triangles))
        if confidence is not None:
            weights **= 1/blend
            normalize(pointer(weights),pointer(confidence),count)
        buffers = [np.empty(count,dtype) for dtype in (np.intp,np.float64,np.float64,np.float64,np.float32)]
        workspace = [pointer(a) for a in buffers]

        def axis(index):
            used = read_axis(pointer(normals),pointer(coordinates),pointer(weights),count,index,*workspace)
            return tuple(a[:used] for a in buffers)

        return tangent,bitangent,axis

    return frame


@lru_cache(maxsize=1)
def fill_plane_kernel():
    from ctypes import c_bool, c_size_t, c_uint8, c_void_p
    import numpy as np

    library = native_paint_library()
    accumulate = getattr(library,'arachne_accumulate_fill_plane_v1',None)
    finish = getattr(library,'arachne_finish_fill_plane_v1',None)
    if accumulate is None or finish is None:
        return None
    values = np.ctypeslib.ndpointer(dtype=np.float32,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    ids = np.ctypeslib.ndpointer(dtype=np.intp,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    accumulate.argtypes = [values,c_size_t,c_size_t,ids,c_size_t,*([c_void_p]*7),c_size_t,c_uint8]
    accumulate.restype = None
    finish.argtypes = [values,c_void_p,c_size_t,c_size_t,c_bool]
    finish.restype = None

    def add(target,indices,weight,field,alpha,coverage,axis,sign,tangent,bitangent):
        channels = 1 if target.ndim==1 else 3
        if field.shape!=(len(indices),)+target.shape[1:]:
            return False
        inputs = (weight,field,alpha,tangent,bitangent)
        if any(item is not None and item.dtype not in (np.float32,np.float64) for item in inputs):
            return False
        contiguous = [None if item is None else np.require(item,requirements=('C','A')) for item in inputs]
        pointers = [None if item is None else item.ctypes.data for item in contiguous]
        precision = sum(1<<i for i,item in enumerate(contiguous) if item is not None and item.itemsize==8)
        accumulate(target,len(target),channels,indices,len(indices),*pointers[:3],
                   None if coverage is None else coverage.ctypes.data,
                   None if sign is None else sign.ctypes.data,*pointers[3:],axis,precision)
        return True

    def finalize(target,coverage,normal):
        finish(target,None if coverage is None else coverage.ctypes.data,len(target),1 if target.ndim==1 else 3,normal)

    return add,finalize


@lru_cache(maxsize=1)
def material_document_sampler():
    from ctypes import c_bool, c_size_t, c_ssize_t, c_uint8, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_sample_material_document_v1', None)
    if solve is None:
        return None
    table = np.ctypeslib.ndpointer(dtype=np.float32,shape=(256,),flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [c_void_p,c_ssize_t,c_size_t,c_size_t,c_void_p,c_void_p,c_size_t,c_uint8,
                      c_bool,table,table,output,output,c_bool]
    solve.restype = None

    def sample(image,u,v,repeat,color,linear,scalar):
        if (image.dtype!=np.uint8 or image.shape[2:]!=(4,) or min(image.shape[:2])<1
                or image.strides[1:]!=(4,1)):
            return None
        axes = material_texture_axes(u,v)
        if axes is None:
            return None
        u,v,flags = axes
        height,width = image.shape[:2]
        texels = np.empty(len(u) if scalar else (len(u),3),dtype=np.float32)
        alpha = np.empty(len(u),dtype=np.float32)
        solve(image.ctypes.data,image.strides[0],width,height,u.ctypes.data,v.ctypes.data,len(u),
              flags,repeat,color,linear,texels,alpha,scalar)
        return texels,alpha

    return sample


@lru_cache(maxsize=1)
def _stroke_staging_types():
    from ctypes import Structure, c_double, c_size_t, c_void_p
    frame_type = c_size_t*6
    offset_type = c_double*2

    class Samples(Structure):
        _fields_ = [('texels',c_void_p),('alpha',c_void_p),('color',c_void_p)]

    return frame_type,offset_type,Samples


def _stroke_staging_arrays(count,wide=False):
    import numpy as np
    ids = np.empty(count,dtype=np.int32)
    opacity = np.empty(count,dtype=np.float32)
    color = np.empty((count,3),dtype=np.float64 if wide else np.float32)
    return ids,opacity,color


def _stroke_staging_inputs(targets,coverage):
    import numpy as np
    return (targets.dtype==np.int32 and coverage.dtype==np.float32 and targets.ndim==1 and
            coverage.shape==targets.shape and all(a.flags.c_contiguous and a.flags.aligned for a in (targets,coverage)))


@lru_cache(maxsize=1)
def clone_staging_kernel():
    from ctypes import POINTER, byref, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_stage_clone_v1',None)
    if solve is None:
        return None
    frame_type,offset_type,Samples = _stroke_staging_types()
    solve.argtypes = [frame_type,offset_type,c_void_p,c_void_p,c_size_t,
                      c_void_p,c_void_p,c_void_p,c_void_p,c_size_t,POINTER(Samples)]
    solve.restype = c_size_t

    def stage(frame,offset,targets,coverage,affected,active,source):
        if not _stroke_staging_inputs(targets,coverage):
            return None
        if source is None:
            alpha,color = active
            if (affected.dtype!=np.int32 or affected.ndim!=1 or
                    alpha.shape!=affected.shape or color.shape!=(len(affected),3) or
                    alpha.dtype!=np.float32 or color.dtype!=np.float32 or
                    not all(a.flags.c_contiguous and a.flags.aligned for a in (affected,alpha,color))):
                return None
            original = (None,affected.ctypes.data,alpha.ctypes.data,color.ctypes.data,len(affected))
        else:
            if (source.shape!=(frame[0]*frame[1],4) or source.dtype!=np.float32 or
                    not source.flags.c_contiguous or not source.flags.aligned):
                return None
            original = (source.ctypes.data,None,None,None,0)
        ids,opacity,premult = _stroke_staging_arrays(len(targets))
        buffers = Samples(ids.ctypes.data,opacity.ctypes.data,premult.ctypes.data)
        count = solve(frame_type(*frame),offset_type(*offset),targets.ctypes.data,coverage.ctypes.data,
                      len(targets),*original,byref(buffers))
        return (ids[:count],opacity[:count],premult[:count])

    return stage


@lru_cache(maxsize=1)
def clone_writeback_kernel():
    from ctypes import c_bool, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_apply_clone_batch_v2',None)
    if solve is None:
        return None
    ids = np.ctypeslib.ndpointer(dtype=np.int32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    alpha = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    rgb = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    opacity = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    solve.argtypes = [ids,alpha,rgb,c_size_t,ids,opacity,c_void_p,c_size_t,c_bool,c_bool]
    solve.restype = None

    def apply(affected,alpha,premult,targets,opacity,color,preserve):
        size,count = len(affected),len(targets)
        if (targets.dtype!=np.int32 or affected.dtype!=np.int32 or
                alpha.shape!=(size,) or premult.shape!=(size,3) or
                opacity.shape!=(count,) or color.shape!=(count,3) or
                any(item.dtype!=np.float32 for item in (alpha,premult,opacity)) or
                color.dtype not in (np.float32,np.float64) or
                not all(item.flags.carray for item in (affected,alpha,premult,targets,opacity,color))):
            return False
        solve(affected,alpha,premult,size,targets,opacity,color.ctypes.data,count,preserve,color.dtype==np.float64)
        return True

    return apply


@lru_cache(maxsize=1)
def clone_sampling_kernel():
    from ctypes import c_size_t, c_ssize_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_sample_clone_source_v1', None)
    if solve is None:
        return None
    coordinates = np.ctypeslib.ndpointer(dtype=np.float64, ndim=1, flags=('C_CONTIGUOUS','ALIGNED'))
    pixels = np.ctypeslib.ndpointer(dtype=np.float32, ndim=2, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [c_void_p,c_ssize_t,c_size_t,c_size_t,coordinates,coordinates,c_size_t,c_void_p,pixels]
    solve.restype = None

    def sample(source, height, width, u, v, decode=None):
        dtype = np.uint8 if decode is not None else np.float32
        shape = (height,width,4) if decode is not None else (height*width,4)
        if (source.shape != shape or source.dtype != dtype or
                source.strides[-2:] != (source.itemsize*4,source.itemsize) or not source.flags.aligned):
            return None
        if u.dtype != np.float64 or v.dtype != np.float64 or u.shape != v.shape or u.ndim != 1:
            return None
        if decode is not None and (decode.dtype != np.float32 or decode.shape != (256,)):
            return None
        pitch = source.strides[0] if decode is not None else source.strides[0]*width
        table = np.require(decode,requirements=('C','A')) if decode is not None else None
        u = np.require(u,np.float64,('C','A'))
        v = np.require(v,np.float64,('C','A'))
        result = np.empty((len(u),4),dtype=np.float32)
        solve(source.ctypes.data,pitch,width,height,u,v,len(u),None if table is None else table.ctypes.data,result)
        return result[:,3], result[:,:3]

    return sample


@lru_cache(maxsize=1)
def _repair_image_type():
    from ctypes import Structure, c_size_t, c_ssize_t, c_void_p

    class Image(Structure):
        _fields_ = [('pixels',c_void_p),('pitch',c_ssize_t),('width',c_size_t),('height',c_size_t),('decode',c_void_p)]

        @classmethod
        def from_arrays(cls,pixels,table):
            height,width = pixels.shape[:2]
            return cls(pixels.ctypes.data,pixels.strides[0],width,height,table.ctypes.data)

    return Image


@lru_cache(maxsize=1)
def repair_staging_kernel():
    from ctypes import POINTER, byref, c_bool, c_double, c_size_t, c_void_p
    import numpy as np

    library = native_paint_library()
    heal = getattr(library,'arachne_stage_heal_v1',None)
    if heal is None:
        return None
    tone = library.arachne_healing_correction_v1
    spot = library.arachne_stage_spot_repair_v1
    Image = _repair_image_type()
    frame_type,offset_type,Samples = _stroke_staging_types()
    tone.argtypes = [POINTER(Image),POINTER(Image),offset_type,c_double,c_void_p,c_size_t,c_void_p]
    tone.restype = c_bool
    batch = [c_void_p,c_void_p,c_size_t,POINTER(Samples)]
    heal.argtypes = [POINTER(Image),POINTER(Image),frame_type,offset_type,c_void_p,*batch]
    heal.restype = c_size_t
    spot.argtypes = [POINTER(Image),frame_type,c_double,c_void_p,c_size_t,*batch]
    spot.restype = c_size_t

    def stage(frame,stroke,targets,coverage,source,backdrop,occupied):
        foreground = _packed_repair_source(*source)
        if foreground is None or not _stroke_staging_inputs(targets,coverage):
            return None
        image = Image.from_arrays(*foreground)
        spec = stroke['clone']
        wide = False
        if spec['kind']=='heal':
            background = _packed_repair_source(*backdrop)
            if background is None:
                return None
            target = Image.from_arrays(*background)
            offset = offset_type(*spec['offset'])
            stamps = np.array([point[:2] for point in stroke['stamps']],dtype=np.float64)
            correction = np.empty(3,dtype=np.float32)
            wide = not tone(byref(image),byref(target),offset,stroke['radius'],
                            stamps.ctypes.data,len(stamps),correction.ctypes.data)
            call = heal
            args = (byref(image),byref(target),frame_type(*frame),offset,None if wide else correction.ctypes.data)
        else:
            occupied = np.require(occupied,np.int32,('C','A'))
            call = spot
            args = (byref(image),frame_type(*frame),stroke['radius'],occupied.ctypes.data,len(occupied))
        ids,opacity,premult = _stroke_staging_arrays(len(targets),wide)
        outputs = Samples(ids.ctypes.data,opacity.ctypes.data,premult.ctypes.data)
        count = call(*args,targets.ctypes.data,coverage.ctypes.data,len(targets),byref(outputs))
        return ids[:count],opacity[:count],premult[:count]

    return stage


@lru_cache(maxsize=1)
def heal_tone_kernel():
    from ctypes import POINTER, byref, c_bool, c_double, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_heal_tone_v1',None)
    if solve is None:
        return None
    Image = _repair_image_type()

    offset_type = c_double*2
    coordinates = np.ctypeslib.ndpointer(dtype=np.float64,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    weights = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [POINTER(Image),POINTER(Image),POINTER(offset_type),c_void_p,c_bool,
                      coordinates,coordinates,c_size_t,weights,c_void_p]
    solve.restype = None

    def bind(source,backdrop,offset,correction):
        foreground,background = (_packed_repair_source(*image) for image in (source,backdrop))
        if (foreground is None or background is None or correction.shape!=(3,) or
                correction.dtype not in (np.float32,np.float64)):
            return None
        shift = offset_type(*offset)
        correction = np.require(correction,requirements=('C','A'))
        wide = correction.dtype==np.float64

        def sample(u,v):
            if u.dtype!=np.float64 or v.dtype!=np.float64 or u.ndim!=1 or u.shape!=v.shape:
                return None
            u = np.require(u,requirements=('C','A'))
            v = np.require(v,requirements=('C','A'))
            alpha = np.empty(len(u),dtype=np.float32)
            color = np.empty((len(u),3),dtype=correction.dtype)
            solve(byref(Image.from_arrays(*foreground)),byref(Image.from_arrays(*background)),byref(shift),correction.ctypes.data,wide,
                  u,v,len(u),alpha,color.ctypes.data)
            return alpha,color

        return sample

    return bind


def _packed_repair_source(pixels,decode):
    import numpy as np

    if (pixels.shape[2:]!=(4,) or pixels.dtype!=np.uint8 or min(pixels.shape[:2])<1 or
            pixels.strides[1:]!=(4,1) or decode.dtype!=np.float32 or decode.shape!=(256,)):
        return None
    return pixels,np.require(decode,requirements=('C','A'))


@lru_cache(maxsize=1)
def spot_repair_kernel():
    from ctypes import c_double, c_size_t, c_ssize_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_spot_repair_v1',None)
    if solve is None:
        return None
    coordinates = np.ctypeslib.ndpointer(dtype=np.float64,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    weights = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    colors = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [c_void_p,c_ssize_t,c_size_t,c_size_t,c_void_p,c_void_p,c_size_t,c_size_t,c_double,
                      coordinates,coordinates,c_size_t,weights,colors]
    solve.restype = None

    def bind(pixels,decode,occupied,radius):
        source = _packed_repair_source(pixels,decode)
        if source is None or occupied.ndim!=2 or occupied.dtype!=np.bool_ or not occupied.flags.carray:
            return None
        pixels,table = source
        height,width = pixels.shape[:2]
        mask_h,mask_w = occupied.shape

        def sample(u,v):
            if u.dtype!=np.float64 or v.dtype!=np.float64 or u.ndim!=1 or u.shape!=v.shape:
                return None
            u = np.require(u,requirements=('C','A'))
            v = np.require(v,requirements=('C','A'))
            alpha = np.empty(len(u),dtype=np.float32)
            premult = np.empty((len(u),3),dtype=np.float32)
            solve(pixels.ctypes.data,pixels.strides[0],width,height,table.ctypes.data,occupied.ctypes.data,
                  mask_w,mask_h,radius,u,v,len(u),alpha,premult)
            return alpha,premult

        return sample

    return bind


@lru_cache(maxsize=1)
def bilinear_sampling_kernel():
    from ctypes import c_size_t
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_sample_bilinear_v1', None)
    if solve is None:
        return None
    image = np.ctypeslib.ndpointer(dtype=np.float32, ndim=3, flags=('C_CONTIGUOUS','ALIGNED'))
    coordinates = np.ctypeslib.ndpointer(dtype=np.float64, ndim=1, flags=('C_CONTIGUOUS','ALIGNED'))
    pixels = np.ctypeslib.ndpointer(dtype=np.float32, ndim=2, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    flags = np.ctypeslib.ndpointer(dtype=np.bool_, ndim=1, flags=('C_CONTIGUOUS','WRITEABLE'))
    solve.argtypes = [image,c_size_t,c_size_t,coordinates,coordinates,c_size_t,pixels,flags]
    solve.restype = None

    def bind(raw):
        height,width,_ = raw.shape
        source = np.require(raw,np.float32,('C','A'))
        def sample(u,v):
            u = np.require(u,np.float64,('C','A'))
            v = np.require(v,np.float64,('C','A'))
            result = np.empty((len(u),4),dtype=np.float32)
            occupied = np.empty(len(u),dtype=np.bool_)
            solve(source,width,height,u,v,len(u),result,occupied)
            return result,occupied
        return sample

    return bind


@lru_cache(maxsize=1)
def image_gradient_kernels():
    from ctypes import POINTER, Structure, byref, c_bool, c_double, c_float, c_size_t, c_void_p
    import numpy as np

    library = native_paint_library()
    color = getattr(library,'arachne_image_gradient_v1',None)
    mask = getattr(library,'arachne_mask_gradient_v1',None)
    if color is None or mask is None:
        return None

    raster = c_size_t*4
    axes_type = c_double*4
    space_type = c_double*6
    stops_type = (c_float*4)*2
    indices = np.ctypeslib.ndpointer(dtype=np.intp,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    weights = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    pixels = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))

    class Selection(Structure):
        _fields_ = [('data',c_void_p),('width',c_size_t),('height',c_size_t),
                    ('left',c_size_t),('bottom',c_size_t)]

    color.argtypes = [raster,raster,axes_type,c_bool,stops_type,POINTER(space_type),
                      POINTER(Selection),c_void_p,indices,pixels]
    color.restype = c_size_t
    mask.argtypes = [raster,axes_type,c_bool,c_float,c_float,c_float,indices,c_size_t,
                     c_void_p,c_void_p,c_void_p,weights]
    mask.restype = None

    def shading(grid,gradient,first,last,transform,selection):
        grid = raster(*grid)
        axes = axes_type(*gradient['start'],*gradient['end'])
        radial = gradient['kind']=='radial'
        stops = stops_type((c_float*4)(*first),(c_float*4)(*last))
        space = None if transform is None else byref(space_type(*transform))
        tile = None
        selected = None
        if selection is not None:
            bottom,_,left,_,tile = selection
            tile = np.require(tile,np.uint8,('C','A'))
            height,width = tile.shape
            selected = Selection(tile.ctypes.data,width,height,left,bottom)

        def sample(bounds,coverage=None):
            row0,row1,col0,col1 = bounds
            capacity = (row1-row0)*(col1-col0)
            ids = np.empty(capacity,dtype=np.intp)
            output = np.empty((capacity,4),dtype=np.float32)
            if coverage is not None:
                coverage = np.require(coverage,np.float32,('C','A'))
            selection = byref(selected) if tile is not None else None
            used = color(grid,raster(*bounds),axes,radial,stops,space,selection,
                         coverage.ctypes.data if coverage is not None else None,ids,output)
            return ids[:used],output[:used]

        return sample

    def fill(grid,gradient,base,first,last,ids,coords,coverage,result):
        ids = np.require(ids,np.intp,('C','A'))
        if coords is None:
            u = v = None
        else:
            u,v = (np.require(axis,np.float64,('C','A')) for axis in coords)
        if coverage is not None:
            coverage = np.require(coverage,np.float32,('C','A'))
        mask(raster(*grid),axes_type(*gradient['start'],*gradient['end']),
             gradient['kind']=='radial',base,first,last,ids,len(ids),
             u.ctypes.data if u is not None else None,v.ctypes.data if v is not None else None,
             coverage.ctypes.data if coverage is not None else None,result)

    return shading,fill


@lru_cache(maxsize=1)
def byte_mask_blur_kernel():
    from ctypes import c_float, c_size_t, c_ssize_t
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_blur_byte_mask_v1',None)
    if solve is None:
        return None
    mask = np.ctypeslib.ndpointer(dtype=np.uint8,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.uint8,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [mask,c_size_t,c_size_t,c_ssize_t,c_ssize_t,c_float,output]
    solve.restype = None

    def blur(source,radius,offset=(0,0)):
        source = np.require(source,np.uint8,('C','A'))
        result = np.zeros(source.shape,dtype=np.uint8)
        if source.size:
            height,width = source.shape
            solve(source,width,height,*offset,radius,result)
        return result

    return blur


@lru_cache(maxsize=1)
def path_selection_kernel():
    from ctypes import c_size_t
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_path_selection_v1',None)
    if solve is None:
        return None
    points = np.ctypeslib.ndpointer(dtype=np.float64,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    mask = np.ctypeslib.ndpointer(dtype=np.uint8,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [points,c_size_t,c_size_t,mask]
    solve.restype = None

    def raster(vertices,side):
        vertices = np.require(vertices,np.float64,('C','A'))
        if vertices.ndim!=2 or vertices.shape[1]!=2 or len(vertices)<2:
            raise ValueError('路径至少需要两个有效顶点')
        result = np.zeros((side,side),dtype=np.uint8)
        solve(vertices,len(vertices),side,result)
        return result

    return raster


@lru_cache(maxsize=1)
def selection_mask_kernels():
    from ctypes import c_float, c_size_t, c_uint8, c_void_p, create_string_buffer
    import numpy as np

    library = native_paint_library()
    encode = getattr(library,'arachne_selection_outline_v1',None)
    merge = getattr(library,'arachne_combine_selection_v1',None)
    smooth = getattr(library,'arachne_smooth_selection_v1',None)
    if encode is None or merge is None or smooth is None:
        return None
    mask = np.ctypeslib.ndpointer(dtype=np.uint8,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.uint8,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    encode.argtypes = [mask,c_size_t,c_size_t,c_size_t,c_void_p,c_size_t]
    encode.restype = c_size_t
    merge.argtypes = [mask,c_void_p,c_size_t,c_uint8,output]
    merge.restype = None
    smooth.argtypes = [output,c_size_t,c_float]
    smooth.restype = None
    operations = {name:i for i,name in enumerate(('add','subtract','intersect','subtractCoverage','invert'))}

    def outline(pixels,top,left):
        pixels = np.require(pixels,np.uint8,('C','A'))
        # Each of the 513 lines in each direction can contain up to 256
        # alternating runs. Even three-digit coordinates need only 12 bytes.
        capacity = 512*513*12
        path = create_string_buffer(capacity)
        used = encode(pixels,len(pixels),top,left,path,capacity)
        if not used:
            raise RuntimeError('无法生成选区轮廓')
        return path[:used].decode('ascii')

    def combine(base,b,operation):
        base = np.require(base,np.uint8,('C','A'))
        if b is None and operation!='invert':
            raise ValueError('缺少要合并的选区')
        if b is not None:
            b = np.require(b,np.uint8,('C','A'))
            if b.shape != base.shape:
                raise ValueError('选区尺寸不一致')
        result = np.zeros(base.shape,dtype=np.uint8)
        merge(base,b.ctypes.data if b is not None else None,base.size,operations[operation],result)
        return result

    def soften(pixels,radius):
        pixels = np.require(pixels,np.uint8,('C','A','W'))
        smooth(pixels,len(pixels),radius)
        return pixels

    return outline,combine,soften


@lru_cache(maxsize=1)
def document_png_kernels():
    from ctypes import byref, c_bool, c_char_p, c_size_t, c_ssize_t, c_uint8, c_uint32, c_void_p, string_at
    import numpy as np
    from image_color_spaces import GRAY_SPACES, PROFILED_SPACES, profile_bytes

    library = native_paint_library()
    encode = getattr(library,'arachne_encode_document_png_v1',None)
    decode = getattr(library,'arachne_decode_gray_selection_png_v2',None)
    if encode is None or decode is None:
        return None
    release = library.arachne_free_document_png_v1
    output = np.ctypeslib.ndpointer(dtype=np.uint8,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    crop_type = c_uint32*4
    encode.argtypes = [c_void_p,c_ssize_t,c_uint32,c_uint32,c_uint8,c_uint8,c_char_p,c_size_t,c_void_p]
    encode.restype = c_void_p
    release.argtypes = [c_void_p,c_size_t]
    release.restype = None
    decode.argtypes = [c_char_p,c_size_t,c_uint32,crop_type,c_uint32,output]
    decode.restype = c_bool

    def save(pixels,space=None):
        pixels = np.asarray(pixels,dtype=np.uint8)
        if pixels.ndim!=2 and (pixels.ndim!=3 or pixels.shape[2] not in (2,3,4)):
            raise ValueError('PNG 像素格式无效')
        height,width = pixels.shape[:2]
        components = pixels.shape[2] if pixels.ndim==3 else 1
        expected = (components,1) if pixels.ndim==3 else (1,)
        if pixels.strides[1:]!=expected:
            pixels = np.ascontiguousarray(pixels)
        format = 5 if space in GRAY_SPACES and components==4 else components
        tag = 1 if space=='srgb' else 2 if space=='linear' else 0
        profile = profile_bytes(space) if space in PROFILED_SPACES else b''
        length = c_size_t()
        address = encode(pixels.ctypes.data,pixels.strides[0],width,height,format,tag,profile,len(profile),byref(length))
        if not address:
            raise ValueError('无法编码 PNG')
        try:
            return string_at(address,length.value)
        finally:
            release(address,length.value)

    def load(file,size,crop=None,*,resize=None):
        left,top,width,height = crop or (0,0,size,size)
        if not (0<=left<left+width<=size and 0<=top<top+height<=size):
            raise ValueError('选区覆盖图读取区域超出画布')
        if resize is not None and (crop is not None or not 0<resize<=size):
            raise ValueError('选区覆盖图重采样尺寸无效')
        raw = Path(file).read_bytes()
        dimensions = (resize,resize) if resize is not None else (height,width)
        pixels = np.zeros(dimensions,dtype=np.uint8)
        resized = resize if resize is not None and resize!=size else 0
        if not decode(raw,len(raw),size,crop_type(left,top,width,height),resized,pixels):
            raise ValueError('选区覆盖图格式无效')
        return pixels

    return save,load


def write_mesh_png(file, pixels):
    kernels = document_png_kernels()
    if kernels is None:
        raise ValueError('网格贴图写出需要新版 Rust 内核，请重新构建原生库或更新桌面版')
    Path(file).write_bytes(kernels[0](pixels))


@lru_cache(maxsize=1)
def mesh_mask_png_kernel():
    from ctypes import POINTER, byref, c_char_p, c_size_t, c_uint8, c_void_p, string_at

    library = native_paint_library()
    extract = getattr(library, 'arachne_extract_mesh_mask_png_v1', None)
    if extract is None:
        return None
    release = library.arachne_free_document_png_v1
    rgb = c_uint8 * 3
    extract.argtypes = [c_char_p, c_size_t, c_uint8, POINTER(rgb), POINTER(c_size_t), POINTER(c_uint8)]
    extract.restype = c_void_p
    release.argtypes = [c_void_p, c_size_t]
    release.restype = None
    modes = {'id':0, 'cavity':1, 'convex':2, 'concave':3}

    def mask(file, mode, color):
        path = str(file).encode('utf-8')
        target = rgb(*bytes.fromhex(color[1:])) if mode == 'id' else rgb()
        length, status = c_size_t(), c_uint8()
        address = extract(path, len(path), modes[mode], byref(target), byref(length), byref(status))
        if not address:
            if status.value == 2:
                raise ValueError('所选 ID 在贴图内没有有效像素')
            if status.value == 3:
                raise ValueError('无法写出网格蒙版 PNG')
            raise ValueError('无法读取网格贴图 PNG')
        try:
            return string_at(address, length.value)
        finally:
            release(address, length.value)

    return mask


@lru_cache(maxsize=1)
def style_mask_planes_kernel():
    from ctypes import c_double, c_float, c_size_t, c_ssize_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_prepare_style_masks_v1',None)
    if solve is None:
        return None
    bounds_type = c_size_t*4
    image = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    solve.argtypes = [image,c_size_t,bounds_type,c_double,c_double,c_ssize_t,c_ssize_t,c_float,
                      c_void_p,c_void_p,c_void_p,c_void_p]
    solve.restype = None

    def prepare(buffer,size,bounds,inner,outer,shadow):
        top,bottom,left,right = bounds
        shape = (bottom-top,right-left)
        buffer = np.require(buffer,np.float32,('C','A'))
        planes = tuple(np.zeros(shape,dtype=np.uint8) if needed else None
                       for needed in (True,inner,outer,shadow is not None))
        if shadow is None:
            shadow = (0,0,0)
        solve(buffer,size,bounds_type(*bounds),inner,outer,*shadow,
              *(plane.ctypes.data if plane is not None else None for plane in planes))
        return planes

    return prepare


@lru_cache(maxsize=1)
def styled_image_tiles_kernel():
    from ctypes import POINTER, Structure, byref, c_double, c_float, c_size_t, c_uint32, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_style_image_tile_v1',None)
    if solve is None:
        return None

    rgb = c_float*3
    crop_type = c_size_t*4

    class Styles(Structure):
        _fields_ = [('fill',c_uint32),('start',rgb),('end',rgb),('edge',rgb),('shadow',rgb),
                    ('shadow_opacity',c_double)] + [
            (name,c_void_p) for name in ('gradient_x','gradient_y','mask','eroded','expanded','shade')]

    image = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    ids = np.ctypeslib.ndpointer(dtype=np.intp,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [image,c_size_t,crop_type,POINTER(Styles),c_size_t,c_size_t,ids,output]
    solve.restype = c_size_t

    def bind(buffer,size,bounds,gradient,tint,edge,shadow,opacity,masks):
        buffer = np.require(buffer,np.float32,('C','A'))
        crop = crop_type(*bounds)
        width = bounds[3]-bounds[2]
        start,end,gx,gy = gradient if gradient is not None else (tint,None,None,None)
        inputs = [np.require(axis,np.float64,('C','A')) if axis is not None else None for axis in (gx,gy)]
        inputs.extend(np.require(mask,np.uint8,('C','A')) if mask is not None else None for mask in masks)
        fill = 2 if gradient is not None else int(tint is not None)
        colors = [rgb(*values) if values is not None else rgb() for values in (start,end,edge,shadow)]

        def sample(row0,row1):
            capacity = (row1-row0)*width
            indices = np.empty(capacity,dtype=np.intp)
            pixels = np.empty((capacity,4),dtype=np.float32)
            styles = Styles(fill,*colors,opacity,*(item.ctypes.data if item is not None else None for item in inputs))
            used = solve(buffer,size,crop,byref(styles),row0,row1,indices,pixels)
            return indices[:used],pixels[:used]

        return sample

    return bind


def packed_warp_array(parameters,knots):
    import numpy as np

    parameters = np.require(parameters,np.float64,('C','A')).ravel()
    nu,nv = knots
    if nu or nv:
        valid = min(nu,nv)>=2 and parameters.size==nu+nv+32*(nu-1)*(nv-1)
    else:
        valid = parameters.size==9 or parameters.size%12==0
    if not valid:
        raise ValueError('图层变形系数尺寸无效')
    return parameters


@lru_cache(maxsize=1)
def image_warp_tiles_kernel():
    from ctypes import POINTER, Structure, byref, c_double, c_size_t
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_sample_image_warp_v1',None)
    if solve is None:
        return None

    class Frame(Structure):
        _fields_ = [(name,c_size_t) for name in ('size','raster','left','bottom')] + [
            (name,c_double) for name in ('width','height','cosine','sine','center_x','center_y')]

    image = np.ctypeslib.ndpointer(dtype=np.float32,ndim=3,flags=('C_CONTIGUOUS','ALIGNED'))
    coefficients = np.ctypeslib.ndpointer(dtype=np.float64,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    ids = np.ctypeslib.ndpointer(dtype=np.intp,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    pixels = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [image,c_size_t,c_size_t,POINTER(Frame),coefficients,
                      c_size_t,c_size_t,c_size_t,c_size_t,c_size_t,c_size_t,c_size_t,ids,pixels]
    solve.restype = c_size_t

    def bind(raw,parameters,frame,knots=(0,0)):
        height,width,_ = raw.shape
        raw = np.require(raw,np.float32,('C','A'))
        parameters = packed_warp_array(parameters,knots)
        nu,nv = knots
        frame = Frame(*frame)

        def sample(row0,row1,col0,col1):
            capacity = (row1-row0)*(col1-col0)
            indices = np.empty(capacity,dtype=np.intp)
            output = np.empty((capacity,4),dtype=np.float32)
            used = solve(raw,width,height,byref(frame),parameters,parameters.size,nu,nv,
                         row0,row1,col0,col1,indices,output)
            return indices[:used],output[:used]

        return sample

    return bind


@lru_cache(maxsize=1)
def warped_mask_mapping_kernel():
    from ctypes import POINTER, Structure, byref, c_double, c_size_t, c_void_p, sizeof
    import numpy as np

    library = native_paint_library()
    solve = getattr(library,'arachne_map_warped_mask_v1',None)
    apply = getattr(library,'arachne_replay_warped_mask_v1',None)
    if solve is None or apply is None:
        return None

    grid_type = c_size_t*4
    space_type = c_double*6

    class Parameters(Structure):
        _fields_ = [('data',POINTER(c_double)),('count',c_size_t),('nu',c_size_t),('nv',c_size_t)]

    class Step(Structure):
        _fields_ = [('frame',space_type),('placement',space_type),
                    ('inverse',Parameters),('forward',Parameters)]

    indices = np.ctypeslib.ndpointer(dtype=np.intp,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    coords = np.ctypeslib.ndpointer(dtype=np.float64,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    keys = np.ctypeslib.ndpointer(dtype=np.int32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    values = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    inputs = [grid_type,indices,c_size_t,space_type,space_type,c_void_p,c_size_t]
    solve.argtypes = [*inputs,coords,coords]
    solve.restype = None
    apply.argtypes = [*inputs,grid_type,keys,values,values,c_size_t,output]
    apply.restype = None

    def bind(grid,current,steps):
        grid = grid_type(*grid)
        current = space_type(*current)
        # The descriptors borrow these arrays for the lifetime of project().
        buffers = []
        def descriptor(parameters,knots):
            array = packed_warp_array(parameters,knots)
            buffers.append(array)
            return Parameters(array.ctypes.data_as(POINTER(c_double)),array.size,*knots)
        native = (Step*len(steps))(*(Step(space_type(*frame),space_type(*placement),
                                         descriptor(*inverse),descriptor(*forward))
                                     for frame,placement,inverse,forward in steps))

        def arguments(ids,space,start):
            count = len(buffers)//2
            if not 0<=start<=count:
                raise ValueError('蒙版变形起点无效')
            ids = np.require(ids,np.intp,('C','A'))
            return grid,ids,len(ids),current,space_type(*space),byref(native,start*sizeof(Step)),count-start

        def project(ids,space,start):
            u,v = np.empty(len(ids),dtype=np.float64),np.empty(len(ids),dtype=np.float64)
            solve(*arguments(ids,space,start),u,v)
            return u,v

        def replay(ids,space,start,source,mask,result):
            apply(*arguments(ids,space,start),grid_type(*source),*sparse_mask_buffers(mask),result)

        return project,replay

    return bind


@lru_cache(maxsize=1)
def uv_selection_raster_kernel():
    from ctypes import POINTER, Structure, byref, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_raster_uv_regions_v1',None)
    if solve is None:
        return None

    class Frame(Structure):
        _fields_ = [(name,c_size_t) for name in ('raster','origin_x','origin_y','left','right','top','bottom')]

    solve.argtypes = [POINTER(Frame),c_void_p,c_size_t,c_void_p,c_size_t,c_void_p,c_size_t,c_void_p]
    solve.restype = None

    def rasterize(regions,raster,origin_x,origin_y,row0,row1,col0,col1):
        points = []
        rings = [0]
        groups = [0]
        for region in regions:
            for ring in region:
                if not ring:
                    return None
                points.extend(ring)
                rings.append(len(points))
            if groups[-1]==len(rings)-1:
                return None
            groups.append(len(rings)-1)
        vertices = np.array(points,dtype=np.float64)
        if vertices.shape!=(len(points),2) or not ((vertices>=0)&(vertices<=1)).all():
            return None
        rings = np.array(rings,dtype=np.uintp)
        groups = np.array(groups,dtype=np.uintp)
        frame = Frame(raster,origin_x,origin_y,col0,col1,row0,row1)
        output = np.zeros((row1-row0,col1-col0),dtype=np.bool_)
        solve(byref(frame),vertices.ctypes.data,len(vertices),rings.ctypes.data,len(rings)-1,
              groups.ctypes.data,len(groups)-1,output.ctypes.data)
        return output

    return rasterize


def _uv_selection_mask_array(mask,window,weighted):
    import numpy as np

    x0,x1,y0,y1 = window
    if mask.shape!=(y1-y0,x1-x0) or mask.dtype!=(np.uint8 if weighted else np.bool_):
        return None
    return np.require(mask,requirements=('C','A'))


@lru_cache(maxsize=1)
def uv_selection_coverage_kernels():
    from ctypes import POINTER, c_bool, c_double, c_float, c_size_t, c_void_p
    import numpy as np

    library = native_paint_library()
    read = getattr(library,'arachne_lookup_uv_coverage_v1',None)
    fill = getattr(library,'arachne_fill_uv_selection_v1',None)
    if read is None or fill is None:
        return None

    Frame, Rect, Window = c_size_t*6, c_double*4, c_size_t*4
    read.argtypes = [POINTER(Frame),POINTER(Rect),c_void_p,POINTER(Window),c_void_p,c_size_t,c_bool,c_bool,c_void_p]
    read.restype = None
    fill.argtypes = [c_size_t,c_size_t,POINTER(Window),c_void_p,c_void_p,c_bool,c_float,c_void_p,c_void_p,c_size_t]
    fill.restype = c_size_t

    def lookup(ids,rectangle,frame,selection):
        if ids.ndim!=1 or ids.dtype not in (np.int32,np.int64) or min(frame[:4])<=0:
            return None
        mask,window,weighted = selection
        data = _uv_selection_mask_array(mask,window,weighted) if mask is not None else None
        if mask is not None and data is None:
            return None
        ids = np.require(ids,requirements=('C','A'))
        result = np.empty(len(ids),dtype=np.float32 if weighted else np.bool_)
        read(Frame(*frame),Rect(*rectangle),data.ctypes.data if data is not None else None,Window(*window),
             ids.ctypes.data,len(ids),ids.itemsize==8,weighted,result.ctypes.data)
        return result

    def selected_pixels(width,height,allowed,selection,opacity):
        if width*height > np.iinfo(np.int32).max or allowed.dtype!=np.bool_ or allowed.shape!=(width*height,):
            return None
        mask,window,weighted = selection
        x0,x1,y0,y1 = window
        if not (0<=x0<=x1<=width and 0<=y0<=y1<=height):
            return None
        data = _uv_selection_mask_array(mask,window,weighted) if mask is not None else None
        if mask is not None and data is None:
            return None
        if allowed.strides==(0,) and allowed[0]:
            allowed = None
        else:
            allowed = np.require(allowed,requirements=('C','A'))
        args = (width,height,Window(*window),allowed.ctypes.data if allowed is not None else None,
                data.ctypes.data if data is not None else None,weighted,opacity)
        count = fill(*args,None,None,0)
        ids = np.empty(count,dtype=np.int32)
        values = np.empty(count,dtype=np.float32)
        if count:
            fill(*args,ids.ctypes.data,values.ctypes.data,count)
        return ids,values

    return lookup,selected_pixels


@lru_cache(maxsize=1)
def paint_selection_sampling_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_double, c_float, c_size_t, c_void_p
    import numpy as np

    library = native_paint_library()
    solve = getattr(library, 'arachne_sample_paint_selection_v1', None)
    transform_tile = getattr(library, 'arachne_transform_paint_selection_v1', None)
    prepare_transform = getattr(library,'arachne_prepare_paint_transform_v1',None)
    if solve is None or transform_tile is None or prepare_transform is None:
        return None

    floats = POINTER(c_float)

    class Frame(Structure):
        _fields_ = [(field,c_size_t) for field in
                    ('width','height','raster_width','raster_height','left','bottom')]

    class Plane(Structure):
        _fields_ = [('alpha',floats),('pixels',floats),('components',c_size_t),
                    ('out_alpha',floats),('out_pixels',floats)]

    class Transform(Structure):
        _fields_ = [('pivot',c_double*2),('offset',c_double*2),('scale',c_double*2),
                    ('cos',c_double),('sin',c_double),('nearest_bounds',c_double*4)]

    ids = np.ctypeslib.ndpointer(dtype=np.int32, ndim=1, flags=('C_CONTIGUOUS','ALIGNED'))
    coord = np.ctypeslib.ndpointer(dtype=np.float64, ndim=1, flags=('C_CONTIGUOUS','ALIGNED'))
    flags = np.ctypeslib.ndpointer(dtype=np.bool_, ndim=1, flags=('C_CONTIGUOUS','ALIGNED'))
    solve.argtypes = [POINTER(Frame),ids,flags,floats,c_size_t,coord,coord,c_size_t,
                      POINTER(Plane),c_size_t,flags]
    solve.restype = None
    Window = c_size_t * 4
    prepare_transform.argtypes = [POINTER(Frame),POINTER(Transform),ids,c_size_t,POINTER(floats),c_size_t,
                                  c_void_p,POINTER(Window),c_bool,flags,floats,POINTER(Window)]
    prepare_transform.restype = c_bool
    transform_tile.argtypes = [POINTER(Frame),POINTER(Transform),POINTER(Window),c_bool,
                               ids,flags,floats,c_size_t,c_void_p,POINTER(Plane),c_size_t,ids]
    transform_tile.restype = c_size_t

    def bind(bounds, affected, selected, paint, coverage, *, transform=None, allowed=None, linear=True, selection=None):
        if affected.dtype!=np.int32 or any(a.dtype!=np.float32 or p.dtype!=np.float32 for a,p in paint.values()):
            return None
        frame = Frame(*bounds)
        affected = np.require(affected,requirements=('C','A'))
        source = {name:(np.require(a,requirements=('C','A')),np.require(p,requirements=('C','A')))
                  for name,(a,p) in paint.items()}
        prepared = None
        if transform is not None:
            pivot,offset,scale,cos,sin,clip = transform
            affine = Transform((c_double*2)(*pivot),(c_double*2)(*offset),(c_double*2)(*scale),
                               cos,sin,(c_double*4)(*clip))
        if selection is not None:
            selection_mask,mask_window,weighted = selection
            if selection_mask is not None:
                x0,x1,y0,y1 = mask_window
                if (selection_mask.shape!=(y1-y0,x1-x0) or selection_mask.dtype not in (np.bool_,np.uint8)):
                    return None
                selection_mask = np.require(selection_mask,requirements=('C','A'))
            alphas = (floats*len(source))(*(a.ctypes.data_as(floats) for a,_ in source.values()))
            selected = np.empty(len(affected),dtype=np.bool_)
            coverage = np.empty(len(affected),dtype=np.float32) if weighted else None
            weights = coverage.ctypes.data_as(floats) if weighted else None
            window = Window()
            if not prepare_transform(byref(frame),byref(affine),affected,len(affected),alphas,len(alphas),
                                     selection_mask.ctypes.data if selection_mask is not None else None,
                                     Window(*mask_window),linear,selected,weights,window):
                return None,None,None,None
            prepared = (selected,coverage if weighted else selected,tuple(window))
        else:
            selected = np.require(selected,requirements=('C','A'))
            weights = None if coverage is None else np.require(coverage,np.float32,('C','A')).ctypes.data_as(floats)

        def allocate(count):
            result = {}
            planes = (Plane*len(source))()
            for index,(name,(alpha,pixels)) in enumerate(source.items()):
                components = pixels.shape[1]
                out_alpha = np.empty(count,dtype=np.float32)
                out_pixels = np.empty((count,components),dtype=np.float32)
                result[name] = out_alpha,out_pixels
                planes[index] = Plane(alpha.ctypes.data_as(floats),pixels.ctypes.data_as(floats),components,
                                      out_alpha.ctypes.data_as(floats),out_pixels.ctypes.data_as(floats))
            return result,planes

        if transform is not None:
            mask = (None if allowed.strides==(0,) and allowed[0] else np.require(allowed,requirements=('C','A')))

            def tile(x0,x1,y0,y1):
                count = (x1-x0)*(y1-y0)
                result,planes = allocate(count)
                destination = np.empty(count,dtype=np.int32)
                used = transform_tile(byref(frame),byref(affine),Window(x0,x1,y0,y1),linear,
                                      affected,selected,weights,len(affected),mask.ctypes.data if mask is not None else None,
                                      planes,len(source),destination)
                if used==count:
                    return destination,result
                return destination[:used].copy(),{name:(a[:used].copy(),v[:used].copy())
                                                  for name,(a,v) in result.items()}

            return (*prepared,tile) if prepared is not None else tile

        def sample(u, v):
            u = np.require(u,np.float64,('C','A'))
            v = np.require(v,np.float64,('C','A'))
            occupied = np.empty(len(u),dtype=np.bool_)
            result,planes = allocate(len(u))
            solve(byref(frame),affected,selected,weights,len(affected),u,v,len(u),planes,len(source),occupied)
            return occupied,result

        return sample

    return bind


@lru_cache(maxsize=1)
def paint_transform_writeback_kernel():
    from ctypes import POINTER, Structure, byref, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_merge_paint_transform_v1',None)
    if solve is None:
        return None

    class Plane(Structure):
        _fields_ = [('alpha',c_void_p),('pixels',c_void_p),('components',c_size_t)]

    class Source(Structure):
        _fields_ = [('ids',c_void_p),('count',c_size_t),('planes',POINTER(Plane))]

    class Output(Structure):
        _fields_ = [('alpha',c_void_p),('pixels',c_void_p)]

    solve.argtypes = [POINTER(Source),POINTER(Source),c_size_t,c_size_t,c_void_p,c_void_p,
                       c_void_p,POINTER(Output),c_size_t]
    solve.restype = c_size_t

    def writeback(ids,paint,tiles,selected,coverage):
        names = tuple(paint)
        components = tuple(paint[name][1].shape[1] for name in names)
        descriptors = []

        def source(indices,channels):
            count = len(indices)
            if indices.shape!=(count,) or indices.dtype!=np.int32 or not indices.flags.carray:
                return None
            planes = (Plane*len(names))()
            for n,(name,parts) in enumerate(zip(names,components)):
                a,v = channels[name]
                if (a.shape!=(count,) or v.shape!=(count,parts) or a.dtype!=np.float32 or v.dtype!=np.float32
                        or not a.flags.carray or not v.flags.carray):
                    return None
                planes[n] = Plane(a.ctypes.data,v.ctypes.data,parts)
            descriptors.append(planes)
            return Source(indices.ctypes.data,count,planes)

        original = source(ids,paint)
        incoming = [source(indices,planes) for indices,planes in tiles]
        if original is None or any(tile is None for tile in incoming):
            return None
        incoming = (Source*len(incoming))(*incoming)
        if selected is not None:
            selected = np.require(selected,np.bool_,('C','A'))
            coverage = np.require(coverage,np.float32,('C','A'))
        remove = selected.ctypes.data if selected is not None else None
        opacity = coverage.ctypes.data if selected is not None else None
        args = (byref(original),incoming,len(incoming),len(names),remove,opacity)
        count = solve(*args,None,None,0)
        result_ids = np.empty(count,dtype=np.int32)
        result = {name:(np.empty(count,dtype=np.float32),np.empty((count,parts),dtype=np.float32))
                  for name,parts in zip(names,components)}
        if count:
            outputs = (Output*len(names))(*(Output(a.ctypes.data,v.ctypes.data) for a,v in result.values()))
            solve(*args,result_ids.ctypes.data,outputs,count)
        return result_ids,result

    return writeback


@lru_cache(maxsize=1)
def spatial_stamp_index_kernel():
    from ctypes import POINTER, c_float, c_size_t, c_void_p
    import numpy as np

    library = native_paint_library()
    solve = getattr(library,'arachne_index_spatial_stamps_v2',None)
    span = getattr(library,'arachne_spatial_stamp_span_v2',None)
    gather = getattr(library,'arachne_bound_spatial_stamp_v2',None)
    if solve is None or span is None or gather is None:
        return None
    solve.argtypes = [c_void_p,c_size_t,c_void_p,c_size_t,c_void_p]
    solve.restype = None
    Span = c_size_t * 2
    span.argtypes = [c_void_p,c_size_t,c_float,c_float,POINTER(Span)]
    span.restype = None
    bounds = spatial_stamp_gather(gather)

    def index(atlas,ids):
        records = np.empty(len(ids),dtype=np.uint64)
        solve(atlas.ctypes.data,len(atlas),ids.ctypes.data,len(ids),records.ctypes.data)
        return records

    def query(atlas,records,point,radius):
        limits = Span()
        span(records.ctypes.data,len(records),point[0],radius,limits)
        return bounds(atlas,records[limits[0]:limits[1]],point,radius)

    return index,query


def spatial_stamp_gather(solve):
    from ctypes import c_float, c_size_t, c_void_p
    import numpy as np

    solve.argtypes = [c_void_p,c_size_t,c_void_p,c_size_t,c_void_p,c_float,c_void_p,c_void_p]
    solve.restype = c_size_t

    def bounds(atlas,ids,point,radius):
        selected = np.empty(len(ids),dtype=np.int32)
        offsets = np.empty((len(ids),3),dtype=np.float32)
        used = solve(atlas.ctypes.data,len(atlas),ids.ctypes.data,len(ids),point.ctypes.data,radius,
                     selected.ctypes.data,offsets.ctypes.data)
        return selected[:used], offsets[:used]

    return bounds


@lru_cache(maxsize=1)
def spatial_stamp_bounds_kernel():
    solve = getattr(native_paint_library(),'arachne_bound_spatial_stamp_v1',None)
    return spatial_stamp_gather(solve) if solve is not None else None


@lru_cache(maxsize=1)
def spatial_stamp_falloff_kernels():
    from ctypes import c_bool, c_float, c_int64, c_size_t, c_void_p
    import numpy as np

    library = native_paint_library()
    clip = getattr(library,'arachne_clip_spatial_stamp_v1',None)
    shade = getattr(library,'arachne_spatial_stamp_falloff_v1',None)
    if clip is None or shade is None:
        return None
    clip.argtypes = [c_void_p,c_void_p,c_void_p,c_size_t,c_float,c_float,c_void_p,c_void_p]
    clip.restype = c_size_t
    shade.argtypes = [c_void_p,c_void_p,c_bool,c_size_t,c_void_p,c_bool,c_size_t,c_int64,
                      c_void_p,c_void_p,c_float,c_float,c_void_p,c_void_p]
    shade.restype = c_size_t

    def clip_samples(ids,offsets,depths,radius):
        selected = np.empty_like(ids)
        distance = np.empty(len(ids),dtype=np.float32)
        used = clip(ids.ctypes.data,offsets.ctypes.data,depths.ctypes.data,len(ids),radius,radius*.43,
                    selected.ctypes.data,distance.ctypes.data)
        return selected[:used], distance[:used]

    def falloff(ids,faces,objects,hit_object,distance,facing,softness,pressure_opacity):
        selected = np.empty_like(ids)
        opacity = np.empty(len(ids),dtype=np.float32)
        used = shade(ids.ctypes.data,faces.ctypes.data,faces.itemsize==8,len(ids),
                     objects.ctypes.data,objects.itemsize==8,len(objects),hit_object,distance.ctypes.data,
                     facing.ctypes.data,softness,pressure_opacity,selected.ctypes.data,opacity.ctypes.data)
        return selected[:used], opacity[:used]

    return clip_samples,falloff


@lru_cache(maxsize=1)
def spatial_coverage_kernel():
    from ctypes import c_size_t
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_record_spatial_coverage_v1',None)
    if solve is None:
        return None
    vector = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    indices = np.ctypeslib.ndpointer(dtype=np.int32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    slots = np.ctypeslib.ndpointer(dtype=np.uint32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [slots,c_size_t,indices,vector,c_size_t,indices,vector,c_size_t]
    solve.restype = c_size_t
    return solve


@lru_cache(maxsize=1)
def apply_paint_channel_kernel():
    from ctypes import c_bool, c_size_t
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_apply_paint_channel_v1', None)
    if solve is None:
        return None

    vector = np.ctypeslib.ndpointer(dtype=np.float32, ndim=1, flags=('C_CONTIGUOUS','ALIGNED'))
    alpha_data = np.ctypeslib.ndpointer(dtype=np.float32, ndim=1, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    channel_data = np.ctypeslib.ndpointer(dtype=np.float32, ndim=2, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    indices = np.ctypeslib.ndpointer(dtype=np.intp, ndim=1, flags=('C_CONTIGUOUS','ALIGNED'))
    solve.argtypes = [alpha_data,channel_data,c_size_t,c_size_t,indices,vector,c_size_t,vector,c_bool,c_bool]
    solve.restype = None
    erased = np.zeros(3,dtype=np.float32)

    def apply(alpha,channel,slots,coverage,value,erase=False,lock_alpha=False):
        if len(slots)<512 or coverage.dtype!=np.float32 or not coverage.flags.carray:
            return False
        if not erase and isinstance(value,np.ndarray) and value.dtype!=np.float32:
            return False
        channels = channel.shape[1]
        ink = erased if erase else np.asarray(value,dtype=np.float32).reshape(channels)
        slots = np.require(slots,np.intp,('C','A'))
        solve(alpha,channel,len(alpha),channels,slots,coverage,len(slots),ink,erase,lock_alpha)
        return True

    return apply


def _supports_bundled_affine():
    if sys.platform == 'win32':
        from sysconfig import get_platform
        return get_platform() == 'win-amd64'
    from platform import machine
    return sys.platform == 'darwin' and machine() == 'arm64'


@lru_cache(maxsize=1)
def affine_sampling_kernel():
    from ctypes import c_double, c_size_t, c_void_p
    import numpy as np

    if not _supports_bundled_affine():
        return None

    solve = getattr(native_paint_library(), 'arachne_sample_affine_v3', None)
    if solve is None:
        return None

    image = np.ctypeslib.ndpointer(dtype=np.float32, ndim=3, flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32, ndim=2, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    coefficients = c_double*6
    solve.argtypes = [image,c_size_t,c_size_t,coefficients,c_size_t,c_size_t,c_size_t,c_size_t,output,c_void_p]
    solve.restype = c_size_t

    def sample(raw, extent, affine, bottom_start=0, rows=None, *, occupied=False):
        height,width,_ = raw.shape
        out_width,out_height = extent
        source = np.require(raw,np.float32,('C','A'))
        rows = out_height if rows is None else rows
        result = np.empty((out_width*rows,4),dtype=np.float32)
        indices = np.empty(len(result),dtype=np.intp) if occupied else None
        count = solve(source,width,height,coefficients(*affine),out_width,out_height,bottom_start,rows,
                      result,indices.ctypes.data if occupied else None)
        if occupied:
            return indices[:count],result[:count]
        return result

    return sample


@lru_cache(maxsize=1)
def affine_mask_kernel():
    from ctypes import c_double, c_size_t, c_ssize_t, c_void_p
    import numpy as np

    if not _supports_bundled_affine():
        return None
    solve = getattr(native_paint_library(),'arachne_sample_affine_mask_v3',None)
    if solve is None:
        return None

    output_plane = np.ctypeslib.ndpointer(dtype=np.uint8,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    tile_type,dimensions,coefficients = c_size_t*4,c_size_t*2,c_double*6
    solve.argtypes = [c_void_p,c_ssize_t,tile_type,dimensions,coefficients,c_size_t,c_size_t,output_plane]
    solve.restype = None

    def sample(mask,extent,affine,*,origin=(0,0),canvas=None):
        source = np.asarray(mask,dtype=np.uint8)
        if source.strides[1]!=1:
            source = np.ascontiguousarray(source)
        height,width = source.shape
        out_width,out_height = extent
        x,y = origin
        canvas_width,canvas_height = canvas or (width,height)
        if not (out_width>0 and out_height>0 and canvas_width>0 and canvas_height>0 and
                0<=x<=canvas_width-width and 0<=y<=canvas_height-height):
            raise ValueError('选区采样区域超出画布')
        result = np.empty((out_height,out_width),dtype=np.uint8)
        solve(source.ctypes.data,source.strides[0],tile_type(x,y,width,height),
              dimensions(canvas_width,canvas_height),coefficients(*affine),out_width,out_height,result)
        return result

    return sample


@lru_cache(maxsize=1)
def alpha_bounds_kernel():
    from ctypes import c_bool, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_alpha_bounds_v1',None)
    if solve is None:
        return None
    bounds = c_size_t*4
    solve.argtypes = [c_void_p,c_size_t,c_size_t,c_size_t,c_size_t,c_bool,bounds]
    solve.restype = None

    def find(alpha):
        height,width = alpha.shape
        row,pixel = alpha.strides
        step = alpha.itemsize
        flipped = row<0
        origin = alpha[::-1] if flipped else alpha
        output = bounds()
        solve(origin.ctypes.data,height,width,abs(row)//step,pixel//step,alpha.dtype==np.uint8,output)
        top,bottom,left,right = output
        if flipped and bottom:
            top,bottom = height-bottom,height-top
        return top,bottom,left,right

    return find


def sparse_mask_buffers(mask):
    import numpy as np

    affected,alpha,value = mask
    return (np.require(affected,np.int32,('C','A')),np.require(alpha,np.float32,('C','A')),
            np.require(value,np.float32,('C','A')),len(affected))


@lru_cache(maxsize=1)
def sparse_mask_kernels():
    from ctypes import c_size_t
    import numpy as np

    library = native_paint_library()
    apply = getattr(library,'arachne_apply_sparse_mask_v1',None)
    if apply is None:
        return None
    sample = library.arachne_sample_sparse_mask_v1
    ids = np.ctypeslib.ndpointer(dtype=np.int32, ndim=1, flags=('C_CONTIGUOUS','ALIGNED'))
    values = np.ctypeslib.ndpointer(dtype=np.float32, ndim=1, flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32, ndim=1, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    coord = np.ctypeslib.ndpointer(dtype=np.float64, ndim=1, flags=('C_CONTIGUOUS','ALIGNED'))
    apply.argtypes = [ids,values,values,c_size_t,ids,output,c_size_t]
    apply.restype = None
    sample.argtypes = [ids,values,values,c_size_t,c_size_t,c_size_t,c_size_t,c_size_t,coord,coord,c_size_t,output,output]
    sample.restype = None

    def blend(mask,queries,result):
        # Pixel IDs come from the 4K editing atlas.
        queries = np.require(queries,np.int32,('C','A'))
        apply(*sparse_mask_buffers(mask),queries,result,len(queries))

    def transformed(mask,size,raster,left,bottom,u,v):
        u = np.require(u,np.float64,('C','A'))
        v = np.require(v,np.float64,('C','A'))
        alpha = np.empty(len(u),dtype=np.float32)
        value = np.empty(len(u),dtype=np.float32)
        sample(*sparse_mask_buffers(mask),size,raster,left,bottom,u,v,len(u),alpha,value)
        return alpha,value

    return blend,transformed


@lru_cache(maxsize=1)
def translated_rect_mask_kernel():
    from ctypes import c_float, c_size_t
    import numpy as np

    raster = getattr(native_paint_library(),'arachne_translated_rect_mask_v1',None)
    if raster is None:
        return None
    axis = np.ctypeslib.ndpointer(dtype=np.float64, ndim=2, flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32, ndim=3, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    raster.argtypes = [axis,axis,c_size_t,c_size_t,c_float,c_float,c_float,output]
    raster.restype = None

    def fill(x,y,base,opacity,value):
        tile = np.empty((len(y),len(x),1),dtype=np.float32)
        raster(x,y,len(x),len(y),base,opacity,value,tile)
        return tile

    return fill


@lru_cache(maxsize=1)
def native_shape_type():
    from ctypes import Structure, c_bool, c_double, c_float, c_size_t

    class Shape(Structure):
        _fields_ = [(name,c_size_t) for name in ('raster','tile','left','bottom')] + [
            (name,c_double) for name in ('cos','sin','cx','cy','scale_x','scale_y','half_width',
                                       'half_height','radius','antialias','stroke_width')] + [
            ('fill',c_float*3),('stroke',c_float*3),('filled',c_bool),('rectangle',c_bool)]

    return Shape


@lru_cache(maxsize=1)
def affine_shape_kernel():
    from ctypes import POINTER, byref, c_float, c_size_t
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_raster_shape_v1',None)
    if solve is None:
        return None
    Shape = native_shape_type()
    ids = np.ctypeslib.ndpointer(dtype=np.intp, ndim=1, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    rgba = np.ctypeslib.ndpointer(dtype=np.float32, ndim=2, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [POINTER(Shape),c_size_t,c_size_t,c_size_t,c_size_t,ids,rgba]
    solve.restype = c_size_t

    def bind(frame, parameters, fill, stroke, filled, rectangle):
        shape = Shape(*frame,*parameters,(c_float*3)(*fill),(c_float*3)(*stroke),filled,rectangle)
        def rasterize(row_start,row_end,col_start,col_end):
            length = (row_end-row_start)*(col_end-col_start)
            index = np.empty(length,dtype=np.intp)
            pixels = np.empty((length,4),dtype=np.float32)
            count = solve(byref(shape),row_start,row_end,col_start,col_end,index,pixels)
            return index[:count],pixels[:count]
        return rasterize

    return bind


@lru_cache(maxsize=1)
def flat_rectangle_kernel():
    from ctypes import POINTER, byref, c_float, c_size_t
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_composite_flat_rectangle_v1',None)
    if solve is None:
        return None
    Shape = native_shape_type()
    target = np.ctypeslib.ndpointer(dtype=np.float32, ndim=2, flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [POINTER(Shape),target,c_size_t,c_size_t,c_size_t,c_size_t,c_float]
    solve.restype = None
    no_stroke = (c_float*3)()

    def composite(result, frame, parameters, bounds, fill, opacity):
        shape = Shape(*frame,*parameters,0,(c_float*3)(*fill),no_stroke,True,True)
        solve(byref(shape),result,*bounds,opacity)

    return composite


def require_native_paint():
    """Verify the bundled library before an installer is published."""
    kernels = (
        glb_binary_kernels, glb_scene_kernel, glb_topology_kernel, glb_mesh_export_kernel, glb_transform_kernel,
        inverse_grid_kernel, brush_coverage_kernel, uv_brush_samples_kernel, connected_area_kernel, color_selection_kernel,
        sparse_flood_kernel, bucket_coverage_kernel,
        selection_morphology_kernel, guided_edge_kernel, edge_color_kernel, edge_inspection_kernel,
        gaussian_blur_kernel, spatial_composite_kernel, composite_tile_kernel, composite_tone_tile_kernel,
        blend_rgb_kernel, point_adjustment_kernel, curve_lut_kernel,
        transfer_rgb_kernel, adjustment_layer_kernel, material_mix_kernel, material_finish_group_kernel,
        material_pixels_kernel, material_preview_kernel,
        pixel_lower_bounds_kernel,
        pixel_union_kernel, srgb_encoding_kernel, document_encoding_kernel, rgba_decoding_kernel,
        bicubic_resize_kernel, bilinear_sampling_kernel, document_exr_kernel, document_raster_kernel,
        image_warp_tiles_kernel, warped_mask_mapping_kernel, image_gradient_kernels,
        styled_image_tiles_kernel, style_mask_planes_kernel, byte_mask_blur_kernel, selection_mask_kernels,
        path_selection_kernel, document_png_kernels,
        clone_sampling_kernel, clone_staging_kernel, repair_staging_kernel,
        clone_writeback_kernel, heal_tone_kernel, spot_repair_kernel,
        material_texture_kernel,
        material_graph_texture_kernel,
        material_document_sampler, material_noise_kernel, surface_mask_noise_kernel,
        material_mask_strokes_kernel, material_mask_tile_kernels, material_mask_blend_kernel,
        material_mask_levels_kernel, material_mask_geometry_kernel,
        material_crease_angles_kernel, material_edge_wear_kernel,
        material_wave_kernel, material_ramp_kernel,
        material_color_mix_kernel, material_combine_rgb_kernel, material_math_kernel,
        material_texel_uvs_kernel, material_atlas_uvs_kernel, material_layer_uv_kernel, material_normal_uv_kernel,
        material_uv_mapping_kernel,
        material_surface_kernel, projector_visibility_kernel, projector_sample_kernels, normal_atlas_kernel,
        ambient_occlusion_kernel, mesh_id_palette_kernel, mesh_atlases_kernel, mesh_mask_png_kernel,
        registration_atlas_kernel, registration_topology_kernels, registration_guides_kernel, registration_view_kernel,
        registration_cache_writer, registration_cache_reader, registration_surface_kernel, registration_tangent_kernel,
        paint_face_pick_kernel, paint_face_components_kernel, paint_region_kernel,
        fill_geometry_kernel, fill_plane_kernel, uv_gutter_kernel,
        apply_paint_channel_kernel, spatial_stamp_index_kernel, spatial_stamp_bounds_kernel, spatial_stamp_falloff_kernels,
        spatial_coverage_kernel, material_stroke_samples_kernel,
        uv_selection_raster_kernel, uv_selection_coverage_kernels, paint_selection_sampling_kernel, paint_transform_writeback_kernel,
        alpha_bounds_kernel, sparse_mask_kernels,
        affine_shape_kernel, flat_rectangle_kernel,
    )
    if _supports_bundled_affine():
        kernels += (affine_sampling_kernel, affine_mask_kernel)
    for kernel in kernels:
        if kernel() is None:
            raise RuntimeError(f'缺少绘制原生内核：{kernel.__name__}')
