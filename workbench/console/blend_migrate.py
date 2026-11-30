"""One-shot Blender worker: export and audit a registered legacy paint surface."""
from array import array
from ctypes import (CFUNCTYPE, POINTER, Structure, c_bool, c_char_p, c_size_t,
                    c_ssize_t, c_void_p, create_string_buffer)
from functools import lru_cache
import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from blender_uv import uv_property, write_uv_stream
from blender_shader_nodes import read_blender_plan
from native_paint_library import native_paint_library
from viewport_export import export_viewport


class SourceMesh(Structure):
    _fields_ = [
        ('positions', c_void_p), ('vertex_count', c_size_t),
        ('uv', c_void_p), ('uv_count', c_size_t),
        ('triangle_vertices', c_void_p), ('triangle_loops', c_void_p),
        ('triangle_polygons', c_void_p), ('triangle_count', c_size_t),
        ('polygon_materials', c_void_p), ('polygon_count', c_size_t),
        ('target_materials', c_void_p), ('slot_count', c_size_t),
    ]


@lru_cache(maxsize=1)
def projection_triangles_kernel():
    kernel = getattr(native_paint_library(), 'arachne_legacy_projection_triangles_v1', None)
    if kernel is None:
        raise RuntimeError('缺少 Rust 旧工程投影迁移组件，请重新构建原生组件或更新桌面版')
    kernel.argtypes = [POINTER(SourceMesh), c_void_p, c_size_t]
    kernel.restype = c_ssize_t
    return kernel


def values(collection, name, typecode, width=1):
    output = array(typecode, [0]) * (len(collection) * width)
    if output:
        collection.foreach_get(name, output)
    return output


def source_triangles(obj, uv_name, material):
    mesh = obj.data
    layer = mesh.uv_layers.active if uv_name == 'active' else mesh.uv_layers.get(uv_name)
    if layer is None:
        raise ValueError(f'{obj.name}: 找不到已登记的 UV 图层')
    mesh.calc_loop_triangles()
    slots = array('B', (slot.material is not None and slot.material.name == material
                        for slot in obj.material_slots))
    polygons = values(mesh.loop_triangles, 'polygon_index', 'i')
    materials = values(mesh.polygons, 'material_index', 'i')
    source = SourceMesh(triangle_polygons=polygons.buffer_info()[0], triangle_count=len(polygons),
                        polygon_materials=materials.buffer_info()[0], polygon_count=len(materials),
                        target_materials=slots.buffer_info()[0], slot_count=len(slots))
    collect = projection_triangles_kernel()
    count = collect(source, None, 0)
    if count < 0:
        raise ValueError(f'{obj.name}: 旧工程的三角面材质索引无效')
    if not count:
        return array('f')

    uv_data, key = uv_property(layer)
    positions = values(mesh.vertices, 'co', 'f', 3)
    uv = values(uv_data, key, 'f', 2)
    vertices = values(mesh.loop_triangles, 'vertices', 'i', 3)
    loops = values(mesh.loop_triangles, 'loops', 'i', 3)
    source.positions, source.vertex_count = positions.buffer_info()[0], len(mesh.vertices)
    source.uv, source.uv_count = uv.buffer_info()[0], len(uv_data)
    source.triangle_vertices = vertices.buffer_info()[0]
    source.triangle_loops = loops.buffer_info()[0]
    triangles = array('f', [0]) * (count * 15)
    if collect(source, triangles.buffer_info()[0], count) != count:
        raise ValueError(f'{obj.name}: 三角面引用了原拓扑或 UV 图层之外的角点')
    return triangles


def write_migration_capture(out, objects, selected, uv_name, material):
    class Triangles(Structure):
        _fields_ = [('data', c_void_p), ('count', c_size_t)]

    reader = CFUNCTYPE(c_bool, c_size_t, POINTER(Triangles))
    write = getattr(native_paint_library(), 'arachne_write_legacy_migration_v1', None)
    if write is None:
        raise RuntimeError('缺少 Rust 旧工程迁移写入组件，请重新构建原生组件或更新桌面版')
    write.argtypes = [c_char_p, c_size_t, reader, c_void_p, c_size_t]
    write.restype = c_size_t
    triangles = None
    failure = None

    @reader
    def read(index, target):
        nonlocal triangles, failure
        try:
            triangles = source_triangles(objects[index], uv_name, material)
            output = target.contents
            output.data = triangles.buffer_info()[0]
            output.count = len(triangles) // 15
            return True
        except BaseException as error:
            failure = error
            return False

    request = json.dumps({
        'out': str(out), 'meshes': [(obj.name, not obj.hide_render) for obj in objects],
        'selected': selected,
    }).encode('utf-8')
    error = create_string_buffer(4096)
    size = write(request, len(request), read, error, len(error))
    if failure is not None:
        raise failure
    if size:
        raise ValueError('写入旧工程迁移数据失败：' + error.raw[:size].decode('utf-8', 'replace'))


def main(config):
    # Reuse the existing exporter so an existing model history can keep its
    # exact node and primitive indices. This invocation never saves the .blend.
    export_viewport(config)
    out = Path(config['out'])
    settings = config['settings']
    objects = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH']
    selected = read_blender_plan('arachne_blender_scene_selection_v1', {
        'objects': [obj.name for obj in objects], 'include_objects': settings.get('include_objects'),
        'exclude_contains': settings.get('exclude_contains', []), 'strict': False,
    })['selected']
    write_uv_stream(out/'migration-uv.bin', [objects[index] for index in selected])
    write_migration_capture(out, objects, selected, settings.get('uv_layer', 'active'), config['material'])


if __name__ == '__main__':
    main(json.loads(Path(sys.argv[sys.argv.index('--')+1]).read_bytes()))
