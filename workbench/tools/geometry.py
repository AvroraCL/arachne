"""Blender-only geometry stage. Runs in a disposable background process."""
import bpy
import bmesh
import hashlib
import json
import re
import struct
import sys
import time
from pathlib import Path
import numpy as np
from mathutils import Vector
sys.path.insert(0, str(Path(__file__).resolve().parent))
from projection_scope import protected_faces

OUT = Path(sys.argv[sys.argv.index('--') + 1]).resolve()
cfg = json.loads((OUT/'resolved_config.json').read_text(encoding='utf-8'))
meta = json.loads(Path(cfg['camera_file']).read_text(encoding='utf-8'))
names = list(cfg['designs'])
views = [meta['views'][n] for n in names]
center = Vector(meta['center'])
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

def uv_digest(objects):
    h = hashlib.sha256()
    for obj in sorted(objects, key=lambda x: x.name):
        h.update(obj.name.encode('utf-8'))
        for layer in obj.data.uv_layers:
            h.update(layer.name.encode('utf-8'))
            for loop in layer.data:
                h.update(struct.pack('<ff', *loop.uv))
    return h.hexdigest()

all_meshes = [o for o in scene.objects if o.type == 'MESH']
include = cfg.get('include_objects')
if include:
    absent = sorted(set(include) - {o.name for o in all_meshes})
    if absent: raise RuntimeError('Missing selected objects: ' + ', '.join(absent))
objects = [o for o in all_meshes if (not include or o.name in include) and not any(x in o.name for x in cfg['exclude_contains'])]
if not objects: raise RuntimeError('No mesh objects selected')
# Excluded objects do not occlude, as in the documented experiment. This is a
# disposable background scene; the input file and current Blender are untouched.
for obj in all_meshes:
    if obj not in objects: bpy.data.objects.remove(obj, do_unlink=True)
uv_before = uv_digest(objects)
faces = []
materials = []
mat_ids = {}
excluded_uv_faces = 0
for oi, obj in enumerate(objects):
    mesh = obj.data
    layer = mesh.uv_layers.active if cfg['uv_layer'] == 'active' else mesh.uv_layers.get(cfg['uv_layer'])
    if layer is None: raise RuntimeError('Object %s has no requested UV layer' % obj.name)
    flip = False
    if cfg['normal_policy'] == 'signed_volume':
        bm = bmesh.new(); bm.from_mesh(mesh)
        try: flip = bm.calc_volume(signed=True) < 0
        finally: bm.free()
    mesh.calc_loop_triangles()
    transform = obj.matrix_world
    normal_transform = transform.to_3x3().inverted().transposed()
    for tri in mesh.loop_triangles:
        uv = np.array([tuple(layer.data[li].uv) for li in tri.loops], dtype=np.float32)
        if not np.isfinite(uv).all() or (uv < 0).any() or (uv > 1).any():
            excluded_uv_faces += 1
            continue
        poly = mesh.polygons[tri.polygon_index]
        mat = obj.material_slots[poly.material_index].material if poly.material_index < len(obj.material_slots) else None
        mn = mat.name if mat else '(none)'
        if mn not in mat_ids:
            mat_ids[mn] = len(materials); materials.append(mn)
        pts = np.array([tuple(transform @ mesh.vertices[vi].co) for vi in tri.vertices], dtype=np.float32)
        normal = (normal_transform @ poly.normal).normalized()
        if flip: normal = -normal
        faces.append((oi, obj, tri.polygon_index, pts, uv, normal, mat_ids[mn]))
if not faces: raise RuntimeError('No valid UV triangles in the 0–1 tile')
print('objects=%d faces=%d out_of_tile_triangles=%d' % (len(objects), len(faces), excluded_uv_faces), flush=True)

