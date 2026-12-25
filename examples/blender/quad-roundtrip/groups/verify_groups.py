"""Prove the face-group merge is exact, and say where it cannot be.

    blender -b --factory-startup --python verify_groups.py -- --out out/groups.json

Cases:
  clean      two quads + one authored triangle + a second primitive (other material)
  split      one quad whose two triangles do not share vertices (the seam case)
  levels     same session / saved .blend / re-exported GLB are three different promises
  multi_mesh two meshes in one GLB, driven through the real CLI:
             merge -> .blend -> restore -> GLB, compared by world position
  scale      four 20x20 grids, same path, to keep the per-mesh cursor honest at size

The first three call `merge_object` directly. `multi_mesh` and `scale` deliberately
do not: they spawn Blender with the same command line the README gives, because the
primitive to polygon mapping lives in `main()` and a unit call cannot see it.
"""

import json
import subprocess
import sys
from pathlib import Path

import bpy

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import glb_fixture  # noqa: E402
import quad_from_groups  # noqa: E402
from make_fixture import write_clean, write_double_uv, write_multi, write_scene, write_split  # noqa: E402

SCRIPT = HERE / "quad_from_groups.py"


def directed(mesh):
    """Ordered vertex indices: winding matters, so a sorted set would hide errors."""
    return sorted(tuple(p.vertices) for p in mesh.polygons)


def corners(mesh):
    """UV per (face, corner vertex) for every layer - the way a texture actually binds."""
    if not mesh.uv_layers:
        return {}
    rows = {}
    for layer in mesh.uv_layers:
        out = []
        for polygon in mesh.polygons:
            row = []
            for loop_index in polygon.loop_indices:
                vertex = mesh.loops[loop_index].vertex_index
                u, v = layer.data[loop_index].uv
                row.append((vertex, round(u, 5), round(v, 5)))
            out.append(tuple(row))
        rows[layer.name] = sorted(out)
    return rows


def materials(mesh):
    return sorted((p.vertices[0], p.material_index) for p in mesh.polygons)


def layer_runs(mesh):
    """Per UV layer, how many distinct coordinates the mesh uses.

    A quad collapsed onto one coordinate is what a layer that was never written
    looks like, so the count is the cheapest signal that a layer survived.
    """
    rows = []
    for layer in mesh.uv_layers:
        coords = {(round(layer.data[i].uv[0], 5), round(layer.data[i].uv[1], 5))
                  for i in range(len(mesh.loops))}
        rows.append((layer.name, len(coords)))
    return rows


def snapshot(mesh):
    return dict(directed=directed(mesh), corners=corners(mesh), materials=materials(mesh),
                faces=len(mesh.polygons), quads=sum(1 for p in mesh.polygons if len(p.vertices) == 4))


def load(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(path))
    return [o for o in bpy.context.scene.objects if o.type == "MESH"][0]


def _rotated(triangle):
    start = min(range(len(triangle)), key=lambda i: triangle[i])
    return tuple(triangle[start:] + triangle[:start])


def world_triangles(path):
    """Per object, the triangles as world-space position triples with winding.

    Vertex indices do not survive a GLB export, positions do.
    """
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(path))
    table = {}
    for obj in [o for o in bpy.context.scene.objects if o.type == "MESH"]:
        matrix = obj.matrix_world
        rows = []
        for polygon in obj.data.polygons:
            corners_ = tuple(tuple(round(value, 4) for value in (matrix @ obj.data.vertices[i].co))
                             for i in polygon.vertices)
            rows.append(_rotated(corners_))
        table[obj.name.split(".")[0]] = sorted(rows)
    return table


def run_cli(arguments):
    command = [bpy.app.binary_path, "-b", "--factory-startup", "--python", str(SCRIPT), "--"]
    return subprocess.run(command + arguments, capture_output=True, text=True)


def read_report(path):
    return json.loads(Path(path).read_text(encoding="utf8")) if Path(path).exists() else None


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


def case_authored(results):
    """A quad that never came from a merge must not be split by the record.

    A fresh int layer reads 0 for every face, and 0 means "diagonal v0-v2", so the
    layer has to start at -1. Without that, restoring a mesh with no face groups at
    all would still carve its authored quads into triangles.
    """
    # Built here, not imported: a GLB only carries triangles, so the authored quad
    # has to exist in Blender memory for the check to mean anything.
    bpy.ops.wm.read_factory_settings(use_empty=True)
    mesh = bpy.data.meshes.new("Authored")
    mesh.from_pydata([(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0),
                      (2, 0, 0), (3, 0, 0), (3, 1, 0), (2, 1, 0)],
                     [], [(0, 1, 2, 3), (4, 5, 6), (4, 6, 7)])
    obj = bpy.data.objects.new("Authored", mesh)
    bpy.context.collection.objects.link(obj)
    before_quads = sum(1 for p in obj.data.polygons if len(p.vertices) == 4)
    merged = quad_from_groups.merge_object(obj, [None] * len(obj.data.polygons))
    restored = quad_from_groups.restore_object(obj)
    after_quads = sum(1 for p in obj.data.polygons if len(p.vertices) == 4)
    results.append(dict(case="authored_quad", merged=merged["merged"],
                        restored=restored["restored"], quads_before=before_quads,
                        quads_after=after_quads,
                        pass_=bool(merged["merged"] == 0 and restored["restored"] == 0
                                   and before_quads == after_quads)))


