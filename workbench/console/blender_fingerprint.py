"""Supply Blender's file paths and ordered UV chunks to native SHA-256."""
from ctypes import (CFUNCTYPE, POINTER, Structure, c_bool, c_char_p, c_int8,
                    c_size_t, c_ubyte, c_void_p, cast, create_string_buffer)
from functools import lru_cache
import os

from blender_uv import uv_chunks


class Chunk(Structure):
    _fields_ = [('data', c_void_p), ('length', c_size_t)]


NextChunk = CFUNCTYPE(c_int8, POINTER(Chunk))
Digest = c_ubyte * 32


@lru_cache(maxsize=1)
def fingerprint_kernels():
    from native_paint_library import native_paint_library

    library = native_paint_library()
    file = getattr(library, 'arachne_sha256_file_v1', None)
    stream = getattr(library, 'arachne_sha256_stream_v1', None)
    if file is None or stream is None:
        raise RuntimeError('缺少 Rust 文件指纹组件，请重新构建原生组件或更新桌面版')
    file.argtypes = [c_char_p, POINTER(Digest), c_void_p, c_size_t]
    file.restype = c_size_t
    stream.argtypes = [NextChunk, POINTER(Digest)]
    stream.restype = c_bool
    return file, stream


def sha256_file(file):
    path = os.fsencode(file)
    if b'\0' in path:
        raise ValueError('文件路径包含空字节')
    digest = Digest()
    error = create_string_buffer(4096)
    size = fingerprint_kernels()[0](path, digest, error, len(error))
    if size:
        raise OSError(f"{file}: {error.raw[:size].decode('utf-8', errors='replace')}")
    return bytes(digest).hex()


def uv_fingerprint(scene):
    chunks = uv_chunks(item for item in scene.objects if item.type == 'MESH')
    current = None
    failure = None

    @NextChunk
    def next_chunk(output):
        nonlocal current, failure
        try:
            current = next(chunks)
            # Keep the backing object alive until Rust asks for the next chunk.
            if isinstance(current, bytes):
                output.contents.data = cast(c_char_p(current), c_void_p).value
                output.contents.length = len(current)
            else:
                address, count = current.buffer_info()
                output.contents.data = address
                output.contents.length = count * current.itemsize
        except StopIteration:
            return 0
        except BaseException as error:
            # Python exceptions cannot unwind across a native callback.
            failure = error
            return -1
        return 1

    digest = Digest()
    if not fingerprint_kernels()[1](next_chunk, digest):
        raise failure
    return bytes(digest).hex()
