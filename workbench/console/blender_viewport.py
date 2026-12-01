"""Apply Rust scene selection at the Blender viewport export boundary."""
from array import array
from ctypes import c_size_t, c_void_p

import bpy

from blender_shader_nodes import read_blender_plan
from native_paint_library import native_paint_library


def viewport_meshes(*, topology=False):
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH']
    plan = read_blender_plan('arachne_legacy_viewport_scene_v2', {
        'topology': topology,
        'meshes': [{
            'name': obj.name, 'vertices': len(obj.data.vertices),
            'empty_slots': [i for i, slot in enumerate(obj.material_slots) if slot.material is None]
                           if topology else [],
            'topology': {'data': obj.data.as_pointer(), 'polygons': len(obj.data.polygons)}
                        if topology else None,
        } for obj in meshes],
    })
    if plan['empty_slots']:
        fallback = bpy.data.materials.new('Unassigned viewport material')
        fallback.use_nodes = True
        for index, slot in plan['empty_slots']:
            meshes[index].material_slots[slot].material = fallback
    if plan['annotations']:
        annotate_meshes(meshes, plan['annotations'])
    return [meshes[index] for index in plan['meshes']], plan['vertex_count'], plan['export']


def annotate_meshes(meshes, annotations):
    fill_ids = getattr(native_paint_library(), 'arachne_blender_topology_ids_v1', None)
    if fill_ids is None:
        raise RuntimeError('缺少 Rust 拓扑编号组件，请重新构建原生组件或更新桌面版')
    fill_ids.argtypes = [c_void_p, c_size_t]
    fill_ids.restype = None
    for entry in annotations:
        mesh = meshes[entry['mesh']].data
        for spec in entry['attributes']:
            attribute = mesh.attributes.new(spec['name'], 'FLOAT', spec['domain'])
            count = spec['count']
            ids = array('f', [0.0]) * count
            fill_ids(ids.buffer_info()[0], count)
            attribute.data.foreach_set('value', ids)


def export_viewport_meshes(output, meshes, options):
    bpy.ops.object.select_all(action='DESELECT')
    for obj in meshes:
        obj.hide_set(False)
        obj.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.export_scene.gltf(filepath=str(output), **options)
