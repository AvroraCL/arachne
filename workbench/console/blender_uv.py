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

def read_buffer(collection, name, typecode, width=1):
    output = array(typecode, [0]) * (len(collection) * width)
    if output:
        collection.foreach_get(name, output)
    return output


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
            coordinates = read_buffer(values, key, 'f', 2)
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
