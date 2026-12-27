"""Merge triangles back into quads using Arachne's own `arachneFaceGroups`.

Arachne already knows which triangle belongs to which authored face: every export
writes one id per triangle into `primitives[i].extras.arachneFaceGroups`
(workbench/console/native-paint/primitive_glb.rs). Recovering quads from that id is
bookkeeping, not a geometric guess - no angle threshold, no `join_triangles` lottery.

    # merge, keep the diagonal record in a .blend
    blender -b --python quad_from_groups.py -- --glb model.glb --out-blend work.blend
    # after editing, cut the original triangles back out and export
    blender -b --python quad_from_groups.py -- --restore --blend work.blend --out-glb out.glb

A group merges only when the evidence is unambiguous:

  * exactly two triangles carry the id
  * they share exactly one edge, traversed in opposite directions
  * the four corners are distinct, the four outer edges each appear once
  * both triangles use the same material slot
  * the UVs at the two shared-edge corners agree (a quad has one UV per corner)

Everything else stays a triangle and is reported with a reason. A merged quad keeps
`arachne_group` and `arachne_diagonal`; the diagonal layer and the splitter are the
same functions the addon uses (`_diagonal_layer`, `_split_recorded`), so both entry
points cannot drift apart.

The record lives in Blender attributes: GLB has nowhere to put it, so `--restore`
reads a `.blend`, never a freshly imported GLB. Editing a quad's topology (merging it
with a neighbour, flipping it, adding a loop cut) also invalidates the record - the
splitter then cuts on the stored index and the result is a triangle pair, not
necessarily the original one.
"""

import json
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from glb_fixture import read_face_groups  # noqa: E402
from import_slots import import_slots  # noqa: E402

GROUP = "arachne_group"
DIAGONAL = "arachne_diagonal"
_ADDON = None


