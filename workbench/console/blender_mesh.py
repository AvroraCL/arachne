"""Read Blender mesh buffers and transform them for the legacy surface cache."""
from ctypes import (CFUNCTYPE, POINTER, Structure, byref, c_bool, c_char_p, c_float,
                    c_int8, c_int32, c_size_t, c_void_p, create_string_buffer)
from functools import lru_cache
import json
from pathlib import Path
from time import monotonic

import bpy
import bmesh
import numpy as np
from mathutils import Vector

from blender_shader_nodes import read_blender_plan
from blender_uv import uv_property, write_uv_stream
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
        ('material_slots', c_void_p),
    ]


class Faces(Structure):
    _fields_ = [(name, c_void_p) for name in (
        'positions', 'shading', 'normals', 'uv', 'uv_valid', 'polygons', 'objects', 'materials',
    )] + [('face_count', c_size_t)]


class MaterialOrder(Structure):
    _fields_ = [('ids', c_void_p), ('used', c_void_p), ('count', c_size_t), ('used_count', c_size_t)]


class RayHit(Structure):
    _fields_ = [('object', c_size_t), ('polygon', c_int32)]


Point = c_float * 3
RayQuery = CFUNCTYPE(c_int8, c_size_t, POINTER(Point), POINTER(Point), POINTER(RayHit))


@lru_cache(maxsize=1)
def capture_kernel():
    write = getattr(native_paint_library(), 'arachne_write_blender_surface_capture_v1', None)
    if write is None:
        raise RuntimeError('缺少 Rust 表面缓存组件，请重新构建原生组件或更新桌面版')
    write.argtypes = [c_char_p, POINTER(Faces), RayQuery, c_void_p, c_size_t]
    write.restype = c_size_t
    return write


@lru_cache(maxsize=1)
def face_kernel():
    collect = getattr(native_paint_library(), 'arachne_collect_blender_faces_v2', None)
    if collect is None:
        raise RuntimeError('缺少 Rust 三角面提取组件，请重新构建原生组件或更新桌面版')
    collect.argtypes = [POINTER(Surface), POINTER(Faces), c_int32, POINTER(MaterialOrder)]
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


def collect_mesh_faces(obj, layer, normal_policy, arrays, material_slots, object_id, start, order):
    mesh = obj.data
    guides = order is None
    points, polygon_normals, vertex_normals = mesh_world_vectors(obj, normal_policy, shading=guides)
    values, uv_key = uv_property(layer)
    corners = read_buffer(values, uv_key, np.float32, 2)
    triangles = mesh.loop_triangles
    vertex_ids = read_buffer(triangles, 'vertices', np.int32, 3)
    loop_ids = read_buffer(triangles, 'loops', np.int32, 3)
    polygon_ids = read_buffer(triangles, 'polygon_index', np.int32)
    polygon_slots = read_buffer(mesh.polygons, 'material_index', np.int32)
    source = Surface(
        points.ctypes.data, vertex_normals.ctypes.data if guides else None, len(points),
        polygon_normals.ctypes.data, polygon_slots.ctypes.data, len(polygon_slots),
        corners.ctypes.data, len(corners), vertex_ids.ctypes.data, loop_ids.ctypes.data,
        polygon_ids.ctypes.data, len(triangles), len(material_slots) - 1, material_slots.ctypes.data,
    )
    out = Faces(*(values[start:].ctypes.data if values is not None else None for values in arrays.values()))
    if not face_kernel()(byref(source), byref(out), object_id, byref(order) if order is not None else None):
        raise ValueError('三角面的网格、UV 或材质索引无效')
    return out.face_count


