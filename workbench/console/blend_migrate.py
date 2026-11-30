"""One-shot Blender worker: export and audit a registered legacy paint surface."""
from array import array
from ctypes import POINTER, Structure, c_size_t, c_ssize_t, c_void_p
from functools import lru_cache
import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from blender_uv import uv_property, write_uv_stream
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


def main(config):
    # Reuse the existing exporter so an existing model history can keep its
    # exact node and primitive indices. This invocation never saves the .blend.
    export_viewport(config)
    out = Path(config['out'])
    settings = config['settings']
    included = settings.get('include_objects') or None
    exclude = settings.get('exclude_contains',[])
    objects = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH']
    registered = [obj for obj in objects if (not included or obj.name in included) and
                  not any(term in obj.name for term in exclude)]
    write_uv_stream(out/'migration-uv.bin', registered)

    surfaces = []
    with (out/'migration-triangles.bin').open('wb') as stream:
        for obj in registered:
            triangles = source_triangles(obj,settings.get('uv_layer','active'),config['material'])
            if not triangles:
                continue
            surfaces.append({'name':obj.name,'triangles':len(triangles)//15})
            if sys.byteorder != 'little':
                triangles.byteswap()
            triangles.tofile(stream)
    (out/'migration-source.json').write_text(json.dumps({
        'objects':[obj.name for obj in registered],
        'surfaces':surfaces,
        'renderVisibility':{obj.name: not obj.hide_render for obj in objects}
    },ensure_ascii=False),encoding='utf-8')


if __name__ == '__main__':
    main(json.loads(Path(sys.argv[sys.argv.index('--')+1]).read_bytes()))