def addon():
    """The addon module, loaded from the sibling file without registering it."""
    global _ADDON
    if _ADDON is None:
        import importlib.util
        spec = importlib.util.spec_from_file_location(
            "arachne_quad_roundtrip", HERE.parent / "arachne_quad_roundtrip.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        _ADDON = module
    return _ADDON


def _objects():
    return [o for o in bpy.context.scene.objects if o.type == "MESH"]


def _plan(bm, groups, normals):
    """Check every group before joining faces. Preserve unrelated corner data."""
    by_group = {}
    for index, group in enumerate(groups):
        if group is not None:
            by_group.setdefault(group, []).append(index)
    uv_layers = list(bm.loops.layers.uv.values())
    colors = list(bm.loops.layers.float_color.values()) + list(bm.loops.layers.color.values())
    planned, skipped = [], []
    vertices = set()
    for group, triangles in sorted(by_group.items()):
        def reject(reason):
            skipped.append(dict(group=group[1], primitive=group[0], triangles=len(triangles), reason=reason))

        if len(triangles) != 2:
            reject("组内有 %d 个三角，只处理一对四边面" % len(triangles))
            continue
        first, second = (bm.faces[i] for i in triangles)
        if len(first.verts) != 3 or len(second.verts) != 3:
            reject("面组中含非三角面")
            continue
        shared = set(first.edges) & set(second.edges)
        if len(shared) != 1:
            reject("两个三角没有唯一公共边（顶点可能已分裂）")
            continue
        edge = shared.pop()
        if not edge.is_contiguous:
            reject("公共边非流形或绕向不一致")
            continue
        if edge.seam or not edge.smooth or first.smooth != second.smooth:
            reject("公共边有接缝、锐边或不同的平滑设置")
            continue
        if first.material_index != second.material_index:
            reject("两个三角属于不同材质槽")
            continue
        ring = frozenset((*first.verts, *second.verts))
        if (len(ring) != 4 or ring in vertices
                or any(len(f.verts) == 4 and frozenset(f.verts) == ring for f in edge.verts[0].link_faces)):
            reject("四个角点不互异或存在重叠面")
            continue
        a, b = ({loop.vert: loop for loop in face.loops} for face in (first, second))
        common = [(a[v], b[v]) for v in edge.verts]
        conflict = [layer.name for layer in uv_layers
                    if any(tuple(u[layer].uv) != tuple(v[layer].uv) for u, v in common)]
        if conflict:
            reject("共享边两端 UV 不一致（层 %s），并面会让贴图错位" % "、".join(conflict))
            continue
        if any(tuple(u[layer]) != tuple(v[layer]) for layer in colors for u, v in common):
            reject("共享边两端的顶点色不一致")
            continue
        if normals is not None and any((u[normals] - v[normals]).length > 1e-3 for u, v in common):
            reject("共享边两端的自定义法线不一致")
            continue
        vertices.add(ring)
        planned.append((group, triangles, tuple(v.index for v in edge.verts)))
    return planned, skipped


def _int_layer(bm, name):
    """Same convention as the addon: -1 means "no record", and 0 is a valid value."""
    layer = bm.faces.layers.int.get(name)
    if layer is None:
        layer = bm.faces.layers.int.new(name)
        for face in bm.faces:
            face[layer] = -1
    return layer


def _capture_normals(mesh, bm):
    """Blender stores custom normals relative to the split-normal basis.
    Save directions in object space before joining or cutting the diagonal.
    """
    if not mesh.has_custom_normals:
        return None
    name = "arachne_tmp_normal"
    while name in mesh.attributes:
        name += "_"
    layer = bm.loops.layers.float_vector.new(name)
    normals = np.empty((len(mesh.loops), 3), dtype=np.float32)
    mesh.corner_normals.foreach_get("vector", normals.ravel())
    for face, polygon in zip(bm.faces, mesh.polygons):
        for loop, index in zip(face.loops, polygon.loop_indices):
            loop[layer] = normals[index]
    return layer


def _write_mesh(mesh, bm, normals):
    bm.normal_update()
    bm.to_mesh(mesh)
    mesh.update()
    if normals is not None:
        data = np.empty((len(mesh.loops), 3), dtype=np.float32)
        saved = mesh.attributes[normals.name]
        saved.data.foreach_get("vector", data.ravel())
        mesh.attributes.remove(saved)
        mesh.normals_split_custom_set(data)
        mesh.update()


def merge_object(obj, groups):
    mesh = obj.data
    bm = bmesh.new()
    try:
        bm.from_mesh(mesh)
        normals = _capture_normals(mesh, bm)
        bm.faces.ensure_lookup_table()
        planned, skipped = _plan(bm, groups, normals)
        if planned:
            group_layer = _int_layer(bm, GROUP)
            diagonal_layer = addon()._diagonal_layer(bm)
            bm.faces.ensure_lookup_table()
            # Each face belongs to exactly one pair. Retain references to the
            # unmodified pairs, since joins change face indices.
            pairs = [(group, [bm.faces[i] for i in ids], edge) for group, ids, edge in planned]
            for group, faces, edge in pairs:
                smooth, material = faces[0].smooth, faces[0].material_index
                face = bmesh.utils.face_join(faces)
                face.smooth = smooth
                face.material_index = material
                face[group_layer] = group[1]
                face[diagonal_layer] = 0 if face.verts[0].index in edge else 1
            _write_mesh(mesh, bm, normals)
        return dict(merged=len(planned), skipped=skipped, faces=len(mesh.polygons),
                    groups=len(planned))
    finally:
        bm.free()


def restore_object(obj):
    """Cut every recorded quad back into two triangles. Same splitter as the addon."""
    mesh = obj.data
    if DIAGONAL not in mesh.attributes:
        return dict(restored=0, faces=len(mesh.polygons))
    bm = bmesh.new()
    try:
        bm.from_mesh(mesh)
        normals = _capture_normals(mesh, bm)
        _untouched, restored = addon()._split_recorded(bm)
        if restored:
            _write_mesh(mesh, bm, normals)
        return dict(restored=restored, faces=len(mesh.polygons))
    finally:
        bm.free()


def _distinct_meshes():
    """Instances share geometry. Process and report each data block once."""
    seen = set()
    for obj in _objects():
        if obj.data not in seen:
            seen.add(obj.data)
            yield obj


def _merge_parts(obj, parts, material_ids):
    mesh = obj.data
    slots, errors = [None] * len(mesh.polygons), []
    start = 0
    ungrouped = 0
    for part, primitive in parts:
        count = primitive["triangles"]
        if count is None or start + count > len(slots):
            return dict(errors=["图元 %d：需要三角网格且面数必须一致" % part])
        end = start + count
        groups = primitive["groups"]
        if groups is None:
            ungrouped += count
        elif (not isinstance(groups, list) or len(groups) != count or
              any(type(g) is not int or not 0 <= g <= 0x7fffffff for g in groups)):
            errors.append("图元 %d：面组数量或编号无效" % part)
        else:
            expected = primitive["material"]
            for i in range(start, end):
                face = mesh.polygons[i]
                slot = face.material_index
                local = mesh.materials[slot] if slot < len(mesh.materials) else None
                if len(face.vertices) != 3 or material_ids.get(local) != expected:
                    errors.append("图元 %d：三角顺序与网格不对应（材质槽不符）" % part)
                    break
                slots[i] = (part, groups[i-start])
        start = end
    if start != len(slots):
        errors.append("图元三角总数 %d 与网格面数 %d 不一致" % (start, len(slots)))
    if errors:
        return dict(errors=errors)
    if ungrouped == len(slots):
        return dict(merged=0, skipped=[], faces=len(slots), groups=0, ungrouped=ungrouped)
    return dict(**merge_object(obj, slots), ungrouped=ungrouped)


def merge_scene(primitives, mesh_ids, material_ids):
    """Mesh and material indices come from the same import, never from names."""
    by_mesh = {}
    for part, primitive in enumerate(primitives):
        by_mesh.setdefault(primitive["mesh_index"], []).append((part, primitive))
    results = []
    for obj in _distinct_meshes():
        mesh_id = mesh_ids.get(obj.data)
        if mesh_id not in by_mesh:
            results.append(dict(mesh=obj.name, errors=["无法核对源网格，保留原面"]))
            continue
        results.append(dict(mesh=obj.name, meshIndex=mesh_id,
                            **_merge_parts(obj, by_mesh[mesh_id], material_ids)))
    return results


def _argv():
    return sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def _options(argv):
    options = dict(glb="", blend="", out_blend="", out_glb="", report="", restore=False)
    for i, item in enumerate(argv):
        if item.startswith("--") and item != "--restore" and i + 1 < len(argv):
            options[item[2:].replace("-", "_")] = argv[i + 1]
        if item == "--restore":
            options["restore"] = True
    return options


def run_merge(options):
    source = options["glb"]
    bpy.ops.wm.read_factory_settings(use_empty=True)
    document, primitives = read_face_groups(source)
    mesh_ids, material_ids = import_slots(source, document)
    results = merge_scene(primitives, mesh_ids, material_ids)
    if options["out_blend"]:
        Path(options["out_blend"]).parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(Path(options["out_blend"]).resolve()),
                                    check_existing=False)
    return dict(source=source, mode="merge", blend=options["out_blend"], results=results)


def run_restore(options):
    source = options["blend"]
    if not source:
        raise SystemExit("--restore 需要 --blend：对角线记录只存在于 .blend，普通 GLB 里没有")
    bpy.ops.wm.open_mainfile(filepath=str(Path(source).resolve()))
    results = [dict(mesh=obj.name, **restore_object(obj)) for obj in _distinct_meshes()]
    if options["out_glb"]:
        Path(options["out_glb"]).parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.export_scene.gltf(filepath=str(Path(options["out_glb"]).resolve()),
                                  export_format="GLB", use_selection=False)
    return dict(source=source, mode="restore", glb=options["out_glb"], results=results)


def main():
    options = _options(_argv())
    if options["restore"]:
        payload = run_restore(options)
    else:
        if not options["glb"]:
            raise SystemExit("缺少 --glb：blender -b --python quad_from_groups.py -- --glb model.glb "
                             "--out-blend work.blend")
        payload = run_merge(options)
    if options["report"]:
        Path(options["report"]).write_text(json.dumps(payload, ensure_ascii=False, indent=2),
                                           encoding="utf8")
    print(json.dumps(payload, ensure_ascii=False))


if __name__ == "__main__":
    main()
