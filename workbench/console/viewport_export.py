# coding: utf-8
"""Read a Blender scene and export viewport geometry and raw UV streams."""
from array import array
import json
import sys
from pathlib import Path

import bpy


def write_uv_stream(path, meshes):
    # Keep the original UTF-8 names and little-endian float layout so existing
    # project registrations retain exactly the same SHA-256 fingerprints.
    with path.open('wb') as stream:
        for obj in sorted(meshes, key=lambda item: item.name):
            stream.write(obj.name.encode())
            for layer in obj.data.uv_layers:
                stream.write(layer.name.encode())
                values = array('f', [0.0]) * (2 * len(layer.data))
                layer.data.foreach_get('uv', values)
                if sys.byteorder != 'little':
                    values.byteswap()
                values.tofile(stream)


def export_viewport(config):
    source = Path(config['source'])
    out = Path(config['out'])
    out.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.open_mainfile(filepath=str(source), load_ui=False)
    meshes = [o for o in bpy.context.scene.objects if o.type == 'MESH' and
              not o.name.lower().startswith(('ground', 'floor', 'backdrop'))]
    if not meshes:
        raise ValueError('Source scene contains no model meshes')
    write_uv_stream(out / 'viewport-uv-before.bin', meshes)
    mats, counts = {}, {}
    for obj in meshes:
        for slot in obj.material_slots:
            original = slot.material
            name = original.name if original else '(none)'
            counts[name] = counts.get(name, 0) + 1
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
    bpy.ops.object.select_all(action='DESELECT')
    for obj in meshes:
        obj.hide_set(False)
        obj.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.export_scene.gltf(filepath=str(out / 'model.glb'), export_format='GLB',
                              use_selection=True, export_extras=True, export_texcoords=True,
                              export_normals=True, export_cameras=False, export_lights=False,
                              export_animations=False, export_apply=False)
    write_uv_stream(out / 'viewport-uv-after.bin', meshes)
    scene = {
        'mesh_count': len(meshes),
        'vertex_count': sum(len(obj.data.vertices) for obj in meshes),
        'materials': [{'name': name, 'target': name == config['material'], 'objects': counts[name]}
                      for name in mats]
    }
    (out / 'viewport-scene.json').write_text(json.dumps(scene, ensure_ascii=False), encoding='utf-8')


if __name__ == '__main__':
    config = json.loads(Path(sys.argv[sys.argv.index('--') + 1]).read_text(encoding='utf-8'))
    export_viewport(config)
