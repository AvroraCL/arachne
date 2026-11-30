"""Export Blender vertex and polygon IDs alongside viewport geometry."""
from array import array
from ctypes import c_size_t, c_void_p
import json
import sys
from pathlib import Path

import bpy

sys.path.insert(0, str(Path(__file__).resolve().parent))
from blender_viewport import select_viewport_meshes, viewport_meshes
from native_paint_library import native_paint_library


def annotate(source, output):
    bpy.ops.wm.open_mainfile(filepath=str(source),load_ui=False)
    meshes, _ = viewport_meshes(fill_slots=True)
    fill_ids = getattr(native_paint_library(), 'arachne_blender_topology_ids_v1', None)
    if fill_ids is None:
        raise RuntimeError('缺少 Rust 拓扑编号组件，请重新构建原生组件或更新桌面版')
    fill_ids.argtypes = [c_void_p, c_size_t]
    fill_ids.restype = None
    for mesh in {obj.data for obj in meshes}:
        if not mesh.polygons:
            continue
        for name, domain, count in (('_arachne_vertex','POINT',len(mesh.vertices)),
                                    ('_arachne_polygon','FACE',len(mesh.polygons))):
            attribute = mesh.attributes.new(name,'FLOAT',domain)
            ids = array('f', [0.0]) * count
            fill_ids(ids.buffer_info()[0], count)
            attribute.data.foreach_set('value', ids)
    select_viewport_meshes(meshes)
    bpy.ops.export_scene.gltf(filepath=str(output),export_format='GLB',use_selection=True,
                              export_texcoords=True,export_normals=True,export_cameras=False,
                              export_lights=False,export_animations=False,export_apply=False,
                              export_attributes=True)


if __name__ == '__main__':
    config = json.loads(Path(sys.argv[sys.argv.index('--') + 1]).read_text(encoding='utf-8'))
    annotate(Path(config['source']), Path(config['annotated']))
