"""Hand Blender's face buffers to the Rust projection protection kernel."""

import json
import sys
from ctypes import c_bool, c_char_p, c_size_t, c_void_p, create_string_buffer
from functools import lru_cache
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'console'))
from native_paint_library import native_paint_library


@lru_cache(maxsize=1)
def scope_kernel():
    apply = getattr(native_paint_library(), 'arachne_projection_scope_v1', None)
    if apply is None:
        raise RuntimeError('缺少 Rust 投影保护组件，请重新构建原生组件或更新桌面版')
    apply.argtypes = [c_char_p, c_void_p, c_bool, c_void_p, c_void_p,
                      c_size_t, c_void_p, c_void_p, c_size_t]
    apply.restype = c_size_t
    return apply


def protected_faces(settings, points, objects, object_ids, materials, material_ids):
    scope = {key: settings[key] for key in ('projection_exclude_objects', 'projection_exclude_materials',
                                           'projection_exclude_regions') if key in settings}
    encoded = json.dumps(dict(scope, objects=objects, materials=materials)).encode('utf-8')
    points = np.ascontiguousarray(points)
    object_ids = np.ascontiguousarray(object_ids, dtype=np.int32)
    material_ids = np.ascontiguousarray(material_ids, dtype=np.int32)
    if (points.dtype not in (np.float32, np.float64) or points.shape != (len(points), 3, 3) or
            object_ids.shape != (len(points),) or material_ids.shape != (len(points),)):
        raise ValueError('投影保护的面数据格式无效')
    mask = np.zeros(len(points), dtype=np.uint8)
    error = create_string_buffer(4096)
    size = scope_kernel()(
        encoded, points.ctypes.data, points.dtype == np.float32,
        object_ids.ctypes.data, material_ids.ctypes.data, len(points), mask.ctypes.data,
        error, len(error)
    )
    if size:
        raise ValueError(error.raw[:size].decode('utf-8', errors='replace'))
    return mask
