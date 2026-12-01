"""Pass Blender's evaluated camera points to the native framing solver."""
from ctypes import POINTER, Structure, c_bool, c_double, c_float, c_size_t
from functools import lru_cache

from native_paint_library import native_paint_library


Bounds = (c_double * 2) * 3
Position = c_float * 3
Quaternion = c_float * 4
CameraFrame = Position * 4
Matrix = c_float * 16
BoxCorners = Position * 8
Lens = c_double * 2


class ObjectBounds(Structure):
    _fields_ = [('world', Matrix), ('corners', BoxCorners)]


class CameraPlacement(Structure):
    _fields_ = [('center', Position), ('orientation', Quaternion), ('inverse', Quaternion),
                ('source_position', Position), ('frame', CameraFrame), ('size', c_double), ('ortho', c_bool)]


class CameraFit(Structure):
    _fields_ = [('position', Position), ('ortho_scale', c_double), ('distance', c_double),
                ('clip_start', c_double), ('clip_end', c_double)]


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
    frame_bounds = getattr(library, 'arachne_camera_frame_bounds_v2', None)
    fit = getattr(library, 'arachne_fit_blender_camera_v3', None)
    pose = getattr(library, 'arachne_viewport_camera_v1', None)
    lens = getattr(library, 'arachne_camera_lens_v1', None)
    aim = getattr(library, 'arachne_blender_track_negative_z_v1', None)
    world_bounds = getattr(library, 'arachne_camera_world_bounds_v1', None)
    if any(kernel is None for kernel in (extent, frame_bounds, fit, pose, lens, aim, world_bounds)):
        raise RuntimeError('缺少 Rust 相机取景组件，请重新构建原生组件或更新桌面版')
    extent.argtypes = [POINTER(c_float), c_size_t, POINTER(ModelExtent)]
    extent.restype = c_bool
    frame_bounds.argtypes = [POINTER(c_float), c_size_t, POINTER(Matrix), POINTER(CameraFrame),
                            c_bool, c_double, c_double, POINTER(FrameBounds)]
    frame_bounds.restype = c_bool
    fit.argtypes = [POINTER(c_float), c_size_t, POINTER(CameraPlacement), POINTER(CameraFit)]
    fit.restype = c_bool
    pose.argtypes = [POINTER(Position), POINTER(Position), POINTER(Position), c_double, POINTER(ViewportCamera)]
    pose.restype = c_bool
    lens.argtypes = [c_bool, c_double, c_double, c_double, POINTER(Lens)]
    lens.restype = None
    aim.argtypes = [POINTER(Position), POINTER(Quaternion)]
    aim.restype = None
    world_bounds.argtypes = [POINTER(ObjectBounds), c_size_t, POINTER(c_float)]
    world_bounds.restype = None
    return extent, frame_bounds, fit, pose, lens, aim, world_bounds


def matrix_buffer(matrix):
    return Matrix(*(value for row in matrix for value in row))


def world_points(objects):
    count = len(objects)
    meshes = (ObjectBounds * count)(
        *(ObjectBounds(matrix_buffer(world), BoxCorners(*(Position(*corner) for corner in corners)))
          for world, corners in objects))
    points = (c_float * (count * 8 * 3))()
    framing_kernels()[6](meshes, count, points)
    return points


def model_extent(points):
    result = ModelExtent()
    if not framing_kernels()[0](points, len(points) // 3, result):
        raise ValueError('模型取景边界无效')
    return result.center, result.diagonal


def frame_bounds(points, inverse, frame, ortho, clip_start, clip_end):
    result = FrameBounds()
    corners = CameraFrame(*(Position(*corner) for corner in frame))
    if not framing_kernels()[1](points, len(points) // 3, matrix_buffer(inverse), corners, ortho,
                                clip_start, clip_end, result):
        raise ValueError('模型取景边界无效')
    return [list(axis) for axis in result.bounds], result.inside


def fit_camera(points, center, orientation, frame, ortho, size, source_position):
    placement = CameraPlacement(Position(*center), Quaternion(*orientation), Quaternion(*orientation.inverted()),
                                Position(*source_position), CameraFrame(*(Position(*corner) for corner in frame)),
                                size, ortho)
    result = CameraFit()
    if not framing_kernels()[2](points, len(points) // 3, placement, result):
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


def track_camera(outward):
    result = Quaternion()
    framing_kernels()[5](Position(*outward), result)
    return result
