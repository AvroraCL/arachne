"""Pass Blender and worker array buffers to the Rust model cache writer."""
from ctypes import POINTER, Structure, c_bool, c_char_p, c_size_t, c_void_p, create_string_buffer
from functools import lru_cache
import os

from native_paint_library import native_paint_library


@lru_cache(maxsize=1)
def registration_cache_writer():
    import numpy as np

    write = getattr(native_paint_library(), 'arachne_write_registration_npz_v2', None)
    if write is None:
        return None

    class Array(Structure):
        _fields_ = [('name', c_char_p), ('dtype', c_char_p), ('shape', POINTER(c_size_t)),
                    ('ndim', c_size_t), ('fortran_order', c_bool), ('data', c_void_p), ('size', c_size_t)]

    write.argtypes = [c_char_p, POINTER(Array), c_size_t, c_bool, c_void_p, c_size_t]
    write.restype = c_size_t

    def save(destination, *, compressed=True, **arrays):
        buffers = []
        entries = (Array * len(arrays))()
        for i, (name, value) in enumerate(arrays.items()):
            array = np.asarray(value)
            if array.dtype.kind not in 'biufc':
                raise ValueError('模型缓存只支持数值数组')
            if not (array.flags.c_contiguous or array.flags.f_contiguous):
                array = np.ascontiguousarray(array)
            buffers.append(array)
            entries[i] = Array(name.encode('utf-8'), array.dtype.str.encode('ascii'),
                               (c_size_t * array.ndim)(*array.shape), array.ndim,
                               array.flags.f_contiguous and not array.flags.c_contiguous,
                               array.ctypes.data, array.nbytes)
        path = os.fsdecode(destination).encode('utf-8')
        error = create_string_buffer(512)
        count = write(path, entries, len(entries), compressed, error, len(error))
        if count:
            raise ValueError('写入模型缓存失败：' + error.raw[:count].decode('utf-8', 'replace'))

    return save


def write_registration_cache(destination, **arrays):
    write = registration_cache_writer()
    if write is None:
        raise RuntimeError('写入模型缓存需要新版 Rust 内核，请重新构建原生库或更新桌面版')
    write(destination, **arrays)
