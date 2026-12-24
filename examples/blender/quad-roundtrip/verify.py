"""Run the addon against real fixtures inside Blender and assert measurable claims.

    blender -b --factory-startup --python verify.py -- --out out/verify.json

Fixtures: a closed all-quad torus, Arachne's Mavic and R17 examples, a hand-built
defective mesh, and an edit-mode pass. Nothing here needs the workbench or the network.

What each case is allowed to promise:

  session   exact: the same triangles, the same winding, the same corner UVs and the
            same material per face come back
  blend     exact: the diagonal record is saved with the file
  GLB       face count only: glTF has nowhere to put the record, so that level is
            measured separately and never reported as "restored"
"""

import importlib.util
import json
import sys
from pathlib import Path

import bmesh
import bpy

HERE = Path(__file__).resolve().parent
ADDON = None


def load_addon():
    spec = importlib.util.spec_from_file_location("arachne_quad_roundtrip",
                                                  HERE / "arachne_quad_roundtrip.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.register()
    return module


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def meshes():
    return [o for o in bpy.context.scene.objects if o.type == "MESH"]


def canonical(loop):
    """Start a face at its lowest vertex index. Winding survives, the start point does not."""
    if not loop:
        return tuple(loop)
    start = min(range(len(loop)), key=lambda i: loop[i][0] if isinstance(loop[i], tuple) else loop[i])
    return tuple(loop[start:] + loop[:start])


def directed(mesh):
    """Vertex order with winding, rotation-normalised: a flip still shows up, a rotate does not."""
    return sorted(canonical(tuple(p.vertices)) for p in mesh.polygons)


def corners(mesh):
    """UV per (face, corner vertex) for every layer, in loop order: how a texture binds."""
    if not mesh.uv_layers:
        return {}
    rows = {}
    for layer in mesh.uv_layers:
        per_layer = []
        for polygon in mesh.polygons:
            row = tuple((mesh.loops[li].vertex_index,
                         round(layer.data[li].uv[0], 5), round(layer.data[li].uv[1], 5))
                        for li in polygon.loop_indices)
            per_layer.append(canonical(row))
        rows[layer.name] = sorted(per_layer)
    return rows


def materials(mesh):
    return sorted((canonical(tuple(p.vertices)), p.material_index) for p in mesh.polygons)


def slots(mesh):
    return [m.name if m else None for m in mesh.materials]


def snapshot(mesh):
    return dict(directed=directed(mesh), corners=corners(mesh), materials=materials(mesh),
                slots=slots(mesh), vertices=len(mesh.vertices), faces=len(mesh.polygons))


def quads(mesh):
    return sum(1 for p in mesh.polygons if len(p.vertices) == 4)


def triangulated_torus(major=64, minor=16):
    bpy.ops.mesh.primitive_torus_add(major_segments=major, minor_segments=minor)
    obj = bpy.context.object
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.quads_convert_to_tris(quad_method="BEAUTY", ngon_method="BEAUTY")
    bpy.ops.object.mode_set(mode="OBJECT")
    return obj


def compare(before, after):
    return dict(directed=after["directed"] == before["directed"],
                corners=after["corners"] == before["corners"],
                materials=after["materials"] == before["materials"],
                vertices=after["vertices"] == before["vertices"])


def case_torus(results):
    reset()
    obj = triangulated_torus()
    before = snapshot(obj.data)
    bpy.ops.mesh.arachne_quadify(scope="ACTIVE")
    merged = quads(obj.data)
    bpy.ops.mesh.arachne_restore(method="FIXED", scope="ACTIVE", preserve=True)
    checks = compare(before, snapshot(obj.data))
    results.append(dict(case="torus", trisBefore=len(before["directed"]), quads=merged,
                        trisAfter=len(obj.data.polygons), **checks,
                        pass_=bool(merged == 1024 and all(checks.values()))))


def case_edit_mode(results):
    """The operators have to work in edit mode, not just on committed data."""
    reset()
    obj = triangulated_torus(32, 12)
    before = snapshot(obj.data)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.arachne_quadify(scope="ACTIVE")
    import bmesh
    edit = bmesh.from_edit_mesh(obj.data)
    merged = sum(1 for face in edit.faces if len(face.verts) == 4)
    bpy.ops.mesh.arachne_restore(method="FIXED", scope="ACTIVE", preserve=True)
    still_editing = bpy.context.mode == "EDIT_MESH"
    bpy.ops.object.mode_set(mode="OBJECT")
    checks = compare(before, snapshot(obj.data))
    results.append(dict(case="edit_mode", quads=merged, stillEditing=still_editing, **checks,
                        pass_=bool(merged == 384 and still_editing and all(checks.values()))))


def case_authored_quad(results):
    """A quad that never came from a merge must not read as "diagonal 0 recorded"."""
    reset()
    mesh = bpy.data.meshes.new("Authored")
    verts = [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0),
             (2, 0, 0), (3, 0, 0), (3, 1, 0), (2, 1, 0)]
    faces = [(0, 1, 2, 3), (4, 5, 6), (4, 6, 7)]
    mesh.from_pydata(verts, [], faces)
    obj = bpy.data.objects.new("Authored", mesh)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.mesh.arachne_quadify(scope="ACTIVE")
    merged = quads(obj.data)
    # Ask the splitter itself: only the merged quad may claim a recorded diagonal.
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    rest, restored = ADDON._split_recorded(bm)
    kept = sorted(tuple(v.index for v in face.verts) for face in rest if len(face.verts) == 4)
    bm.free()
    bpy.ops.mesh.arachne_restore(method="FIXED", scope="ACTIVE", preserve=True)
    triangles = sum(1 for p in obj.data.polygons if len(p.vertices) == 3)
    results.append(dict(case="authored_quad", quadsAfterMerge=merged, restoredByRecord=restored,
                        authoredKept=kept == [(0, 1, 2, 3)], trianglesAfter=triangles,
                        pass_=bool(merged == 2 and restored == 1 and kept == [(0, 1, 2, 3)]
                                   and triangles == 4)))


