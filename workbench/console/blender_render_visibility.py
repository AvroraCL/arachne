"""Discover registered mesh render flags and apply frozen overrides to a disposable scene."""
import json
import sys
from pathlib import Path

from blender_shader_nodes import read_blender_plan


def visibility_plan(operation, **fields):
    return read_blender_plan('arachne_cycles_visibility_plan_v1', {'operation': operation, **fields})


def apply_render_visibility(scene, overrides, hidden=()):
    if not overrides and not hidden:
        return {}
    plan = visibility_plan('render', types={obj.name: obj.type for obj in scene.objects},
                           overrides=overrides or {}, hidden=hidden)
    for name, hide in plan['changes'].items():
        scene.objects[name].hide_render = hide
    return plan['report']


def apply_viewport_visibility(scene, base_hidden, overrides, hidden):
    plan = visibility_plan('viewport', base_hidden=base_hidden,
                           lights={obj.name: obj.hide_render for obj in scene.objects if obj.type == 'LIGHT'},
                           overrides=overrides or {}, hidden=hidden)
    for name, hide in plan['changes'].items():
        obj = scene.objects.get(name)
        if obj is not None:
            obj.hide_set(hide)


if __name__ == '__main__':
    import bpy
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from blender_fingerprint import sha256_file

    source, expected = sys.argv[sys.argv.index('--') + 1:]
    if sha256_file(source) != expected:
        raise ValueError('登记的 Blender 源场景已变化')
    bpy.ops.wm.open_mainfile(filepath=source, load_ui=False)
    meshes = {obj.name: not obj.hide_render for obj in bpy.context.scene.objects if obj.type == 'MESH'}
    visible = visibility_plan('discover', meshes=meshes)['visibility']
    if not visible or sha256_file(source) != expected:
        raise ValueError('无法核对登记源场景的渲染物体')
    print('ARACHNE_RENDER_OBJECTS ' + json.dumps({'sourceSha256': expected, 'visibility': visible}), flush=True)
