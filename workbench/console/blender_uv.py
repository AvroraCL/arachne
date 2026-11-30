"""Read Blender UVs in their original layer and corner order."""
from array import array
from ctypes import (CFUNCTYPE, POINTER, Structure, c_bool, c_char_p, c_size_t,
                    c_ubyte, c_void_p, create_string_buffer)
from functools import lru_cache
import os

from native_paint_library import native_paint_library


class UvObject(Structure):
    _fields_ = [('name', c_char_p), ('layers', c_size_t)]


class UvLayer(Structure):
    _fields_ = [('name', c_char_p), ('coordinates', c_void_p), ('corners', c_size_t)]


ReadLayer = CFUNCTYPE(c_bool, c_size_t, c_size_t, POINTER(UvLayer))
Digest = c_ubyte * 32


def uv_property(layer):
    values = getattr(layer, 'uv', None)
    return (values, 'vector') if values is not None else (layer.data, 'uv')


@lru_cache(maxsize=1)
def uv_stream_kernel():
    kernel = getattr(native_paint_library(), 'arachne_blender_uv_stream_v1', None)
    if kernel is None:
        raise RuntimeError('缺少 Rust UV 流组件，请重新构建原生组件或更新桌面版')
    kernel.argtypes = [c_char_p, POINTER(UvObject), c_size_t, ReadLayer, POINTER(Digest), c_void_p, c_size_t]
    kernel.restype = c_size_t
    return kernel


def uv_stream(meshes, path=None):
    meshes = list(meshes)
    objects = (UvObject * len(meshes))(
        *(UvObject(obj.name.encode('utf-8'), len(obj.data.uv_layers)) for obj in meshes))
    coordinates = None
    layer_name = None
    failure = None

    @ReadLayer
    def read_layer(object_index, layer_index, output):
        nonlocal coordinates, layer_name, failure
        try:
            layer = meshes[object_index].data.uv_layers[layer_index]
            values, key = uv_property(layer)
            coordinates = array('f', [0.0]) * (2 * len(values))
            if coordinates:
                values.foreach_get(key, coordinates)
            layer_name = layer.name.encode('utf-8')
            output.contents.name = layer_name
            output.contents.coordinates = coordinates.buffer_info()[0]
            output.contents.corners = len(values)
            return True
        except BaseException as error:
            failure = error
            return False

    encoded = os.fsencode(path) if path is not None else None
    if encoded is not None and b'\0' in encoded:
        raise ValueError('文件路径包含空字节')
    digest = Digest() if path is None else None
    error = create_string_buffer(4096)
    size = uv_stream_kernel()(encoded, objects, len(objects), read_layer, digest, error, len(error))
    if failure is not None:
        raise failure
    if size:
        message = error.raw[:size].decode('utf-8', errors='replace')
        raise OSError(f'{path}: {message}' if path is not None else message)
    return bytes(digest).hex() if digest is not None else None


def write_uv_stream(path, meshes):
    uv_stream(meshes, path)


@lru_cache(maxsize=1)
def triangle_uv_kernel():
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
