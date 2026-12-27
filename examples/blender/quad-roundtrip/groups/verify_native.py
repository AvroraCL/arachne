"""Exercise Blender on GLBs delivered by Arachne's Rust tools, without altering a project."""
import argparse
import copy
from collections import Counter
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile

import bpy

sys.path.insert(0, str(Path(__file__).resolve().parent))
import quad_from_groups as groups  # noqa: E402


def variants(raw):
    """Same geometry with nonlocal material IDs, node names and instancing."""
    length = struct.unpack_from("<I", raw, 12)[0]
    doc = json.loads(raw[20:20+length])
    doc["materials"].insert(0, {"name": "Unused"})
    doc["meshes"][0]["primitives"][0]["material"] = 1
    doc["meshes"].append(copy.deepcopy(doc["meshes"][0]))
    doc["meshes"][0]["extras"] = {"arachne_import_slot": "keep"}
    doc["nodes"][0]["name"] = "First.101"
    for i in (1, 0):
        doc["scenes"][0]["nodes"].append(len(doc["nodes"]))
        doc["nodes"].append({"mesh": i, "name": "First.101", "translation": [len(doc["nodes"]), 0, 0]})
    header = json.dumps(doc, ensure_ascii=False).encode()
    header += b" " * (-len(header) % 4)
    return (struct.pack("<4sIII4s", b"glTF", 2, len(raw) - length + len(header), len(header), b"JSON")
            + header + raw[20+length:])


def delivered(tool, folder, raw):
    source = folder / "in.glb"
    output = folder / "out.glb"
    config = folder / "config.json"
    source.write_bytes(raw)
    config.write_text(json.dumps(dict(
        model=dict(file=str(source), sha256=hashlib.sha256(raw).hexdigest(), uvSha256=""),
        revision=1, out=str(output), textureSize=512)), encoding="utf-8")
    subprocess.run([tool, "model-glb", config], check=True, stdout=subprocess.PIPE)
    assert source.read_bytes() == raw
    return output


def corners():
    """Check exact UVs, face winding, shading and object-space normals."""
    rows, normals, triangles = set(), {}, Counter()
    for obj in groups._distinct_meshes():
        mesh = obj.data
        assert not any(a.name.startswith("arachne_tmp_normal") for a in mesh.attributes)
        for face in mesh.polygons:
            ring = []
            for index in face.loop_indices:
                loop = mesh.loops[index]
                uv = tuple(tuple(layer.data[index].uv) for layer in mesh.uv_layers)
                key = (obj.name, loop.vertex_index, uv, face.use_smooth, face.material_index)
                rows.add(key)
                normals[key] = tuple(mesh.corner_normals[index].vector)
                ring.append(loop.vertex_index)
            triangles[obj.name, min(tuple(ring[i:] + ring[:i]) for i in range(len(ring)))] += 1
    return rows, normals, triangles


def compare(before, restored):
    rows, normals, triangles = corners()
    assert rows == before[0], len(rows ^ before[0])
    assert all(max(abs(a-b) for a, b in zip(before[1][k], v)) < 1e-3 for k, v in normals.items())
    if restored:
        assert triangles == before[2]


def verify_corners():
    for case in ("loose", "sharp", "seam", "flat", "colors", "uv"):
        bpy.ops.wm.read_factory_settings(use_empty=True)
        mesh = bpy.data.meshes.new("Corners")
        mesh.from_pydata([(0,0,0), (1,0,0), (1,1,0), (0,1,0), (2,0,0), (3,0,0)],
                         [(4,5)], [(0,1,2), (2,3,0)])
        obj = bpy.data.objects.new(mesh.name, mesh)
        bpy.context.collection.objects.link(obj)
        edge = next(e for e in mesh.edges if set(e.vertices) == {0,2})
        if case == "sharp":
            edge.use_edge_sharp = True
        if case == "seam":
            edge.use_seam = True
        for face in mesh.polygons:
            face.use_smooth = case != "flat" or face.index == 0
        uv = mesh.uv_layers.new(name="UV")
        for i, loop in enumerate(mesh.loops):
            uv.data[i].uv = mesh.vertices[loop.vertex_index].co.xy
        if case == "uv":
            uv.data[3].uv.x += 0.0000002
        colors = mesh.color_attributes.new(name="Paint", type="BYTE_COLOR", domain="CORNER")
        for i, loop in enumerate(mesh.loops):
            colors.data[i].color = (0.1 * loop.vertex_index, 0.7, 0.4, 1.)
        if case == "colors":
            colors.data[3].color = (1.,0.,0.,1.)
        mesh.update()
        def palette():
            return {(loop.vertex_index, tuple(mesh.color_attributes["Paint"].data[i].color))
                    for i, loop in enumerate(mesh.loops)}
        before = palette()
        outcome = groups.merge_object(obj, [(0,0), (0,0)])
        assert outcome["merged"] == int(case == "loose"), (case, outcome)
        assert palette() == before
        assert any(set(e.vertices) == {4,5} for e in mesh.edges)
    print("PASS loose edges, sharp edges, seams, mixed shading, colors and subpixel UVs")


def verify(tool, kind, count):
    raw = subprocess.check_output([tool, "primitive-glb", "cube" if kind == "slots" else kind, kind])
    with tempfile.TemporaryDirectory(prefix="arachne-native-") as tmp:
        folder = Path(tmp)
        src = delivered(tool, folder, variants(raw) if kind == "slots" else raw)
        original = src.read_bytes()
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.import_scene.gltf(filepath=str(src))
        baseline = corners()
        blend = str(folder / "edit.blend")
        rows = groups.run_merge({"glb": str(src), "out_blend": blend})["results"]
        assert src.read_bytes() == original
        assert sum(row["merged"] for row in rows) == count, rows
        compare(baseline, False)
        if kind == "slots":
            assert len(groups._objects()) == 3 and len(rows) == 2
            assert sorted(row["meshIndex"] for row in rows) == [0, 1]
            assert all(row["merged"] == 6 for row in rows)
            assert sum(m.get("arachne_import_slot") == "keep" for m in bpy.data.meshes) == 1
            for obj in groups._objects():
                assert "arachne_import_slot_" not in obj.data
                assert obj.data.materials[0].name != "Unused"
                assert all(p.material_index == 0 for p in obj.data.polygons)
        parts = groups.run_restore({"blend": blend, "out_glb": str(folder / "back.glb")})["results"]
        assert sum(row["restored"] for row in parts) == count, parts
        compare(baseline, True)
        assert sum(row["faces"] for row in parts) == sum(row["faces"] for row in rows) + count
        print("PASS", kind, count, "quads merged and restored")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--tools", type=Path, required=True)
    parser.add_argument("--without-groups", type=Path, help="An optional ungrouped GLB, e.g. M-01")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    verify_corners()
    for kind, count in (("cube", 6), ("sphere", 1056), ("torus", 768), ("slots", 12)):
        verify(args.tools.resolve(), kind, count)
    if args.without_groups:
        source = args.without_groups.resolve()
        result = groups.run_merge({"glb": str(source), "out_blend": ""})["results"]
        assert result and all(r["merged"] == 0 and r["ungrouped"] == r["faces"] for r in result)
        print("PASS", len(result), "meshes without groups kept", sum(r["faces"] for r in result), "triangles")
