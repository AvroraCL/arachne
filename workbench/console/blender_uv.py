"""Read Blender UVs in their original layer and corner order."""
from array import array
from functools import lru_cache
import sys


def uv_property(layer):
    values = getattr(layer, 'uv', None)
    return (values, 'vector') if values is not None else (layer.data, 'uv')


def uv_chunks(meshes):
    for obj in sorted(meshes, key=lambda item: item.name):
        yield obj.name.encode('utf-8')
        for layer in obj.data.uv_layers:
            yield layer.name.encode('utf-8')
            values, key = uv_property(layer)
            if len(values):
                coords = array('f', [0.0]) * (2 * len(values))
                values.foreach_get(key, coords)
                if sys.byteorder != 'little':
                    coords.byteswap()
                yield coords


def write_uv_stream(path, meshes):
    # Match the historical UTF-8 names and little-endian float pairs.
    with path.open('wb') as stream:
        for chunk in uv_chunks(meshes):
            stream.write(chunk)


@lru_cache(maxsize=1)
def triangle_uv_kernel():
    from ctypes import c_bool, c_size_t, c_void_p
    from native_paint_library import native_paint_library

    kernel = getattr(native_paint_library(), 'arachne_collect_legacy_triangle_uv_v1', None)
    if kernel is None:
        raise RuntimeError('缺少 Rust 三角面 UV 组件，请重新构建原生组件或更新桌面版')
    kernel.argtypes = [c_void_p, c_size_t, c_void_p, c_size_t, c_void_p, c_void_p]
    kernel.restype = c_bool
    return kernel


def triangle_uvs(mesh, layer):
    import numpy as np

    values, key = uv_property(layer)
    coords = np.empty((len(values), 2), dtype=np.float32)
    loops = np.empty((len(mesh.loop_triangles), 3), dtype=np.int32)
    if len(coords):
        values.foreach_get(key, coords.ravel())
    if len(loops):
        mesh.loop_triangles.foreach_get('loops', loops.ravel())
    triangles = np.empty((len(loops), 3, 2), dtype=np.float32)
    valid = np.empty(len(loops), dtype=np.uint8)
    if not triangle_uv_kernel()(coords.ctypes.data, len(coords), loops.ctypes.data, len(loops),
                                triangles.ctypes.data, valid.ctypes.data):
        raise ValueError('三角面引用了原 UV 图层之外的角点')
    return triangles, valid
