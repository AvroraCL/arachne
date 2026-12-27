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


def _uv(layer, loop):
    return None if layer is None else tuple(round(v, 6) for v in loop[layer].uv)


def _plan(bm, groups, uv_layers):
    """Decide every group from plain data before touching geometry.

    Only indices and numbers are kept: BMesh element references do not survive
    topology edits, so the merge step re-resolves them.

    `uv_layers` is every layer on the mesh, not just the active one. A mesh can
    carry a base map plus a lightmap or trim sheet, and the corners of the new quad
    have to be written into all of them.
    """
    by_group = {}
    for index, group in enumerate(groups):
        if group is not None:
            by_group.setdefault(group, []).append(index)
    planned, skipped = [], []
    for group, triangles in sorted(by_group.items()):
        if len(triangles) != 2:
            skipped.append(dict(group=group[1], primitive=group[0], triangles=len(triangles),
                                reason="组内有 %d 个三角，只处理一对四边面" % len(triangles)))
            continue
        first, second = (bm.faces[i] for i in triangles)
        verts_first = [loop.vert.index for loop in first.loops]
        verts_second = [loop.vert.index for loop in second.loops]
        a, b, c = verts_first
        d, e, f = verts_second
        shared = None
        for u, v in ((a, b), (b, c), (c, a)):
            for p, q in ((d, e), (e, f), (f, d)):
                if u == q and v == p:
                    shared = (u, v)
        if shared is None:
            skipped.append(dict(group=group[1], primitive=group[0], triangles=2,
                                reason="两个三角没有方向相反的公共边（顶点可能已分裂或绕向不一致）"))
            continue
        if len({a, b, c, d, e, f}) != 4:
            skipped.append(dict(group=group[1], primitive=group[0], triangles=2, reason="四个角点不互异"))
            continue
        if first.material_index != second.material_index:
            skipped.append(dict(group=group[1], primitive=group[0], triangles=2,
                                reason="两个三角属于不同材质槽"))
            continue
        u, v = shared
        uvs, conflict = [], []
        for layer in uv_layers:
            first_uv = {loop.vert.index: _uv(layer, loop) for loop in first.loops}
            second_uv = {loop.vert.index: _uv(layer, loop) for loop in second.loops}
            if first_uv[u] != second_uv[u] or first_uv[v] != second_uv[v]:
                conflict.append(layer.name)
            uvs.append({**first_uv, **second_uv})
        if conflict:
            skipped.append(dict(group=group[1], primitive=group[0], triangles=2,
                                reason="共享边两端 UV 不一致（层 %s），并面会让贴图错位"
                                       % "、".join(conflict)))
            continue
        w1 = next(x for x in (a, b, c) if x not in (u, v))
        w2 = next(x for x in (d, e, f) if x not in (u, v))
        quad = [u, w2, v, w1]
        planned.append(dict(group=group[1], primitive=group[0], faces=triangles,
                            quad=quad, material=first.material_index,
                            diagonal=0 if {u, v} == {quad[0], quad[2]} else 1,
                            uvs=uvs))
    return planned, skipped


def _int_layer(bm, name):
    """Same convention as the addon: -1 means "no record", and 0 is a valid value."""
    layer = bm.faces.layers.int.get(name)
    if layer is None:
        layer = bm.faces.layers.int.new(name)
        for face in bm.faces:
            face[layer] = -1
    return layer


def merge_object(obj, groups):
    uv_names = [layer.name for layer in obj.data.uv_layers]
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    uv_layers = [layer for layer in (bm.loops.layers.uv.get(name) for name in uv_names)
                 if layer is not None]
    planned, skipped = _plan(bm, groups, uv_layers)
    group_layer = _int_layer(bm, GROUP)
    diagonal_layer = addon()._diagonal_layer(bm)
    used = {index for item in planned for index in item["faces"]}
    merged_groups = {(item["primitive"], item["group"]) for item in planned}
    # Delete the source triangles first: BMesh element references do not survive
    # face creation, and the interior edge must be gone before the quad is built.
    bm.faces.ensure_lookup_table()
    dead = [bm.faces[i] for i in sorted(used)]
    bmesh.ops.delete(bm, geom=dead, context="FACES_ONLY")
    bm.verts.ensure_lookup_table()
    for item in planned:
        face = bm.faces.new([bm.verts[index] for index in item["quad"]])
        face.material_index = item["material"]
        for layer, values in zip(uv_layers, item["uvs"]):
            for loop in face.loops:
                value = values.get(loop.vert.index)
                if value is not None:
                    loop[layer].uv = value
        face[group_layer] = item["group"]
        face[diagonal_layer] = item["diagonal"]
    loose = [edge for edge in bm.edges if not edge.link_faces]
    if loose:
        bmesh.ops.delete(bm, geom=loose, context="EDGES")
    bm.to_mesh(obj.data)
    obj.data.update()
    bm.free()
    return dict(merged=len(planned), skipped=skipped, faces=len(obj.data.polygons),
                groups=len(merged_groups))


def restore_object(obj):
    """Cut every recorded quad back into two triangles. Same splitter as the addon."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.faces.ensure_lookup_table()
    if bm.faces.layers.int.get(DIAGONAL) is None:
        bm.free()
        return dict(restored=0, faces=len(obj.data.polygons))
    _untouched, restored = addon()._split_recorded(bm)
    bm.to_mesh(obj.data)
    obj.data.update()
    bm.free()
    return dict(restored=restored, faces=len(obj.data.polygons))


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