dg = bpy.context.evaluated_depsgraph_get()
N = len(faces); V = len(names)
centers = np.array([face[3].mean(axis=0) for face in faces], dtype=np.float32)
positions = np.asarray([face[3] for face in faces], dtype=np.float32)
object_ids = np.asarray([face[0] for face in faces], dtype=np.int32)
material_ids = np.asarray([face[6] for face in faces], dtype=np.int16)
projection_excluded = protected_faces(cfg, positions, [obj.name for obj in objects],
                                      object_ids, materials, material_ids)
scores = np.zeros((N,V),dtype=np.float32)
candidates = np.zeros((N,V),dtype=np.uint8)
partial = np.zeros((N,V),dtype=np.uint8)
dirs = [Vector(v['dir']).normalized() for v in views]
EPS = float(cfg.get('ray_epsilon', 1e-4))
def visible(p, obj, poly, d):
    hit = scene.ray_cast(dg, Vector(p) + d*EPS, d)
    return not hit[0] or (hit[4] == obj and hit[3] == poly)
for fi,(oi,obj,poly,pts,uv,norm,mi) in enumerate(faces):
    if projection_excluded[fi]:continue
    c = centers[fi]
    for vi,d in enumerate(dirs):
        score = norm.dot(d)
        if score <= 1e-6 or score < cfg.get('min_projection_cos',0): continue
        dv = Vector(c)-center; view=views[vi]
        u = dv.dot(Vector(view['right']))/view['span']+.5
        v = dv.dot(Vector(view['up']))/view['span']+.5
        if not (0 <= u <= 1 and 0 <= v <= 1): continue
        if not visible(c,obj,poly,d): continue
        scores[fi,vi] = score; candidates[fi,vi] = 1
        # Three inset corner samples expose partial-occlusion uncertainty.
        for k in range(3):
            sample = 0.8*pts[k] + 0.1*pts[(k+1)%3] + 0.1*pts[(k+2)%3]
            if not visible(sample,obj,poly,d): partial[fi,vi] = 1; break
    if fi and fi % 25000 == 0: print('visibility %d/%d' % (fi,N),flush=True)
safe_names = {}
slots = []
selected_materials = cfg.get('mapping_materials')
if selected_materials is not None and (not selected_materials or set(selected_materials)-set(materials)):
    raise RuntimeError('Requested mapping material is absent')
for mi,material in enumerate(materials):
    if selected_materials is not None and material not in selected_materials:
        continue
    safe = '%02d_' % mi + (re.sub(r'[^A-Za-z0-9_\-]', '_',material) or 'none')
    safe_names[material] = safe
    slots.append(mi)

# Blender supplies its own face numbering and occlusion results. Rust derives
# adjacency, UV seams, view choice and final mapping files from these arrays.
np.savez(OUT/'atlas-input.npz', positions=positions,
         uv=np.asarray([face[4] for face in faces], dtype=np.float32),
         normals=np.asarray([tuple(face[5]) for face in faces], dtype=np.float32),
         objects=object_ids, mat=material_ids,
         slots=np.asarray(slots, dtype=np.int32), centers=centers,
         candidates=candidates, partial=partial, scores=scores, projection_excluded=projection_excluded)

uv_after=uv_digest(objects)
if uv_before != uv_after: raise RuntimeError('UV changed during geometry stage')
report={'blender':bpy.app.version_string,'objects':len(objects),'triangles':N,'out_of_tile_triangles':excluded_uv_faces,
        'min_projection_cos':cfg.get('min_projection_cos',0),'projection_excluded_faces':int(projection_excluded.sum()),
        'normal_policy':cfg['normal_policy'],'overlap_policy':cfg['overlap_policy'],'uv_before_sha256':uv_before,'uv_after_sha256':uv_after,
        'uv_unchanged':True,'materials':[{'name':n,'file':s} for n,s in safe_names.items()],
        'view_names':names,'seconds':time.time()-start}
(OUT/'geometry-input.json').write_text(json.dumps(report,indent=2,ensure_ascii=False),encoding='utf-8')
print('geometry extraction complete',flush=True)
