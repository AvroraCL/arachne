"""Pass Blender's evaluated camera points to the native framing solver."""
from array import array
from ctypes import POINTER, Structure, c_bool, c_double, c_float, c_size_t
from functools import lru_cache
from itertools import chain

from native_paint_library import native_paint_library


class CameraFit(Structure):
    _fields_ = [(name, c_double) for name in ('ortho_scale', 'distance', 'clip_start', 'farthest')]


Bounds = (c_double * 2) * 3
Position = c_float * 3
Lens = c_double * 2


class ModelExtent(Structure):
    _fields_ = [('center', Position), ('diagonal', c_double)]


class FrameBounds(Structure):
    _fields_ = [('bounds', Bounds), ('inside', c_bool)]


class ViewportCamera(Structure):
    _fields_ = [('matrix', (c_float * 4) * 4), ('target_distance', c_double), ('focal_length', c_double)]


@lru_cache(maxsize=1)
def framing_kernels():
    library = native_paint_library()
    extent = getattr(library, 'arachne_camera_model_extent_v1', None)
    frame_bounds = getattr(library, 'arachne_camera_frame_bounds_v1', None)
    fit = getattr(library, 'arachne_fit_blender_camera_v1', None)
    pose = getattr(library, 'arachne_viewport_camera_v1', None)
    lens = getattr(library, 'arachne_camera_lens_v1', None)
    if any(kernel is None for kernel in (extent, frame_bounds, fit, pose, lens)):
        raise RuntimeError('缺少 Rust 相机取景组件，请重新构建原生组件或更新桌面版')
    extent.argtypes = [POINTER(c_float), c_size_t, POINTER(ModelExtent)]
    extent.restype = c_bool
    frame_bounds.argtypes = [POINTER(c_float), c_size_t, c_double, c_double, POINTER(FrameBounds)]
    frame_bounds.restype = c_bool
    fit.argtypes = [POINTER(c_float), c_size_t, POINTER(c_float), c_bool,
                    c_double, c_double, POINTER(CameraFit)]
    fit.restype = c_bool
    pose.argtypes = [POINTER(Position), POINTER(Position), POINTER(Position), c_double, POINTER(ViewportCamera)]
    pose.restype = c_bool
    lens.argtypes = [c_bool, c_double, c_double, c_double, POINTER(Lens)]
    lens.restype = None
    return extent, frame_bounds, fit, pose, lens


def point_buffer(points):
    values = array('f', chain.from_iterable(points))
    return (c_float * len(values)).from_buffer(values)


def model_extent(points):
    packed = point_buffer(points)
    result = ModelExtent()
    if not framing_kernels()[0](packed, len(packed) // 3, result):
        raise ValueError('模型取景边界无效')
    return result.center, result.diagonal


def frame_bounds(points, clip_start, clip_end):
    packed = point_buffer(points)
    result = FrameBounds()
    if not framing_kernels()[1](packed, len(packed) // 3, clip_start, clip_end, result):
        raise ValueError('模型取景边界无效')
    return [list(axis) for axis in result.bounds], result.inside


def fit_camera(local, frame, ortho, size, source_distance):
    packed = point_buffer(local)
    result = CameraFit()
    if not framing_kernels()[2](packed, len(packed) // 3, point_buffer(frame), ortho,
                                 size, source_distance, result):
        raise ValueError('相机取景参数无效')
    return result


def viewport_camera(requested):
    result = ViewportCamera()
    positions = (Position(*requested[key]) for key in ('eye', 'target', 'up'))
    if not framing_kernels()[3](*positions, requested['fov'], result):
        raise ValueError('相机方向或上方向退化')
    return result


def resolve_lens(settings, target_distance):
    result = Lens()
    framing_kernels()[4](settings['focusMode'] == 'target', target_distance,
                         settings['focusDistance'], settings['rotation'], result)
    return result
