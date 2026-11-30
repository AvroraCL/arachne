"""Apply Rust scene selection at the Blender viewport export boundary."""
import bpy

from blender_shader_nodes import read_blender_plan


def viewport_meshes(*, fill_slots=False):
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH']
    plan = read_blender_plan('arachne_legacy_viewport_scene_v1', [
        {'name': obj.name, 'vertices': len(obj.data.vertices),
         'empty_slots': [i for i, slot in enumerate(obj.material_slots) if slot.material is None]
                        if fill_slots else []}
        for obj in meshes
    ])
    if plan['empty_slots']:
        fallback = bpy.data.materials.new('Unassigned viewport material')
        fallback.use_nodes = True
        for index, slot in plan['empty_slots']:
            meshes[index].material_slots[slot].material = fallback
    return [meshes[index] for index in plan['meshes']], plan['vertex_count']


def select_viewport_meshes(meshes):
    bpy.ops.object.select_all(action='DESELECT')
    for obj in meshes:
        obj.hide_set(False)
        obj.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
