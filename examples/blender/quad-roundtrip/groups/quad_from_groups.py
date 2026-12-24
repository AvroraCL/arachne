"""Merge triangles back into quads using Arachne's own `arachneFaceGroups`.

Arachne already knows which triangle belongs to which authored face: every export
writes one id per triangle into `primitives[i].extras.arachneFaceGroups`
(workbench/console/native-paint/primitive_glb.rs). Recovering quads from that id is
bookkeeping, not a geometric guess - no angle threshold, no `join_triangles` lottery.

    blender -b --python quad_from_groups.py -- --glb model.glb --report out.json
    blender -b --python quad_from_groups.py -- --glb model.glb --restore --report out.json

A group merges only when the evidence is unambiguous:

  * exactly two triangles carry the id
  * they share exactly one edge, traversed in opposite directions
  * the four corners are distinct, the four outer edges each appear once
  * both triangles use the same material slot
  * the UVs at the two shared-edge corners agree (a quad has one UV per corner)

Everything else stays a triangle and is reported with a reason. A merged quad keeps
`arachne_group` and `arachne_diagonal`, so `mesh.arachne_restore` from
`arachne_quad_roundtrip.py` cuts the exact original triangles back out - in the same
session or in a saved `.blend`. Re-exporting to GLB drops both attributes; that is a
format limit, reported instead of hidden.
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

GROUP = "arachne_group"
DIAGONAL = "arachne_diagonal"


def _objects():
    return [o for o in bpy.context.scene.objects if o.type == "MESH"]


def _object_for(mesh_name, taken):
    for obj in _objects():
        if obj.name in taken:
            continue
        if obj.name == mesh_name or obj.name.startswith(mesh_name + "."):
            return obj
    return None


def _uv(layer, loop):
    return None if layer is None else tuple(round(v, 6) for v in loop[layer].uv)


def _plan(bm, groups, uv_layer):
    """Decide every group from plain data before touching geometry.

    Only indices and numbers are kept: BMesh element references do not survive
    topology edits, so the merge step re-resolves them.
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
        uv_first = {loop.vert.index: _uv(uv_layer, loop) for loop in first.loops}
        uv_second = {loop.vert.index: _uv(uv_layer, loop) for loop in second.loops}
        if uv_layer is not None and (uv_first[u] != uv_second[u] or uv_first[v] != uv_second[v]):
            skipped.append(dict(group=group[1], primitive=group[0], triangles=2,
                                reason="共享边两端 UV 不一致，并面会让贴图错位"))
            continue
        w1 = next(x for x in (a, b, c) if x not in (u, v))
        w2 = next(x for x in (d, e, f) if x not in (u, v))
        quad = [u, w2, v, w1]
        planned.append(dict(group=group[1], primitive=group[0], faces=triangles,
                            quad=quad, material=first.material_index,
                            diagonal=0 if {u, v} == {quad[0], quad[2]} else 1,
                            uvs={**uv_first, **uv_second}))
    return planned, skipped


def merge_object(obj, groups):
    uv_layer_name = obj.data.uv_layers.active.name if obj.data.uv_layers else None
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    uv_layer = bm.loops.layers.uv.get(uv_layer_name) if uv_layer_name else None
    planned, skipped = _plan(bm, groups, uv_layer)
    group_layer = bm.faces.layers.int.get(GROUP) or bm.faces.layers.int.new(GROUP)
    diagonal_layer = bm.faces.layers.int.get(DIAGONAL) or bm.faces.layers.int.new(DIAGONAL)
    used = {index for item in planned for index in item["faces"]}
    merged_groups = {item["group"] for item in planned}
    # Delete the source triangles first: BMesh element references do not survive
    # face creation, and the interior edge must be gone before the quad is built.
    bm.faces.ensure_lookup_table()
    dead = [bm.faces[i] for i in sorted(used)]
    bmesh.ops.delete(bm, geom=dead, context="FACES_ONLY")
    bm.verts.ensure_lookup_table()
    for item in planned:
        face = bm.faces.new([bm.verts[index] for index in item["quad"]])
        face.material_index = item["material"]
        if uv_layer is not None:
            for loop in face.loops:
                value = item["uvs"].get(loop.vert.index)
                if value is not None:
                    loop[uv_layer].uv = value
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
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.faces.ensure_lookup_table()
    group_layer = bm.faces.layers.int.get(GROUP)
    diagonal_layer = bm.faces.layers.int.get(DIAGONAL)
    if diagonal_layer is None:
        bm.free()
        return dict(restored=0)
    restored = 0
    for face in list(bm.faces):
        if len(face.verts) != 4 or face[diagonal_layer] not in (0, 1):
            continue
        verts = face.verts
        a, b = (verts[0], verts[2]) if face[diagonal_layer] == 0 else (verts[1], verts[3])
        bmesh.utils.face_split(face, a, b)
        restored += 1
    bm.to_mesh(obj.data)
    obj.data.update()
    bm.free()
    return dict(restored=restored)


def _by_name():
    """glTF mesh name -> Blender object. The importer may add a .001 suffix."""
    table = {}
    for obj in _objects():
        table.setdefault(obj.name, obj)
        table.setdefault(obj.name.split(".")[0], obj)
    return table


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    options = dict(glb="", report="", restore=False)
    for i, item in enumerate(argv):
        if item in ("--glb", "--report") and i + 1 < len(argv):
            options[item[2:]] = argv[i + 1]
        if item == "--restore":
            options["restore"] = True
    if not options["glb"]:
        raise SystemExit("缺少 --glb：blender -b --python quad_from_groups.py -- --glb model.glb")
    source = options["glb"]
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=source)
    document, primitives = read_face_groups(source)

    results = []
    if options["restore"]:
        for obj in _objects():
            results.append(dict(mesh=obj.name, **restore_object(obj)))
    else:
        objects = _by_name()
        # One pass per object: merging shrinks the polygon list, so every primitive
        # offset has to be resolved against the mesh as imported.
        state, order = {}, []
        offset = 0
        for part, primitive in enumerate(primitives):
            obj = objects.get(primitive["mesh"])
            count = primitive["triangles"]
            if obj is None:
                results.append(dict(mesh=primitive["mesh"], error="找不到同名网格"))
                offset += count
                continue
            if obj.name not in state:
                state[obj.name] = dict(obj=obj, slots=[None] * len(obj.data.polygons), errors=[])
                order.append(obj.name)
                state[obj.name]["polygons"] = len(obj.data.polygons)
            entry = state[obj.name]
            groups = primitive["groups"]
            if groups is None or len(groups) != count or offset + count > len(obj.data.polygons):
                entry["errors"].append("图元 %d：面组数量与三角数量或网格面数不一致" % part)
                offset += count
                continue
            wrong = [i for i in range(offset, offset + count)
                     if obj.data.polygons[i].material_index != primitive["material"]]
            if wrong:
                entry["errors"].append("图元 %d：三角顺序与网格不对应（材质槽不符）" % part)
                offset += count
                continue
            for i, group in enumerate(groups):
                entry["slots"][offset + i] = (part, int(group))
            offset += count
        for name in order:
            entry = state[name]
            if entry["errors"]:
                results.append(dict(mesh=name, errors=entry["errors"]))
                continue
            results.append(dict(mesh=name, **merge_object(entry["obj"], entry["slots"])))
    payload = dict(source=source, restore=options["restore"], results=results)
    if options["report"]:
        Path(options["report"]).write_text(json.dumps(payload, ensure_ascii=False, indent=2),
                                           encoding="utf8")
    print(json.dumps(payload, ensure_ascii=False))


if __name__ == "__main__":
    main()
