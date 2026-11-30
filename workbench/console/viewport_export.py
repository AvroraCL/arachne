# coding: utf-8
"""Read a Blender scene and export viewport geometry and raw UV streams."""
import json
import sys
from pathlib import Path

import bpy

sys.path.insert(0, str(Path(__file__).resolve().parent))
from blender_uv import write_uv_stream
from blender_viewport import select_viewport_meshes, viewport_meshes


def export_viewport(config):
    source = Path(config['source'])
    out = Path(config['out'])
    out.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.open_mainfile(filepath=str(source), load_ui=False)
    meshes, vertices = viewport_meshes()
    write_uv_stream(out / 'viewport-uv-before.bin', meshes)
    mats, slot_names = {}, []
    for obj in meshes:
        for slot in obj.material_slots:
            original = slot.material
            name = original.name if original else '(none)'
            slot_names.append(name)
            if original:
                original['sourceMaterial'] = name
                original['arachneTarget'] = name == config['material']
                mats[name] = original
            else:
                if name not in mats:
                    mat = bpy.data.materials.new('Unassigned viewport material')
                    mat.use_nodes = True
                    mat['sourceMaterial'] = name
                    mats[name] = mat
                slot.material = mats[name]
    if config['material'] not in mats:
        raise ValueError('Registered target material is absent from source scene')
    select_viewport_meshes(meshes)
    bpy.ops.export_scene.gltf(filepath=str(out / 'model.glb'), export_format='GLB',
                              use_selection=True, export_extras=True, export_texcoords=True,
                              export_normals=True, export_cameras=False, export_lights=False,
                              export_animations=False, export_apply=False)
    write_uv_stream(out / 'viewport-uv-after.bin', meshes)
    scene = {
        'mesh_count': len(meshes),
        'vertex_count': vertices,
        'material_slots': slot_names,
    }
    (out / 'viewport-scene.json').write_text(json.dumps(scene, ensure_ascii=False), encoding='utf-8')


if __name__ == '__main__':
    config = json.loads(Path(sys.argv[sys.argv.index('--') + 1]).read_text(encoding='utf-8'))
    export_viewport(config)