def case_scale(results):
    """Four 20x20 grids in one GLB through the CLI: does the per-mesh cursor hold at size?"""
    out = HERE / "out"
    out.mkdir(parents=True, exist_ok=True)
    fixture = write_scene(out / "fixture_scene.glb", count=4, size=20)
    blend = out / "scene.blend"
    report = out / "scene.json"
    restored_glb = out / "scene_restored.glb"
    restore_report = out / "scene_restore.json"
    for stale in (blend, report, restored_glb, restore_report):
        if stale.exists():
            stale.unlink()
    before = world_triangles(fixture)
    merge_run = run_cli(["--glb", str(fixture), "--out-blend", str(blend), "--report", str(report)])
    merge = read_report(report)
    merged = {item["mesh"]: item.get("merged") for item in merge["results"]} if merge else {}
    restore_run = run_cli(["--restore", "--blend", str(blend), "--out-glb", str(restored_glb),
                           "--report", str(restore_report)])
    after = world_triangles(restored_glb) if restored_glb.exists() else {}
    results.append(dict(
        case="scale", meshes=len(before), merged=merged,
        merge_exit=merge_run.returncode, restore_exit=restore_run.returncode,
        triangles_match=before == after,
        pass_=bool(merge_run.returncode == 0 and restore_run.returncode == 0
                   and set(merged.values()) == {400} and len(merged) == 4 and before == after),
    ))


def case_double_uv(results):
    """Two UV layers must both survive merge and restore.

    A GLB can carry TEXCOORD_0 and TEXCOORD_1; the merge used to copy only the
    active layer, so the second one came back with every corner at (0,0).
    """
    out = HERE / "out"
    out.mkdir(parents=True, exist_ok=True)
    path = write_double_uv(out / "fixture_double_uv.glb")
    obj = load(path)
    before = layer_runs(obj.data)
    _doc, primitives = glb_fixture.read_face_groups(path)
    slots, offset = [None] * len(obj.data.polygons), 0
    for part, primitive in enumerate(primitives):
        for i, group in enumerate(primitive["groups"]):
            slots[offset + i] = (part, group)
        offset += primitive["triangles"]
    merged = quad_from_groups.merge_object(obj, slots)
    after_merge = layer_runs(obj.data)
    restored = quad_from_groups.restore_object(obj)
    after_restore = layer_runs(obj.data)
    results.append(dict(
        case="double_uv", layers_before=before, layers_after_merge=after_merge,
        layers_after_restore=after_restore, merged=merged["merged"],
        restored=restored["restored"],
        pass_=bool(len(before) == 2 and merged["merged"] == 2
                   and after_merge == before and after_restore == before),
    ))


def case_double_uv_conflict(results):
    """Second layer disagrees on the shared edge: refuse, do not guess.

    A GLB shares UV per vertex, so this state only exists on a mesh built in
    Blender, where each corner owns its own UV. The check has to run on every
    layer, or a lightmap that disagrees would ride along on the base layer's
    matching values.
    """
    bpy.ops.wm.read_factory_settings(use_empty=True)
    mesh = bpy.data.meshes.new("Conflicted")
    mesh.from_pydata([(0, 0, 0), (1, 0, 0), (0, 1, 0), (1, 1, 0)], [],
                     [(0, 1, 2), (1, 3, 2)])
    obj = bpy.data.objects.new("Conflicted", mesh)
    bpy.context.collection.objects.link(obj)
    mesh.update()
    mesh.uv_layers.new(name="Base")
    mesh.uv_layers.new(name="Lightmap")
    base, light = mesh.uv_layers[0], mesh.uv_layers[1]
    for layer in (base, light):
        for i in range(len(mesh.loops)):
            layer.data[i].uv = (0.5, 0.5)
    # vertex 1 sits on the shared edge; move only its corner in the second triangle
    for polygon in mesh.polygons[1:]:
        for loop_index in polygon.loop_indices:
            if mesh.loops[loop_index].vertex_index == 1:
                light.data[loop_index].uv = (0.9, 0.9)
    merged = quad_from_groups.merge_object(obj, [(0, 0), (0, 0)])
    reasons = [item["reason"] for item in merged["skipped"]]
    results.append(dict(case="double_uv_conflict", merged=merged["merged"], reasons=reasons,
                        pass_=bool(merged["merged"] == 0
                                   and any("Lightmap" in reason for reason in reasons))))


