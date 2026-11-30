"""Read the Blender faces and UVs consumed by the Rust guide builder."""
import json
import sys
from pathlib import Path

import bpy
import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from projection_scope import protected_faces
from blender_mesh import collect_mesh_faces
from blender_uv import write_uv_stream
from registration_cache_io import write_registration_cache


def main():
    out = Path(sys.argv[sys.argv.index('--')+1]).resolve()
    cfg = json.loads((out/'resolved_config.json').read_text(encoding='utf-8'))
    if Path(cfg['model']).suffix.lower() == '.obj':
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.wm.obj_import(filepath=cfg['model'])
    else:
        bpy.ops.wm.open_mainfile(filepath=cfg['model'], load_ui=False)
    all_meshes = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH']
    include = cfg.get('include_objects')
    if include and set(include)-{obj.name for obj in all_meshes}:
        raise RuntimeError('Missing included object(s): ' + ', '.join(sorted(set(include)-{o.name for o in all_meshes})))
    objects = [obj for obj in all_meshes if (not include or obj.name in include) and
               not any(word in obj.name for word in cfg['exclude_contains'])]
    if not objects:
        raise RuntimeError('No participating mesh objects')
    materials = list(dict.fromkeys(slot.material.name for obj in objects for slot in obj.material_slots if slot.material))
    slots = {name: index for index, name in enumerate(materials)}
    write_uv_stream(out/'original-uv-before.bin', objects)
    blocks = []
    for oi, obj in enumerate(objects):
        if any(mod.show_viewport for mod in obj.modifiers) or obj.instance_type != 'NONE':
            raise RuntimeError('Apply geometry modifiers/instances in a separate asset copy first: ' + obj.name)
        mesh = obj.data
        layer = mesh.uv_layers.active if cfg['uv_layer'] == 'active' else mesh.uv_layers.get(cfg['uv_layer'])
        if layer is None:
            raise RuntimeError('Missing UV layer: ' + obj.name)
        faces, names_in_order, _ = collect_mesh_faces(
            obj, layer, cfg['normal_policy'], keep_outside_uv=True, shading=True)
        count = len(faces['positions'])
        if count:
            mapping = np.asarray([slots.get(name, -1) for name in names_in_order], dtype=np.int32)
            faces['materials'] = mapping[faces.pop('material_indices')]
            faces['objects'] = np.full(count, oi, dtype=np.int32)
            blocks.append(faces)
    if not blocks:
        raise RuntimeError('No triangles')
    positions, shading, normals = [
        np.concatenate([block[name] for block in blocks], dtype=np.float64)
        for name in ('positions', 'shading', 'normals')
    ]
    uv, uv_valid, object_ids, polygon_ids, material_ids = [
        np.concatenate([block[name] for block in blocks])
        for name in ('uv', 'uv_valid', 'objects', 'polygons', 'materials')
    ]
    del blocks, faces
    protected = protected_faces(cfg, positions, [obj.name for obj in objects],
                                object_ids, materials, material_ids).astype(bool)
    print('guide geometry objects=%d triangles=%d' % (len(objects), len(positions)), flush=True)
    write_registration_cache(
        out/'surfaces.npz', positions=positions, shading_normals=shading,
        polygon_normals=normals, object_ids=object_ids,
        polygon_ids=polygon_ids, protected=protected, uv_valid=uv_valid.astype(bool), uv=uv)
    write_uv_stream(out/'original-uv-after.bin', objects)
    report = {'blender': bpy.app.version_string, 'resolution': cfg['resolution'],
              'objects': [o.name for o in objects], 'triangles': len(positions)}
    (out/'guide-input.json').write_text(json.dumps(report, ensure_ascii=False), encoding='utf-8')


if __name__ == '__main__':
    main()
