"""Supply Blender's file paths and UV layers to native SHA-256."""
from ctypes import POINTER, c_char_p, c_size_t, c_void_p, create_string_buffer
from functools import lru_cache
import os

from blender_uv import Digest, uv_stream


@lru_cache(maxsize=1)
def fingerprint_kernel():
    from native_paint_library import native_paint_library

    library = native_paint_library()
    file = getattr(library, 'arachne_sha256_file_v1', None)
    if file is None:
        raise RuntimeError('缺少 Rust 文件指纹组件，请重新构建原生组件或更新桌面版')
    file.argtypes = [c_char_p, POINTER(Digest), c_void_p, c_size_t]
    file.restype = c_size_t
    return file


def sha256_file(file):
    path = os.fsencode(file)
    if b'\0' in path:
        raise ValueError('文件路径包含空字节')
    digest = Digest()
    error = create_string_buffer(4096)
    size = fingerprint_kernel()(path, digest, error, len(error))
    if size:
        raise OSError(f"{file}: {error.raw[:size].decode('utf-8', errors='replace')}")
    return bytes(digest).hex()


def uv_fingerprint(scene):
    return uv_stream(item for item in scene.objects if item.type == 'MESH')
