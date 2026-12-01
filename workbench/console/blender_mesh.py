"""Read Blender mesh buffers and transform them for the legacy surface cache."""
from ctypes import (CFUNCTYPE, POINTER, Structure, c_bool, c_char_p, c_float,
                    c_int8, c_int32, c_size_t, c_void_p, create_string_buffer)
from functools import lru_cache
import json
from pathlib import Path
from time import monotonic

import bpy
import bmesh
from mathutils import Vector

from blender_shader_nodes import read_blender_plan
from blender_uv import read_buffer, uv_property, write_uv_stream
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
        ('triangle_count', c_size_t),
    ]


class RayHit(Structure):
    _fields_ = [('object', c_size_t), ('polygon', c_int32)]


Point = c_float * 3
ReadMesh = CFUNCTYPE(c_bool, c_size_t, POINTER(Surface))
RayQuery = CFUNCTYPE(c_int8, c_size_t, POINTER(Point), POINTER(Point), POINTER(RayHit))


@lru_cache(maxsize=1)
def capture_kernel():
    write = getattr(native_paint_library(), 'arachne_write_blender_surface_capture_v2', None)
    if write is None:
        raise RuntimeError('缺少 Rust 表面缓存组件，请重新构建原生组件或更新桌面版')
    write.argtypes = [c_char_p, ReadMesh, RayQuery, c_void_p, c_size_t]
    write.restype = c_size_t
    return write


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

    vertices = read_buffer(mesh.vertices, 'co', 'f', 3)
    if vertices:
        transform_points(world_matrix, vertices.buffer_info()[0], len(mesh.vertices))

    def normals(elements):
        values = read_buffer(elements, 'normal', 'f', 3)
        if values:
            transform_normals(normal_matrix, values.buffer_info()[0], len(elements), flip)
        return values

    return vertices, normals(mesh.polygons), normals(mesh.vertices) if shading else None


def mesh_sources(objects, settings, guides):
    layers = []
    sources = []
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
        sources.append({'name': obj.name, 'triangles': len(obj.data.loop_triangles),
                        'slots': [slot.material.name if slot.material is not None else None
                                  for slot in obj.material_slots]})
    return layers, sources


def mesh_buffers(obj, layer, normal_policy, guides):
    mesh = obj.data
    points, polygon_normals, vertex_normals = mesh_world_vectors(obj, normal_policy, shading=guides)
    values, uv_key = uv_property(layer)
    triangles = mesh.loop_triangles
    buffers = (points, vertex_normals, polygon_normals, read_buffer(mesh.polygons, 'material_index', 'i'),
               read_buffer(values, uv_key, 'f', 2), read_buffer(triangles, 'vertices', 'i', 3),
               read_buffer(triangles, 'loops', 'i', 3), read_buffer(triangles, 'polygon_index', 'i'))
    p, v, n, s, uv, ids, loops, polys = (data.buffer_info()[0] if data else None for data in buffers)
    return Surface(p, v, len(mesh.vertices), n, s, len(mesh.polygons), uv, len(values),
                   ids, loops, polys, len(triangles)), buffers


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
    layers, sources = mesh_sources(objects, settings, guides)
    failure = []
    buffers = None

    @ReadMesh
    def read_mesh(index, target):
        nonlocal buffers
        buffers = None
        if not target:
            return True
        try:
            target[0], buffers = mesh_buffers(objects[index], layers[index], settings['normal_policy'], guides)
            return True
        except BaseException as error:
            failure.append(error)
            return False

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
        'folder': str(folder), 'meshes': sources,
        'blender': bpy.app.version_string, 'elapsed': monotonic() - start,
        'handles': [] if guides else [obj.as_pointer() for obj in objects],
    }).encode('utf-8')
    error = create_string_buffer(4096)
    size = capture_kernel()(request, read_mesh, callback, error, len(error))
    if failure:
        raise failure[0]
    if size:
        raise ValueError(error.raw[:size].decode('utf-8', 'replace'))
    write_uv_stream(folder / 'original-uv-after.bin', objects)
    print(('guide geometry' if guides else 'projection geometry') +
          ' objects=%d' % len(objects), flush=True)
