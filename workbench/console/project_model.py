"""Apply a frozen project's modeling commands to a disposable native scene.

Original scene, UVs and camera registration are never overwritten. Projection
maps and occlusion are recomputed; moving shared-UV surfaces may create conflicts.
"""
from array import array
from ctypes import POINTER, c_float, c_size_t, c_void_p
from functools import lru_cache
import json
import runpy
import shutil
import sys
from pathlib import Path

import bpy
from mathutils import Matrix

sys.path.insert(0, str(Path(__file__).resolve().parent))
from blender_uv import write_uv_stream
from blender_shader_nodes import read_blender_plan
from native_paint_library import native_paint_library


MatrixData = c_float * 16


@lru_cache(maxsize=1)
def model_kernels():
    library = native_paint_library()
    matrix = getattr(library, 'arachne_blender_model_matrix_v1', None)
    vertices = getattr(library, 'arachne_blender_model_vertices_v1', None)
    if matrix is None or vertices is None:
        raise RuntimeError('缺少 Rust 建模回放组件，请重新构建原生组件或更新桌面版')
    matrix.argtypes = [POINTER(MatrixData)] * 4
    matrix.restype = None
    vertices.argtypes = [POINTER(MatrixData), c_void_p, c_size_t]
    vertices.restype = None
    return matrix, vertices


def matrix_data(rows):
    return MatrixData(*(value for row in rows for value in row))


def mesh_object(name):
    obj = bpy.data.objects.get(name)
    if obj is None or obj.type != 'MESH':
        raise ValueError('建模命令引用了不存在的原模型物体')
    return obj, obj.matrix_world.copy()


def apply_steps(steps):
    # Keep Blender's basis and inverse rounding at the RNA boundary.
    basis = Matrix.Rotation(-3.141592653589793 / 2, 4, 'X')
    plan = read_blender_plan('arachne_blender_model_steps_v1', {
        'basis': [list(row) for row in basis],
        'inverse': [list(row) for row in basis.inverted()],
        'steps': steps,
    })
    transform_matrix, transform_vertices = model_kernels()
    result = MatrixData()
    for step in plan:
        delta = matrix_data(step['delta'])
        meshes = [(mesh_object(name), ids) for name, ids in step['meshes'].items()]
        objects = [mesh_object(name) for name in step['objects']]
        for (obj, world), ids in meshes:
            if not ids or ids[-1] >= len(obj.data.vertices):
                raise ValueError('建模命令顶点超出原拓扑范围')
            # Linked mesh objects must not inadvertently receive another object's edit.
            if obj.data.users > 1:
                obj.data = obj.data.copy()
            transform_matrix(delta, matrix_data(world), matrix_data(world.inverted()), result)
            vertices = obj.data.vertices
            whole_mesh = len(ids) == len(vertices)
            if whole_mesh:
                coordinates = array('f', [0.0]) * (len(ids) * 3)
                vertices.foreach_get('co', coordinates)
            else:
                coordinates = array('f', (value for index in ids for value in vertices[index].co))
            transform_vertices(result, coordinates.buffer_info()[0], len(ids))
            if whole_mesh:
                vertices.foreach_set('co', coordinates)
            else:
                for row, index in enumerate(ids):
                    vertices[index].co = coordinates[row*3:row*3+3]
            obj.data.update()
        for obj, world in objects:
            transform_matrix(delta, matrix_data(world), None, result)
            obj.matrix_world = Matrix([result[index:index+4] for index in range(0, 16, 4)])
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
