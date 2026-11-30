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
def stroke_block_kernel():
    from ctypes import POINTER, byref, c_bool, c_char_p, c_size_t, c_void_p, string_at
    from json import loads

    library = native_paint_library()
    decode = getattr(library, 'arachne_decode_stroke_block_v1', None)
    if decode is None:
        raise ValueError('缺少 Rust 笔触解码组件，请重新构建原生组件或更新桌面版')
    release = library.arachne_free_document_png_v1
    decode.argtypes = [c_char_p, c_size_t, c_size_t, c_bool, POINTER(c_size_t)]
    decode.restype = c_void_p
    release.argtypes = [c_void_p, c_size_t]
    release.restype = None

    def unpack(block):
        error = '无法读取压实笔触，原始工程未修改'
        payload, count = block.get('strokeBlock'), block.get('count')
        if not isinstance(payload, str) or type(count) is not int or not 1 <= count <= 64:
            raise ValueError(error)
        encoded = payload.encode('utf-8', 'surrogatepass')
        length = c_size_t()
        address = decode(encoded, len(encoded), count, bool(block.get('inverted')), byref(length))
        if not address:
            raise ValueError(error)
        try:
            return loads(string_at(address, length.value))
        finally:
            release(address, length.value)

    return unpack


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
        data = _uv_selection_mask_array(mask,window,weighted)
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
def bucket_fill_kernel():
    from ctypes import (CFUNCTYPE, POINTER, Structure, byref, c_bool, c_float,
                        c_size_t, c_uint8, c_void_p)
    import numpy as np
    from image_color_spaces import GRAY_SPACES, transfer_parameters

    solve = getattr(native_paint_library(),'arachne_fill_sparse_bucket_v1',None)
    if solve is None:
        return None
    bounds_type, seed_type, params_type = c_size_t*4, c_size_t*2, c_float*3

    class Bucket(Structure):
        _fields_ = [('bounds',bounds_type),('width',c_size_t),('seed',seed_type),
                    ('transfer',params_type),('opacity',c_float),('tolerance',c_uint8),
                    ('kind',c_uint8),('gray',c_bool),('weighted',c_bool),('contiguous',c_bool)]

    allocate = CFUNCTYPE(c_bool,c_size_t,POINTER(c_void_p),POINTER(c_void_p))
    solve.argtypes = [POINTER(Bucket),c_void_p,c_void_p,c_void_p,c_size_t,
                      c_void_p,c_void_p,c_void_p,allocate]
    solve.restype = None

    def fill(affected,alpha,premult,width,bounds,row,column,tolerance,space,selection,weighted,opacity,contiguous):
        top,bottom,left,right = bounds
        if not (0<=top<=row<bottom and 0<=left<=column<right<=width and
                bottom*width<=np.iinfo(np.int32).max and 0<=tolerance<=255):
            raise ValueError('油漆桶范围、起点或容差无效')
        if selection is not None:
            if selection.shape!=(bottom-top,right-left) or selection.dtype!=(np.uint8 if weighted else np.bool_):
                raise ValueError('油漆桶选区覆盖格式无效')
            selection = np.require(selection,requirements=('C','A'))
        if alpha is None:
            count, source = 0,(None,None,None)
        else:
            count = len(affected)
            if affected.shape!=(count,) or alpha.shape!=(count,) or premult.shape!=(count,3):
                raise ValueError('油漆桶来源像素格式无效')
            affected = np.require(affected,np.int32,('C','A'))
            alpha = np.require(alpha,np.float32,('C','A'))
            premult = np.require(premult,np.float32,('C','A'))
            source = affected.ctypes.data,alpha.ctypes.data,premult.ctypes.data
        kind,*params = transfer_parameters(space,True)
        codes,boundaries = srgb_quantization() if kind==1 else (None,None)
        bucket = Bucket(bounds_type(*bounds),width,seed_type(row,column),params_type(*params),opacity,tolerance,
                        kind,space in GRAY_SPACES,weighted,contiguous)
        result = failure = None

        @allocate
        def buffers(length,ids,weights):
            nonlocal result,failure
            try:
                result = np.empty(length,dtype=np.int32),np.empty(length,dtype=np.float32)
                ids[0],weights[0] = result[0].ctypes.data,result[1].ctypes.data
                return True
            except BaseException as error:
                failure = error
                return False

        solve(byref(bucket),*source,count,selection.ctypes.data if selection is not None else None,
              codes.ctypes.data if codes is not None else None,boundaries.ctypes.data if boundaries is not None else None,buffers)
        if failure is not None:
            raise failure
        return result if result is not None else (np.empty(0,dtype=np.int32),np.empty(0,dtype=np.float32))

    return fill


