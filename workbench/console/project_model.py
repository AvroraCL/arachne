"""Apply a frozen project's modeling commands to a disposable native scene.

Original scene, UVs and camera registration are never overwritten. Projection
maps and occlusion are recomputed; moving shared-UV surfaces may create conflicts.
"""
from array import array
from ctypes import POINTER, c_bool, c_float, c_size_t, c_void_p
from functools import lru_cache
import json
import runpy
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
    indexed = getattr(library, 'arachne_blender_model_indexed_vertices_v1', None)
    if matrix is None or vertices is None or indexed is None:
        raise RuntimeError('缺少 Rust 建模回放组件，请重新构建原生组件或更新桌面版')
    matrix.argtypes = [POINTER(MatrixData)] * 4
    matrix.restype = None
    vertices.argtypes = [POINTER(MatrixData), c_void_p, c_size_t]
    vertices.restype = None
    indexed.argtypes = [POINTER(MatrixData), c_void_p, c_size_t, c_void_p, c_size_t]
    indexed.restype = c_bool
    return matrix, vertices, indexed


def matrix_data(rows):
    return MatrixData(*(value for row in rows for value in row))


def mesh_object(name):
    obj = bpy.data.objects.get(name)
    return obj, obj.matrix_world.copy()


def apply_steps(steps):
    # Keep Blender's basis and inverse rounding at the RNA boundary.
    basis = Matrix.Rotation(-3.141592653589793 / 2, 4, 'X')
    plan = read_blender_plan('arachne_blender_model_steps_v2', {
        'basis': [list(row) for row in basis],
        'inverse': [list(row) for row in basis.inverted()],
        'steps': steps,
        'vertexCounts': {obj.name: len(obj.data.vertices) for obj in bpy.data.objects if obj.type == 'MESH'},
    })
    transform_matrix, transform_vertices, transform_indexed = model_kernels()
    result = MatrixData()
    for step in plan:
        delta = matrix_data(step['delta'])
        meshes = [(mesh_object(name), edit) for name, edit in step['meshes'].items()]
        objects = [mesh_object(name) for name in step['objects']]
        for (obj, world), edit in meshes:
            # Linked mesh objects must not inadvertently receive another object's edit.
            if obj.data.users > 1:
                obj.data = obj.data.copy()
            transform_matrix(delta, matrix_data(world), matrix_data(world.inverted()), result)
            vertices = obj.data.vertices
            transfer = edit['transfer']
            if transfer == 'sparse':
                ids = edit['indices']
                coordinates = array('f', (value for index in ids for value in vertices[index].co))
                transform_vertices(result, coordinates.buffer_info()[0], len(ids))
                for row, index in enumerate(ids):
                    vertices[index].co = coordinates[row*3:row*3+3]
            else:
                coordinates = array('f', [0.0]) * (len(vertices) * 3)
                vertices.foreach_get('co', coordinates)
                address = coordinates.buffer_info()[0]
                if transfer == 'bulk':
                    ids = array('I', edit['indices'])
                    if not transform_indexed(result, address, len(vertices), ids.buffer_info()[0], len(ids)):
                        raise ValueError('建模命令顶点超出原拓扑范围')
                else:
                    transform_vertices(result, address, len(vertices))
                vertices.foreach_set('co', coordinates)
            obj.data.update()
        for obj, world in objects:
            transform_matrix(delta, matrix_data(world), None, result)
            obj.matrix_world = Matrix([result[index:index+4] for index in range(0, 16, 4)])
        bpy.context.view_layer.update()


def main(request):
    config = json.loads(Path(request).read_bytes())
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
    captures = read_blender_plan('arachne_prepare_legacy_capture_v1', {
        'request': request, 'objects': [obj.name for obj in meshes],
    })
    for capture in captures:
        sys.argv = ['blender', '--', capture['folder']]
        print('ARACHNE_MODEL_STAGE '+json.dumps({'stage':capture['stage']},ensure_ascii=False),flush=True)
        runpy.run_path(str(tools / capture['script']), run_name='__main__')


if __name__ == '__main__':
    main(sys.argv[sys.argv.index('--') + 1])