def collect_scene_faces(objects, settings, *, guides=False):
    layers = []
    for obj in objects:
        if guides and (any(mod.show_viewport for mod in obj.modifiers) or obj.instance_type != 'NONE'):
            raise RuntimeError('Apply geometry modifiers/instances in a separate asset copy first: ' + obj.name)
        uv_layers = obj.data.uv_layers
        name = settings['uv_layer']
        layer = uv_layers.active if name == 'active' else uv_layers.get(name)
        if layer is None:
            raise RuntimeError('Missing UV layer: ' + obj.name)
        obj.data.calc_loop_triangles()
        layers.append(layer)

    catalog = read_blender_plan('arachne_blender_surface_materials_v1', {'guides': guides, 'slots': [
        [slot.material.name if slot.material is not None else None for slot in obj.material_slots]
        for obj in objects
    ]})
    materials = catalog['names']
    if guides:
        order = None
    else:
        ids = np.full(len(materials), -1, dtype=np.int32)
        used = np.empty(len(materials), dtype=np.int32)
        order = MaterialOrder(ids.ctypes.data, used.ctypes.data, len(materials))

    count = sum(len(obj.data.loop_triangles) for obj in objects)
    precision = np.float64 if guides else np.float32
    arrays = {
        'positions': np.empty((count, 3, 3), precision),
        'shading': np.empty((count, 3, 3), precision) if guides else None,
        'normals': np.empty((count, 3), precision),
        'uv': np.empty((count, 3, 2), np.float32),
        'uv_valid': np.empty(count, np.bool_ if guides else np.uint8),
        'polygons': np.empty(count, np.int32),
        'objects': np.empty(count, np.int32),
        'materials': np.empty(count, np.int32 if guides else np.int16),
    }
    faces = 0
    for object_id, (obj, layer, slots) in enumerate(zip(objects, layers, catalog['slots'])):
        if len(obj.data.loop_triangles):
            faces += collect_mesh_faces(obj, layer, settings['normal_policy'], arrays,
                                        np.asarray(slots, dtype=np.int32), object_id, faces, order)
    if not faces:
        raise RuntimeError('No triangles' if guides else 'No valid UV triangles in the 0–1 tile')
    if order is not None:
        materials = [materials[index] for index in used[:order.used_count]]
    return {name: values[:faces] for name, values in arrays.items() if values is not None}, materials, count - faces


def capture_scene(folder, *, guides=False):
    settings = json.loads((folder / 'resolved_config.json').read_text(encoding='utf-8'))
    start = monotonic()
    model = Path(settings['model'])
    if model.suffix.lower() == '.obj':
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.wm.obj_import(filepath=str(model))
    elif guides or model.suffix.lower() == '.blend':
        bpy.ops.wm.open_mainfile(filepath=str(model), load_ui=False)
    else:
        raise RuntimeError('Supported model formats: .obj and .blend')
    objects = projection_objects(settings, remove_excluded=not guides)
    write_uv_stream(folder / 'original-uv-before.bin', objects)
    faces, materials, excluded = collect_scene_faces(objects, settings, guides=guides)
    count = len(faces['positions'])
    buffers = Faces(*(faces[name].ctypes.data if name in faces else None
                      for name, _ in Faces._fields_[:-1]), count)
    failure = []
    callback = RayQuery()
    if not guides:
        scene = bpy.context.scene
        graph = bpy.context.evaluated_depsgraph_get()
        directions = {}

        @RayQuery
        def callback(view, origin, direction, output):
            try:
                if view not in directions:
                    directions[view] = Vector(direction.contents)
                hit = scene.ray_cast(graph, Vector(origin.contents), directions[view])
                if not hit[0]:
                    return 0
                output.contents.object = hit[4].as_pointer() if hit[4] is not None else 0
                output.contents.polygon = hit[3]
                return 1
            except BaseException as error:
                # A Python exception cannot propagate through a native callback.
                failure.append(error)
                return -1

    request = json.dumps({
        'folder': str(folder), 'objects': [obj.name for obj in objects], 'materials': materials,
        'blender': bpy.app.version_string, 'excluded_triangles': excluded, 'elapsed': monotonic() - start,
        'handles': [] if guides else [obj.as_pointer() for obj in objects],
    }).encode('utf-8')
    error = create_string_buffer(4096)
    size = capture_kernel()(request, byref(buffers), callback, error, len(error))
    if failure:
        raise failure[0]
    if size:
        raise ValueError(error.raw[:size].decode('utf-8', 'replace'))
    write_uv_stream(folder / 'original-uv-after.bin', objects)
    print(('guide geometry' if guides else 'projection geometry') +
          ' objects=%d triangles=%d' % (len(objects), count), flush=True)
