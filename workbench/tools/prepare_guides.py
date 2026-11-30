"""Read the Blender faces and UVs consumed by the Rust guide builder."""
import json
import sys
from pathlib import Path

import bpy
import bmesh
import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from projection_scope import protected_faces
from blender_uv import triangle_uvs, write_uv_stream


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
    positions, shading, normals, material_ids, uv_valid, object_ids, polygon_ids = [], [], [], [], [], [], []
    uv_corners = []
    for oi, obj in enumerate(objects):
        if any(mod.show_viewport for mod in obj.modifiers) or obj.instance_type != 'NONE':
            raise RuntimeError('Apply geometry modifiers/instances in a separate asset copy first: ' + obj.name)
        mesh = obj.data
        layer = mesh.uv_layers.active if cfg['uv_layer'] == 'active' else mesh.uv_layers.get(cfg['uv_layer'])
        if layer is None:
            raise RuntimeError('Missing UV layer: ' + obj.name)
        mesh.calc_loop_triangles()
        uvs, valid_faces = triangle_uvs(mesh, layer)
        transform = obj.matrix_world
        normal_transform = transform.to_3x3().inverted().transposed()
        flip = False
        if cfg['normal_policy'] == 'signed_volume':
            bm = bmesh.new()
            bm.from_mesh(mesh)
            try:
                flip = bm.calc_volume(signed=True) < 0
            finally:
                bm.free()
        sign = -1 if flip else 1
        vertices = np.asarray([tuple(transform @ vertex.co) for vertex in mesh.vertices], dtype=np.float64)
        vertex_normals = np.asarray([tuple((normal_transform @ vertex.normal).normalized()) for vertex in mesh.vertices], dtype=np.float64)*sign
        for triangle, uv, valid in zip(mesh.loop_triangles, uvs, valid_faces):
            poly = mesh.polygons[triangle.polygon_index]
            pts = vertices[list(triangle.vertices)]
            uv_corners.append(uv)
            positions.append(pts)
            shading.append(vertex_normals[list(triangle.vertices)])
            normals.append(tuple((normal_transform @ poly.normal).normalized()*sign))
            mat=obj.material_slots[poly.material_index].material if poly.material_index<len(obj.material_slots) else None
            material_ids.append(slots[mat.name] if mat is not None else -1)
            uv_valid.append(valid)
            object_ids.append(oi)
            polygon_ids.append(triangle.polygon_index)
    if not positions:
        raise RuntimeError('No triangles')
    positions, shading, normals = [np.asarray(a, dtype=np.float64) for a in (positions, shading, normals)]
    object_ids = np.asarray(object_ids, dtype=np.int32)
    protected = protected_faces(cfg, positions, [obj.name for obj in objects],
                                object_ids, materials, material_ids).astype(bool)
    uv_valid = np.asarray(uv_valid, dtype=bool)
    print('guide geometry objects=%d triangles=%d' % (len(objects), len(positions)), flush=True)
    np.savez_compressed(out/'surfaces.npz', positions=positions, shading_normals=shading,
                        polygon_normals=normals, object_ids=object_ids,
                        polygon_ids=np.asarray(polygon_ids, dtype=np.int32), protected=protected, uv_valid=uv_valid, uv=np.asarray(uv_corners,dtype=np.float32))
    write_uv_stream(out/'original-uv-after.bin', objects)
    report = {'blender': bpy.app.version_string, 'resolution': cfg['resolution'],
              'objects': [o.name for o in objects], 'triangles': len(positions)}
    (out/'guide-input.json').write_text(json.dumps(report, ensure_ascii=False), encoding='utf-8')


if __name__ == '__main__':
    main()
