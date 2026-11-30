"""Apply a frozen project's modeling commands to a disposable native scene.

Original scene, UVs and camera registration are never overwritten. Projection
maps and occlusion are recomputed; moving shared-UV surfaces may create conflicts.
"""
import json
import runpy
import shutil
import sys
from pathlib import Path

import bpy
from mathutils import Matrix

sys.path.insert(0, str(Path(__file__).resolve().parent))
from viewport_export import write_uv_stream


def apply_steps(steps):
    # glTF Y-up world to the original Blender Z-up world.
    basis = Matrix.Rotation(-3.141592653589793 / 2, 4, 'X')
    inverse = basis.inverted()
    for step in steps:
        values = step['matrix']
        delta = inverse @ Matrix([values[i::4] for i in range(4)]) @ basis
        targets = []
        vertices = {}
        for target in step['targets']:
            obj = bpy.data.objects.get(target['object'])
            if obj is None or obj.type != 'MESH':
                raise ValueError('建模命令引用了不存在的原模型物体')
            if 'vertices' in target:
                entry = vertices.setdefault(obj.name, (obj, set(), obj.matrix_world.copy()))
                entry[1].update(target['vertices'])
            else:
                targets.append((obj, obj.matrix_world.copy()))
        for obj, ids, world in vertices.values():
            if not ids or min(ids) < 0 or max(ids) >= len(obj.data.vertices):
                raise ValueError('建模命令顶点超出原拓扑范围')
            # Linked mesh objects must not inadvertently receive another object's edit.
            if obj.data.users > 1:
                obj.data = obj.data.copy()
            local = world.inverted() @ delta @ world
            for index in ids:
                obj.data.vertices[index].co = local @ obj.data.vertices[index].co
            obj.data.update()
        for obj, world in targets:
            obj.matrix_world = delta @ world
        bpy.context.view_layer.update()


def main(config):
    source = config['source']
    out = Path(config['out'])
    print('ARACHNE_MODEL_STAGE '+json.dumps({'stage':'保存模型副本'},ensure_ascii=False),flush=True)
    bpy.ops.wm.open_mainfile(filepath=source['reviewSource'], load_ui=False)
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH']
    write_uv_stream(out / 'scene-uv-before.bin', meshes)
    apply_steps(config['modeling']['nativeSteps'])
    write_uv_stream(out / 'scene-uv-after.bin', meshes)
    bpy.ops.wm.save_as_mainfile(filepath=str(out / 'model.blend'), check_existing=False)
    tools = Path(__file__).resolve().parent.parent / 'tools'
    sys.path.insert(0, str(tools))
    participating = [obj.name for obj in meshes if
                     not obj.name.lower().startswith(('ground', 'floor', 'backdrop'))]
    for name, folder, script in (('cache', source['cacheRun'], 'geometry.py'),
                                 ('guides', source['bundle'], 'prepare_guides.py')):
        target = out / name
        target.mkdir()
        settings = json.loads((Path(folder) / 'resolved_config.json').read_bytes())
        settings.update(model=str(out / 'model.blend'), camera_file=str(Path(source['bundle']) / 'cameras.json'),
                        include_objects=participating)
        if name == 'cache':
            settings['mapping_materials'] = [source['material']]
        (target / 'resolved_config.json').write_text(json.dumps(settings), encoding='utf-8')
        shutil.copyfile(Path(source['bundle']) / 'cameras.json', target / 'cameras.json')
        sys.argv = ['blender', '--', str(target)]
        print('ARACHNE_MODEL_STAGE '+json.dumps({'stage':'计算投影与遮挡' if name=='cache' else '更新视图引导'},ensure_ascii=False),flush=True)
        runpy.run_path(str(tools / script), run_name='__main__')
if __name__ == '__main__':
    config = json.loads(Path(sys.argv[sys.argv.index('--') + 1]).read_bytes())
    main(config)
