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
def cycles_kernel():
    file = native_paint_file()
    library = ct.PyDLL(str(file)) if file is not None else None
    call = getattr(library, 'arachne_blender_cycles_rna_v2', None)
    if call is None:
        raise RuntimeError('缺少 Blender 的 Rust 处理组件，请重新构建原生组件或更新桌面版')
    call.argtypes = (ct.c_void_p, ct.py_object, ct.c_char_p, ct.c_char_p, ct.POINTER(ct.c_size_t))
    call.restype = ct.c_void_p
    release = library.arachne_free_document_png_v1
    release.argtypes = (ct.c_void_p, ct.c_size_t)
    release.restype = None
    return call, release


def cycles_rna_command(scene, request, data=None):
    call, release = cycles_kernel()
    size = ct.c_size_t()
    pointer = call(ct.pythonapi._handle, scene, request.encode('utf8'),
                   json.dumps(data).encode('utf8'), ct.byref(size))
    if not pointer:
        raise RuntimeError('无法读取 Cycles 场景状态')
    try:
        result = json.loads(ct.string_at(pointer, size.value))
    finally:
        release(pointer, size.value)
    if isinstance(result, dict) and 'error' in result:
        raise RuntimeError(result['error'])
    return result
