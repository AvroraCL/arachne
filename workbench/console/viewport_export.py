# coding: utf-8
"""Read a Blender scene and export viewport geometry and raw UV streams."""
import json
import sys
from pathlib import Path

import bpy

sys.path.insert(0, str(Path(__file__).resolve().parent))
from blender_uv import write_uv_stream
from blender_shader_nodes import read_blender_plan
from blender_viewport import select_viewport_meshes, viewport_meshes


def export_viewport(config):
    source = Path(config['source'])
    out = Path(config['out'])
    out.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.open_mainfile(filepath=str(source), load_ui=False)
    meshes, vertices = viewport_meshes()
    write_uv_stream(out / 'viewport-uv-before.bin', meshes)
    slots = [obj.material_slots for obj in meshes]
    request = {
        'material': config['material'],
        'slots': [[{
            'address': [(obj.data if slot.link == 'DATA' else obj).as_pointer(), i],
            'name': slot.material.name if slot.material else None,
        } for i, slot in enumerate(group)] for obj, group in zip(meshes, slots)],
    }
    plan = read_blender_plan('arachne_legacy_viewport_materials_v1', request)
    fallback = None
    if plan is None:
        fallback = bpy.data.materials.new('Unassigned viewport material')
        fallback.use_nodes = True
        request['fallback_name'] = fallback.name
        plan = read_blender_plan('arachne_legacy_viewport_materials_v1', request)
        for key, value in plan['fallback'].items():
            fallback[key] = value
    for edit in plan['edits']:
        mesh, slot = edit['at']
        destination = slots[mesh][slot]
        if edit['action'] == 'tag':
            for key, value in edit['tags'].items():
                destination.material[key] = value
        elif edit['source'] is None:
            destination.material = fallback
        else:
            source_mesh, source_slot = edit['source']
            destination.material = slots[source_mesh][source_slot].material
    select_viewport_meshes(meshes)
    bpy.ops.export_scene.gltf(filepath=str(out / 'model.glb'), export_format='GLB',
                              use_selection=True, export_extras=True, export_texcoords=True,
                              export_normals=True, export_cameras=False, export_lights=False,
                              export_animations=False, export_apply=False)
    write_uv_stream(out / 'viewport-uv-after.bin', meshes)
    scene = {
        'mesh_count': len(meshes),
        'vertex_count': vertices,
        'material_slots': plan['names'],
    }
    (out / 'viewport-scene.json').write_text(json.dumps(scene, ensure_ascii=False), encoding='utf-8')


if __name__ == '__main__':
    config = json.loads(Path(sys.argv[sys.argv.index('--') + 1]).read_text(encoding='utf-8'))
    export_viewport(config)
