"""Prove the face-group merge is exact, and say where it cannot be.

    blender -b --factory-startup --python verify_groups.py -- --out out/groups.json

Cases:
  clean     two quads + one authored triangle + a second primitive (other material)
  split     one quad whose two triangles do not share vertices (the seam case)
  levels    same session / saved .blend / re-exported GLB are three different promises
"""

import json
import sys
from pathlib import Path

import bpy

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import glb_fixture  # noqa: E402
import quad_from_groups  # noqa: E402
from make_fixture import quad, write_clean, write_split  # noqa: E402


def directed(mesh):
    """Ordered vertex indices: winding matters, so a sorted set would hide errors."""
    return sorted(tuple(p.vertices) for p in mesh.polygons)


def corners(mesh):
    """UV per (face, corner vertex) - the way a texture actually binds."""
    if not mesh.uv_layers:
        return {}
    layer = mesh.uv_layers.active
    out = []
    for polygon in mesh.polygons:
        row = []
        for loop_index in polygon.loop_indices:
            vertex = mesh.loops[loop_index].vertex_index
            u, v = layer.data[loop_index].uv
            row.append((vertex, round(u, 5), round(v, 5)))
        out.append(tuple(row))
    return sorted(out)


def materials(mesh):
    return sorted((p.vertices[0], p.material_index) for p in mesh.polygons)


def snapshot(mesh):
    return dict(directed=directed(mesh), corners=corners(mesh), materials=materials(mesh),
                faces=len(mesh.polygons), quads=sum(1 for p in mesh.polygons if len(p.vertices) == 4))


def load(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(path))
    return [o for o in bpy.context.scene.objects if o.type == "MESH"][0]


def case_clean(results, out):
    path = write_clean(HERE / "fixture_clean.glb")
    obj = load(path)
    before = snapshot(obj.data)
    _doc, primitives = glb_fixture.read_face_groups(path)
    slots, offset = [None] * len(obj.data.polygons), 0
    for part, primitive in enumerate(primitives):
        for i, group in enumerate(primitive["groups"]):
            slots[offset + i] = (part, group)
        offset += primitive["triangles"]
    merged = quad_from_groups.merge_object(obj, slots)
    after_merge = snapshot(obj.data)
    restored = quad_from_groups.restore_object(obj)
    after_restore = snapshot(obj.data)
    results.append(dict(
        case="clean", merged=merged["merged"], skipped=merged["skipped"],
        quads=after_merge["quads"], faces_after_merge=after_merge["faces"],
        restored=restored["restored"],
        directed_back=after_restore["directed"] == before["directed"],
        corners_back=after_restore["corners"] == before["corners"],
        materials_back=after_restore["materials"] == before["materials"],
        pass_=bool(merged["merged"] == 3 and after_merge["quads"] == 3
                   and after_restore["directed"] == before["directed"]
                   and after_restore["corners"] == before["corners"]
                   and after_restore["materials"] == before["materials"]),
    ))


def case_split(results):
    path = write_split(HERE / "fixture_split.glb")
    obj = load(path)
    _doc, primitives = glb_fixture.read_face_groups(path)
    slots, offset = [None] * len(obj.data.polygons), 0
    for part, primitive in enumerate(primitives):
        for i, group in enumerate(primitive["groups"]):
            slots[offset + i] = (part, group)
        offset += primitive["triangles"]
    merged = quad_from_groups.merge_object(obj, slots)
    reasons = [item["reason"] for item in merged["skipped"]]
    results.append(dict(case="split", merged=merged["merged"], reasons=reasons,
                        pass_=bool(merged["merged"] == 0
                                   and any("分裂" in reason or "公共边" in reason for reason in reasons))))


def case_levels(results):
    path = write_clean(HERE / "fixture_clean.glb")
    obj = load(path)
    before = snapshot(obj.data)
    _doc, primitives = glb_fixture.read_face_groups(path)
    slots, offset = [None] * len(obj.data.polygons), 0
    for part, primitive in enumerate(primitives):
        for i, group in enumerate(primitive["groups"]):
            slots[offset + i] = (part, group)
        offset += primitive["triangles"]
    quad_from_groups.merge_object(obj, slots)
    merged = snapshot(obj.data)

    blend = HERE / "out" / "groups.blend"
    blend.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(blend), check_existing=False)
    bpy.ops.wm.open_mainfile(filepath=str(blend))
    kept = [o for o in bpy.context.scene.objects if o.type == "MESH"][0]
    quad_from_groups.restore_object(kept)
    session = dict(directed=directed(kept.data) == before["directed"],
                   corners=corners(kept.data) == before["corners"])

    # Re-export to GLB: attributes are gone, so only the face count survives.
    obj = load(path)
    _doc, primitives = glb_fixture.read_face_groups(path)
    slots, offset = [None] * len(obj.data.polygons), 0
    for part, primitive in enumerate(primitives):
        for i, group in enumerate(primitive["groups"]):
            slots[offset + i] = (part, group)
        offset += primitive["triangles"]
    quad_from_groups.merge_object(obj, slots)
    glb = HERE / "out" / "groups.glb"
    bpy.ops.export_scene.gltf(filepath=str(glb), export_format="GLB", use_selection=False)
    back = load(glb)
    has_attr = "arachne_group" in back.data.attributes
    results.append(dict(case="levels", blend_directed=session["directed"],
                        blend_corners=session["corners"], glb_has_group_attribute=has_attr,
                        glb_faces=len(back.data.polygons),
                        pass_=bool(session["directed"] and session["corners"] and not has_attr)))


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    out = Path(argv[argv.index("--out") + 1]) if "--out" in argv else HERE / "out" / "groups.json"
    results = []
    case_clean(results, out)
    case_split(results)
    case_levels(results)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(dict(blender=bpy.app.version_string, results=results),
                              ensure_ascii=False, indent=2), encoding="utf8")
    print(json.dumps(results, ensure_ascii=False))
    raise SystemExit(0 if all(item.get("pass_") for item in results) else 1)


if __name__ == "__main__":
    main()
