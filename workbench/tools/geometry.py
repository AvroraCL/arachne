"""Blender-only geometry stage. Runs in a disposable background process."""
import bpy
import json
import sys
import time
from ctypes import (CFUNCTYPE, POINTER, Structure, byref, c_bool, c_double,
                    c_float, c_int8, c_int32, c_size_t, c_void_p)
from pathlib import Path
import numpy as np
from mathutils import Vector
sys.path.insert(0, str(Path(__file__).resolve().parent))
from projection_scope import protected_faces
from blender_mesh import collect_mesh_faces, projection_objects
from blender_uv import write_uv_stream
from native_paint_library import native_paint_library
from registration_cache_io import write_registration_cache


def projection_rays(scene, objects, object_ids, polygon_ids, positions, normals,
                    excluded, views, center, settings):
    kernel = getattr(native_paint_library(), 'arachne_legacy_projection_rays_v2', None)
    if kernel is None:
        raise RuntimeError('缺少 Rust 投影视图组件，请重新构建原生组件或更新桌面版')
    point = c_float * 3
    class View(Structure):
        _fields_ = [('direction', point), ('right', point), ('up', point), ('span', c_double)]
    class Buffers(Structure):
        _fields_ = [(field, c_void_p) for field in
                    ('positions', 'normals', 'excluded', 'object_ids', 'polygon_ids',
                     'centers', 'scores', 'candidates', 'partial')]
    class Hit(Structure):
        _fields_ = [('object', c_size_t), ('polygon', c_int32)]
    callback = CFUNCTYPE(c_int8, c_size_t, POINTER(point), POINTER(point), POINTER(Hit))
    kernel.argtypes = [POINTER(Buffers), c_size_t, POINTER(c_size_t), c_size_t,
                       POINTER(View), c_size_t, POINTER(point),
                       c_double, c_float, callback]
    kernel.restype = c_bool

    evaluated = bpy.context.evaluated_depsgraph_get()
    directions = [None] * len(views)
    native = (View * len(views))(*(View(point(*view['dir']), point(*view['right']), point(*view['up']), view['span'])
                                  for view in views))
    handles = (c_size_t * len(objects))(*(obj.as_pointer() for obj in objects))
    failure = []
    @callback
    def query(view, origin, direction, output):
        try:
            if directions[view] is None:
                directions[view] = Vector(direction.contents)
            hit = scene.ray_cast(evaluated, Vector(origin.contents), directions[view])
            if not hit[0]:
                return 0
            output.contents.object = hit[4].as_pointer() if hit[4] is not None else 0
            output.contents.polygon = hit[3]
            return 1
        except BaseException as error:
            # Python exceptions cannot propagate through a native callback.
            failure.append(error)
            return -1

    count = len(positions)
    centers = np.empty((count, 3), np.float32)
    scores = np.zeros((count, len(views)), np.float32)
    candidates = np.zeros(scores.shape, np.uint8)
    partial = np.zeros_like(candidates)
    buffers = Buffers(*(array.ctypes.data for array in (
        positions, normals, excluded, object_ids, polygon_ids, centers, scores, candidates, partial)))
    if not kernel(byref(buffers), count, handles, len(handles), native, len(views), byref(point(*center)),
                  settings.get('min_projection_cos', 0), float(settings.get('ray_epsilon', 1e-4)), query):
        if failure:
            raise failure[0]
        raise ValueError('旧表面的投影采样尺寸无效')
    return centers, scores, candidates, partial


OUT = Path(sys.argv[sys.argv.index('--') + 1]).resolve()
cfg = json.loads((OUT/'resolved_config.json').read_text(encoding='utf-8'))
meta = json.loads(Path(cfg['camera_file']).read_text(encoding='utf-8'))
names = list(cfg['designs'])
views = [meta['views'][n] for n in names]
start = time.time()
model = Path(cfg['model'])
if model.suffix.lower() == '.obj':
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.wm.obj_import(filepath=str(model))
elif model.suffix.lower() == '.blend':
    bpy.ops.wm.open_mainfile(filepath=str(model), load_ui=False)
else:
    raise RuntimeError('Supported model formats: .obj and .blend')
scene = bpy.context.scene

objects = projection_objects(cfg, remove_excluded=True)
write_uv_stream(OUT/'original-uv-before.bin', objects)
blocks = []
mat_ids = {}
excluded_uv_faces = 0
for oi, obj in enumerate(objects):
    mesh = obj.data
    layer = mesh.uv_layers.active if cfg['uv_layer'] == 'active' else mesh.uv_layers.get(cfg['uv_layer'])
    if layer is None: raise RuntimeError('Object %s has no requested UV layer' % obj.name)
    faces, names_in_order, excluded = collect_mesh_faces(obj, layer, cfg['normal_policy'])
    excluded_uv_faces += excluded
    count = len(faces['positions'])
    if count:
        mapping = np.asarray([mat_ids.setdefault(name if name is not None else '(none)', len(mat_ids))
                              for name in names_in_order], dtype=np.int16)
        faces['materials'] = mapping[faces.pop('material_indices')]
        faces['objects'] = np.full(count, oi, dtype=np.int32)
        blocks.append(faces)
if not blocks: raise RuntimeError('No valid UV triangles in the 0–1 tile')
positions, normals, uv, object_ids, polygon_ids, material_ids = [
    np.concatenate([block[name] for block in blocks])
    for name in ('positions', 'normals', 'uv', 'objects', 'polygons', 'materials')
]
del blocks, faces
N = len(positions)
materials = list(mat_ids)
print('objects=%d faces=%d out_of_tile_triangles=%d' % (len(objects), N, excluded_uv_faces), flush=True)

projection_excluded = protected_faces(cfg, positions, [obj.name for obj in objects],
                                      object_ids, materials, material_ids)
centers, scores, candidates, partial = projection_rays(
    scene, objects, object_ids, polygon_ids, positions, normals,
    projection_excluded, views, meta['center'], cfg)
# Blender supplies its own face numbering and occlusion results. Rust derives
# adjacency, UV seams, view choice and final mapping files from these arrays.
write_registration_cache(
    OUT/'atlas-input.npz', compressed=False, positions=positions,
    uv=uv, normals=normals, objects=object_ids, mat=material_ids, centers=centers,
    candidates=candidates, partial=partial, scores=scores, projection_excluded=projection_excluded)

write_uv_stream(OUT/'original-uv-after.bin', objects)
report={'blender':bpy.app.version_string,'objects':len(objects),'triangles':N,'out_of_tile_triangles':excluded_uv_faces,
        'min_projection_cos':cfg.get('min_projection_cos',0),
        'normal_policy':cfg['normal_policy'],'overlap_policy':cfg['overlap_policy'],
        'materials':materials,
        'view_names':names,'seconds':time.time()-start}
(OUT/'geometry-input.json').write_text(json.dumps(report,indent=2,ensure_ascii=False),encoding='utf-8')
print('geometry extraction complete',flush=True)