def case_save_reload(results):
    reset()
    obj = triangulated_torus(32, 12)
    before = snapshot(obj.data)
    bpy.ops.mesh.arachne_quadify(scope="ACTIVE")
    path = HERE / "out" / "reload.blend"
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(path), check_existing=False)
    bpy.ops.wm.open_mainfile(filepath=str(path))
    reloaded = meshes()[0]
    bpy.context.view_layer.objects.active = reloaded
    attribute = reloaded.data.attributes.get("arachne_diagonal")
    recorded = sum(1 for item in (attribute.data if attribute else []) if item.value in (0, 1))
    bpy.ops.mesh.arachne_restore(method="FIXED", scope="ACTIVE", preserve=True)
    checks = compare(before, snapshot(reloaded.data))
    results.append(dict(case="save_reload", recordedQuads=recorded, **checks,
                        pass_=bool(recorded > 0 and all(checks.values()))))


def case_glb(path, label, results, expect_quads):
    reset()
    bpy.ops.import_scene.gltf(filepath=str(path))
    objects = meshes()
    before = {o.name: snapshot(o.data) for o in objects}
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.mesh.arachne_quadify(scope="SCENE", angle=12.0)
    merged = sum(quads(o.data) for o in objects)
    bpy.ops.mesh.arachne_restore(method="FIXED", scope="SCENE", preserve=True)
    after = {o.name: snapshot(o.data) for o in objects}
    mismatched = {name: compare(before[name], after[name]) for name in before}
    exact = all(all(flags.values()) for flags in mismatched.values())
    results.append(dict(
        case=label, meshes=len(objects), quads=merged,
        trisBefore=sum(len(before[n]["directed"]) for n in before),
        trisAfter=sum(len(after[n]["directed"]) for n in after),
        exact=exact,
        mismatched={k: v for k, v in mismatched.items() if not all(v.values())},
        pass_=bool(merged == expect_quads and exact),
    ))


def case_glb_level(path, results):
    """Second level: after a GLB round trip the record is gone. Say so, with numbers."""
    reset()
    bpy.ops.import_scene.gltf(filepath=str(path))
    obj = meshes()[0]
    before = snapshot(obj.data)
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.mesh.arachne_quadify(scope="ACTIVE")
    glb = HERE / "out" / "roundtrip.glb"
    glb.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(filepath=str(glb), export_format="GLB")
    reset()
    bpy.ops.import_scene.gltf(filepath=str(glb))
    back = meshes()[0]
    bpy.context.view_layer.objects.active = back
    back.select_set(True)
    has_record = back.data.attributes.get("arachne_diagonal") is not None
    bpy.ops.mesh.arachne_restore(method="FIXED", scope="ACTIVE", preserve=True)
    after = snapshot(back.data)
    results.append(dict(case="glb_level", recordSurvived=has_record,
                        faces=len(after["directed"]), facesBefore=len(before["directed"]),
                        directedBack=after["directed"] == before["directed"],
                        pass_=bool(not has_record and len(after["directed"]) == len(before["directed"]))))


def case_defects(results):
    reset()
    mesh = bpy.data.meshes.new("Defects")
    # Three faces on one edge = non-manifold; (6,7,8) is collinear = degenerate area.
    # Never repeat a vertex index inside a face: Blender crashes before the audit runs.
    verts = [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0),
             (0.4, 0.2, 1.2), (0.2, 0.6, -1.1), (2, 0, 0), (3, 0, 0), (4, 0, 0)]
    faces = [(0, 1, 2, 3), (0, 1, 4), (1, 0, 5), (6, 7, 8)]
    mesh.from_pydata(verts, [], faces)
    obj = bpy.data.objects.new("Defects", mesh)
    bpy.context.collection.objects.link(obj)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.mesh.arachne_quad_audit(scope="ACTIVE")
    report = json.loads(bpy.data.texts["Arachne Roundtrip Audit"].as_string())
    results.append(dict(case="defects", totals=report["totals"], warnings=report["warnings"],
                        pass_=bool(report["totals"]["weldedNonManifoldEdges"] > 0
                                   and report["totals"]["degenerateFaces"] > 0
                                   and report["totals"]["quads"] == 1)))


def case_empty(results):
    reset()
    try:
        bpy.ops.mesh.arachne_quad_audit(scope="SCENE")
        cancelled = False
    except RuntimeError:
        cancelled = True
    results.append(dict(case="empty", pass_=cancelled))


def main():
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", default=str(HERE / "out" / "verify.json"))
    parser.add_argument("--assets", default=str(HERE / "assets"),
                        help="含 tide-station-r17.glb / mavic-4-pro.glb 的目录")
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    args = parser.parse_args(argv)
    assets = Path(args.assets)
    global ADDON
    ADDON = load_addon()
    results = []
    case_torus(results)
    case_edit_mode(results)
    case_authored_quad(results)
    case_save_reload(results)
    case_defects(results)
    case_empty(results)
    r17 = assets / "tide-station-r17.glb"
    mavic = assets / "mavic-4-pro.glb"
    if r17.exists():
        case_glb(r17, "r17", results, expect_quads=12)
        case_glb_level(r17, results)
    if mavic.exists():
        case_glb(mavic, "mavic", results, expect_quads=38357)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(dict(blender=bpy.app.version_string, results=results),
                              ensure_ascii=False, indent=2), encoding="utf8")
    print(json.dumps(results, ensure_ascii=False))


if __name__ == "__main__":
    main()
