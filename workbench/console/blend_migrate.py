"""One-shot Blender worker: export and audit a registered legacy paint surface."""
from array import array
import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from blender_uv import write_uv_stream
from viewport_export import export_viewport


def source_triangles(obj, uv_name, material):
    mesh = obj.data
    layer = mesh.uv_layers.active if uv_name == 'active' else mesh.uv_layers.get(uv_name)
    if layer is None:
        raise ValueError(f'{obj.name}: 找不到已登记的 UV 图层')
    mesh.calc_loop_triangles()
    triangles = array('f')
    for tri in mesh.loop_triangles:
        i = mesh.polygons[tri.polygon_index].material_index
        mat = obj.material_slots[i].material if i < len(obj.material_slots) else None
        if mat is None or mat.name != material:
            continue
        for vi, li in zip(tri.vertices,tri.loops):
            x,y,z = mesh.vertices[vi].co
            u,v = layer.data[li].uv
            triangles.extend((x,z,-y,u,1.0-v))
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