@lru_cache(maxsize=1)
def raster_selection_kernel():
    from ctypes import (CFUNCTYPE, POINTER, Structure, addressof, byref, c_bool, c_char_p, c_float,
                        c_size_t, c_ssize_t, c_void_p, string_at)
    import json
    import numpy as np

    library = native_paint_library()
    render = getattr(library,'arachne_color_selection_reply_v1',None)
    if render is None:
        return None
    alpha = library.arachne_layer_alpha_selection_v1
    mask = library.arachne_layer_mask_selection_v1
    release = library.arachne_free_document_png_v1
    draw_layer = CFUNCTYPE(c_bool,c_bool,POINTER(c_float))
    read_mask = CFUNCTYPE(c_bool,c_size_t,POINTER(c_void_p))

    class Ancestor(Structure):
        _fields_ = [('opacity',c_float),('visible',c_bool),('masked',c_bool)]

    result_fields = [POINTER(c_size_t),POINTER(c_bool)]
    config_fields = [c_size_t,c_char_p,c_size_t]
    render.argtypes = [c_void_p,c_size_t,c_ssize_t,c_char_p,c_size_t,*result_fields]
    alpha.argtypes = [*config_fields,c_bool,POINTER(Ancestor),c_size_t,draw_layer,read_mask,*result_fields]
    mask.argtypes = [*config_fields,c_bool,POINTER(_drawing_mask_type()),*result_fields]
    render.restype = alpha.restype = mask.restype = c_void_p
    release.argtypes,release.restype = [c_void_p,c_size_t],None

    def request(frame,options,assets):
        previous = options.get('previous')
        path_id = previous.get('coverage') if previous and options['operation']!='replace' else None
        fields = {key:options[key] for key in ('source','operation','previous','point','tolerance','contiguous') if key in options}
        return json.dumps(dict(fields,frame=frame,assets={path_id:assets[path_id]} if path_id else {})).encode()

    def run(call,args):
        length,success = c_size_t(),c_bool()
        reply = call(*args,byref(length),byref(success))
        try:
            data = string_at(reply,length.value)
            if not success.value:
                raise ValueError(data.decode())
            return data
        finally:
            release(reply,length.value)

    def sample(pixels,frame,options,assets):
        size = len(pixels)
        if pixels.dtype!=np.uint8 or pixels.shape!=(size,size,4):
            raise ValueError('选区输入像素格式无效')
        if pixels.strides[1:]!=(4,1):
            pixels = np.ascontiguousarray(pixels)
        config = request(frame,options,assets)
        return run(render,(pixels.ctypes.data,size,pixels.strides[0],config,len(config)))

    def sample_alpha(size,frame,options,assets,base,ancestors,draw,load_mask):
        config = request(frame,options,assets)
        groups = (Ancestor*len(ancestors))(*(Ancestor(layer['opacity'],layer['visible'],layer['maskEnabled'])
                                            for layer in ancestors))
        held_mask = failure = None

        @draw_layer
        def draw_plane(is_base,address):
            nonlocal failure
            try:
                pixels = np.ctypeslib.as_array(address,shape=(size*size*4,)).reshape(-1,4)
                draw(is_base,pixels)
                return True
            except BaseException as error:
                failure = error
                return False

        @read_mask
        def read_ancestor(index,address):
            nonlocal failure,held_mask
            try:
                held_mask = load_mask(index)
                address[0] = addressof(held_mask.descriptor) if held_mask is not None else None
                return True
            except BaseException as error:
                failure = error
                return False

        try:
            return run(alpha,(size,config,len(config),base,groups,len(groups),draw_plane,read_ancestor))
        except ValueError:
            if failure is not None:
                raise failure
            raise

    def sample_mask(size,frame,options,assets,present,coverage):
        config = request(frame,options,assets)
        return run(mask,(size,config,len(config),present,_drawing_mask_arg(coverage)))

    return sample,sample_alpha,sample_mask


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
def edge_stencil_kernel():
    from ctypes import c_size_t
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_edge_stencil_v1',None)
    if solve is None:
        return None
    points_array = np.ctypeslib.ndpointer(dtype=np.float64,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    pixels = np.ctypeslib.ndpointer(dtype=np.uint8,ndim=2,flags=('C_CONTIGUOUS','WRITEABLE'))
    solve.argtypes = [points_array,c_size_t,c_size_t,c_size_t,c_size_t,pixels]
    solve.restype = None

    def stencil(points,shape,radius):
        points = np.require(points,np.float64,('C','A'))
        height,width = shape
        result = np.zeros(shape,dtype=np.uint8)
        solve(points,len(points),width,height,radius,result)
        return result

    return stencil


@lru_cache(maxsize=1)
def guided_selection_kernel():
    from ctypes import POINTER, byref, c_bool, c_char_p, c_double, c_int32, c_size_t, c_ssize_t, c_uint8, c_void_p, string_at
    import json
    import numpy as np

    library = native_paint_library()
    plan = getattr(library,'arachne_guided_edge_window_v1',None)
    solve = getattr(library,'arachne_guided_selection_v1',None)
    if plan is None or solve is None:
        return None
    Window, Points, Samples, Swatches = c_size_t*4, (c_double*2)*2, (c_size_t*2)*2, c_uint8*8
    plan.argtypes = [c_void_p,c_size_t,c_size_t,c_size_t,c_int32,POINTER(Points),POINTER(Window),POINTER(Samples)]
    plan.restype = None
    solve.argtypes = [c_void_p,c_ssize_t,POINTER(Window),c_size_t,c_void_p,c_size_t,c_size_t,
                      c_int32,POINTER(Swatches),c_uint8,c_char_p,c_size_t,POINTER(c_size_t),POINTER(c_bool)]
    solve.restype = c_void_p
    release = library.arachne_free_document_png_v1
    release.argtypes = [c_void_p,c_size_t]
    release.restype = None

    def refine(size,frame,previous,edge,assets,read):
        points = np.require(edge['points'],np.float64,('C','A'))
        radius,amount = edge['radius'],edge['amount']
        taps = (edge.get('foreground'),edge.get('background'))
        positions = Points(*(tuple(point) if point is not None else (0,0) for point in taps))
        if not (1<=size<=4096 and 1<=len(points)<=2048 and points.shape==(len(points),2) and
                np.all((points>=0)&(points<=1)) and 2<=radius<=512 and -64<=amount<=64):
            raise ValueError('局部修边参数无效')
        window,samples = Window(),Samples()
        plan(points.ctypes.data,len(points),size,radius,amount,positions,window,samples)
        x0,y0,x1,y1 = window
        tile = read(x0,y0,x1-x0,y1-y0)
        if tile.shape!=(y1-y0,x1-x0,4) or tile.dtype!=np.uint8:
            raise ValueError('修边图像和选区尺寸不一致')
        if tile.strides[1:]!=(4,1) or tile.strides[0]%4:
            tile = np.ascontiguousarray(tile)
        anchors = [read(x,y,1,1)[0,0] if tap is not None else (0,0,0,0)
                   for (x,y),tap in zip(samples,taps)]
        swatches = Swatches(*(value for anchor in anchors for value in anchor))
        anchored = (taps[0] is not None) | ((taps[1] is not None)<<1)
        path_id = previous.get('coverage')
        config = json.dumps(dict(frame=frame,previous=previous,assets={path_id:assets[path_id]} if path_id else {})).encode()
        length,success = c_size_t(),c_bool()
        reply = solve(tile.ctypes.data,tile.strides[0]//4,window,size,points.ctypes.data,len(points),
                      radius,amount,swatches,anchored,config,len(config),byref(length),byref(success))
        try:
            data = string_at(reply,length.value)
            if not success.value:
                raise ValueError(data.decode())
            return data
        finally:
            release(reply,length.value)

    return refine


@lru_cache(maxsize=1)
def gaussian_box_kernel():
    from ctypes import POINTER, byref, c_double, c_size_t

    solve = getattr(native_paint_library(),'arachne_gaussian_box_v1',None)
    if solve is None:
        raise RuntimeError('高斯滤镜需要新版 Rust 内核，请重新构建工作台')
    solve.argtypes = [c_double,POINTER(c_double)]
    solve.restype = c_size_t

    def box(radius):
        if not math.isfinite(radius):
            raise ValueError('高斯滤镜半径无效')
        edge = c_double()
        return solve(radius,byref(edge)),edge.value

    return box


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
def _drawing_mask_type():
    from ctypes import Structure, c_double, c_uint8, c_void_p

    class Descriptor(Structure):
        _fields_ = [('data',c_void_p),('density',c_double),('kind',c_uint8)]

    return Descriptor


def _drawing_mask_arg(mask):
    from ctypes import byref

    return byref(mask.descriptor) if mask is not None else None


@lru_cache(maxsize=1)
def drawing_mask_kernel():
    from ctypes import POINTER, byref, c_bool, c_size_t, c_void_p
    import numpy as np

    library = native_paint_library()
    sample = getattr(library,'arachne_sample_drawing_mask_v1',None)
    if sample is None:
        return None
    encode = library.arachne_drawing_mask_bytes_v1
    Descriptor = _drawing_mask_type()
    indices = np.ctypeslib.ndpointer(dtype=np.intp,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    values = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    sample.argtypes,sample.restype = [POINTER(Descriptor),indices,c_size_t,values],None
    encode.argtypes,encode.restype = [POINTER(Descriptor),c_void_p,c_size_t,c_bool],None

    class BoundMask:
        def __init__(self,kind,pointer,owner,length):
            self.descriptor = Descriptor(pointer,1,kind)
            self.owner = owner
            self.length = length

        def __call__(self,ids):
            ids = np.require(ids,np.intp,('C','A'))
            coverage = np.empty(ids.size,np.float32)
            sample(byref(self.descriptor),ids,ids.size,coverage)
            return coverage

        def set_density(self,density):
            self.descriptor.density = density
            return self

        def bytes(self,output=None):
            if output is None:
                output = np.empty(self.length,np.uint8)
            rgba = output.ndim == 2
            shape = (self.length,4) if rgba else (self.length,)
            if output.dtype!=np.uint8 or output.shape!=shape or not output.flags.carray:
                raise ValueError('绘制蒙版输出缓冲区格式无效')
            encode(byref(self.descriptor),output.ctypes.data,self.length,rgba)
            return output

    def dense(values):
        values = np.require(values,np.float32,('C','A'))
        if values.ndim!=1:
            raise ValueError('绘制蒙版覆盖格式无效')
        return BoundMask(2,values.ctypes.data,values,len(values))

    return BoundMask,dense


@lru_cache(maxsize=1)
def preview_wire_kernel():
    from ctypes import CFUNCTYPE, POINTER, Structure, byref, c_bool, c_double, c_float, c_size_t, c_ssize_t, c_uint8, c_void_p, string_at
    import numpy as np

    library = native_paint_library()
    brush = getattr(library,'arachne_encode_brush_tile_v1',None)
    if brush is None:
        raise RuntimeError('绘制局部预览需要新版 Rust 内核，请重新构建工作台')
    pack = library.arachne_encode_preview_windows_v1
    release = library.arachne_free_document_png_v1
    render_plane = CFUNCTYPE(c_bool,c_uint8,POINTER(c_float))

    class BrushWindow(Structure):
        _fields_ = [('size',c_size_t),('x',c_size_t),('y',c_size_t),('side',c_size_t),
                    ('feather',c_double),('flags',c_uint8)]

    class PreviewBytes(Structure):
        _fields_ = [('source',c_void_p),('stride',c_ssize_t),('row_bytes',c_size_t),('rows',c_size_t)]

    brush.argtypes = [POINTER(BrushWindow),POINTER(_drawing_mask_type()),render_plane,POINTER(c_size_t)]
    pack.argtypes = [POINTER(PreviewBytes),c_size_t,c_bool,POINTER(c_size_t)]
    brush.restype = pack.restype = c_void_p
    release.argtypes,release.restype = [c_void_p,c_size_t],None

    def consume(pointer,length):
        if not pointer:
            raise ValueError('无法编码绘制局部预览')
        try:
            return string_at(pointer,length.value)
        finally:
            release(pointer,length.value)

    def brush_tile(size,x,y,side,flags,feather,mask,render):
        if not (0<side<=size and 0<=x<=size-side and 0<=y<=size-side):
            raise ValueError('画笔局部预览范围无效')
        failure = None
        @render_plane
        def draw(plane,address):
            nonlocal failure
            try:
                result = np.ctypeslib.as_array(address,shape=(size*size*4,)).reshape(-1,4)
                render(plane,result)
                return True
            except BaseException as error:
                failure = error
                return False

        desc = BrushWindow(size,x,y,side,feather,flags)
        length = c_size_t()
        pointer = brush(byref(desc),_drawing_mask_arg(mask),draw,byref(length))
        if failure is not None:
            raise failure
        return consume(pointer,length)

    def windows(images,compressed=False):
        descriptors = []
        borrowed = []
        for pixels in images:
            if pixels.ndim!=3 or pixels.shape[2]!=4 or pixels.dtype!=np.uint8 or not pixels.size:
                raise ValueError('绘制局部预览的颜色缓冲区无效')
            if pixels.strides[1:]!=(4,1):
                pixels = np.ascontiguousarray(pixels)
            borrowed.append(pixels)
            descriptors.append(PreviewBytes(pixels.ctypes.data,pixels.strides[0],pixels.shape[1]*4,pixels.shape[0]))
        if not descriptors or not compressed and len(descriptors)!=1:
            raise ValueError('绘制局部预览的图像数量无效')
        views = (PreviewBytes*len(descriptors))(*descriptors)
        length = c_size_t()
        pointer = pack(views,len(views),compressed,byref(length))
        return consume(pointer,length)

    return brush_tile,windows


@lru_cache(maxsize=1)
def live_preview_frame_kernel():
    from ctypes import POINTER, c_bool, c_size_t, c_uint8, c_uint64, c_void_p
    import numpy as np

    library = native_paint_library()
    frame = getattr(library,'arachne_frame_live_preview_v1',None)
    if frame is None:
        return None
    release = library.arachne_free_document_png_v1
    frame.argtypes = [c_uint64,c_void_p,c_size_t,c_bool,c_bool,POINTER(c_uint8)]
    frame.restype = c_void_p
    release.argtypes,release.restype = [c_void_p,c_size_t],None

    def write(stream,request,body,*,error=False,window=False):
        pixels = np.frombuffer(body,dtype=np.uint8)
        header = (c_uint8*12)()
        pointer = frame(request,pixels.ctypes.data,pixels.nbytes,error,window,header)
        length = int.from_bytes(bytes(header)[8:],'little')&0x3fffffff
        try:
            stream.write(header)
            if pointer:
                stream.write((c_uint8*length).from_address(pointer))
            else:
                stream.write(body)
            stream.flush()
        finally:
            if pointer:
                release(pointer,length)

    return write


@lru_cache(maxsize=1)
def spatial_filter_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_double, c_float, c_size_t, c_uint8, c_void_p, create_string_buffer
    import numpy as np
    from image_color_spaces import GRAY_SPACES, transfer_parameters

    library = native_paint_library()
    plan = getattr(library,'arachne_plan_spatial_filter_v1',None)
    if plan is None:
        return None
    solve = getattr(library,'arachne_apply_spatial_filter_v3',None)
    if solve is None:
        return None

    class Options(Structure):
        _fields_ = [('encode',c_float*3),('decode',c_float*3),('opacity',c_float),('amount',c_float),
                    ('threshold',c_float),('kind',c_uint8),('gray',c_bool),('mode',c_uint8),
                    ('clipped',c_bool),('sharpen',c_bool)]

    class Region(Structure):
        _fields_ = [(name,c_size_t) for name in ('top','left','width','height','half')]+[('edge',c_double)]

    pixels = np.ctypeslib.ndpointer(dtype=np.float32,ndim=3,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    drawing_mask = POINTER(_drawing_mask_type())
    plan.argtypes = [pixels,c_size_t,c_size_t,c_double,POINTER(Options),POINTER(Region)]
    plan.restype = c_bool
    solve.argtypes = [pixels,c_size_t,POINTER(Region),POINTER(Options),drawing_mask,c_void_p,c_size_t]
    solve.restype = c_size_t

    def prepare(canvas,params,mode,space,clipped,opacity):
        if canvas.ndim!=3 or canvas.shape[2]!=4 or not all(canvas.shape[:2]):
            raise ValueError('空间滤镜的画布格式无效')
        height,width = canvas.shape[:2]
        kind,*encode = transfer_parameters(space,True)
        _,*decode = transfer_parameters(space,False)
        options = Options((c_float*3)(*encode),(c_float*3)(*decode),opacity,
                          params.get('amount',0)/100,params.get('threshold',0)/255,
                          kind,space in GRAY_SPACES,BLEND_MODE_CODES[mode],clipped,params['type']=='unsharpMask')
        region = Region()
        if not plan(canvas,width,height,params['radius'],byref(options),byref(region)):
            return None
        def apply(mask):
            error = create_string_buffer(512)
            length = solve(canvas,width,byref(region),byref(options),_drawing_mask_arg(mask),error,len(error))
            if length:
                raise OSError('无法分配空间滤镜临时缓冲区：'+error.raw[:length].decode(errors='replace'))

        return apply

    return prepare


@lru_cache(maxsize=1)
def _composite_tone_options():
    from ctypes import Structure, c_bool, c_float, c_uint8
    from image_color_spaces import GRAY_SPACES, transfer_parameters

    class Options(Structure):
        _fields_ = [('transfer',c_float*3),('source',c_uint8*4),('backdrop',c_uint8*4),
                    ('kind',c_uint8),('gray',c_bool)]

    def make(tone,space):
        kind,*transfer = transfer_parameters(space,True)
        return Options((c_float*3)(*transfer),(c_uint8*4)(*tone['source']),
                       (c_uint8*4)(*tone['backdrop']),kind,space in GRAY_SPACES)

    return Options,make


@lru_cache(maxsize=1)
def _drawing_tile_options():
    from ctypes import POINTER, Structure, c_bool, c_float, c_ssize_t, c_uint8, pointer

    ToneOptions,tone_options = _composite_tone_options()
    Edge = c_float*4

    class Options(Structure):
        _fields_ = [('opacity',c_float),('mode',c_uint8),('clipped',c_bool),('sample',c_ssize_t),
                    ('tone',POINTER(ToneOptions)),('edge',POINTER(Edge))]

    def make(opacity,mode,clipped,tone,space,sample,treatment):
        return Options(opacity,BLEND_MODE_CODES[mode],clipped,-1 if sample is None else sample,
                       pointer(tone_options(tone,space)) if tone else None,
                       pointer(Edge(*treatment)) if treatment is not None else None)

    return Options,make


@lru_cache(maxsize=1)
def composite_tile_kernel():
    from ctypes import POINTER, byref, c_float, c_size_t
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_blend_drawing_tile_v2',None)
    if solve is None:
        return None
    Options,options_for = _drawing_tile_options()
    target = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    source = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    indices = np.ctypeslib.ndpointer(dtype=np.intp,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    weights = POINTER(c_float)
    solve.argtypes = [target,c_size_t,indices,source,c_size_t,weights,POINTER(Options),POINTER(c_float),
                      POINTER(_drawing_mask_type())]
    solve.restype = None

    def composite(result,ids,pixels,opacity,mode,clipped,tone,space,sample,*,mask=None,treatment=None):
        if result.shape[1:]!=(4,) or pixels.shape!=(len(ids),4):
            raise ValueError('绘制图层混合的颜色缓冲区格式无效')
        weight_ptr = None
        scalar = opacity
        if isinstance(opacity,np.ndarray):
            if opacity.shape!=(len(ids),1) or opacity.dtype!=np.float32:
                raise ValueError('绘制图层混合的覆盖格式无效')
            weight_ptr = np.require(opacity,requirements=('C','A')).ctypes.data_as(weights)
            scalar = 0
        options = options_for(scalar,mode,clipped,tone,space,sample,treatment)
        ids = np.require(ids,np.intp,('C','A'))
        pixels = np.require(pixels,requirements=('C','A'))
        picked = c_float()
        solve(result,len(result),ids,pixels,len(ids),weight_ptr,byref(options),
              byref(picked),_drawing_mask_arg(mask))
        return picked.value if picked.value>=0 else None

    return composite


@lru_cache(maxsize=1)
def drawing_source_kernel():
    from ctypes import POINTER, Structure, c_bool, c_float, c_size_t, c_void_p
    import numpy as np

    library = native_paint_library()
    dense = getattr(library,'arachne_draw_dense_plane_v1',None)
    if dense is None:
        raise RuntimeError('绘制源图层需要新版 Rust 内核，请重新构建工作台')
    sparse = library.arachne_draw_sparse_plane_v1
    seed = library.arachne_seed_drawing_plane_v1
    Options,options_for = _drawing_tile_options()

    class Window(Structure):
        _fields_ = [(field,c_size_t) for field in ('grid','x','y','side')]

    options_args = [c_bool,c_bool,POINTER(Options),POINTER(_drawing_mask_type())]
    target = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    dense.argtypes = [target,c_void_p,c_size_t,c_size_t,c_size_t,c_bool,*options_args]
    sparse.argtypes = [target,c_size_t,c_void_p,c_void_p,c_void_p,c_size_t,POINTER(Window),*options_args]
    dense.restype = sparse.restype = c_float
    seed.argtypes = [c_void_p,c_size_t,c_void_p,c_void_p,c_void_p]
    seed.restype = c_size_t

    def draw(result, source, opacity=1, mode='normal', clipped=False, tone=None, space='srgb',
             sample=None, local=False, *, mask=None, treatment=None, store=False):
        if result.shape[1:]!=(4,):
            raise ValueError('绘制目标的颜色缓冲区格式无效')
        args = (local,store,options_for(opacity,mode,clipped,tone,space,sample,treatment),_drawing_mask_arg(mask))
        if len(source)==2:
            pixels,reverse = source
            height,width,channels = pixels.shape
            if channels!=4 or height*width!=len(result) or not width or not height:
                raise ValueError('图层源像素尺寸与绘制目标不匹配')
            if (pixels.dtype!=np.float32 or not pixels.flags.aligned or pixels.strides[1:]!=(16,4)
                or pixels.strides[0]%16 or pixels.strides[0]<width*16):
                pixels = np.require(pixels,np.float32,('C','A'))
            picked = dense(result,pixels.ctypes.data,width,height,pixels.strides[0]//16,reverse,*args)
        else:
            ids,alpha,rgb,window = source
            count = len(ids)
            if ids.shape!=(count,) or alpha.shape!=(count,) or rgb.shape!=(count,3):
                raise ValueError('笔触重放的颜色缓冲区格式无效')
            if window is not None:
                grid,x,y,side = window
                if side*side!=len(result) or not (0<=x<=grid-side and 0<=y<=grid-side and side>0):
                    raise ValueError('笔触重放的局部范围无效')
                window = Window(*window)
            ids = np.require(ids,np.int32,('C','A'))
            alpha = np.require(alpha,np.float32,('C','A'))
            rgb = np.require(rgb,np.float32,('C','A'))
            picked = sparse(result,len(result),ids.ctypes.data,alpha.ctypes.data,rgb.ctypes.data,count,window,*args)
        return picked if picked>=0 else None

    def checkpoint(pixels):
        if pixels.ndim!=2 or pixels.shape[1]!=4 or len(pixels)>np.iinfo(np.int32).max:
            raise ValueError('图层栅格检查点的颜色缓冲区格式无效')
        pixels = np.require(pixels,np.float32,('C','A'))
        count = seed(pixels.ctypes.data,len(pixels),None,None,None)
        ids = np.empty(count,dtype=np.int32)
        alpha = np.empty(count,dtype=np.float32)
        rgb = np.empty((count,3),dtype=np.float32)
        if count:
            seed(pixels.ctypes.data,len(pixels),ids.ctypes.data,alpha.ctypes.data,rgb.ctypes.data)
        return ids, {'color': (alpha,rgb)}

    return draw,checkpoint


@lru_cache(maxsize=1)
def styled_source_kernel():
    from ctypes import POINTER, byref, c_float, c_size_t
    import numpy as np

    write = getattr(native_paint_library(),'arachne_prepare_styled_drawing_tile_v2',None)
    if write is None:
        return None
    source = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    target = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    indices = np.ctypeslib.ndpointer(dtype=np.intp,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    Edge = c_float*4
    write.argtypes = [target,c_size_t,indices,source,c_size_t,POINTER(Edge),POINTER(_drawing_mask_type())]
    write.restype = None

    def prepare(target,tiles,mask=None,treatment=None):
        edge = byref(Edge(*treatment)) if treatment is not None else None
        mask_arg = _drawing_mask_arg(mask)
        for ids,pixels in tiles:
            if not len(ids):
                continue
            if target.shape[1:]!=(4,) or pixels.shape!=(len(ids),4):
                raise ValueError('图层样式的颜色缓冲区格式无效')
            write(target,len(target),np.require(ids,np.intp,('C','A')),
                  np.require(pixels,requirements=('C','A')),len(ids),edge,mask_arg)

    return prepare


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


class _RegisteredBuffers:
    def __init__(self,handle,release):
        self.handle, self.release = handle, release

    def __del__(self):
        self.release(self.handle)


def _registered_array(address,ctype,shape,backing):
    import numpy as np

    if address is None:
        return None
    storage = (ctype*math.prod(shape)).from_address(address)
    # NumPy retains the native allocation through the memoryview and its slices.
    storage.owner = backing
    result = np.ctypeslib.as_array(storage).reshape(shape)
    result.flags.writeable = False
    return result


def _registration_view(read,release,layout,request,*inputs):
    from ctypes import byref, create_string_buffer
    import json

    request = json.dumps(request).encode('utf-8')
    error,view = create_string_buffer(1024),layout()
    handle = read(*inputs,request,len(request),byref(view),error,len(error))
    if handle is None:
        raise ValueError('无法读取涂装表面：'+error.value.decode('utf-8','replace'))
    backing = _RegisteredBuffers(handle,release)

    def array(name,ctype,shape):
        return _registered_array(getattr(view,name),ctype,shape,backing)

    return backing,view,array


@lru_cache(maxsize=1)
def material_atlas_kernel():
    from ctypes import (POINTER, Structure, c_bool, c_char_p, c_double, c_float,
                        c_int32, c_int64, c_size_t, c_ubyte, c_void_p)
    import numpy as np

    library = native_paint_library()
    read = getattr(library,'arachne_load_material_atlas_v2',None)
    if read is None:
        return None
    release = library.arachne_free_material_atlas_v1
    release.argtypes,release.restype = [c_void_p],None

    class AtlasView(Structure):
        _fields_ = [(name,c_void_p) for name in ('owner','positions','protected','collision','allowed','ids')]+[
            ('id_count',c_size_t),('eligible',c_void_p),('uv',c_void_p),
            ('side',c_size_t),('owner_wide',c_bool),('positions_wide',c_bool)]

    read.argtypes,read.restype = [c_char_p,c_size_t,POINTER(AtlasView),c_void_p,c_size_t],c_void_p

    def load(cache,bundle,material,step,surface_only=False):
        _,view,array = _registration_view(read,release,AtlasView,dict(
            cache=os.fspath(cache),bundle=os.fspath(bundle),material=material,step=step,surface_only=surface_only))
        shape = (view.side,view.side)
        count = view.side**2
        owner = array('owner',c_int64 if view.owner_wide else c_int32,(count,))
        positions = array('positions',c_double if view.positions_wide else c_float,(count,3))
        ids = array('ids',c_int32,(view.id_count,))
        def flags(name):
            pixels = array(name,c_ubyte,(count,))
            return pixels.view(np.bool_) if pixels is not None else None
        return owner,positions,ids,flags('allowed'),flags('protected'),flags('collision'),flags('eligible'),array('uv',c_float,(count,2)),shape

    return load


@lru_cache(maxsize=1)
def material_mesh_kernel():
    from collections import namedtuple
    from ctypes import POINTER, Structure, c_bool, c_char_p, c_float, c_int32, c_int64, c_size_t, c_ubyte, c_void_p
    import numpy as np

    library = native_paint_library()
    read = getattr(library,'arachne_load_material_mesh_v1',None)
    if read is None:
        return None
    release = library.arachne_free_material_mesh_v1
    release.argtypes,release.restype = [c_void_p],None

    class MeshView(Structure):
        _fields_ = [(name,c_void_p) for name in ('positions','valid','target','normals','objects','polygons','protected','bounds')]+[
            ('triangle_count',c_size_t),('target_count',c_size_t),('objects_wide',c_bool),('polygons_wide',c_bool)]

    read.argtypes,read.restype = [c_char_p,c_size_t,POINTER(MeshView),c_void_p,c_size_t],c_void_p
    Mesh = namedtuple('Mesh','positions valid target normals objects polygons protected bounds backing')

    def load(bundle,faces):
        backing,view,array = _registration_view(read,release,MeshView,dict(bundle=os.fspath(bundle),faces=os.fspath(faces)))
        count, target = view.triangle_count, view.target_count
        return Mesh(array('positions',c_float,(count,3,3)),array('valid',c_ubyte,(count,)).view(np.bool_),
                    array('target',c_float,(target,3,3)),array('normals',c_float,(target,3)),
                    array('objects',c_int64 if view.objects_wide else c_int32,(target,)),
                    array('polygons',c_int64 if view.polygons_wide else c_int32,(target,)),
                    array('protected',c_ubyte,(target,)).view(np.bool_),array('bounds',c_float,(2,3)),backing)

    return load


@lru_cache(maxsize=1)
def legacy_top_atlas_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_double, c_int64, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_project_legacy_top_v1',None)
    if solve is None:
        return None
    samples = graph_samples_type()
    vector = c_double*3

    class Projection(Structure):
        _fields_ = [('center',vector),('right',vector),('up',vector),('span',c_double),('grazing',c_double),
                    ('view',c_int64),('width',c_size_t),('height',c_size_t),('flip_u',c_bool),('flip_v',c_bool)]

    class Sources(Structure):
        _fields_ = [('xyz',samples),('scores',samples)]+[
            (name,c_void_p) for name in ('owners','allowed','choices','receiver','protected')]+[
            ('faces',c_size_t),('texels',c_size_t),('wide_owners',c_bool)]

    solve.argtypes,solve.restype = [POINTER(Sources),POINTER(Projection),c_void_p,c_void_p],c_bool

    def project(xyz,owner,allowed,choices,scores,receiver,protected,center,view,index,options,grazing):
        count = len(owner)
        faces = len(choices)
        if (xyz.shape!=(count,3) or owner.shape!=(count,) or allowed.shape!=(count,)
                or choices.shape!=(faces,) or scores.shape!=(faces,)
                or any(a.dtype not in (np.float32,np.float64) for a in (xyz,scores))
                or owner.dtype not in (np.int32,np.int64)):
            raise ValueError('旧顶视投影的图集或三角面索引无效')
        if (receiver.ndim!=2 or receiver.shape!=protected.shape or min(receiver.shape)<1
                or receiver.dtype!=np.uint8 or protected.dtype!=np.uint8):
            raise ValueError('旧顶视投影的接收区或保护区像素格式无效')
        xyz,scores = (np.require(a,requirements=('A',)) for a in (xyz,scores))
        owner = np.require(owner,requirements=('C','A'))
        allowed = np.require(allowed,np.bool_,('C','A'))
        choices = np.require(choices,np.int64,('C','A'))
        receiver,protected = (np.ascontiguousarray(a) for a in (receiver,protected))
        height,width = receiver.shape
        camera = Projection(vector(*center),vector(*view['right']),vector(*view['up']),view['span'],grazing,
                            index,width,height,bool(options.get('flip_u')),bool(options.get('flip_v')))
        source = Sources(samples(xyz.ctypes.data,*xyz.strides,xyz.itemsize==8),
                         samples(scores.ctypes.data,scores.strides[0],0,scores.itemsize==8),
                         *(a.ctypes.data for a in (owner,allowed,choices,receiver,protected)),
                         faces,count,owner.itemsize==8)
        valid = np.zeros(count,bool)
        uv = np.zeros((count,2),np.float32)
        if not solve(byref(source),byref(camera),valid.ctypes.data,uv.ctypes.data):
            raise ValueError('旧顶视投影的图集引用了不存在的三角面')
        return valid,uv

    return project


@lru_cache(maxsize=1)
def drawing_scratch_kernel():
    from contextlib import contextmanager
    from ctypes import POINTER, byref, c_bool, c_float, c_size_t, c_void_p, create_string_buffer
    import numpy as np

    library = native_paint_library()
    create = getattr(library,'arachne_create_drawing_scratch_v1',None)
    if create is None:
        return None
    release = library.arachne_free_drawing_scratch_v1
    pixels = POINTER(c_float)
    create.argtypes = [c_size_t,c_bool,POINTER(c_void_p),POINTER(pixels),c_void_p,c_size_t]
    create.restype = c_size_t
    release.argtypes,release.restype = [c_void_p],None

    @contextmanager
    def allocate(template):
        if template.dtype!=np.float32 or template.shape[-1:]!=(4,):
            raise ValueError('绘制临时缓冲区必须使用 RGBA 浮点像素')
        handle,address = c_void_p(),pixels()
        error = create_string_buffer(512)
        length = create(template.size//4,True,byref(handle),byref(address),error,len(error))
        if length:
            raise OSError('无法分配绘制临时缓冲区：'+error.raw[:length].decode(errors='replace'))
        try:
            yield np.ctypeslib.as_array(address,shape=(template.size,)).reshape(template.shape)
        finally:
            release(handle)

    return allocate


@lru_cache(maxsize=1)
def document_stack_kernel():
    from ctypes import (CFUNCTYPE, POINTER, Structure, addressof, byref, c_bool, c_char_p, c_float,
                        c_size_t, c_ssize_t, c_uint8, c_void_p, create_string_buffer, pointer)
    from json import dumps
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_render_document_stack_v3',None)
    if solve is None:
        return None
    Tone,tone_options = _composite_tone_options()
    tone_pointer = POINTER(Tone)
    pixel_pointer = POINTER(c_float)
    draw_signature = CFUNCTYPE(c_bool,c_size_t,c_uint8,pixel_pointer,c_ssize_t,c_bool,POINTER(c_float))
    mask_signature = CFUNCTYPE(c_bool,c_size_t,POINTER(c_void_p))

    class Callbacks(Structure):
        _fields_ = [('draw',draw_signature),('mask',mask_signature)]

    target = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    ColorSpace,style_space = _style_color_space()
    solve.argtypes = [c_char_p,c_size_t,POINTER(tone_pointer),target,c_size_t,c_size_t,POINTER(ColorSpace),
                      c_ssize_t,c_bool,POINTER(Callbacks),POINTER(c_ssize_t),c_void_p,c_size_t]
    solve.restype = c_size_t
    fields = ('id','parentId','kind','visible','opacity','clipped')

    def execute(result,layers,size,nominal_size,space,draw,read_mask,pick):
        if size<=0 or result.shape!=(size*size,4):
            raise ValueError('绘制图层需要 RGBA 缓冲区')
        summary = []
        for layer in layers:
            mode = layer.get('blend','normal')
            summary.append({**{key:layer[key] for key in fields if key in layer},
                            'mode':BLEND_MODE_CODES['normal' if mode=='passThrough' else mode],
                            'passthrough':mode=='passThrough', 'maskEnabled':layer.get('maskEnabled',False),
                            'styles':(_enabled_layer_styles(layer.get('styles',{})) or None)
                                      if layer['kind']=='group' else None})
        payload = dumps(summary,ensure_ascii=False,separators=(',',':')).encode()
        tones = (tone_pointer*len(layers))(*(pointer(tone_options(layer['blendIf'],space))
                                          if layer.get('blendIf') else None for layer in layers))
        masks = {}
        failure = None

        def checked(signature):
            def wrap(function):
                @signature
                def call(*args):
                    nonlocal failure
                    try:
                        function(*args)
                        return True
                    except BaseException as error:
                        if failure is None:
                            failure = error
                        return False
                return call
            return wrap

        def rgba(address):
            return np.ctypeslib.as_array(address,shape=(result.size,)).reshape(result.shape)

        @checked(draw_signature)
        def render_layer(index,action,address,sample,local,coverage):
            coverage[0] = draw(layers[index],rgba(address),action==3,action==2,sample,local)

        @checked(mask_signature)
        def borrow_mask(index,address):
            if not address:
                del masks[index]
            else:
                mask = read_mask(layers[index])
                if mask is not None:
                    masks[index] = mask
                    address[0] = addressof(mask.descriptor)

        hit = c_ssize_t(-1)
        error = create_string_buffer(512)
        callbacks = Callbacks(render_layer,borrow_mask)
        sample,local = pick if pick is not None else (-1,False)
        length = solve(payload,len(payload),tones,result,size,nominal_size,byref(style_space(space)),
                       sample,local,byref(callbacks),byref(hit),error,len(error))
        if length:
            if failure is not None:
                raise failure
            raise RuntimeError('绘制图层合成失败：'+error.raw[:length].decode(errors='replace'))
        return layers[hit.value]['id'] if hit.value>=0 else None

    return execute


@lru_cache(maxsize=1)
def material_stack_kernel():
    from ctypes import POINTER, Structure, c_bool, c_char_p, c_double, c_size_t, c_ssize_t, c_uint8, c_uint64, c_void_p, create_string_buffer
    from paint_channels import CHANNELS
    import json

    solve = getattr(native_paint_library(),'arachne_plan_material_stack_v1',None)
    if solve is None:
        return None

    class Layer(Structure):
        _fields_ = [('channels',c_double*len(CHANNELS)),('effects',c_uint64),('scope_from',c_ssize_t),
                    ('action',c_uint8),('anchors',c_uint8),('mask_enabled',c_bool)]

    solve.argtypes = [c_char_p,c_size_t,POINTER(Layer),c_size_t,c_void_p,c_size_t]
    solve.restype = c_bool
    fields = ('id','kind','parentId','visible','opacity','maskEnabled','maskEffects','channels','channelOpacity')
    actions = ('skip','draw','anchor','inspect','group','inspectGroup')

    def plan(layers,inspect=None,isolated=None):
        # Large stroke bodies and image documents stay with the existing loaders.
        metadata = [{key:layer[key] for key in fields if key in layer} for layer in layers]
        payload = json.dumps(dict(layers=metadata,inspect=inspect or None,isolated=isolated or None),
                             separators=(',',':')).encode()
        output = (Layer*len(layers))()
        error = create_string_buffer(512)
        if not solve(payload,len(payload),output,len(layers),error,len(error)):
            raise ValueError(error.value.decode(errors='replace'))
        return [
            (actions[row.action],row.scope_from,row.mask_enabled,
             [effect for index,effect in enumerate(layer.get('maskEffects',())) if row.effects & (1<<index)],
             {name:amount for name,amount in zip(CHANNELS,row.channels) if amount>0},
             tuple(name for index,name in enumerate(('coverage','luminance')) if row.anchors & (1<<index)))
            for layer,row in zip(layers,output)
        ]

    return plan


@lru_cache(maxsize=1)
def material_layer_mix_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_double, c_float, c_size_t, c_uint8, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_mix_material_layer_v1', None)
    if solve is None:
        return None
    Samples = graph_samples_type()

    class Channel(Structure):
        _fields_ = [('ink',Samples),('alpha',Samples),('overlay',Samples),('overlay_alpha',Samples),
                    ('column',c_size_t),('components',c_size_t),('opacity',c_double),('mode',c_uint8),
                    ('normalize_ink',c_bool),('rotate',c_bool),('weak_overlay',c_bool),('complement',c_float)]

    class Layer(Structure):
        _fields_ = [('mask',Samples),('decal_alpha',Samples),('opacity',c_double),('cos',c_double),('sin',c_double),
                    ('mark_coverage',c_bool),('strokes',c_bool),('input_only',c_bool)]

    class Anchors(Structure):
        _fields_ = [('coverage',c_void_p),('luminance',c_void_p)]

    target = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    flags = np.ctypeslib.ndpointer(dtype=np.bool_,ndim=1,flags=('C_CONTIGUOUS','WRITEABLE'))
    ids_type = np.ctypeslib.ndpointer(dtype=np.intp,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    solve.argtypes = [target,flags,c_size_t,ids_type,c_size_t,POINTER(Layer),POINTER(Channel),c_size_t,POINTER(Anchors)]
    solve.restype = c_bool
    modes = {name:BLEND_MODE_CODES[name] for name in
             ('normal','multiply','screen','overlay','subtract','darken','lighten','difference')}
    modes.update(add=BLEND_MODE_CODES['linearDodge'],normalCombine=20)

    def mix(result,written,ids,coverage,opacity,decal_alpha,mark_coverage,inputs,*,
            strokes=False,input_only=False,rotation=0,requested=()):
        if result.shape!=(len(written),14):
            raise ValueError('Invalid material layer destination')
        ids = np.require(ids,np.intp,('C','A'))
        count = len(ids)
        buffers = []

        def samples(value,components=1,dtype=None):
            if value is None:
                return Samples()
            array = np.require(value,dtype,('A',))
            constant = () if components==1 else (components,)
            rows = (count,) if components==1 else (count,components)
            if array.shape not in (constant,rows) or array.dtype not in (np.float32,np.float64):
                raise ValueError(f'Invalid material layer samples: {array.shape}, {array.dtype}')
            buffers.append(array)
            row_stride = 0 if array.shape==constant else array.strides[0]
            channel_stride = array.strides[-1] if components>1 else 0
            return Samples(array.ctypes.data,row_stride,channel_stride,array.itemsize==8)

        angle = math.radians(rotation)
        layer = Layer(samples(coverage),samples(decal_alpha),opacity,math.cos(angle),math.sin(angle),
                      mark_coverage,strokes,input_only)
        channels = []
        for column,value,blend,amount,alpha,overlay,overlay_alpha,normalize_ink,rotate in inputs:
            first,components = (column.start,column.stop-column.start) if isinstance(column,slice) else (column,1)
            mode = modes[blend]
            if components not in (1,3) or not 0<=first<=14-components or mode==20 and components!=3:
                raise ValueError('Invalid material layer channel')
            # A scalar slider uses float32 inside blend modes and float64 in the final mix.
            weak = type(value) in (float,int)
            dtype = (np.float32 if mode else np.float64) if weak else None
            weak_overlay = weak and components==1 and blend=='overlay'
            channels.append(Channel(samples(value,components,dtype),samples(alpha),
                                    samples(overlay,components,np.float32),samples(overlay_alpha,dtype=np.float32),
                                    first,components,amount,mode,normalize_ink,rotate,
                                    weak_overlay,1-value if weak_overlay else 0))
        descriptors = (Channel*len(channels))(*channels)
        tiles = {name:np.zeros(len(result),np.float32) for name in requested}
        anchors = Anchors(*(tiles[name].ctypes.data if name in tiles else None for name in ('coverage','luminance')))
        if not solve(result,written,len(result),ids,count,byref(layer),descriptors,len(channels),byref(anchors)):
            raise ValueError('Invalid material layer coordinates')
        return tiles

    return mix


@lru_cache(maxsize=1)
def material_group_workspace_kernel():
    from ctypes import CFUNCTYPE, POINTER, Structure, c_bool, c_double, c_size_t, c_ubyte, c_void_p
    from weakref import finalize
    import numpy as np

    library = native_paint_library()
    create = getattr(library,'arachne_create_material_groups_v1',None)
    if create is None:
        return None
    release = library.arachne_free_material_groups_v1
    seed = library.arachne_seed_material_tile_v1
    move = library.arachne_transition_material_groups_v1

    class Mask(Structure):
        _fields_ = [('values',c_void_p),('opacity',c_double),('wide',c_bool),('generated',c_bool)]

    read_mask = CFUNCTYPE(c_bool,c_size_t,POINTER(Mask))
    create.argtypes,create.restype = [],c_void_p
    release.argtypes,release.restype = [c_void_p],None
    seed.argtypes,seed.restype = [c_void_p,c_size_t,c_void_p],None
    move.argtypes,move.restype = [c_void_p,c_void_p,c_size_t,c_void_p,c_void_p,c_size_t,read_mask],c_void_p

    class Workspace:
        def __init__(self):
            self.handle = create()
            finalize(self,release,self.handle)

        @staticmethod
        def seed(pixels,base):
            seed(pixels.ctypes.data,len(pixels),base.ctypes.data)

        def move(self,pixels,root,target,load_mask):
            held = failure = None
            count = len(pixels)

            @read_mask
            def load(group,output):
                nonlocal held,failure
                try:
                    held,opacity,generated = load_mask(group)
                    if (held.shape!=(count,) or held.dtype not in (np.float32,np.float64)
                            or not held.flags.c_contiguous or not held.flags.aligned):
                        raise ValueError('材质图层组的覆盖缓冲区格式无效')
                    output[0] = Mask(held.ctypes.data,opacity,held.itemsize==8,generated)
                    return True
                except BaseException as error:
                    failure = error
                    return False

            flags = move(self.handle,target.ctypes.data,len(target),pixels.ctypes.data,root.ctypes.data,count,load)
            if failure is not None:
                raise failure
            if flags==root.ctypes.data:
                return root
            if flags is None:
                raise ValueError('无法完成材质图层组切换')
            storage = (c_ubyte*count).from_address(flags)
            storage.owner = self
            return np.ctypeslib.as_array(storage).view(np.bool_)

    return Workspace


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
def adjustment_kernels():
    from contextlib import contextmanager
    from ctypes import POINTER, Structure, byref, c_bool, c_char_p, c_float, c_size_t, c_uint8, c_void_p
    from json import dumps
    import numpy as np
    from image_color_spaces import GRAY_SPACES, transfer_parameters

    library = native_paint_library()
    prepare = getattr(library,'arachne_prepare_adjustment_v1',None)
    if prepare is None:
        return None
    point = library.arachne_apply_adjustment_rgb_v1
    layer = getattr(library,'arachne_apply_adjustment_layer_v2',None)
    if layer is None:
        return None
    release = library.arachne_free_adjustment_v1

    class Options(Structure):
        _fields_ = [('encode',c_float*3),('decode',c_float*3),('opacity',c_float),('kind',c_uint8),
                    ('gray',c_bool),('blend',c_uint8)]

    source = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    target = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    prepare.argtypes,prepare.restype = [c_char_p,c_size_t,POINTER(c_bool)],c_void_p
    point.argtypes,point.restype = [c_void_p,source,target,c_size_t],None
    layer.argtypes,layer.restype = [c_void_p,target,c_size_t,POINTER(Options),POINTER(_drawing_mask_type())],None
    release.argtypes,release.restype = [c_void_p],None

    @contextmanager
    def program(params):
        payload = dumps(params,separators=(',',':')).encode()
        neutral = c_bool()
        handle = prepare(payload,len(payload),byref(neutral))
        if handle is None:
            raise ValueError('绘制调色层参数无效')
        try:
            yield handle,neutral.value
        finally:
            release(handle)

    def adjust_rgb(pixels,params):
        if pixels.ndim!=2 or pixels.shape[1]!=3:
            raise ValueError('调色需要 RGB 缓冲区')
        pixels = np.require(pixels,np.float32,('C','A'))
        result = np.empty_like(pixels)
        with program(params) as (handle,_):
            point(handle,pixels,result,len(pixels))
        return result

    def adjust_layer(pixels,params,mode,space,opacity,prepare_mask):
        if pixels.ndim!=2 or pixels.shape[1]!=4:
            raise ValueError('绘制调色层需要 RGBA 缓冲区')
        with program(params) as (handle,neutral):
            if neutral and mode=='normal':
                return
            if params['type']=='exposure':
                space = 'linear'
            kind,*encode = transfer_parameters(space,True)
            _,*decode = transfer_parameters(space,False)
            options = Options((c_float*3)(*encode),(c_float*3)(*decode),opacity,
                              kind,space in GRAY_SPACES,BLEND_MODE_CODES[mode])
            mask = prepare_mask() if prepare_mask is not None else None
            layer(handle,pixels,len(pixels),byref(options),_drawing_mask_arg(mask))

    return adjust_rgb,adjust_layer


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
    from ctypes import POINTER, Structure, byref, c_bool, c_char_p, c_double, c_float, c_size_t, c_uint8
    import numpy as np

    library = native_paint_library()
    solve_f32 = getattr(library,'arachne_color_transfer_v1',None)
    solve_f64 = getattr(library,'arachne_color_transfer_f64_v1',None)
    lookup = getattr(library,'arachne_document_transfer_parameters_v1',None)
    if solve_f32 is None or solve_f64 is None or lookup is None:
        return None

    class Parameters(Structure):
        _fields_ = [('kind',c_uint8),('curve',c_double*3)]

    lookup.argtypes,lookup.restype = [c_char_p,c_size_t,c_bool,POINTER(Parameters)],c_bool
    solvers = {}
    for dtype,scalar,solve in ((np.float32,c_float,solve_f32),(np.float64,c_double,solve_f64)):
        vector = np.ctypeslib.ndpointer(dtype=dtype,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
        output = np.ctypeslib.ndpointer(dtype=dtype,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
        solve.argtypes = [vector,output,c_size_t,c_uint8,c_bool,c_bool,scalar,scalar,scalar]
        solve.restype = None
        solvers[np.dtype(dtype)] = solve

    def parameters(space,encoding):
        name = space.encode('utf-8')
        options = Parameters()
        if not lookup(name,len(name),encoding,byref(options)):
            raise ValueError('绘制颜色空间无效')
        return options.kind,*options.curve

    def transfer(pixels,kind,encoding,gray,a,b,exponent):
        dtype = np.float32 if pixels.dtype==np.float16 else pixels.dtype
        source = np.require(pixels,dtype,('C','A')).reshape(-1)
        result = np.empty_like(source)
        solvers[source.dtype](source,result,source.size,kind,encoding,gray,a,b,exponent)
        output = result.astype(pixels.dtype,copy=False).reshape(pixels.shape)
        return output if pixels.ndim else output[()]

    return transfer,parameters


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
    from ctypes import POINTER, c_bool, c_char_p, c_double, c_float, c_size_t, c_ssize_t, c_uint8, c_void_p, create_string_buffer
    import numpy as np
    from image_color_spaces import transfer_parameters

    write = getattr(native_paint_library(),'arachne_write_document_exr_v2',None)
    if write is None:
        return None
    dimensions = c_size_t*2
    transfer, matrix, primaries = c_float*3,c_double*9,c_float*8
    write.argtypes = [c_char_p,c_size_t,c_void_p,c_ssize_t,dimensions,c_bool,c_uint8,transfer,
                      POINTER(matrix),c_bool,POINTER(matrix),primaries,c_char_p,c_size_t,c_void_p,c_size_t]
    write.restype = c_size_t

    def export(destination,pixels,space,settings):
        if pixels.dtype!=np.uint8 or pixels.ndim!=3 or pixels.shape[2]!=4 or min(pixels.shape[:2])<1:
            raise ValueError('OpenEXR 需要非空的 8 位 RGBA 文档像素')
        path = os.fsdecode(destination).encode('utf-16-le','surrogatepass') if os.name=='nt' else os.fsencode(destination)
        if pixels.strides[1:]!=(4,1):
            pixels = np.ascontiguousarray(pixels)
        height,width = pixels.shape[:2]
        kind,*params = transfer_parameters(space,False)
        source,target = settings['sourceMatrix'],settings.get('targetMatrix')
        color_id = settings['space'].encode('ascii')
        error = create_string_buffer(512)
        count = write(path,len(path),pixels.ctypes.data,pixels.strides[0],dimensions(width,height),
                      settings['bitDepth']==16,kind,transfer(*params),
                      matrix(*source) if source is not None else None,settings['inverseSource'],
                      matrix(*target) if target is not None else None,primaries(*settings['primaries']),
                      color_id,len(color_id),error,len(error))
        if count:
            raise OSError('写入 OpenEXR 失败：'+error.raw[:count].decode('utf-8','replace'))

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
def framed_document_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_char_p, c_double, c_float, c_size_t, c_uint8, c_void_p, string_at
    import numpy as np
    from image_color_spaces import GRAY_SPACES, PROFILED_SPACES, profile_bytes, transfer_parameters

    library = native_paint_library()
    plan = getattr(library,'arachne_plan_document_frame_v1',None)
    if plan is None:
        return None
    pack = library.arachne_pack_document_frame_v1
    encode = library.arachne_encode_document_frame_png_v1
    release = library.arachne_free_document_png_v1
    size,frame = c_size_t*2,c_double*4

    class Layout(Structure):
        _fields_ = [('origin',size),('shape',size),('target',size),('region',c_float*4),('resize',c_bool)]

    class Encoding(Structure):
        _fields_ = [('params',c_float*3),('kind',c_uint8),('gray',c_bool),('codes',c_void_p),('edges',c_void_p)]

    plan.argtypes = [size,size,frame,c_size_t,POINTER(size),POINTER(size),POINTER(Layout)]
    plan.restype = c_bool
    packed_args = [c_void_p,c_size_t,POINTER(Layout),POINTER(Encoding)]
    pack.argtypes = [*packed_args,c_void_p]
    pack.restype = None
    encode.argtypes = [*packed_args,c_uint8,c_char_p,c_size_t,POINTER(c_size_t)]
    encode.restype = c_void_p
    release.argtypes = [c_void_p,c_size_t]
    release.restype = None

    def layout(source,dimensions,box,limit=None,target=None,window=None):
        result = Layout()
        if not plan(size(*source),size(*dimensions),frame(*box),max(dimensions) if limit is None else limit,
                    size(*target) if target is not None else None,
                    size(*window[:2]) if window is not None else None,byref(result)):
            raise ValueError('图像画布或输出尺寸无效')
        return result

    def finish(pixels,side,layout,space,png=False):
        if (pixels.shape!=(side*side,4) or pixels.dtype!=np.float32 or not pixels.flags.carray):
            raise ValueError('图像合成颜色缓冲区无效')
        kind,*curve = transfer_parameters(space,True)
        codes,edges = srgb_quantization() if kind==1 else (None,None)
        color = Encoding((c_float*3)(*curve),kind,space in GRAY_SPACES,
                         codes.ctypes.data if codes is not None else None,
                         edges.ctypes.data if edges is not None else None)
        args = (pixels.ctypes.data,side,byref(layout),byref(color))
        if not png:
            width,height = layout.target
            output = np.empty((height,width,4),dtype=np.uint8)
            pack(*args,output.ctypes.data)
            return output
        tag = 1 if space=='srgb' else 2 if space=='linear' else 0
        profile = profile_bytes(space) if space in PROFILED_SPACES else b''
        length = c_size_t()
        address = encode(*args,tag,profile,len(profile),byref(length))
        if not address:
            raise ValueError('无法编码 PNG')
        try:
            return string_at(address,length.value)
        finally:
            release(address,length.value)

    return layout,finish


@lru_cache(maxsize=1)
def raster_png_reader():
    from ctypes import Structure, byref, c_char_p, c_size_t, c_uint8, c_uint32, c_void_p
    library = native_paint_library()
    open_raster = library.arachne_open_document_raster_v1
    close_raster = library.arachne_close_document_raster_v1
    open_raster.argtypes, open_raster.restype = [c_char_p,c_size_t,c_void_p], c_void_p
    close_raster.argtypes, close_raster.restype = [c_void_p], None

    class Tags(Structure):
        _fields_ = [('width',c_uint32),('height',c_uint32),('cicp',c_uint8*4),('flags',c_uint8),
                    ('profile',c_void_p),('profile_length',c_size_t)]

    def open_png(path):
        tags = Tags()
        return open_raster(path,len(path),byref(tags)),tags

    return open_png,close_raster


@lru_cache(maxsize=1)
def brush_png_kernel():
    from ctypes import c_bool, c_uint8, c_void_p
    import numpy as np

    decode = getattr(native_paint_library(),'arachne_decode_brush_png_v1',None)
    if decode is None:
        raise RuntimeError('缺少 Rust 笔刷图片解码组件，请重新构建原生组件或更新桌面版')
    open_raster, close_raster = raster_png_reader()
    output = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    decode.argtypes, decode.restype = [c_void_p,c_bool,output], c_uint8

    def load(file,tip):
        reader,tags = open_raster(os.fsdecode(file).encode('utf-8'))
        if not reader:
            raise ValueError('无法读取笔刷 PNG')
        try:
            if not (1 <= tags.width <= 1024 and 1 <= tags.height <= 1024):
                raise ValueError('请选择不超过 1024 × 1024 的笔刷图片')
            coverage = np.empty((tags.height,tags.width),dtype=np.float32)
            if decode(reader,tip,coverage)!=1:
                raise ValueError('笔刷 PNG 数据损坏，请重新导入图片')
            return coverage
        finally:
            close_raster(reader)

    return load


@lru_cache(maxsize=1)
def document_raster_kernel():
    from ctypes import c_bool, c_size_t, c_uint8, c_uint32, c_void_p, string_at
    import numpy as np
    from image_color_spaces import convert_pixels, input_space_from_tags, png_cicp_space

    library = native_paint_library()
    solve = getattr(library,'arachne_decode_document_raster_v3',None)
    if solve is None:
        return None
    open_raster, close_raster = raster_png_reader()
    read_bytes = getattr(library,'arachne_decode_document_bytes_v1',None)

    table = np.ctypeslib.ndpointer(dtype=np.float32,shape=(256,),flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32,ndim=3,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    crop = c_uint32*4
    extent = c_uint32*2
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
        reader,tags = open_raster(path)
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
                    convert_pixels(pixels,*conversion,in_place=True)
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


@lru_cache(maxsize=1)
def material_image_cache_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_char_p, c_size_t, c_uint8, c_void_p, create_string_buffer
    from weakref import finalize
    import numpy as np

    library = native_paint_library()
    read = getattr(library, 'arachne_load_material_image_v1', None)
    if read is None:
        return None
    release = library.arachne_free_material_image_v1
    create_cache = library.arachne_create_material_image_cache_v1
    free_cache = library.arachne_free_material_image_cache_v1
    cache_stats = library.arachne_material_image_cache_stats_v1
    extent = c_size_t * 2

    class Request(Structure):
        _fields_ = [('path',c_char_p),('path_length',c_size_t),('profile',c_char_p),('profile_length',c_size_t),
                    ('edge',c_size_t),('channels',c_uint8)]

    class ImageView(Structure):
        _fields_ = [('size',extent),('pixels',c_void_p),('image',c_void_p)]

    read.argtypes = [c_void_p,c_void_p,POINTER(Request),c_bool,POINTER(ImageView),c_void_p,c_size_t]
    read.restype = c_size_t
    release.argtypes,release.restype = [c_void_p],None
    create_cache.argtypes,create_cache.restype = [c_size_t,c_size_t,c_bool],c_void_p
    free_cache.argtypes,free_cache.restype = [c_void_p],None
    cache_stats.argtypes,cache_stats.restype = [c_void_p,extent],None

    def load(file, mode, max_edge=None, profile=None, *, cache=None, preview=None, spill=False):
        channels = {'L':1, 'RGB':3, 'RGBA':4}[mode]
        path = os.fsdecode(file).encode('utf-8')
        space = (profile or '').encode('utf-8')
        out,error = ImageView(),create_string_buffer(512)
        request = Request(path,len(path),space,len(space),max_edge or 0,channels)
        used = read(cache.handle if cache else None,preview.handle if preview else None,
                    byref(request),spill,byref(out),error,len(error))
        if used:
            raise ValueError('无法读取材质 PNG：' + error.raw[:used].decode('utf-8','replace'))
        width,height = out.size
        length = width * height * channels
        storage = (c_uint8 * length).from_address(out.pixels)
        # Cache eviction only releases its Arc. Every derived NumPy view
        # retains this independent reference, including read-only mappings.
        finalize(storage,release,out.image)
        shape = (height,width) if channels==1 else (height,width,channels)
        return np.frombuffer(memoryview(storage).toreadonly(),dtype=np.uint8).reshape(shape)

    class Cache:
        def __init__(self, budget, max_entries=0, *, preview=False):
            self.handle = create_cache(budget,max_entries,preview)
            self.release = finalize(self,free_cache,self.handle)

        def stats(self):
            output = extent()
            cache_stats(self.handle,output)
            return tuple(output)

    return Cache,load


@lru_cache(maxsize=1)
def material_bake_output_kernel():
    from ctypes import c_bool, c_char_p, c_size_t, c_void_p, create_string_buffer
    import json
    import numpy as np

    write = getattr(native_paint_library(), 'arachne_write_material_bake_v1', None)
    if write is None:
        return None
    mask_ptrs = c_void_p * 4
    write.argtypes = [c_void_p, c_void_p, mask_ptrs, c_size_t, c_size_t,
                      c_char_p, c_size_t, c_void_p, c_size_t]
    write.restype = c_bool

    def validated(array, shape, dtype):
        if array.shape != shape or array.dtype != dtype or not array.flags.c_contiguous:
            raise ValueError('烘焙像素缓冲格式无效')
        return array.ctypes.data

    def save(pixels, graph, masks, config):
        height, width = pixels.shape[:2]
        packed = validated(pixels, (height, width, 14), np.uint8)
        graph_address = None if graph is None else validated(graph, (height * width, 14), np.uint8)
        if len(masks) != 4:
            raise ValueError('烘焙覆盖缓冲格式无效')
        addresses = mask_ptrs(*(validated(mask, (height * width,), np.bool_) for mask in masks))
        settings = json.dumps(config, ensure_ascii=False, separators=(',', ':')).encode('utf8')
        error = create_string_buffer(768)
        if not write(packed, graph_address, addresses, width, height, settings, len(settings), error, len(error)):
            raise ValueError('无法保存烘焙贴图：' + error.value.decode('utf8'))

    return save


@lru_cache(maxsize=1)
def material_texture_view_types():
    from ctypes import Structure, c_bool, c_size_t, c_ssize_t, c_void_p

    class Image(Structure):
        _fields_ = [('pixels',c_void_p),('strides',c_ssize_t*3),('width',c_size_t),('height',c_size_t)]

    axis = graph_samples_type()

    class Coordinates(Structure):
        _fields_ = [('u',axis),('v',axis),('flip_v',c_bool)]

    return Image,Coordinates


def material_texture_image(image):
    from ctypes import c_ssize_t
    import numpy as np

    if image.dtype!=np.uint8 or image.ndim not in (2,3) or min(image.shape[:2])<1:
        raise ValueError('材质贴图的像素格式无效')
    Image,_ = material_texture_view_types()
    height,width = image.shape[:2]
    return Image(image.ctypes.data,(c_ssize_t*3)(*image.strides[:2],image.strides[2] if image.ndim==3 else 0),
                 width,height)


def material_texture_coordinates(u,v,flip_v=False):
    import numpy as np

    if (u.ndim!=1 or v.shape!=u.shape
            or any(a.dtype not in (np.float32,np.float64) or not a.flags.aligned for a in (u,v))):
        raise ValueError('材质贴图的 UV 坐标格式无效')
    _,Coordinates = material_texture_view_types()
    axis = graph_samples_type()
    return Coordinates(*(axis(a.ctypes.data,a.strides[0],0,a.itemsize==8) for a in (u,v)),flip_v)


@lru_cache(maxsize=1)
def material_texture_kernel():
    from ctypes import POINTER, byref, c_bool, c_size_t, c_uint8
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_sample_texture_v2', None)
    if solve is None:
        return None
    Image,Coordinates = material_texture_view_types()
    table = np.ctypeslib.ndpointer(dtype=np.float32,shape=(256,),flags=('C_CONTIGUOUS','ALIGNED'))
    pixels = np.ctypeslib.ndpointer(dtype=np.float64,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [POINTER(Image),POINTER(Coordinates),c_size_t,c_size_t,c_uint8,c_bool,table,table,pixels]
    solve.restype = c_bool

    def sample(image,u,v,mode,color,linear,*,premultiply=False,flip_v=False):
        source,coords = material_texture_image(image),material_texture_coordinates(u,v,flip_v)
        channels = 1 if image.ndim==2 else image.shape[2]
        output = np.empty((len(u),)+image.shape[2:],dtype=np.float64)
        if not solve(byref(source),byref(coords),len(u),channels,mode,premultiply,color,linear,output):
            raise ValueError('材质贴图采样超出支持的通道或 UV 范围')
        return output

    return sample


@lru_cache(maxsize=1)
def graph_samples_type():
    from ctypes import Structure, c_ssize_t, c_uint8, c_void_p

    class Samples(Structure):
        _fields_ = [('samples',c_void_p),('row_stride',c_ssize_t),('channel_stride',c_ssize_t),('kind',c_uint8)]

    return Samples


@lru_cache(maxsize=1)
def material_plan_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_char_p, c_int64, c_size_t, c_void_p, create_string_buffer
    from weakref import finalize
    import json
    import numpy as np

    library = native_paint_library()
    compile_plan = getattr(library, 'arachne_compile_material_plan_v1', None)
    if compile_plan is None:
        return None
    solve = library.arachne_evaluate_material_plan_v1
    release = library.arachne_free_material_plan_v1
    samples = graph_samples_type()
    extent = c_int64 * 2
    table = np.ctypeslib.ndpointer(dtype=np.float32,shape=(256,),flags=('C_CONTIGUOUS','ALIGNED'))
    ids = np.ctypeslib.ndpointer(dtype=np.int64,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))

    class Image(Structure):
        _fields_ = [('pixels',c_void_p),('width',c_size_t),('height',c_size_t)]

    compile_plan.argtypes = [c_char_p,c_size_t,table,table,c_bool,c_bool,c_void_p,c_size_t]
    compile_plan.restype = c_void_p
    solve.argtypes = [c_void_p,POINTER(Image),c_size_t,POINTER(samples),c_size_t,
                      ids,c_size_t,extent,POINTER(samples),c_void_p]
    solve.restype = c_bool
    release.argtypes, release.restype = [c_void_p], None
    fused = np.interp(.193,[0.0,.91],[.25,.75]) != (.75-.25)/.91*.193+.25
    with np.errstate(invalid='ignore'):
        saturating_indices = np.array([1e21]).astype(np.int64)[0] > 0

    class CompiledPlan:
        def __init__(self, plan, images, srgb, linear):
            self.images = tuple(np.ascontiguousarray(image) for image in images)
            if any(image.dtype != np.uint8 or image.shape[2:] != (4,) or min(image.shape[:2]) < 1
                   for image in self.images):
                raise ValueError('材质图像像素格式无效')
            self.inputs = (Image*len(self.images))(*(Image(im.ctypes.data,im.shape[1],im.shape[0]) for im in self.images))
            settings = json.dumps(plan,separators=(',',':')).encode('utf8')
            error = create_string_buffer(512)
            self.plan = compile_plan(settings,len(settings),srgb,linear,fused,saturating_indices,error,len(error))
            if not self.plan:
                raise ValueError(error.value.decode('utf8'))
            finalize(self,release,self.plan)

        def __call__(self, paint, indices, width, height, uv=None):
            if paint.ndim != 2 or paint.dtype not in (np.float32,np.float64) or np.shape(indices) != (len(paint),):
                raise ValueError('材质图计算缓冲格式无效')
            paint = np.require(paint,requirements=('A',))
            indices = np.require(indices,np.int64,('C','A'))
            source = samples(paint.ctypes.data,*paint.strides,paint.itemsize==8)
            coords = None
            if uv is not None:
                if uv.shape != (len(paint),2) or uv.dtype not in (np.float32,np.float64):
                    raise ValueError('材质图 UV 格式无效')
                uv = np.require(uv,requirements=('A',))
                coords = byref(samples(uv.ctypes.data,*uv.strides,uv.itemsize==8))
            result = np.empty(paint.shape,paint.dtype)
            if not solve(self.plan,self.inputs,len(self.inputs),byref(source),paint.shape[1],
                         indices,len(indices),extent(width,height),coords,result.ctypes.data):
                raise ValueError('材质图计算缓冲格式无效')
            return result

    return CompiledPlan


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
def material_tile_coordinates_kernel():
    from ctypes import POINTER, Structure, byref, c_size_t, c_uint8, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_material_tile_coordinates_v1',None)
    if solve is None:
        return None

    class Tile(Structure):
        _fields_ = [(name,c_size_t) for name in ('width','height','start','end')]

    class Source(Structure):
        _fields_ = [('pixels',c_void_p),('length',c_size_t),('kind',c_uint8)]

    class Coordinates(Structure):
        _fields_ = [(name,c_void_p) for name in ('ids','selected','u','v')] + [
            ('capacity',c_size_t),('first',c_size_t)]

    solve.argtypes = [POINTER(Tile),POINTER(Source),POINTER(Coordinates)]
    solve.restype = c_size_t

    def collect(shape,start,end,*,allowed=None,indices=None):
        height,width = shape
        if min(height,width)<2 or not 0<=start<=end<=height*width:
            raise ValueError('材质图集像素块超出范围')
        capacity = end-start
        source = Source()
        if indices is not None:
            if allowed is not None or indices.ndim!=1 or indices.dtype not in (np.int32,np.int64):
                raise ValueError('材质图集像素索引无效')
            indices = np.require(indices,requirements=('C','A'))
            source = Source(indices.ctypes.data,len(indices),2 if indices.itemsize==8 else 1)
            capacity = min(capacity,len(indices))
        elif allowed is not None:
            if allowed.dtype!=np.bool_ or allowed.shape!=(height*width,):
                raise ValueError('材质图集覆盖数据无效')
            allowed = np.require(allowed[start:end],requirements=('C','A'))
            source = Source(allowed.ctypes.data,len(allowed),0)
        ids,selected = np.empty(capacity,np.int64),np.empty(capacity,np.intp)
        u,v = np.empty(capacity,np.float64),np.empty(capacity,np.float64)
        output = Coordinates(ids.ctypes.data,selected.ctypes.data,u.ctypes.data,v.ctypes.data,capacity)
        used = solve(byref(Tile(width,height,start,end)),byref(source),byref(output))
        if used>capacity:
            raise ValueError('材质图集像素索引重复')
        return ids[:used],selected[:used],u[:used],v[:used],slice(output.first,output.first+used)

    return collect


@lru_cache(maxsize=1)
def material_layer_transform_type():
    from ctypes import Structure, c_double

    class Transform(Structure):
        _fields_ = [('origin',c_double*2),('scale',c_double*2),('offset',c_double*2),('cos',c_double),('sin',c_double)]

    return Transform


@lru_cache(maxsize=1)
def decal_sample_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_double, c_size_t, c_void_p
    import numpy as np

    library = native_paint_library()
    prepare = getattr(library,'arachne_prepare_decal_map_v1',None)
    collect = getattr(library,'arachne_collect_decal_samples_v2',None)
    if prepare is None or collect is None:
        return None

    class Plan(Structure):
        _fields_ = [('transform',material_layer_transform_type()),('width',c_size_t),('height',c_size_t),
                    ('bounds',c_size_t*4),('canvas',c_bool)]

    pair = c_double*2
    prepare.argtypes = [POINTER(Plan),POINTER(pair),POINTER(pair),c_double,c_double,*([c_size_t]*4),c_bool]
    prepare.restype = None
    collect.argtypes = [POINTER(Plan),c_void_p,c_void_p,c_void_p,c_size_t,c_size_t,*([c_void_p]*4)]
    collect.restype = c_size_t

    def build(layer,image_shape,shape,allowed,reference_valid=None,reference_uv=None):
        height,width = shape
        image_height,image_width = image_shape[:2]
        canvas = layer.get('space')=='uv'
        atlas_count = len(allowed)
        if (allowed.shape != (height*width,) or allowed.dtype!=np.bool_ or
                min(height,width,image_height,image_width)<1):
            raise ValueError('平面贴花的图集或图像尺寸无效')
        if not canvas and (reference_valid is None or reference_uv is None
                           or reference_valid.shape!=(atlas_count,) or reference_valid.dtype!=np.bool_
                           or reference_uv.shape!=(atlas_count,2) or reference_uv.dtype!=np.float32):
            raise ValueError('旧顶视贴花的投影数据无效')
        allowed = np.require(allowed,requirements=('C','A'))
        if not canvas:
            reference_valid = np.require(reference_valid,requirements=('C','A'))
            reference_uv = np.require(reference_uv,requirements=('C','A'))
        plan = Plan()
        origin,axes = pair(layer['x'],layer['y']),pair(*layer.get('uvScale',(1,1)))
        prepare(byref(plan),byref(origin),byref(axes),layer['scale'],layer['rotation'],
                width,height,image_width,image_height,canvas)
        dtype = np.float64 if canvas else np.float32

        def samples(start,end):
            if not 0<=start<=end<=atlas_count:
                raise ValueError('平面贴花的图集块超出范围')
            count = end-start
            ids,selected = np.empty(count,np.intp),np.empty(count,np.intp)
            u,v = np.empty(count,dtype),np.empty(count,dtype)
            used = collect(byref(plan),allowed.ctypes.data,None if canvas else reference_valid.ctypes.data,
                           None if canvas else reference_uv.ctypes.data,start,end,
                           ids.ctypes.data,selected.ctypes.data,u.ctypes.data,v.ctypes.data)
            return ids[:used],selected[:used],u[:used],v[:used]

        return samples

    return build


@lru_cache(maxsize=1)
def material_layer_uv_kernel():
    from ctypes import POINTER, byref, c_bool, c_double, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_material_layer_uv_v1',None)
    if solve is None:
        return None
    samples = graph_samples_type()

    Transform = material_layer_transform_type()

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
def material_mask_stack_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_char_p, c_float, c_size_t, c_ssize_t, c_void_p
    from weakref import finalize
    import json
    import numpy as np

    library = native_paint_library()
    compile_mask = getattr(library,'arachne_compile_material_mask_v1',None)
    if compile_mask is None:
        return None
    solve = getattr(library,"arachne_evaluate_material_mask_v2",None)
    if solve is None:
        return None
    free_mask = library.arachne_free_material_mask_v1
    create_cache = library.arachne_create_mask_preview_v1
    free_cache = library.arachne_free_mask_preview_v1
    cache_count = library.arachne_mask_preview_count_v1
    samples = graph_samples_type()
    point = c_float*3
    with np.errstate(invalid='ignore'):
        saturating_cells = np.array([-1],dtype=np.float32).astype(np.uint32)[0]==0

    class Geometry(Structure):
        _fields_ = [('allowed',c_void_p),('count',c_size_t),('points',samples),('normals',samples),
                    ('owners',c_void_p),('wide_owners',c_bool),('saturating_cells',c_bool),('triangles',c_void_p),('angles',c_void_p),
                    ('face_count',c_size_t),('low',point),('high',point)]

    Image,Coordinates = material_texture_view_types()

    class Sources(Structure):
        _fields_ = [('image',Image),('indices',c_void_p),('alpha',c_void_p),('value',c_void_p),('size',c_size_t)]

    class Tile(Structure):
        _fields_ = [('ids',c_void_p),('count',c_size_t),('coordinates',Coordinates)]

    class Anchor(Structure):
        _fields_ = [('values',c_void_p),('first',c_ssize_t),('count',c_size_t)]

    table = np.ctypeslib.ndpointer(dtype=np.float32,shape=(256,),flags=('C_CONTIGUOUS','ALIGNED'))
    compile_mask.argtypes,compile_mask.restype = [c_char_p,c_size_t],c_void_p
    solve.argtypes = [c_void_p,POINTER(Geometry),c_void_p,POINTER(Sources),POINTER(Tile),
                      POINTER(Anchor),table,c_void_p]
    solve.restype = c_bool
    free_mask.argtypes,free_mask.restype = [c_void_p],None
    create_cache.argtypes,create_cache.restype = [],c_void_p
    free_cache.argtypes,free_cache.restype = [c_void_p],None
    cache_count.argtypes,cache_count.restype = [c_void_p],c_size_t

    def field(array,size):
        if array.shape!=(size,3) or array.dtype!=np.float32 or not array.flags.aligned:
            raise ValueError('材质蒙版表面格式无效')
        return samples(array.ctypes.data,*array.strides,0)

    class SurfaceMasks:
        def __init__(self,surface,linear):
            self.surface,self.linear = surface,linear
            allowed,owners = surface.allowed,surface.owner
            triangles = surface.target_triangles
            if (allowed.ndim!=1 or allowed.dtype!=np.bool_ or owners.shape!=allowed.shape or
                owners.dtype not in (np.int32,np.int64) or triangles.shape[1:]!=(3,3) or
                triangles.dtype!=np.float32 or
                not all(a.flags.c_contiguous and a.flags.aligned for a in (allowed,owners,triangles))):
                raise ValueError('材质蒙版表面格式无效')
            self.geometry = Geometry(allowed.ctypes.data,len(allowed),field(surface.xyz,len(allowed)),
                field(surface.normals,len(triangles)),owners.ctypes.data,owners.itemsize==8,saturating_cells,
                triangles.ctypes.data,None,len(triangles),point(*surface.low),point(*surface.high))
            if not hasattr(surface,'native_mask_preview'):
                cache = create_cache()
                finalize(surface,free_cache,cache)
                surface.native_mask_preview = cache
            self.cache = surface.native_mask_preview

        @property
        def cached_generators(self):
            return cache_count(self.cache)

        def compile(self,image,strokes,base,effects,after):
            if any(e['kind']=='edgeWear' for e in effects) and not self.geometry.angles:
                surface = self.surface
                if not hasattr(surface,'crease_angles'):
                    angles = np.empty((self.geometry.face_count,3),np.float32)
                    tolerance = max(float(np.max(surface.high-surface.low)),1e-8)*1e-6
                    build = material_crease_angles_kernel()
                    if build is None or not build(surface.target_triangles,surface.normals,surface.objects,
                                                  surface.low,tolerance,angles):
                        raise ValueError('无法计算材质蒙版的模型折角')
                    surface.crease_angles = angles
                self.geometry.angles = surface.crease_angles.ctypes.data
            return PreparedMask(self,image,strokes,base,effects,after)

    class PreparedMask:
        def __init__(self,scene,image,strokes,base,effects,after):
            self.scene,self.image,self.strokes = scene,image,strokes
            self.generated = any(e['kind'] not in ('invert','levels') for e in effects)
            self.active = image is not None or strokes is not None or base!=1 or bool(effects)
            self.anchors = tuple((e['source'],e['channel']) if e['kind']=='anchor' else None for e in effects)
            inputs = Sources()
            if image is not None:
                if image.ndim!=2:
                    raise ValueError('材质蒙版图片格式无效')
                inputs.image = material_texture_image(image)
            if strokes is not None:
                indices,alpha,value = strokes
                if (indices.ndim!=1 or indices.dtype!=np.int32 or any(a.shape!=indices.shape or a.dtype!=np.float32
                    for a in (alpha,value)) or not all(a.flags.c_contiguous and a.flags.aligned for a in strokes)):
                    raise ValueError('材质蒙版笔触格式无效')
                inputs.indices,inputs.alpha,inputs.value = (a.ctypes.data for a in strokes)
                inputs.size = len(indices)
            config = json.dumps(dict(base=base,effects=effects,after=after),separators=(',',':')).encode('utf8')
            self.plan = compile_mask(config,len(config))
            if not self.plan:
                raise ValueError('材质蒙版效果参数无效')
            finalize(self,free_mask,self.plan)
            self.inputs = inputs

        def __call__(self,ids,u,v,anchor_tiles,start):
            ids = np.require(ids,np.intp,('C','A'))
            tile = Tile(ids.ctypes.data,len(ids))
            if self.image is not None:
                if len(u)!=len(ids):
                    raise ValueError('材质蒙版 UV 格式无效')
                tile.coordinates = material_texture_coordinates(u,v)
            inputs = (Anchor*len(self.anchors))()
            for i,key in enumerate(self.anchors):
                values = anchor_tiles.get(key) if key is not None else None
                if values is not None:
                    if values.ndim!=1 or values.dtype!=np.float32 or not values.flags.carray:
                        raise ValueError('材质蒙版锚点格式无效')
                    inputs[i] = Anchor(values.ctypes.data,start,len(values))
            result = np.empty(len(ids),np.float32 if self.image is None else np.float64)
            if not solve(self.plan,byref(self.scene.geometry),self.scene.cache,byref(self.inputs),
                         byref(tile),inputs,self.scene.linear,result.ctypes.data):
                raise ValueError('材质蒙版像素计算失败')
            return result

    return SurfaceMasks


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
def spatial_projector_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_double, c_float, c_int32, c_int64, c_size_t, c_void_p
    import numpy as np

    library = native_paint_library()
    solve = getattr(library,'arachne_project_spatial_decal_v2',None)
    if solve is None:
        return None
    release = library.arachne_free_spatial_decal_v2
    release.argtypes,release.restype = [c_void_p],None
    point = c_float*3

    class Samples(Structure):
        _fields_ = [(name,c_void_p) for name in ('ids','owners','points','normals','triangles')]+[
            (name,c_size_t) for name in ('count','atlas_count','face_count','triangle_count')]+[
            ('wide_ids',c_bool),('wide_owners',c_bool)]

    class Projector(Structure):
        _fields_ = [(name,point) for name in ('center','normal','up')]+[
            ('size',c_float),('depth',c_float),('rotation',c_double),('width',c_size_t),('height',c_size_t)]

    class View(Structure):
        _fields_ = [('ids',c_void_p),('uv',c_void_p),('count',c_size_t)]

    solve.argtypes,solve.restype = [POINTER(Samples),POINTER(Projector),POINTER(View)],c_void_p

    def project(surface,settings,image_shape):
        ids, owners, points, normals, triangles = (surface.ids,surface.owner,surface.xyz,surface.normals,surface.positions)
        index_types = (np.int32,np.int64)
        height,width = image_shape[:2]
        if (ids.ndim!=1 or owners.ndim!=1 or ids.dtype not in index_types or owners.dtype not in index_types
                or points.shape!=(len(owners),3) or normals.shape!=(len(normals),3)
                or triangles.shape!=(len(triangles),3,3) or min(width,height)<1
                or any(value.dtype!=np.float32 for value in (points,normals,triangles))):
            raise ValueError('三维贴花的表面或投影图像格式无效')
        inputs = tuple(np.require(value,requirements=('C','A')) for value in (ids,owners,points,normals,triangles))
        samples = Samples(*(value.ctypes.data for value in inputs),len(ids),len(owners),len(normals),len(triangles),
                          ids.itemsize==8,owners.itemsize==8)
        projector = Projector(*(point(*settings[name]) for name in ('center','normal','up')),
                              settings['size'],settings['depth'],settings['rotation'],width,height)
        view = View()
        handle = solve(byref(samples),byref(projector),byref(view))
        if handle is None:
            raise ValueError('三维贴花的变换或原 UV 索引无效')
        backing = _RegisteredBuffers(handle,release)
        selected = _registered_array(view.ids,c_int64 if samples.wide_ids else c_int32,(view.count,),backing)
        uv = _registered_array(view.uv,c_float,(view.count,2),backing)
        return selected,uv

    return project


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
def mask_replay_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_double, c_float, c_int32, c_size_t, c_void_p
    import numpy as np

    library = native_paint_library()
    sparse = getattr(library,'arachne_replay_sparse_mask_v1',None)
    if sparse is None:
        return None
    create = library.arachne_create_dense_mask_replay_v1
    free_dense = library.arachne_free_dense_mask_replay_v1
    free_pixels = library.arachne_free_mask_replay_pixels_v1
    samples = library.arachne_append_mask_samples_v1
    fill = library.arachne_append_mask_region_v1
    finish = library.arachne_finish_dense_mask_replay_v1

    class Stroke(Structure):
        _fields_ = [('ids',c_void_p),('weights',c_void_p),('count',c_size_t),('ink',c_double),('wide',c_bool)]

    class View(Structure):
        _fields_ = [(name,c_void_p) for name in ('ids','alpha','value')]+[('count',c_size_t)]

    class Region(Structure):
        _fields_ = [('face',c_size_t),('groups',c_void_p),('objects',c_void_p),('faces',c_size_t),
                    ('permitted',c_void_p),('opacity',c_float),('ink',c_float)]

    sparse.argtypes,sparse.restype = [c_size_t,POINTER(Stroke),c_size_t,POINTER(View)],c_void_p
    create.argtypes,create.restype = [c_size_t],c_void_p
    free_dense.argtypes,free_dense.restype = [c_void_p],None
    free_pixels.argtypes,free_pixels.restype = [c_void_p],None
    samples.argtypes,samples.restype = [c_void_p,POINTER(Stroke)],c_bool
    fill.argtypes,fill.restype = [c_void_p,c_void_p,c_size_t,c_void_p,c_bool,POINTER(Region)],None
    finish.argtypes,finish.restype = [c_void_p,POINTER(View)],c_void_p

    def expose(handle,view):
        if handle is None:
            raise ValueError('蒙版笔触像素超出画布')
        backing = _RegisteredBuffers(handle,free_pixels)
        return (_registered_array(view.ids,c_int32,(view.count,),backing),
                _registered_array(view.alpha,c_float,(view.count,),backing),
                _registered_array(view.value,c_float,(view.count,),backing))

    def pack(ids,opacity,ink):
        if ids.ndim!=1 or opacity.shape!=ids.shape or opacity.dtype not in (np.float32,np.float64):
            raise ValueError('蒙版笔触的覆盖率格式无效')
        ids = np.require(ids,np.int32,('C','A'))
        opacity = np.require(opacity,requirements=('C','A'))
        return Stroke(ids.ctypes.data,opacity.ctypes.data,len(ids),ink,opacity.itemsize==8),ids,opacity

    def replay(atlas,strokes):
        prepared = [pack(*stroke) for stroke in strokes]
        inputs = (Stroke*len(prepared))(*(entry for entry,_,_ in prepared))
        view = View()
        return expose(sparse(atlas,inputs,len(inputs),byref(view)),view)

    class History:
        def __init__(self,atlas):
            self.atlas = atlas

        def __enter__(self):
            self.handle = create(self.atlas)
            return self

        def __exit__(self,*_):
            free_dense(self.handle)

        def append(self,ids,opacity,ink):
            entry,ids,opacity = pack(ids,opacity,ink)
            if not samples(self.handle,byref(entry)):
                raise ValueError('蒙版笔触像素超出画布')

        def region(self,source,permitted,selection,opacity,ink):
            face,groups,objects = selection
            ids,owners = source.ids,source.owner
            if (ids.ndim!=1 or owners.shape!=(self.atlas,) or owners.dtype not in (np.int32,np.int64)
                    or permitted is not None and (permitted.shape!=owners.shape or permitted.dtype!=np.bool_)):
                raise ValueError('材质蒙版区域的表面索引无效')
            ids = np.require(ids,np.int32,('C','A'))
            owners = np.require(owners,requirements=('C','A'))
            if permitted is not None:
                permitted = np.require(permitted,requirements=('C','A'))
            if groups is not None:
                groups = np.require(groups,np.int64,('C','A'))
                if not 0<=face<len(groups):
                    raise ValueError('材质蒙版区域的三角面索引无效')
            if objects is not None:
                objects = np.require(objects,np.int64,('C','A'))
                if groups is None or objects.shape!=groups.shape:
                    raise ValueError('材质蒙版区域的物体索引无效')
            region = Region(face,groups.ctypes.data if groups is not None else None,
                            objects.ctypes.data if objects is not None else None,len(groups) if groups is not None else 0,
                            permitted.ctypes.data if permitted is not None else None,opacity,ink)
            fill(self.handle,ids.ctypes.data,len(ids),owners.ctypes.data,owners.itemsize==8,byref(region))

        def pixels(self):
            view = View()
            return expose(finish(self.handle,byref(view)),view)

    return replay,History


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
def uv_gutter_kernel():
    from ctypes import POINTER, Structure, c_bool, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_extend_uv_gutter_v2',None)
    if solve is None:
        return None

    class Atlas(Structure):
        _fields_ = [('pixels',c_void_p),('channels',c_size_t)]

    mask = np.ctypeslib.ndpointer(dtype=np.bool_,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    solve.argtypes = [c_void_p,c_bool,mask,mask,mask,c_size_t,c_size_t,c_size_t,POINTER(Atlas),c_size_t]
    solve.restype = None

    def extend(owner,allowed,protected,conflict,shape,radius,buffers):
        height,width = shape
        count = width*height
        if (min(height,width)<1 or owner.dtype not in (np.int32,np.int64)
                or any(a.shape!=(count,) or not (a.flags.c_contiguous and a.flags.aligned)
                       for a in (owner,allowed,protected,conflict))):
            raise ValueError('UV 补边需要连续的三角面索引和遮罩')
        if any(a.dtype!=np.uint8 or a.ndim!=2 or len(a)!=count or not a.flags.carray for a in buffers):
            raise ValueError('UV 补边的输出图集格式无效')
        if any(np.may_share_memory(a,b) for i,a in enumerate(buffers) for b in buffers[:i]):
            raise ValueError('UV 补边的输出图集缓冲区重叠')
        atlases = (Atlas*len(buffers))(*(Atlas(a.ctypes.data,a.shape[1]) for a in buffers))
        solve(owner.ctypes.data,owner.itemsize==8,allowed,protected,conflict,width,height,radius,atlases,len(buffers))

    return extend


@lru_cache(maxsize=1)
def registered_fill_frames_kernel():
    from ctypes import POINTER, Structure, c_bool, c_char_p, c_double, c_float, c_size_t, c_void_p

    library = native_paint_library()
    read = getattr(library,'arachne_load_registered_fill_frames_v1',None)
    if read is None:
        return None
    release = library.arachne_free_registered_fill_frames_v1
    release.argtypes,release.restype = [c_void_p],None

    class FramesView(Structure):
        _fields_ = [(name,c_void_p) for name in ('shading','gradients','tangents','handed')]+[
            ('count',c_size_t),('wide_tangents',c_bool)]

    read.argtypes,read.restype = [c_void_p,c_char_p,c_size_t,POINTER(FramesView),c_void_p,c_size_t],c_void_p

    def load(mesh,source,normals):
        request = dict(normals=normals,format=source.get('format'),reviewSource=source.get('reviewSource'),
                       preservedSurface=bool(source.get('preservedSurface')))
        _,view,array = _registration_view(read,release,FramesView,request,mesh.backing.handle)
        count = view.count
        return (array('shading',c_float,(count,3,3)),array('gradients',c_float,(count,2,3)),
                array('tangents',c_double if view.wide_tangents else c_float,(count,3)),
                array('handed',c_float,(count,)))

    return load


@lru_cache(maxsize=1)
def fill_geometry_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_double, c_float, c_size_t, c_void_p
    import numpy as np

    library = native_paint_library()
    project = getattr(library,'arachne_project_fill_tile_v2',None)
    read_axis = getattr(library,'arachne_fill_axis_samples_v2',None)
    if project is None or read_axis is None:
        return None

    class Tile(Structure):
        _fields_ = [(name,c_void_p) for name in ('positions','owners','triangles','gradients','shading','tangents','handed','ids')]+[
            ('points',c_size_t),('faces',c_size_t),('rows',c_size_t),('low',c_float*3),('high',c_float*3),
            ('rotation',c_double*3),('scale',c_double),('blend',c_double),
            ('wide_owners',c_bool),('wide_positions',c_bool),('wide_tangents',c_bool)]

    class Axis(Structure):
        _fields_ = [(name,c_void_p) for name in ('ids','u','v','sign','weight')]

    project.argtypes = [POINTER(Tile),c_void_p,c_void_p,c_void_p]
    project.restype = c_bool
    read_axis.argtypes = [c_void_p,c_size_t,c_size_t,c_bool,POINTER(Axis)]
    read_axis.restype = c_size_t

    def pointer(array):
        return None if array is None else array.ctypes.data

    def frame(surface,geometry,ids,rotation,scale,blend,normal_map):
        shading,gradients,tangents,handed = geometry
        triangles,positions,owners = surface.target_triangles,surface.xyz,surface.owner
        fields = (triangles,shading,gradients)
        if normal_map:
            fields += (handed,)
        else:
            tangents = handed = None
        if (owners.dtype not in (np.int32,np.int64) or any(a.dtype!=np.float32 for a in fields)
                or any(a is not None and a.dtype not in (np.float32,np.float64) for a in (positions,tangents))
                or any(a is not None and not (a.flags.c_contiguous and a.flags.aligned)
                       for a in (*fields,owners,positions,tangents))):
            raise ValueError('三平面投影的采样位置或三角面格式无效')
        ids = np.require(ids,np.intp,('C','A'))
        count = len(ids)
        wide_positions = positions.dtype==np.float64
        wide_tangents = tangents is not None and tangents.dtype==np.float64
        tangent_type = np.float64 if wide_positions or wide_tangents else np.float32
        pixels = np.empty((count,3,3),positions.dtype)
        tangent,bitangent = (np.empty((count,3),tangent_type) for _ in range(2)) if normal_map else (None,None)
        source = Tile(*(pointer(a) for a in (positions,owners,triangles,gradients,shading,tangents,handed,ids)),
                      len(positions),len(triangles),count,(c_float*3)(*surface.low),(c_float*3)(*surface.high),
                      (c_double*3)(*rotation),scale,blend,owners.dtype==np.int64,wide_positions,wide_tangents)
        if not project(byref(source),pointer(pixels),pointer(tangent),pointer(bitangent)):
            raise ValueError('三平面投影的原 UV 图集索引与登记三角面不一致')
        buffers = [np.empty(count,dtype) for dtype in (np.intp,np.float64,np.float64,np.float64,positions.dtype)]
        output = Axis(*(pointer(a) for a in buffers))

        def axis(index):
            used = read_axis(pointer(pixels),count,index,wide_positions,byref(output))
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
    from ctypes import POINTER, byref, c_bool, c_size_t
    import numpy as np

    solve = getattr(native_paint_library(), 'arachne_sample_material_document_v2', None)
    if solve is None:
        return None
    Image,Coordinates = material_texture_view_types()
    table = np.ctypeslib.ndpointer(dtype=np.float32,shape=(256,),flags=('C_CONTIGUOUS','ALIGNED'))
    output = np.ctypeslib.ndpointer(dtype=np.float32,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    solve.argtypes = [POINTER(Image),POINTER(Coordinates),c_size_t,c_bool,table,table,output,output,c_bool]
    solve.restype = c_bool

    def sample(image,u,v,repeat,color,linear,scalar,*,flip_v=False):
        if image.shape[2:]!=(4,):
            raise ValueError('材质引用的绘制文档必须为 RGBA 图像')
        source,coords = material_texture_image(image),material_texture_coordinates(u,v,flip_v)
        texels = np.empty(len(u) if scalar else (len(u),3),dtype=np.float32)
        alpha = np.empty(len(u),dtype=np.float32)
        if not solve(byref(source),byref(coords),len(u),repeat,color,linear,texels,alpha,scalar):
            raise ValueError('材质图像文档的 UV 坐标无效')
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
    if targets.ndim!=1 or coverage.shape!=targets.shape:
        return None
    return np.require(targets,np.int32,('C','A')),np.require(coverage,np.float32,('C','A'))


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
        packed = _stroke_staging_inputs(targets,coverage)
        if packed is None:
            return None
        targets,coverage = packed
        if source is None:
            alpha,color = active
            if affected.ndim!=1 or alpha.shape!=affected.shape or color.shape!=(len(affected),3):
                return None
            affected = np.require(affected,np.int32,('C','A'))
            alpha = np.require(alpha,np.float32,('C','A'))
            color = np.require(color,np.float32,('C','A'))
            original = (None,affected.ctypes.data,alpha.ctypes.data,color.ctypes.data,len(affected))
        else:
            if source.shape!=(frame[0]*frame[1],4):
                return None
            source = np.require(source,np.float32,('C','A'))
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
        if (targets.dtype!=np.int32 or affected.ndim!=1 or
                alpha.shape!=(size,) or premult.shape!=(size,3) or
                opacity.shape!=(count,) or color.shape!=(count,3) or
                any(item.dtype!=np.float32 for item in (alpha,premult,opacity)) or
                color.dtype not in (np.float32,np.float64) or
                not all(item.flags.carray for item in (alpha,premult,targets,opacity,color))):
            return False
        affected = np.require(affected,np.int32,('C','A'))
        solve(affected,alpha,premult,size,targets,opacity,color.ctypes.data,count,preserve,color.dtype==np.float64)
        return True

    return apply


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
        packed = _stroke_staging_inputs(targets,coverage)
        if foreground is None or packed is None:
            return None
        targets,coverage = packed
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


def _packed_repair_source(pixels,decode):
    import numpy as np

    if (pixels.shape[2:]!=(4,) or pixels.dtype!=np.uint8 or min(pixels.shape[:2])<1 or
            decode.dtype!=np.float32 or decode.shape!=(256,)):
        return None
    if pixels.strides[1:]!=(4,1):
        pixels = np.ascontiguousarray(pixels)
    return pixels,np.require(decode,requirements=('C','A'))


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
def image_gradient_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_double, c_float, c_size_t, c_void_p
    import numpy as np

    library = native_paint_library()
    color = getattr(library,'arachne_image_gradient_v2',None)
    if color is None:
        return None
    bounds = library.arachne_image_gradient_bounds_v1

    raster = c_size_t*4
    axes_type = c_double*4
    space_type = c_double*6
    stops_type = (c_float*4)*2
    indices = np.ctypeslib.ndpointer(dtype=np.intp,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    pixels = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))

    class Selection(Structure):
        _fields_ = [('data',c_void_p),('window',raster),('weighted',c_bool)]

    color.argtypes = [raster,raster,axes_type,c_bool,stops_type,POINTER(space_type),
                      POINTER(Selection),indices,pixels]
    color.restype = c_size_t
    bounds.argtypes,bounds.restype = [c_size_t,POINTER(raster),POINTER(space_type),raster],None

    def project(side,authored,transform):
        limits = raster()
        bounds(side,byref(raster(*authored)) if authored is not None else None,
               byref(space_type(*transform)) if transform is not None else None,limits)
        return tuple(limits)

    def shading(grid,gradient,colors,transform,selection):
        grid = raster(*grid)
        axes = axes_type(*gradient['start'],*gradient['end'])
        radial = gradient['kind']=='radial'
        stops = stops_type(*((c_float*4)(*rgb,alpha) for rgb,alpha in zip(colors,gradient['alpha'])))
        space = None if transform is None else byref(space_type(*transform))
        tile = selected = None
        if selection is not None:
            data,window,weighted = selection
            tile = np.require(data,requirements=('C','A')) if data is not None else None
            selected = Selection(tile.ctypes.data if tile is not None else None,raster(*window),weighted)
            # The native descriptor borrows the contiguous coverage array.
            selected._pixels = tile

        def sample(bounds):
            row0,row1,col0,col1 = bounds
            capacity = (row1-row0)*(col1-col0)
            ids = np.empty(capacity,dtype=np.intp)
            output = np.empty((capacity,4),dtype=np.float32)
            clip = byref(selected) if selected is not None else None
            used = color(grid,raster(*bounds),axes,radial,stops,space,clip,ids,output)
            return ids[:used],output[:used]

        return sample

    return project,shading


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
def icc_rgba_kernel():
    from ctypes import c_bool, c_char_p, c_size_t, c_ssize_t, c_void_p
    import numpy as np

    convert = getattr(native_paint_library(),'arachne_convert_icc_rgba_v1',None)
    if convert is None:
        return None
    convert.argtypes = [c_void_p,c_ssize_t,c_void_p,c_size_t,c_size_t,c_char_p,c_size_t,c_char_p,c_size_t]
    convert.restype = c_bool

    def apply(pixels,source,target,*,in_place=False):
        pixels = np.asarray(pixels)
        if pixels.dtype!=np.uint8 or pixels.ndim!=3 or pixels.shape[2]!=4:
            raise ValueError('ICC 转换需要 8 位 RGBA 图像')
        if in_place:
            if not pixels.flags.c_contiguous or not pixels.flags.writeable:
                raise ValueError('原位 ICC 转换需要可写的连续像素缓冲')
            output = pixels
        else:
            if pixels.strides[1:]!=(4,1):
                pixels = np.ascontiguousarray(pixels)
            output = np.empty(pixels.shape,dtype=np.uint8)
        height,width = pixels.shape[:2]
        if not convert(pixels.ctypes.data,pixels.strides[0],output.ctypes.data,width,height,
                       source,len(source),target,len(target)):
            raise ValueError('图片的 ICC 配置无效或与通道类型不匹配')
        return output

    return apply


@lru_cache(maxsize=1)
def profiled_copy_kernel():
    from ctypes import POINTER, byref, c_char_p, c_size_t, c_ssize_t, c_uint8, c_uint32, c_void_p, string_at
    import json
    import numpy as np

    library = native_paint_library()
    convert = getattr(library,'arachne_profiled_copy_v1',None)
    if convert is None:
        return None
    release = library.arachne_free_document_png_v1
    convert.argtypes = [c_void_p,c_ssize_t,c_uint32,c_uint32,c_char_p,c_size_t,
                        c_char_p,c_size_t,POINTER(c_size_t),POINTER(c_uint8)]
    convert.restype = c_void_p
    release.argtypes = [c_void_p,c_size_t]
    release.restype = None

    def save(pixels,target,options):
        pixels = np.asarray(pixels,dtype=np.uint8)
        if pixels.ndim!=3 or pixels.shape[2]!=4:
            raise ValueError('ICC 输出需要 RGBA 图像')
        if pixels.strides[1:]!=(4,1):
            pixels = np.ascontiguousarray(pixels)
        height,width = pixels.shape[:2]
        settings = json.dumps(options,separators=(',',':')).encode('utf8')
        length,status = c_size_t(),c_uint8()
        address = convert(pixels.ctypes.data,pixels.strides[0],width,height,target,len(target),
                          settings,len(settings),byref(length),byref(status))
        if not address:
            if status.value==2:
                raise ValueError('无法编码 ICC 输出图像')
            if options.get('proof'):
                raise ValueError('此 ICC 缺少校样所需的颜色转换，可直接尝试导出副本')
            raise ValueError('ICC 配置不支持所选输出转换，请使用有效的目标设备配置')
        try:
            return string_at(address,length.value)
        finally:
            release(address,length.value)

    return save


@lru_cache(maxsize=1)
def document_png_kernels():
    from ctypes import POINTER, byref, c_bool, c_char_p, c_double, c_size_t, c_ssize_t, c_uint8, c_uint32, c_void_p, string_at
    import numpy as np
    from image_color_spaces import GRAY_SPACES, PROFILED_SPACES, profile_bytes

    library = native_paint_library()
    encode = getattr(library,'arachne_encode_document_png_v1',None)
    decode = getattr(library,'arachne_decode_gray_selection_png_v2',None)
    encode_clipboard = getattr(library,'arachne_encode_clipboard_png_v1',None)
    encode_edge = getattr(library,'arachne_encode_edge_preview_v1',None)
    if any(kernel is None for kernel in (encode,decode,encode_clipboard,encode_edge)):
        return None
    release = library.arachne_free_document_png_v1
    output = np.ctypeslib.ndpointer(dtype=np.uint8,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    crop_type = c_uint32*4
    encode.argtypes = [c_void_p,c_ssize_t,c_uint32,c_uint32,c_uint8,c_uint8,c_char_p,c_size_t,c_void_p]
    encode.restype = c_void_p
    encode_clipboard.argtypes = [c_void_p,c_ssize_t,c_uint32,c_uint32,c_void_p,c_ssize_t,
                                 c_bool,c_bool,c_uint8,c_char_p,c_size_t,c_void_p,c_void_p]
    encode_clipboard.restype = c_void_p
    MaskWindow, Dimensions, Frame = c_size_t*4, c_size_t*2, c_double*4
    encode_edge.argtypes = [c_void_p,c_ssize_t,c_size_t,c_void_p,c_ssize_t,POINTER(MaskWindow),
                            POINTER(Dimensions),POINTER(Frame),c_uint8,c_bool,c_uint8,c_char_p,c_size_t,c_void_p]
    encode_edge.restype = c_void_p
    edge_modes = {'black':0,'white':1,'overlay':2,'coverage':3,'original':4}
    release.argtypes = [c_void_p,c_size_t]
    release.restype = None
    decode.argtypes = [c_char_p,c_size_t,c_uint32,crop_type,c_uint32,output]
    decode.restype = c_bool

    def tags(space):
        tag = 1 if space=='srgb' else 2 if space=='linear' else 0
        profile = profile_bytes(space) if space in PROFILED_SPACES else b''
        return tag,profile,len(profile)

    def png_bytes(address, length):
        if not address:
            raise ValueError('无法编码 PNG')
        try:
            return string_at(address,length.value)
        finally:
            release(address,length.value)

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
        length = c_size_t()
        address = encode(pixels.ctypes.data,pixels.strides[0],width,height,format,*tags(space),byref(length))
        return png_bytes(address,length)

    def save_clipboard(pixels,space,mask,weighted):
        if pixels.ndim!=3 or pixels.shape[2]!=4 or pixels.dtype!=np.uint8:
            raise ValueError('剪贴板像素格式无效')
        height,width = pixels.shape[:2]
        if not width or not height:
            raise ValueError('选区内没有可复制的像素')
        if pixels.strides[1:]!=(4,1):
            pixels = np.ascontiguousarray(pixels)
        if mask is not None:
            if mask.shape!=(height,width) or mask.dtype!=(np.uint8 if weighted else np.bool_):
                raise ValueError('选区覆盖范围无效')
            if mask.strides[1]!=1:
                mask = np.ascontiguousarray(mask)
        length,empty = c_size_t(),c_bool()
        address = encode_clipboard(pixels.ctypes.data,pixels.strides[0],width,height,
                                   mask.ctypes.data if mask is not None else None,
                                   mask.strides[0] if mask is not None else 0,
                                   weighted,space in GRAY_SPACES,*tags(space),byref(length),byref(empty))
        if empty.value:
            raise ValueError('选区内没有可复制的像素')
        return png_bytes(address,length)

    def save_edge(pixels, size, dimensions, frame, selection, view, space):
        if pixels is None:
            if view!='coverage':
                raise ValueError('缺少边缘检查的原图')
            source,stride = None,0
        else:
            if pixels.shape!=(size,size,4) or pixels.dtype!=np.uint8:
                raise ValueError('边缘检查图像格式无效')
            if pixels.strides[1:]!=(4,1) or pixels.strides[0]%4:
                pixels = np.ascontiguousarray(pixels)
            source,stride = pixels.ctypes.data,pixels.strides[0]//4
        if selection is None:
            mask,mask_stride,window = None,0,MaskWindow()
        else:
            values,(x,y) = selection
            height,width = values.shape
            if values.dtype!=np.uint8 or not (0<=x<=x+width<=size and 0<=y<=y+height<=size):
                raise ValueError('边缘检查选区范围无效')
            if values.strides[1]!=1:
                values = np.ascontiguousarray(values)
            mask,mask_stride,window = values.ctypes.data,values.strides[0],MaskWindow(x,y,width,height)
        length = c_size_t()
        address = encode_edge(source,stride,size,mask,mask_stride,window,Dimensions(*dimensions),Frame(*frame),
                              edge_modes[view],space in GRAY_SPACES,*tags(space),byref(length))
        return png_bytes(address,length)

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

    return save,load,save_clipboard,save_edge


@lru_cache(maxsize=1)
def opacity_planes_kernel():
    from ctypes import (CFUNCTYPE, POINTER, Structure, byref, c_bool, c_double,
                        c_size_t, c_ssize_t, c_uint8, c_void_p, string_at)
    import numpy as np

    library = native_paint_library()
    encode = getattr(library,'arachne_encode_opacity_planes_v1',None)
    if encode is None:
        return None
    release = library.arachne_free_document_png_v1

    class Plane(Structure):
        _fields_ = [('pixels',c_void_p),('stride',c_ssize_t),('width',c_size_t),('height',c_size_t),
                    ('x',c_size_t),('y',c_size_t),('opacity',c_double),('kind',c_uint8)]

    read_plane = CFUNCTYPE(c_bool,c_size_t,POINTER(Plane))
    encode.argtypes,encode.restype = [c_size_t,read_plane,POINTER(c_size_t)],c_void_p
    release.argtypes,release.restype = [c_void_p,c_size_t],None

    def packet(count,render):
        held = failure = None

        @read_plane
        def read(index,output):
            nonlocal held,failure
            try:
                # The previous plane was encoded before Rust requests the next.
                held = None
                source = render(index)
                if source is None:
                    return True
                if isinstance(source,(int,float)):
                    output.contents.opacity = source
                    output.contents.kind = 1
                    return True
                x,y,held = source
                kind = 2 if held.ndim==2 and held.strides[1:]==(1,) else 3
                if (held.dtype!=np.uint8 or not all(held.shape[:2]) or
                    kind==3 and (held.ndim!=3 or held.shape[2]!=4 or held.strides[1:]!=(4,1))):
                    raise ValueError('不透明度预览缓冲区格式无效')
                height,width = held.shape[:2]
                output[0] = Plane(held.ctypes.data,held.strides[0],width,height,x,y,0,kind)
                return True
            except BaseException as error:
                failure = error
                return False

        length = c_size_t()
        address = encode(count,read,byref(length))
        if failure is not None:
            raise failure
        if not address:
            raise ValueError('无法编码不透明度交互预览')
        try:
            return string_at(address,length.value)
        finally:
            release(address,length.value)

    return packet


def _enabled_layer_styles(styles):
    return {name:effect for name,effect in styles.items() if effect['enabled']}


@lru_cache(maxsize=1)
def _style_color_space():
    from ctypes import Structure, c_bool, c_float, c_uint8
    from image_color_spaces import GRAY_SPACES, transfer_parameters

    class Space(Structure):
        _fields_ = [('transfer',c_float*3),('kind',c_uint8),('gray',c_bool)]

    def prepare(space):
        kind,*params = transfer_parameters(space,False)
        return Space((c_float*3)(*params),kind,space in GRAY_SPACES)

    return Space,prepare


@lru_cache(maxsize=1)
def composite_layer_style_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_char_p, c_float, c_size_t, c_ssize_t, c_uint8, pointer
    from json import dumps
    import numpy as np

    draw = getattr(native_paint_library(),'arachne_composite_layer_style_v1',None)
    if draw is None:
        return None
    Tone,tone_options = _composite_tone_options()
    ColorSpace,style_space = _style_color_space()

    class Blend(Structure):
        _fields_ = [('opacity',c_float),('mode',c_uint8),('clipped',c_bool),('local',c_bool),
                    ('sample',c_ssize_t),('tone',POINTER(Tone))]

    source = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    target = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    draw.argtypes = [target,source,c_size_t,c_size_t,c_char_p,c_size_t,POINTER(ColorSpace),
                     POINTER(Blend),POINTER(c_float)]
    draw.restype = c_bool

    def composite(result,source,size,nominal_size,styles,space,opacity,mode,clipped,tone,sample,local):
        if size<=0 or source.shape!=(size*size,4) or result.shape!=source.shape:
            raise ValueError('图层样式缓冲区尺寸无效')
        payload = dumps(_enabled_layer_styles(styles),separators=(',',':')).encode()
        options = Blend(opacity,BLEND_MODE_CODES[mode],clipped,local,
                        sample,pointer(tone_options(tone,space)) if tone else None)
        picked = c_float(-1)
        if not draw(result,source,size,nominal_size,payload,len(payload),byref(style_space(space)),
                    byref(options),byref(picked)):
            raise ValueError('无法准备图层样式')
        return picked.value if picked.value>=0 else None

    return composite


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
def warp_setup_kernel():
    from ctypes import c_bool, c_size_t
    import numpy as np

    lib = native_paint_library()
    grid = getattr(lib,'arachne_prepare_smooth_warp_v1',None)
    if grid is None:
        return None
    quad,mesh = lib.arachne_prepare_quad_warp_v1,lib.arachne_prepare_mesh_warp_v1
    coordinates = np.ctypeslib.ndpointer(dtype=np.float64,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    points = np.ctypeslib.ndpointer(dtype=np.float64,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    values = np.ctypeslib.ndpointer(dtype=np.float64,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    grid.argtypes,grid.restype = [points,coordinates,coordinates,c_size_t,c_size_t,values],c_bool
    quad.argtypes,quad.restype = [points,c_bool,values],None
    mesh.argtypes,mesh.restype = [points,c_bool,values],None

    def prepare(warp,inverse):
        if warp is None:
            return np.empty(0,np.float64),(0,0)
        vertices = np.require(warp['points'],np.float64,('C','A'))
        if warp['mode']=='smooth':
            u,v = (np.require(warp[key],np.float64,('C','A')) for key in ('u','v'))
            nu,nv = len(u),len(v)
            if min(nu,nv)<2 or vertices.shape!=(nu*nv,2):
                raise ValueError('平滑网格的控制点尺寸无效')
            output = np.zeros(nu+nv+32*(nu-1)*(nv-1),dtype=np.float64)
            if grid(vertices,u,v,nu,nv,output):
                return output,(nu,nv)
            return output[:0],(0,0)
        meshed = warp['mode']=='mesh'
        if vertices.shape!=((9 if meshed else 4),2):
            raise ValueError('图层变形的控制点尺寸无效')
        output = np.empty(96 if meshed else 9,dtype=np.float64)
        compile_warp = mesh if meshed else quad
        compile_warp(vertices,inverse,output)
        return output,(0,0)

    return prepare


@lru_cache(maxsize=1)
def image_warp_tiles_kernel():
    from ctypes import POINTER, Structure, byref, c_double, c_size_t
    import numpy as np

    library = native_paint_library()
    image_tile = getattr(library,'arachne_sample_image_warp_v1',None)
    place = getattr(library,'arachne_prepare_warp_frame_v1',None)
    prepare = warp_setup_kernel()
    if image_tile is None or place is None or prepare is None:
        return None
    shape_tile = library.arachne_sample_shape_warp_v1

    class Frame(Structure):
        _fields_ = [(name,c_size_t) for name in ('size','raster','left','bottom')] + [
            (name,c_double) for name in ('width','height','cosine','sine','center_x','center_y')]

    grid_type = c_size_t*4
    dimensions_type = c_double*2
    placement_type = c_double*6
    Shape = native_shape_type()
    image = np.ctypeslib.ndpointer(dtype=np.float32,ndim=3,flags=('C_CONTIGUOUS','ALIGNED'))
    points = np.ctypeslib.ndpointer(dtype=np.float64,ndim=2,flags=('C_CONTIGUOUS','ALIGNED'))
    coefficients = np.ctypeslib.ndpointer(dtype=np.float64,ndim=1,flags=('C_CONTIGUOUS','ALIGNED'))
    ids = np.ctypeslib.ndpointer(dtype=np.intp,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    pixels = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    packed = [coefficients,c_size_t,c_size_t,c_size_t]
    tile_args = [POINTER(Frame),*packed,c_size_t,c_size_t,c_size_t,c_size_t,ids,pixels]
    image_tile.argtypes,image_tile.restype = [image,c_size_t,c_size_t,*tile_args],c_size_t
    shape_tile.argtypes,shape_tile.restype = [POINTER(Shape),c_double,c_double,*tile_args],c_size_t
    place.argtypes,place.restype = [grid_type,dimensions_type,placement_type,points,c_size_t,
                                  *packed,POINTER(Frame),grid_type],None

    def bind(layer,grid,raw=None,shape=None):
        warp=layer['warp']
        if raw is not None:
            height,width,_ = raw.shape
            prefix = (np.require(raw,np.float32,('C','A')),width,height)
            sample_tile = image_tile
        else:
            width,height = layer['shape']['width'],layer['shape']['height']
            prefix = (byref(shape),width,height)
            sample_tile = shape_tile
        coefficients,knots = prepare(warp,True)
        args = (coefficients,coefficients.size,*knots)
        vertices = np.require(warp['points'],np.float64,('C','A'))
        frame,bounds = Frame(),grid_type()
        placement = placement_type(layer['x'],layer['y'],layer['scale'],layer['rotation'],*layer['stretch'])
        place(grid_type(*grid),dimensions_type(width,height),placement,vertices,len(vertices),*args,byref(frame),bounds)

        def sample(row0,row1,col0,col1):
            capacity = (row1-row0)*(col1-col0)
            indices = np.empty(capacity,dtype=np.intp)
            output = np.empty((capacity,4),dtype=np.float32)
            used = sample_tile(*prefix,byref(frame),*args,row0,row1,col0,col1,indices,output)
            return indices[:used],output[:used]

        return tuple(bounds),sample

    return bind


@lru_cache(maxsize=1)
def document_mask_kernel():
    from ctypes import POINTER, Structure, addressof, byref, c_bool, c_double, c_float, c_size_t, c_void_p, pointer
    import numpy as np

    library = native_paint_library()
    feather = getattr(library,'arachne_feather_document_mask_v1',None)
    kernels = drawing_mask_kernel()
    if feather is None or kernels is None:
        return None
    BoundMask,dense = kernels

    grid_type = c_size_t*4
    space_type = c_double*6

    class Parameters(Structure):
        _fields_ = [('data',POINTER(c_double)),('count',c_size_t),('nu',c_size_t),('nv',c_size_t)]

    class Step(Structure):
        _fields_ = [('frame',space_type),('placement',space_type),
                    ('inverse',Parameters),('forward',Parameters)]

    class Source(Structure):
        _fields_ = [(name,c_void_p) for name in ('ids','alpha','value')]+[
            ('count',c_size_t),('grid',grid_type),('authored',space_type),('step',c_size_t)]

    rect_type = c_double*4

    class Clip(Structure):
        _fields_ = [('rect',rect_type),('window',grid_type),('pixels',c_void_p),('weighted',c_bool)]

    class Gradient(Structure):
        _fields_ = [('axes',rect_type),('stops',c_float*2),('radial',c_bool),
                    ('authored',space_type),('step',c_size_t),('clip',POINTER(Clip))]

    class Plan(Structure):
        _fields_ = [('grid',grid_type),('current',space_type),('steps',POINTER(Step)),('step_count',c_size_t),
                    ('sources',POINTER(Source)),('source_count',c_size_t),('gradient',POINTER(Gradient)),('base',c_float)]

    output = np.ctypeslib.ndpointer(dtype=np.float32,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    feather.argtypes, feather.restype = [POINTER(Plan),c_size_t,c_double,output],None

    def bind(grid,current,steps,sources,gradient,base,blur=None):
        buffers = []
        def descriptor(parameters,knots):
            array = packed_warp_array(parameters,knots)
            buffers.append(array)
            return Parameters(array.ctypes.data_as(POINTER(c_double)),array.size,*knots)
        native = (Step*len(steps))(*(Step(space_type(*frame),space_type(*placement),
                                         descriptor(*inverse),descriptor(*forward))
                                     for frame,placement,inverse,forward in steps))
        def checked_step(start):
            if not 0<=start<=len(steps):
                raise ValueError('蒙版变形起点无效')
            return start

        sparse = [(sparse_mask_buffers(mask),source,space,start) for (space,start),source,mask in sources]
        masks = (Source*len(sparse))(*(Source(ids.ctypes.data,alpha.ctypes.data,value.ctypes.data,count,
                                             grid_type(*source),space_type(*space),checked_step(start))
                                        for (ids,alpha,value,count),source,space,start in sparse))
        ramp = data = None
        if gradient is not None:
            edit,(space,start),stops,selection = gradient
            clip = None
            if selection is not None:
                rect,(pixels,window,weighted) = selection
                data = np.require(pixels,requirements=('C','A')) if pixels is not None else None
                clip = Clip(rect_type(*rect),grid_type(*window),data.ctypes.data if data is not None else None,weighted)
            ramp = Gradient(rect_type(*edit['start'],*edit['end']),(c_float*2)(*stops),
                            edit['kind']=='radial',space_type(*space),checked_step(start),
                            pointer(clip) if clip is not None else None)
        plan = Plan(grid_type(*grid),space_type(*current),native,len(steps),masks,len(sparse),
                    pointer(ramp) if ramp is not None else None,base)
        # The plan borrows these NumPy arrays for both immediate and deferred reads.
        plan._buffers = buffers,sparse,data
        if blur is not None:
            values = np.zeros(grid[0]*grid[0],dtype=np.float32)
            feather(byref(plan),*blur,values)
            return dense(values)
        return BoundMask(0,addressof(plan),plan,grid[0]*grid[0])

    return bind


@lru_cache(maxsize=1)
def uv_selection_tile_kernels():
    from ctypes import POINTER, c_double, c_size_t, c_ssize_t, c_uint8, c_void_p
    import numpy as np

    library = native_paint_library()
    find_bounds = getattr(library,'arachne_uv_selection_bounds_v1',None)
    solve = getattr(library,'arachne_prepare_uv_selection_v1',None)
    if find_bounds is None or solve is None:
        raise RuntimeError('选区栅格化需要新版 Rust 内核，请重新构建工作台')

    Frame, Rect, Bounds = c_size_t*6, c_double*4, (c_size_t*4)*2
    find_bounds.argtypes = [POINTER(Frame),POINTER(Rect),c_double,POINTER(Bounds)]
    find_bounds.restype = None
    solve.argtypes = [POINTER(Frame),POINTER(Bounds),c_double,c_void_p,c_ssize_t,c_uint8,
                      c_void_p,c_size_t,c_void_p,c_size_t,c_void_p,c_size_t,c_void_p]
    solve.restype = None

    def bounds(frame,rect,feather):
        left,bottom,right,top = rect
        if not (left<=right and bottom<=top and 0<=feather<=256):
            raise ValueError('选区边界或羽化半径无效')
        result = Bounds()
        find_bounds(Frame(*frame),Rect(*rect),feather,result)
        return result

    def prepare(frame,bounds,regions,source,weighted,feather):
        row0,row1,col0,col1 = bounds[1]
        output = np.zeros((row1-row0,col1-col0),dtype=np.uint8 if weighted else np.bool_)
        if source is not None:
            if not weighted or source.shape!=(frame[1],frame[0]) or source.dtype!=np.uint8:
                raise ValueError('选区覆盖图格式无效')
            if source.strides[1]!=1:
                source = np.ascontiguousarray(source)
        points = []
        rings = [0]
        groups = [0]
        for region in regions:
            for ring in region:
                if not ring:
                    raise ValueError('选区轮廓为空')
                points.extend(ring)
                rings.append(len(points))
            if groups[-1]==len(rings)-1:
                raise ValueError('选区区域为空')
            groups.append(len(rings)-1)
        vertices = np.asarray(points,dtype=np.float64)
        if points and (vertices.shape!=(len(points),2) or not np.isfinite(vertices).all()):
            raise ValueError('选区坐标无效')
        rings = np.asarray(rings,dtype=np.uintp)
        groups = np.asarray(groups,dtype=np.uintp)
        solve(Frame(*frame),bounds,feather,source.ctypes.data if source is not None else None,
              source.strides[0] if source is not None else 0,255 if weighted else 1,
              vertices.ctypes.data,len(vertices),rings.ctypes.data,len(rings)-1,
              groups.ctypes.data,len(groups)-1,output.ctypes.data)
        return output

    return bounds,prepare


def _uv_selection_mask_array(mask,window,weighted):
    import numpy as np

    if mask is None:
        return None
    x0,x1,y0,y1 = window
    if mask.shape!=(y1-y0,x1-x0) or mask.dtype!=(np.uint8 if weighted else np.bool_):
        raise ValueError('选区覆盖范围无效')
    return np.require(mask,requirements=('C','A'))


@lru_cache(maxsize=1)
def uv_selection_coverage_kernels():
    from ctypes import POINTER, c_bool, c_double, c_float, c_size_t, c_void_p
    import numpy as np

    library = native_paint_library()
    read = getattr(library,'arachne_lookup_uv_coverage_v1',None)
    fill = getattr(library,'arachne_fill_uv_selection_v1',None)
    if read is None or fill is None:
        raise RuntimeError('选区像素采样需要新版 Rust 内核，请重新构建工作台')

    Frame, Rect, Window = c_size_t*6, c_double*4, c_size_t*4
    read.argtypes = [POINTER(Frame),POINTER(Rect),c_void_p,POINTER(Window),c_void_p,c_size_t,c_bool,c_bool,c_void_p]
    read.restype = None
    fill.argtypes = [c_size_t,c_size_t,POINTER(Window),c_void_p,c_void_p,c_bool,c_float,c_void_p,c_void_p,c_size_t]
    fill.restype = c_size_t

    def lookup(ids,rectangle,frame,selection):
        if ids.ndim!=1 or ids.dtype not in (np.int32,np.int64) or min(frame[:4])<=0:
            raise ValueError('选区采样索引无效')
        mask,window,weighted = selection
        data = _uv_selection_mask_array(mask,window,weighted)
        ids = np.require(ids,requirements=('C','A'))
        result = np.empty(len(ids),dtype=np.float32 if weighted else np.bool_)
        read(Frame(*frame),Rect(*rectangle),data.ctypes.data if data is not None else None,Window(*window),
             ids.ctypes.data,len(ids),ids.itemsize==8,weighted,result.ctypes.data)
        return result

    def selected_pixels(width,height,allowed,selection,opacity):
        if width*height > np.iinfo(np.int32).max or allowed.dtype!=np.bool_ or allowed.shape!=(width*height,):
            raise ValueError('选区填充尺寸无效')
        mask,window,weighted = selection
        x0,x1,y0,y1 = window
        if not (0<=x0<=x1<=width and 0<=y0<=y1<=height):
            raise ValueError('选区填充范围无效')
        data = _uv_selection_mask_array(mask,window,weighted)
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
def _paint_sparse_types():
    from ctypes import POINTER, Structure, c_size_t, c_void_p

    class Plane(Structure):
        _fields_ = [('alpha',c_void_p),('pixels',c_void_p),('components',c_size_t)]

    class Source(Structure):
        _fields_ = [('ids',c_void_p),('count',c_size_t),('planes',POINTER(Plane))]

    class Output(Structure):
        _fields_ = [('alpha',c_void_p),('pixels',c_void_p)]

    return Plane,Source,Output


@lru_cache(maxsize=1)
def expand_sparse_paint_kernel():
    from ctypes import CFUNCTYPE, POINTER, byref, c_bool, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_expand_sparse_paint_v1',None)
    if solve is None:
        return None
    Plane,Source,Output = _paint_sparse_types()
    allocate = CFUNCTYPE(c_bool,c_size_t,POINTER(c_void_p),POINTER(POINTER(Output)))
    solve.argtypes = [POINTER(Source),c_size_t,c_void_p,c_size_t,allocate]
    solve.restype = None

    def expand(affected,paint,extra):
        indices = np.require(affected,np.int32,('C','A'))
        targets = np.require(extra,np.int32,('C','A'))
        if indices.ndim!=1 or targets.ndim!=1:
            raise ValueError('稀疏涂装像素索引无效')
        channels = {name:(np.require(a,np.float32,('C','A')),np.require(v,np.float32,('C','A')))
                    for name,(a,v) in paint.items()}
        if any(a.shape!=indices.shape or v.ndim!=2 or v.shape[0]!=len(indices) for a,v in channels.values()):
            raise ValueError('稀疏涂装通道尺寸无效')
        planes = (Plane*len(channels))(*(Plane(a.ctypes.data,v.ctypes.data,v.shape[1]) for a,v in channels.values()))
        source = Source(indices.ctypes.data,len(indices),planes)
        result = outputs = failure = None

        @allocate
        def buffers(count,out_ids,out_planes):
            nonlocal result,outputs,failure
            try:
                ids = np.empty(count,dtype=np.int32)
                expanded = {name:(np.empty(count,dtype=np.float32),
                                  np.empty((count,v.shape[1]),dtype=np.float32)) for name,(_,v) in channels.items()}
                outputs = (Output*len(expanded))(*(Output(a.ctypes.data,v.ctypes.data) for a,v in expanded.values()))
                result = ids,expanded
                out_ids[0],out_planes[0] = ids.ctypes.data,outputs
                return True
            except BaseException as error:
                failure = error
                return False

        solve(byref(source),len(channels),targets.ctypes.data,len(targets),buffers)
        if failure is not None:
            raise failure
        return result if result is not None else (affected,paint)

    return expand


@lru_cache(maxsize=1)
def paint_transform_writeback_kernel():
    from ctypes import POINTER, byref, c_size_t, c_void_p
    import numpy as np

    solve = getattr(native_paint_library(),'arachne_merge_paint_transform_v1',None)
    if solve is None:
        return None
    Plane,Source,Output = _paint_sparse_types()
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
def paint_replay_kernel():
    from ctypes import POINTER, Structure, byref, c_bool, c_double, c_int32, c_size_t, c_uint8, c_void_p
    from paint_channels import CHANNELS, DEFAULTS, RGB, channel_value
    import numpy as np

    library = native_paint_library()
    prepare = getattr(library,'arachne_plan_paint_replay_v1',None)
    if prepare is None:
        return None
    apply = library.arachne_apply_paint_replay_v1
    release = library.arachne_free_paint_replay_v1
    release.argtypes,release.restype = [c_void_p],None

    class Ink(Structure):
        _fields_ = [('values',c_double*3),('wide',c_bool)]

    class Stroke(Structure):
        _fields_ = [('ids',c_void_p),('coverage',c_void_p),('count',c_size_t),('ink',Ink*len(CHANNELS)),
                    ('active',c_uint8),('wide_coverage',c_bool),('erase',c_bool),('preserve_alpha',c_bool)]

    class View(Structure):
        _fields_ = [('expanded',c_void_p),('count',c_size_t),('active',c_uint8)]

    class Channel(Structure):
        _fields_ = [('alpha',c_void_p),('values',c_void_p)]

    prepare.argtypes = [c_void_p,c_size_t,c_size_t,POINTER(Stroke),c_size_t,POINTER(View)]
    prepare.restype = c_void_p
    apply.argtypes = [c_void_p,c_void_p,c_size_t,POINTER(Channel),POINTER(Channel),POINTER(Stroke),c_size_t]
    apply.restype = None
    channel_index = {name:index for index,name in enumerate(CHANNELS)}

    def replay(samples,channels,color,affected,paint,atlas):
        initial = np.require(affected,np.int32,('C','A'))
        inputs = (Stroke*len(samples))()
        arrays = []
        names = dict.fromkeys(paint)
        for entry,(stroke,ids,opacity) in zip(inputs,samples):
            if not len(ids):
                continue
            if opacity.dtype not in (np.float32,np.float64) or opacity.shape!=ids.shape:
                raise ValueError('笔触覆盖率的格式无效')
            ids = np.require(ids,np.int32,('C','A'))
            opacity = np.require(opacity,requirements=('C','A'))
            arrays.extend((ids,opacity))
            entry.ids,entry.coverage,entry.count = ids.ctypes.data,opacity.ctypes.data,len(ids)
            entry.wide_coverage = opacity.itemsize==8
            entry.preserve_alpha = bool(stroke.get('preserveAlpha'))
            entry.erase = not entry.preserve_alpha and stroke['erase']
            for name,enabled in stroke['channels'].items():
                if not enabled or name not in channels:
                    continue
                names[name] = None
                index = channel_index[name]
                entry.active |= 1<<index
                if not entry.erase:
                    value = channel_value(name,stroke['values'].get(name,DEFAULTS[name]),color)
                    components = np.atleast_1d(value)
                    entry.ink[index] = Ink((c_double*3)(*components),
                                           isinstance(value,np.ndarray) and value.dtype==np.float64)

        view = View()
        handle = prepare(initial.ctypes.data,len(initial),atlas,inputs,len(inputs),byref(view))
        if handle is None:
            raise ValueError('笔触像素索引超出画布')
        backing = _RegisteredBuffers(handle,release)
        expanded = _registered_array(view.expanded,c_int32,(view.count,),backing)
        before,out = (Channel*len(CHANNELS))(),(Channel*len(CHANNELS))()
        result = {} if expanded is not None else paint
        for name in names:
            index = channel_index[name]
            previous = paint.get(name)
            if previous is None and not view.active & (1<<index):
                continue
            components = 3 if name in RGB else 1
            if previous is not None:
                alpha,values = previous
                if (alpha.shape!=(len(initial),) or values.shape!=(len(initial),components)
                        or alpha.dtype!=np.float32 or values.dtype!=np.float32):
                    raise ValueError('已有涂装和笔触像素索引不匹配')
                requirements = ('C','A','W') if expanded is None else ('C','A')
                previous = tuple(np.require(array,requirements=requirements) for array in previous)
                arrays.extend(previous)
                before[index] = Channel(*(a.ctypes.data for a in previous))
            if expanded is not None or previous is None:
                result[name] = (np.zeros(view.count,np.float32),
                                np.zeros((view.count,components),np.float32))
            else:
                result[name] = previous
            out[index] = Channel(*(a.ctypes.data for a in result[name]))
        apply(handle,initial.ctypes.data,len(initial),before,out,inputs,len(inputs))
        return (affected if expanded is None else expanded),result

    return replay


def _supports_bundled_affine():
    if sys.platform == 'win32':
        from sysconfig import get_platform
        return get_platform() == 'win-amd64'
    from platform import machine
    return sys.platform == 'darwin' and machine() == 'arm64'


@lru_cache(maxsize=1)
def image_placement_kernel():
    from ctypes import c_bool, c_double, c_size_t, c_ssize_t

    solve = getattr(native_paint_library(),'arachne_plan_image_placement_v1',None)
    if solve is None:
        return None
    dimensions,coordinates,transform = c_size_t*2,c_ssize_t*4,c_double*6
    solve.argtypes = [dimensions,dimensions,c_size_t,transform,coordinates,c_bool,transform,dimensions]
    solve.restype = None

    def plan(layer,source,size,extent,*,point=(0,0),origin=(0,0),sparse=False):
        placement = transform(layer['x'],layer['y'],layer['scale'],layer['rotation'],*layer['stretch'])
        coefficients,rows = transform(),dimensions()
        solve(dimensions(*source),dimensions(*extent),size,placement,coordinates(*point,*origin),
              sparse,coefficients,rows)
        return coefficients,tuple(rows)

    return plan


@lru_cache(maxsize=1)
def affine_sampling_kernel():
    from ctypes import c_double, c_size_t, c_void_p
    import numpy as np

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
        transform = affine if isinstance(affine,coefficients) else coefficients(*affine)
        count = solve(source,width,height,transform,out_width,out_height,bottom_start,rows,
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
def feathered_mask_kernels():
    from ctypes import POINTER, Structure, byref, c_bool, c_double, c_float, c_size_t, c_void_p

    library = native_paint_library()
    prepare = getattr(library,'arachne_prepare_feathered_mask_v1',None)
    rectangle = getattr(library,'arachne_prepare_translated_rect_mask_v1',None)
    source_window = getattr(library,'arachne_translated_mask_window_v1',None)
    kernels = drawing_mask_kernel()
    if prepare is None or rectangle is None or source_window is None or kernels is None:
        return None
    BoundMask,_ = kernels
    free = library.arachne_free_feathered_mask_v1
    grid_type = c_size_t*4
    shift_type = c_double*2
    rect_type = c_double*4
    paint_type = c_float*3
    window_type = c_size_t*3

    class Source(Structure):
        _fields_ = [(name,c_void_p) for name in ('ids','alpha','value')]+[
            ('count',c_size_t),('grid',grid_type),('shift',shift_type),('direct',c_bool)]

    prepare.argtypes = [POINTER(grid_type),POINTER(shift_type),POINTER(Source),c_size_t,c_float,c_size_t,c_double,c_bool]
    prepare.restype = c_void_p
    rectangle.argtypes = [grid_type,shift_type,shift_type,rect_type,paint_type,c_size_t,c_double]
    rectangle.restype = c_void_p
    source_window.argtypes = [grid_type,shift_type,shift_type,window_type]
    source_window.restype = None
    free.argtypes,free.restype = [c_void_p],None

    def build(grid,shift,sources,base,half,edge,translated=False):
        inputs = [(sparse_mask_buffers(mask),origin,offset) for mask,origin,offset in sources]
        descriptors = (Source*len(inputs))()
        for i,((ids,alpha,value,count),origin,offset) in enumerate(inputs):
            descriptors[i] = Source(ids.ctypes.data,alpha.ctypes.data,value.ctypes.data,count,
                                    grid_type(*origin),shift_type(*offset),shift==offset and grid==origin)
        handle = prepare(byref(grid_type(*grid)),byref(shift_type(*shift)),descriptors,len(inputs),
                         base,half,edge,translated)
        return BoundMask(1,handle,_RegisteredBuffers(handle,free),grid[0]*grid[0])

    def build_rectangle(grid,current,authored,stroke,base,blur):
        handle = rectangle(grid_type(*grid),shift_type(*current),shift_type(*authored),
                           rect_type(*stroke['rect']),paint_type(base,stroke['opacity'],stroke['value']),*blur)
        return BoundMask(1,handle,_RegisteredBuffers(handle,free),grid[0]*grid[0]) if handle else None

    def authored_window(grid,current,authored):
        window = window_type()
        source_window(grid_type(*grid),shift_type(*current),shift_type(*authored),window)
        return tuple(window)

    return build,build_rectangle,authored_window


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
def shape_kernels():
    from ctypes import POINTER, Structure, byref, c_bool, c_double, c_float, c_size_t
    import numpy as np

    library = native_paint_library()
    prepare = getattr(library,'arachne_prepare_shape_v1',None)
    if prepare is None:
        return None
    rasterize = library.arachne_raster_shape_v1
    rectangle = library.arachne_composite_flat_rectangle_v1
    Shape = native_shape_type()
    grid_type = c_size_t*4
    placement_type = c_double*6
    rgb = c_float*3

    class Style(Structure):
        _fields_ = [('dimensions',c_double*2),('radius',c_double),('stroke_width',c_double),
                    ('fill',rgb),('stroke',rgb),('filled',c_bool),('rectangle',c_bool)]

    shape = POINTER(Shape)
    ids = np.ctypeslib.ndpointer(dtype=np.intp,ndim=1,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    rgba = np.ctypeslib.ndpointer(dtype=np.float32,ndim=2,flags=('C_CONTIGUOUS','ALIGNED','WRITEABLE'))
    prepare.argtypes,prepare.restype = [grid_type,placement_type,POINTER(Style),shape,grid_type],None
    rasterize.argtypes,rasterize.restype = [shape,c_size_t,c_size_t,c_size_t,c_size_t,ids,rgba],c_size_t
    rectangle.argtypes,rectangle.restype = [shape,rgba,c_size_t,c_size_t,c_size_t,c_size_t,c_float],None

    def bind(grid,layer,fill,stroke):
        authored = layer['shape']
        placement = placement_type(layer['x'],layer['y'],layer['scale'],layer['rotation'],*layer['stretch'])
        style = Style((c_double*2)(authored['width'],authored['height']),
                      authored['cornerRadius'],authored['strokeWidth'] if stroke is not None else 0,
                      rgb(*fill) if fill is not None else rgb(),rgb(*stroke) if stroke is not None else rgb(),
                      fill is not None,authored['kind']=='rectangle')
        prepared,bounds = Shape(),grid_type()
        prepare(grid_type(*grid),placement,byref(style),byref(prepared),bounds)
        return prepared,tuple(bounds)

    def tile(prepared,row0,row1,col0,col1):
        length = (row1-row0)*(col1-col0)
        index = np.empty(length,dtype=np.intp)
        pixels = np.empty((length,4),dtype=np.float32)
        count = rasterize(byref(prepared),row0,row1,col0,col1,index,pixels)
        return index[:count],pixels[:count]

    def composite(prepared,result,bounds,opacity):
        rectangle(byref(prepared),result,*bounds,opacity)

    return bind,tile,composite


def require_native_paint():
    """Verify the bundled library before an installer is published."""
    kernels = (
        glb_binary_kernels, glb_scene_kernel, glb_topology_kernel, glb_transform_kernel, stroke_block_kernel,
        inverse_grid_kernel, brush_png_kernel, brush_coverage_kernel, uv_brush_samples_kernel, connected_area_kernel, raster_selection_kernel,
        bucket_fill_kernel,
        selection_morphology_kernel, guided_selection_kernel,
        gaussian_box_kernel, gaussian_blur_kernel, spatial_filter_kernel, composite_tile_kernel,
        blend_rgb_kernel, adjustment_kernels, curve_lut_kernel,
        transfer_rgb_kernel, material_atlas_kernel, material_mesh_kernel, material_stack_kernel, material_layer_mix_kernel, material_group_workspace_kernel,
        material_pixels_kernel, material_preview_kernel,
        pixel_lower_bounds_kernel,
        pixel_union_kernel, srgb_encoding_kernel, document_encoding_kernel, rgba_decoding_kernel,
        bicubic_resize_kernel, framed_document_kernel, bilinear_sampling_kernel, document_exr_kernel, document_raster_kernel,
        warp_setup_kernel, image_warp_tiles_kernel, drawing_mask_kernel, document_mask_kernel, image_gradient_kernel,
        composite_layer_style_kernel, byte_mask_blur_kernel, document_png_kernels, profiled_copy_kernel, icc_rgba_kernel,
        clone_staging_kernel, repair_staging_kernel, clone_writeback_kernel,
        material_texture_kernel, material_image_cache_kernel, material_bake_output_kernel,
        material_plan_kernel,
        material_document_sampler, material_mask_stack_kernel, material_crease_angles_kernel,
        material_atlas_uvs_kernel, material_tile_coordinates_kernel, material_layer_uv_kernel, material_normal_uv_kernel, decal_sample_kernel,
        projector_visibility_kernel, spatial_projector_kernel,
        registration_topology_kernels, registration_guides_kernel, registration_view_kernel,
        registration_cache_writer, registration_cache_reader, registration_surface_kernel,
        paint_face_pick_kernel, paint_face_components_kernel,
        registered_fill_frames_kernel, fill_geometry_kernel, fill_plane_kernel, uv_gutter_kernel,
        mask_replay_kernel, paint_replay_kernel, spatial_stamp_index_kernel, spatial_stamp_bounds_kernel, spatial_stamp_falloff_kernels,
        spatial_coverage_kernel,
        uv_selection_tile_kernels, uv_selection_coverage_kernels, paint_selection_sampling_kernel,
        paint_transform_writeback_kernel, expand_sparse_paint_kernel,
        alpha_bounds_kernel, document_stack_kernel, drawing_scratch_kernel, drawing_source_kernel,
        preview_wire_kernel, live_preview_frame_kernel, styled_source_kernel, opacity_planes_kernel, feathered_mask_kernels,
        shape_kernels,
    )
    if _supports_bundled_affine():
        kernels += (image_placement_kernel, affine_sampling_kernel, affine_mask_kernel)
    for kernel in kernels:
        if kernel() is None:
            raise RuntimeError(f'缺少绘制原生内核：{kernel.__name__}')