def case_double_uv_cli(results):
    """Same two layers, but through the real command line: merge -> .blend -> restore -> GLB."""
    out = HERE / "out"
    out.mkdir(parents=True, exist_ok=True)
    fixture = write_double_uv(out / "fixture_double_uv_cli.glb")
    blend = out / "double_uv.blend"
    report = out / "double_uv.json"
    restore_report = out / "double_uv_restore.json"
    restored_glb = out / "double_uv_restored.glb"
    for stale in (blend, report, restore_report, restored_glb):
        if stale.exists():
            stale.unlink()

    merge_run = run_cli(["--glb", str(fixture), "--out-blend", str(blend), "--report", str(report)])
    merge = read_report(report)
    merged = {item["mesh"]: item.get("merged") for item in merge["results"]} if merge else {}
    bpy.ops.wm.open_mainfile(filepath=str(blend))
    in_blend = layer_runs([o for o in bpy.context.scene.objects if o.type == "MESH"][0].data)

    restore_run = run_cli(["--restore", "--blend", str(blend), "--out-glb", str(restored_glb),
                           "--report", str(restore_report)])
    in_glb = layer_runs(load(restored_glb).data) if restored_glb.exists() else []
    results.append(dict(
        case="double_uv_cli", merged=merged, in_blend=in_blend, in_glb=in_glb,
        merge_exit=merge_run.returncode, restore_exit=restore_run.returncode,
        pass_=bool(merge_run.returncode == 0 and restore_run.returncode == 0
                   and merged == {"DoubleUvMesh": 2}
                   and [count for _name, count in in_blend] == [8, 8]
                   and [count for _name, count in in_glb] == [8, 8]),
    ))


def case_multi_mesh(results):
    """Two meshes, real command line: merge -> .blend -> restore -> GLB."""
    out = HERE / "out"
    out.mkdir(parents=True, exist_ok=True)
    fixture = write_multi(out / "fixture_multi.glb")
    blend = out / "multi.blend"
    merge_report = out / "multi.json"
    restore_report = out / "multi_restore.json"
    restored_glb = out / "multi_restored.glb"
    for stale in (blend, merge_report, restore_report, restored_glb):
        if stale.exists():
            stale.unlink()

    before = world_triangles(fixture)
    merge_run = run_cli(["--glb", str(fixture), "--out-blend", str(blend),
                         "--report", str(merge_report)])
    merge = read_report(merge_report)
    merged = {item["mesh"]: item.get("merged") for item in merge["results"]} if merge else {}
    reasons = {item["mesh"]: [s["reason"] for s in item.get("skipped", [])]
               for item in merge["results"]} if merge else {}

    restore_run = run_cli(["--restore", "--blend", str(blend), "--out-glb", str(restored_glb),
                           "--report", str(restore_report)])
    restore = read_report(restore_report)
    restored = {item["mesh"]: item.get("restored") for item in restore["results"]} if restore else {}
    after = world_triangles(restored_glb) if restored_glb.exists() else {}

    results.append(dict(
        case="multi_mesh",
        merge_exit=merge_run.returncode, restore_exit=restore_run.returncode,
        merged=merged, restored=restored, reasons=reasons,
        blend_saved=blend.exists(),
        triangles_match=before == after,
        meshes_before=sorted(before), meshes_after=sorted(after),
        pass_=bool(merge_run.returncode == 0 and restore_run.returncode == 0
                   and merged == {"QuadA": 2, "QuadB": 1}
                   and any("1 个三角" in reason for reason in reasons.get("QuadB", []))
                   and restored == {"QuadA": 2, "QuadB": 1}
                   and before == after),
    ))


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    out = Path(argv[argv.index("--out") + 1]) if "--out" in argv else HERE / "out" / "groups.json"
    results = []
    case_clean(results, out)
    case_split(results)
    case_levels(results)
    case_authored(results)
    case_double_uv(results)
    case_double_uv_conflict(results)
    case_double_uv_cli(results)
    case_multi_mesh(results)
    case_scale(results)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(dict(blender=bpy.app.version_string, results=results),
                              ensure_ascii=False, indent=2), encoding="utf8")
    print(json.dumps(results, ensure_ascii=False))
    raise SystemExit(0 if all(item.get("pass_") for item in results) else 1)


if __name__ == "__main__":
    main()
