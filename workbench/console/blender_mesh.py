"""Read Blender mesh buffers and transform them for the legacy surface cache."""
from ctypes import POINTER, c_bool, c_float, c_size_t, c_void_p
from functools import lru_cache

import bmesh
import numpy as np

from native_paint_library import native_paint_library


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

    vertices = np.empty((len(mesh.vertices), 3), dtype=np.float32)
    if len(vertices):
        mesh.vertices.foreach_get('co', vertices.ravel())
        transform_points(world_matrix, vertices.ctypes.data, len(vertices))

    def normals(elements):
        values = np.empty((len(elements), 3), dtype=np.float32)
        if len(values):
            elements.foreach_get('normal', values.ravel())
            transform_normals(normal_matrix, values.ctypes.data, len(values), flip)
        return values

    return vertices, normals(mesh.polygons), normals(mesh.vertices) if shading else None
