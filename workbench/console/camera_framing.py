"""Pass Blender's evaluated camera points to the native framing solver."""
from array import array
from ctypes import POINTER, Structure, c_bool, c_double, c_float, c_size_t
from functools import lru_cache
from itertools import chain

from paint_kernel import native_paint_library


class CameraFit(Structure):
    _fields_ = [(name, c_double) for name in ('ortho_scale', 'distance', 'clip_start', 'farthest')]


Bounds = (c_double * 2) * 3


@lru_cache(maxsize=1)
def framing_kernels():
    library = native_paint_library()
    bounds = getattr(library, 'arachne_camera_point_bounds_v1', None)
    fit = getattr(library, 'arachne_fit_blender_camera_v1', None)
    if bounds is None or fit is None:
        raise RuntimeError('缺少 Rust 相机取景组件，请重新构建原生组件或更新桌面版')
    bounds.argtypes = [POINTER(c_float), c_size_t, POINTER(Bounds)]
    bounds.restype = c_bool
    fit.argtypes = [POINTER(c_float), c_size_t, POINTER(c_float), c_bool,
                    c_double, c_double, POINTER(CameraFit)]
    fit.restype = c_bool
    return bounds, fit


def point_buffer(points):
    values = array('f', chain.from_iterable(points))
    return (c_float * len(values)).from_buffer(values)


def point_bounds(points):
    packed = point_buffer(points)
    result = Bounds()
    if not framing_kernels()[0](packed, len(packed) // 3, result):
        raise ValueError('模型取景边界无效')
    return [list(axis) for axis in result]


def fit_camera(local, frame, ortho, size, source_distance):
    packed = point_buffer(local)
    result = CameraFit()
    if not framing_kernels()[1](packed, len(packed) // 3, point_buffer(frame), ortho,
                                 size, source_distance, result):
        raise ValueError('相机取景参数无效')
    return result
