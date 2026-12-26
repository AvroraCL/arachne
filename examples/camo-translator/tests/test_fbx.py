"""Small binary FBX records exercise the Painter importer without any 3D runtime."""

import json
import struct
import sys
import tempfile
import unittest
import zlib
from array import array
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from bridge import Bridge
from example import example


def fixture(version=7700, *, uv=True, bad_index=False, normals=True, second="Second", corner_normal=(0, 1, 0)):
    header = struct.Struct("<IIIB" if version < 7500 else "<QQQB")
    data = bytearray(b"Kaydara FBX Binary  \0\x1a\0" + struct.pack("<I", version))

    def prop(value):
        if isinstance(value, array):
            raw = value.tobytes()
            payload = zlib.compress(raw) if version >= 7500 else raw
            return value.typecode.encode() + struct.pack("<III", len(value), version >= 7500, len(payload)) + payload
        if isinstance(value, str):
            encoded = value.encode()
            return b"S" + struct.pack("<I", len(encoded)) + encoded
        if isinstance(value, int):
            return b"L" + struct.pack("<q", value)
        return b"D" + struct.pack("<d", value)

    def node(name, values=(), children=()):
        nonlocal data
        pos = len(data)
        attrs = b"".join(map(prop, values))
        data += bytes(header.size) + name.encode() + attrs
        for child in children:
            node(*child)
        if children:
            data += bytes(header.size)
        header.pack_into(data, pos, len(data), len(values), len(attrs), len(name))

    geometry = [
        ("Vertices", [array("d", [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0])]),
        ("PolygonVertexIndex", [array("i", [0, 1, 2, ~3, 0, 1, ~2])]),
        ("LayerElementMaterial", [0], [
            ("MappingInformationType", ["ByPolygon"]), ("ReferenceInformationType", ["IndexToDirect"]),
            ("Materials", [array("i", [1, 0])])]),
    ]
    if normals:
        geometry.append(("LayerElementNormal", [0], [
            ("MappingInformationType", ["ByPolygonVertex"]), ("ReferenceInformationType", ["Direct"]),
            ("Normals", [array("d", [0, 0, 1] * 4 + list(corner_normal) + [0, 1, 0] * 2)])]))
    if uv:
        geometry.append(("LayerElementUV", [0], [
            ("MappingInformationType", ["ByPolygonVertex"]), ("ReferenceInformationType", ["IndexToDirect"]),
            ("UV", [array("d", [0, 0, 1, 0, 1, 1, 0, 1, 1.25, 0.875749796628952])]),
            ("UVIndex", [array("i", [0, 1, 2, 3, 999 if bad_index else 4, 1, 2])])]))
    node("GlobalSettings", [], [("Properties70", [], [
        ("P", ["UnitScaleFactor", "double", "Number", "", 100.0])])])
    node("Objects", [], [
        ("Geometry", [101, "\0\x01Geometry", "Mesh"], geometry),
        ("Model", [201, "中文 Panel\0\x01Model", "Mesh"]),
        ("Model", [202, "Root\0\x01Model", "Null"], [("Properties70", [], [
            ("P", ["Lcl Translation", "Lcl Translation", "", "A", 2.0, 3.0, 4.0])])]),
        ("Material", [301, "Swatch\0\x01Material", ""]),
        ("Material", [302, second + "\0\x01Material", ""]),
        ("Video", [410, "Ignore\0\x01Video", "Clip"], [("Filename", ["../never-read.png"])])])
    node("Connections", [], [("C", ["OO", child, parent]) for child, parent in
                            [(202, 0), (201, 202), (101, 201), (301, 201), (302, 201)]])
    return bytes(data) + bytes(header.size)


def decode(data):
    magic, version, size, length, kind = struct.unpack_from("<4sIII4s", data)
    assert (magic, version, size, kind) == (b"glTF", 2, len(data), b"JSON")
    doc = json.loads(data[20:20 + length])
    binary = data[28 + length:]

    def rows(index):
        acc = doc["accessors"][index]
        view = doc["bufferViews"][acc["bufferView"]]
        value = struct.Struct("<" + {"SCALAR": "I", "VEC3": "3f", "VEC2": "2f"}[acc["type"]])
        pos = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
        stride = view.get("byteStride", value.size)
        return [value.unpack_from(binary, pos + stride * i) for i in range(acc["count"])]

    return doc, rows


class PainterTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.bridge = Bridge(example(self.root))
        self.fbx = self.root / "projects" / "Swatches" / "Painter.fbx"

    def convert(self, payload):
        self.fbx.write_bytes(payload)
        with tempfile.TemporaryDirectory(dir=self.root) as stage:
            with patch("subprocess.Popen", side_effect=AssertionError("external converter invoked")):
                data = self.bridge.paint_glb(self.fbx, Path(stage)).read_bytes()
        self.assertEqual(self.fbx.read_bytes(), payload)
        return decode(data)

    def test_static_binary_mesh_without_external_executables(self):
        for version in (7400, 7700):
            with self.subTest(version=version):
                doc, rows = self.convert(fixture(version))
                self.assertFalse(set(doc) & {"images", "textures", "animations", "skins"})
                self.assertEqual(doc["nodes"][0]["name"], "中文 Panel")
                self.assertEqual(doc["nodes"][0]["matrix"][12:15], [2.0, 3.0, 4.0])
                prims = {doc["materials"][p["material"]]["name"]: p for p in doc["meshes"][0]["primitives"]}
                self.assertEqual(set(prims), {"Swatch", "Second"})
                self.assertEqual(len(rows(prims["Second"]["indices"])), 6)
                self.assertEqual(len(rows(prims["Swatch"]["indices"])), 3)
                attr = prims["Swatch"]["attributes"]
                self.assertEqual(rows(attr["TEXCOORD_0"])[0], (1.25, 0.12425017356872559))
                self.assertEqual(rows(attr["NORMAL"])[0], (0, 1, 0))
                self.assertEqual(rows(attr["POSITION"])[1], (1, 0, 0))

    def test_material_connections_with_duplicate_display_names_remain_separate(self):
        doc, rows = self.convert(fixture(second="Swatch"))
        self.assertEqual([m["name"] for m in doc["materials"]], ["Swatch", "Swatch"])
        parts = doc["meshes"][0]["primitives"]
        self.assertEqual([p["material"] for p in parts], [0, 1])
        self.assertEqual([len(rows(p["indices"])) for p in parts], [6, 3])

    def test_only_zero_corner_normals_use_the_geometric_normal(self):
        doc, rows = self.convert(fixture(corner_normal=(0, 0, 0)))
        triangle = doc["meshes"][0]["primitives"][1]
        self.assertEqual(rows(triangle["attributes"]["NORMAL"]), [(0, 0, 1), (0, 1, 0), (0, 1, 0)])
        with self.assertRaisesRegex(ValueError, "法线无效"):
            self.convert(fixture(corner_normal=(float("nan"), 0, 0)))

    def test_no_normals_uses_geometric_normals(self):
        doc, rows = self.convert(fixture(normals=False))
        for prim in doc["meshes"][0]["primitives"]:
            self.assertEqual(set(rows(prim["attributes"]["NORMAL"])), {(0, 0, 1)})

    def test_reject_missing_uv_or_inconsistent_geometry(self):
        huge = bytearray(fixture())
        pos = huge.index(b"Verticesd") + len(b"Verticesd")
        struct.pack_into("<I", huge, pos, 0xffffffff)
        for payload in [b"not FBX", fixture()[:60], fixture(uv=False), fixture(bad_index=True), huge]:
            with self.assertRaisesRegex(ValueError, "Painter.fbx"):
                self.convert(payload)
