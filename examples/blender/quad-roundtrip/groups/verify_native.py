"""Exercise Blender on GLBs delivered by Arachne's Rust tools, without altering a project."""
import argparse
import copy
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


def verify(tool, kind, count):
    raw = subprocess.check_output([tool, "primitive-glb", "cube" if kind == "slots" else kind, kind])
    with tempfile.TemporaryDirectory(prefix="arachne-native-") as tmp:
        folder = Path(tmp)
        src = delivered(tool, folder, variants(raw) if kind == "slots" else raw)
        original = src.read_bytes()
        blend = str(folder / "edit.blend")
        rows = groups.run_merge({"glb": str(src), "out_blend": blend})["results"]
        assert src.read_bytes() == original
        assert sum(row["merged"] for row in rows) == count, rows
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
        assert sum(row["faces"] for row in parts) == sum(row["faces"] for row in rows) + count
        print("PASS", kind, count, "quads merged and restored")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--tools", type=Path, required=True)
    parser.add_argument("--without-groups", type=Path, help="An optional ungrouped GLB, e.g. M-01")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    for kind, count in (("cube", 6), ("sphere", 1056), ("torus", 768), ("slots", 12)):
        verify(args.tools.resolve(), kind, count)
    if args.without_groups:
        source = args.without_groups.resolve()
        result = groups.run_merge({"glb": str(source), "out_blend": ""})["results"]
        assert result and all(r["merged"] == 0 and r["ungrouped"] == r["faces"] for r in result)
        print("PASS", len(result), "meshes without groups kept", sum(r["faces"] for r in result), "triangles")
