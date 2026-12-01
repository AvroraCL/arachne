"""Call a Rust plan from the remaining Blender adapters."""
import ctypes as ct
import json
from functools import lru_cache
from native_paint_library import native_paint_library


@lru_cache(maxsize=None)
def plan_kernel(symbol):
    library = native_paint_library()
    compile_plan = getattr(library, symbol, None)
    release = getattr(library, 'arachne_free_document_png_v1', None)
    if compile_plan is None or release is None:
        raise RuntimeError('缺少 Blender 的 Rust 处理组件，请重新构建原生组件或更新桌面版')
    compile_plan.argtypes = [ct.c_char_p, ct.c_size_t, ct.POINTER(ct.c_size_t)]
    compile_plan.restype = ct.c_void_p
    release.argtypes = [ct.c_void_p, ct.c_size_t]
    release.restype = None
    return compile_plan, release


def read_blender_plan(symbol, config):
    compile_plan, release = plan_kernel(symbol)
    request = json.dumps(config).encode('utf8')
    length = ct.c_size_t()
    result = compile_plan(request, len(request), ct.byref(length))
    if not result:
        raise ValueError('无法生成 Blender 处理计划')
    try:
        plan = json.loads(ct.string_at(result, length.value))
    finally:
        release(result, length.value)
    if isinstance(plan, dict) and 'error' in plan:
        raise ValueError(plan['error'])
    return plan
