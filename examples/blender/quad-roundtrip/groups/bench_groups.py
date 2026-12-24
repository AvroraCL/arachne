"""Timing for the face-group merge and restore on a dense quad grid.

    blender -b --factory-startup --python bench_groups.py -- --size 100 --out out/bench.json
"""
import json, sys, time
from pathlib import Path
import bpy

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
import glb_fixture, quad_from_groups  # noqa: E402


def grid(size):
    positions, tris, groups = [], [], []
    for y in range(size + 1):
        for x in range(size + 1):
            positions.append((float(x), float(y), 0.0))
    row = size + 1
    for y in range(size):
        for x in range(size):
            a, b = y * row + x, y * row + x + 1
            c, d = (y + 1) * row + x + 1, (y + 1) * row + x
            for tri in glb_fixture.quad_tris(a, b, c, d):
                tris.append(tri)
            groups.extend([y * size + x] * 2)
    return positions, tris, groups


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    size = int(argv[argv.index("--size") + 1]) if "--size" in argv else 100
    out = argv[argv.index("--out") + 1] if "--out" in argv else str(HERE / "out" / "bench.json")
    path = HERE / ("grid_%d.glb" % size)
    positions, tris, groups = grid(size)
    glb_fixture.write_glb(path, [dict(positions=positions, uvs=[(0.0, 0.0)] * len(positions),
                                      tris=tris, groups=groups, material=0)], name="Grid")

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(path))
    obj = [o for o in bpy.context.scene.objects if o.type == "MESH"][0]
    _doc, primitives = glb_fixture.read_face_groups(path)
    slots = [None] * len(obj.data.polygons)
    for part, primitive in enumerate(primitives):
        for i, group in enumerate(primitive["groups"]):
            slots[i] = (part, group)

    start = time.perf_counter()
    merged = quad_from_groups.merge_object(obj, slots)
    merge_seconds = time.perf_counter() - start
    start = time.perf_counter()
    restored = quad_from_groups.restore_object(obj)
    restore_seconds = time.perf_counter() - start

    payload = dict(size=size, triangles=len(tris), merged=merged["merged"],
                   skipped=len(merged["skipped"]), mergeSeconds=round(merge_seconds, 3),
                   restored=restored["restored"], restoreSeconds=round(restore_seconds, 3),
                   facesAfter=len(obj.data.polygons))
    Path(out).parent.mkdir(parents=True, exist_ok=True)
    Path(out).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf8")
    print(json.dumps(payload, ensure_ascii=False))


if __name__ == "__main__":
    main()
