"""Read Blender mesh buffers and transform them for the legacy surface cache."""
from ctypes import POINTER, Structure, byref, c_bool, c_float, c_size_t, c_void_p
from functools import lru_cache

import bpy
import bmesh
import numpy as np

from blender_shader_nodes import read_blender_plan
from blender_uv import uv_property
from native_paint_library import native_paint_library


def projection_objects(settings, *, remove_excluded=False):
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH']
    plan = read_blender_plan('arachne_blender_scene_selection_v1', {
        'objects': [obj.name for obj in meshes],
        'include_objects': settings.get('include_objects'),
        'exclude_contains': settings['exclude_contains'],
    })
    if 'missing' in plan:
        raise RuntimeError('缺少指定的物体：' + ', '.join(plan['missing']))
    selected = plan['selected']
    if not selected:
        raise RuntimeError('没有可参与投影的网格物体')
    if remove_excluded:
        # Excluded objects must not occlude in the disposable projection scene.
        keep = set(selected)
        for index, obj in enumerate(meshes):
            if index not in keep:
                bpy.data.objects.remove(obj, do_unlink=True)
    return [meshes[index] for index in selected]


class Surface(Structure):
    _fields_ = [
        ('points', c_void_p), ('vertex_normals', c_void_p), ('vertex_count', c_size_t),
        ('polygon_normals', c_void_p), ('polygon_slots', c_void_p), ('polygon_count', c_size_t),
        ('corners', c_void_p), ('corner_count', c_size_t),
        ('triangle_vertices', c_void_p), ('triangle_loops', c_void_p), ('triangle_polygons', c_void_p),
        ('triangle_count', c_size_t), ('slot_count', c_size_t),
    ]


class Faces(Structure):
    _fields_ = [(name, c_void_p) for name in (
        'positions', 'shading', 'normals', 'uv', 'uv_valid', 'polygons', 'material_indices', 'used_slots',
    )] + [('face_count', c_size_t), ('used_count', c_size_t)]


@lru_cache(maxsize=1)
def face_kernel():
    collect = getattr(native_paint_library(), 'arachne_collect_blender_faces_v1', None)
    if collect is None:
        raise RuntimeError('缺少 Rust 三角面提取组件，请重新构建原生组件或更新桌面版')
    collect.argtypes = [POINTER(Surface), POINTER(Faces), c_bool]
    collect.restype = c_bool
    return collect


def read_buffer(elements, key, dtype, *shape):
    values = np.empty((len(elements), *shape), dtype=dtype)
    if len(values):
        elements.foreach_get(key, values.ravel())
    return values


@lru_cache(maxsize=1)
def world_kernels():
    library = native_paint_library()
    points = getattr(library, 'arachne_blender_model_vertices_v1', None)
    normals = getattr(library, 'arachne_blender_world_normals_v1', None)
    if points is None or normals is None:
        raise RuntimeError('缺少 Rust 表面坐标组件，请重新构建原生组件或更新桌面版')
    points.argtypes = [POINTER(c_float * 16), c_void_p, c_size_t]
    normals.argtypes = [POINTER(c_float * 9), c_void_p, c_size_t, c_bool]
    points.restype = normals.restype = None
    return points, normals


def mesh_world_vectors(obj, normal_policy, *, shading=False):
    mesh = obj.data
    world = obj.matrix_world
    normal_world = world.to_3x3().inverted().transposed()
    flip = False
    if normal_policy == 'signed_volume':
        bm = bmesh.new()
        try:
            bm.from_mesh(mesh)
            flip = bm.calc_volume(signed=True) < 0
        finally:
            bm.free()

    transform_points, transform_normals = world_kernels()
    world_matrix = (c_float * 16)(*(component for row in world for component in row))
    normal_matrix = (c_float * 9)(*(component for row in normal_world for component in row))

    vertices = read_buffer(mesh.vertices, 'co', np.float32, 3)
    if len(vertices):
        transform_points(world_matrix, vertices.ctypes.data, len(vertices))

    def normals(elements):
        values = read_buffer(elements, 'normal', np.float32, 3)
        if len(values):
            transform_normals(normal_matrix, values.ctypes.data, len(values), flip)
        return values

    return vertices, normals(mesh.polygons), normals(mesh.vertices) if shading else None


def collect_mesh_faces(obj, layer, normal_policy, *, keep_outside_uv=False, shading=False):
    mesh = obj.data
    mesh.calc_loop_triangles()
    points, polygon_normals, vertex_normals = mesh_world_vectors(obj, normal_policy, shading=shading)
    values, uv_key = uv_property(layer)
    corners = read_buffer(values, uv_key, np.float32, 2)
    triangles = mesh.loop_triangles
    vertex_ids = read_buffer(triangles, 'vertices', np.int32, 3)
    loop_ids = read_buffer(triangles, 'loops', np.int32, 3)
    polygon_ids = read_buffer(triangles, 'polygon_index', np.int32)
    polygon_slots = read_buffer(mesh.polygons, 'material_index', np.int32)
    materials = [slot.material.name if slot.material is not None else None for slot in obj.material_slots]
    source = Surface(
        points.ctypes.data, vertex_normals.ctypes.data if shading else None, len(points),
        polygon_normals.ctypes.data, polygon_slots.ctypes.data, len(polygon_slots),
        corners.ctypes.data, len(corners), vertex_ids.ctypes.data, loop_ids.ctypes.data,
        polygon_ids.ctypes.data, len(triangles), len(materials),
    )

    count = len(triangles)
    arrays = {
        'positions': np.empty((count, 3, 3), np.float32),
        'shading': np.empty((count, 3, 3), np.float32) if shading else None,
        'normals': np.empty((count, 3), np.float32),
        'uv': np.empty((count, 3, 2), np.float32),
        'uv_valid': np.empty(count, np.uint8),
        'polygons': np.empty(count, np.int32),
        'material_indices': np.empty(count, np.int32),
    }
    used_slots = np.empty(len(materials) + 1, np.int32)
    out = Faces(*(values.ctypes.data if values is not None else None for values in arrays.values()),
                used_slots.ctypes.data)
    if not face_kernel()(byref(source), byref(out), keep_outside_uv):
        raise ValueError('三角面引用了原网格或 UV 图层之外的数据')
    arrays = {name: values[:out.face_count] for name, values in arrays.items() if values is not None}
    materials.append(None)
    used_materials = [materials[index] for index in used_slots[:out.used_count]]
    return arrays, used_materials, count - out.face_count
