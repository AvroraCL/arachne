"""Run the addon against real fixtures inside Blender and assert measurable claims.

    blender -b --factory-startup --python verify.py -- --out out/verify.json

Fixtures: a closed all-quad torus, Arachne's Mavic example (80 meshes, triangles),
Arachne's R17 example, and a hand-built defective mesh (non-manifold fin,
degenerate face). Nothing here needs the workbench or the network.
"""

import importlib.util
import json
import sys
from pathlib import Path

import bpy

HERE = Path(__file__).resolve().parent


def load_addon():
    spec = importlib.util.spec_from_file_location("arachne_quad_roundtrip",
                                                  HERE / "arachne_quad_roundtrip.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.register()
    return module


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def mesh_objects():
    return [o for o in bpy.context.scene.objects if o.type == "MESH"]


def triangle_set(mesh):
    return {tuple(sorted(p.vertices)) for p in mesh.polygons}


def mix(mesh):
    counts = {}
    for p in mesh.polygons:
        counts[len(p.vertices)] = counts.get(len(p.vertices), 0) + 1
    return counts


def uv_snapshot(mesh):
    """UV per (triangle, corner vertex). Loop row order changes on merge; corner data must not."""
    out = {}
    for layer in mesh.uv_layers:
        data = {}
        for polygon in mesh.polygons:
            key = tuple(sorted(polygon.vertices))
            data[key] = tuple(sorted(
                (mesh.loops[li].vertex_index, round(layer.data[li].uv[0], 5), round(layer.data[li].uv[1], 5))
                for li in polygon.loop_indices))
        out[layer.name] = data
    return out


def slots(mesh):
    return [m.name if m else None for m in mesh.materials]


def select_all_meshes():
    bpy.ops.object.select_all(action="DESELECT")
    for obj in mesh_objects():
        obj.select_set(True)
    if mesh_objects():
        bpy.context.view_layer.objects.active = mesh_objects()[0]


def case_torus(results):
    reset()
    bpy.ops.mesh.primitive_torus_add(major_segments=64, minor_segments=16)
    obj = bpy.context.object
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.quads_convert_to_tris(quad_method="BEAUTY", ngon_method="BEAUTY")
    bpy.ops.object.mode_set(mode="OBJECT")
    original = triangle_set(obj.data)
    quadify = bpy.ops.mesh.arachne_quadify(scope="ACTIVE")
    quads = mix(obj.data).get(4, 0)
    bpy.ops.mesh.arachne_restore(method="FIXED", scope="ACTIVE", preserve=True)
    restored = triangle_set(obj.data)
    results.append(dict(
        case="torus", operator=sorted(quadify), trisBefore=len(original), quads=quads,
        trisAfter=len(restored), recovered=len(original & restored),
        recoveryRatio=round(len(original & restored) / len(original), 6),
    ))


def case_glb(path, label, results, expect_min_ratio=0.999):
    reset()
    bpy.ops.import_scene.gltf(filepath=str(path))
    meshes = mesh_objects()
    original = {o.name: triangle_set(o.data) for o in meshes}
    before_uv = {o.name: uv_snapshot(o.data) for o in meshes}
    before_slots = {o.name: slots(o.data) for o in meshes}
    before_tris = sum(len(original[o.name]) for o in meshes)
    select_all_meshes()
    applied = bpy.ops.mesh.arachne_quadify(scope="SCENE", angle=12.0)
    quads = sum(mix(o.data).get(4, 0) for o in meshes)
    audit = bpy.ops.mesh.arachne_quad_audit(scope="SCENE")
    report = json.loads(bpy.data.texts["Arachne Roundtrip Audit"].as_string())
    bpy.ops.mesh.arachne_restore(method="FIXED", scope="SCENE", preserve=True)
    recovered = sum(len(original[o.name] & triangle_set(o.data)) for o in meshes)
    after_tris = sum(len(o.data.polygons) for o in meshes)
    slot_changes = [o.name for o in meshes if slots(o.data) != before_slots[o.name]]
    uv_changes = [o.name for o in meshes if uv_snapshot(o.data) != before_uv[o.name]]
    ratio = recovered / before_tris if before_tris else 0
    results.append(dict(
        case=label, operator=sorted(applied), meshes=len(meshes), trisBefore=before_tris,
        quads=quads, trisAfter=after_tris, recovered=recovered,
        recoveryRatio=round(ratio, 6), slotChanged=len(slot_changes), uvLayerChanged=len(uv_changes),
        auditTotals=report["totals"], warnings=report["warnings"], audit=sorted(audit),
        pass_=bool(ratio >= expect_min_ratio and after_tris == before_tris
                   and not slot_changes and not uv_changes),
    ))


def case_save_reload(results):
    """The diagonal record lives in the .blend, not in the GLB. Prove it survives a save."""
    reset()
    bpy.ops.mesh.primitive_torus_add(major_segments=32, minor_segments=12)
    obj = bpy.context.object
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.quads_convert_to_tris(quad_method="BEAUTY", ngon_method="BEAUTY")
    bpy.ops.object.mode_set(mode="OBJECT")
    original = triangle_set(obj.data)
    bpy.ops.mesh.arachne_quadify(scope="ACTIVE")
    path = HERE / "out" / "reload.blend"
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=str(path), check_existing=False)
    bpy.ops.wm.open_mainfile(filepath=str(path))
    mesh = [o for o in bpy.context.scene.objects if o.type == "MESH"][0]
    bpy.context.view_layer.objects.active = mesh
    kept = "arachne_diagonal" in mesh.data.attributes
    bpy.ops.mesh.arachne_restore(method="FIXED", scope="ACTIVE", preserve=True)
    restored = triangle_set(mesh.data)
    results.append(dict(case="save_reload", attributeKept=kept, tris=len(restored),
                        recovered=len(original & restored),
                        recoveryRatio=round(len(original & restored) / len(original), 6),
                        pass_=bool(kept and restored == original)))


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
                                   and report["totals"]["degenerateFaces"] > 0)))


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
                        help="含 tide-station-r17.glb / mavic-4-pro.glb 的目录；缺失则跳过这两个用例")
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    args = parser.parse_args(argv)
    out = Path(args.out)
    assets = Path(args.assets)
    load_addon()
    results = []
    def stage(name):
        print("CASE", name, flush=True)
    stage("torus"); case_torus(results)
    stage("save_reload"); case_save_reload(results)
    stage("defects"); case_defects(results)
    stage("empty"); case_empty(results)
    if (assets / "tide-station-r17.glb").exists():
        stage("r17")
        case_glb(assets / "tide-station-r17.glb", "r17", results, 0.99)
    if (assets / "mavic-4-pro.glb").exists():
        stage("mavic")
        case_glb(assets / "mavic-4-pro.glb", "mavic", results, 0.999)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(dict(blender=bpy.app.version_string, results=results),
                              ensure_ascii=False, indent=2), encoding="utf8")
    print(json.dumps(results, ensure_ascii=False))


if __name__ == "__main__":
    main()
