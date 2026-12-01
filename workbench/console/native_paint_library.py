"""Load the adjacent Rust library from Blender or the reference tests."""
import os
import sys
import ctypes as ct
import json
from functools import lru_cache
from pathlib import Path


def native_paint_file():
    name = {'darwin':'libarachne_paint.dylib', 'win32':'arachne_paint.dll'}.get(sys.platform, 'libarachne_paint.so')
    configured = os.environ.get('ARACHNE_PAINT_KERNEL')
    file = Path(configured).resolve() if configured else Path(__file__).with_name(name)
    return file if configured or file.is_file() else None


@lru_cache(maxsize=1)
def native_paint_library():
    file = native_paint_file()
    return ct.CDLL(str(file)) if file is not None else None


@lru_cache(maxsize=1)
def cycles_viewport_kernel():
    file = native_paint_file()
    library = ct.PyDLL(str(file)) if file is not None else None
    call = getattr(library, 'arachne_blender_viewport_rna_v1', None)
    if call is None:
        raise RuntimeError('缺少 Blender 的 Rust 处理组件，请重新构建原生组件或更新桌面版')
    call.argtypes = (ct.c_void_p, ct.py_object, ct.c_char_p, ct.c_char_p, ct.POINTER(ct.c_size_t))
    call.restype = ct.c_void_p
    release = library.arachne_free_document_png_v1
    release.argtypes = (ct.c_void_p, ct.c_size_t)
    release.restype = None
    return call, release


def cycles_viewport_command(viewport, request, payload):
    call, release = cycles_viewport_kernel()
    size = ct.c_size_t()
    pointer = call(ct.pythonapi._handle, viewport, request.encode('utf8'), payload, ct.byref(size))
    if not pointer:
        raise RuntimeError('无法读取 Cycles 场景状态')
    try:
        result = json.loads(ct.string_at(pointer, size.value))
    finally:
        release(pointer, size.value)
    if isinstance(result, dict) and 'error' in result:
        raise RuntimeError(result['error'])
    return result


@lru_cache(maxsize=1)
def cycles_frame_kernel():
    file = native_paint_file()
    library = ct.PyDLL(str(file)) if file is not None else None
    call = getattr(library, 'arachne_blender_viewport_frame_v1', None)
    if call is None:
        raise RuntimeError('缺少 Rust Cycles 帧读回组件，请重新构建原生组件或更新桌面版')
    call.argtypes = (ct.c_void_p, ct.py_object, ct.py_object, ct.py_object, ct.c_void_p, ct.c_size_t)
    call.restype = ct.c_size_t
    return call


def capture_cycles_viewport(viewport, context, session):
    error = ct.create_string_buffer(4096)
    size = cycles_frame_kernel()(ct.pythonapi._handle, viewport, context, session, error, len(error))
    if size:
        raise RuntimeError(error.raw[:size].decode('utf-8', errors='replace'))
