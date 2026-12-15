"""Exercise independent read-back without Blender, the project or an active server."""
import hashlib
import json
import math
from pathlib import Path
import struct
import tempfile
import unittest

from glb_metrics import inspect_glb


def fixture(points, triangles, *, node=None, uri=None, bad_stride=None):
    binary = b"".join(struct.pack("<3fI", *p, 0) for p in points)
    indexes = b"".join(struct.pack("<3H", *f) for f in triangles)
    total = len(binary) + len(indexes)
    doc = dict(asset={"version": "2.0"}, scene=0, scenes=[{"nodes": [0]}], nodes=[dict(mesh=0, **(node or {}))],
               meshes=[dict(primitives=[dict(attributes={"POSITION": 0}, indices=1)])],
               accessors=[dict(bufferView=0, componentType=5126, type="VEC3", count=len(points)),
                          dict(bufferView=1, componentType=5123, type="SCALAR", count=len(triangles)*3)],
               bufferViews=[dict(buffer=0, byteLength=len(binary), byteStride=bad_stride or 16),
                            dict(buffer=0, byteOffset=len(binary), byteLength=len(indexes))],
               buffers=[dict(byteLength=total)])
    if uri:
        doc["buffers"][0]["uri"] = uri
    block = json.dumps(doc).encode()
    block += b" " * (-len(block) % 4)
    payload = binary + indexes + b"\0" * (-total % 4)
    return (struct.pack("<4sIII4s", b"glTF", 2, 28+len(block)+len(payload), len(block), b"JSON") +
            block + struct.pack("<I4s", len(payload), b"BIN\0") + payload)


class Metrics(unittest.TestCase):
    def inspect(self, payload, override=None):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "result.glb"
            path.write_bytes(payload)
            return inspect_glb(path, override or hashlib.sha256(payload).hexdigest())

    def test_indexed_stride_and_scene_transform(self):
        payload = fixture([(0, 0, 0), (1, 0, 0), (0, 1, 0), (0, 0, 1)],
                          [(0, 1, 2), (0, 3, 1), (1, 3, 2), (2, 3, 0)],
                          node={"scale": [4, 2, 3], "translation": [1, 2, 0]})
        result = self.inspect(payload)
        self.assertEqual(result["size_xyz"], [4, 2, 3])
        self.assertEqual(result["min_xyz"], [1, 2, 0])
        self.assertEqual(result["triangles"], 4)
        self.assertEqual(result["positions"], 4)
        self.assertEqual(result["nonmanifold_edges"], 0)
        self.assertTrue(result["read_back"])

    def test_round_features_and_open_surface(self):
        count = 9
        ring = [(math.sin(math.tau*i/count), 1.5, math.cos(math.tau*i/count)) for i in range(count)]
        data = fixture([(0, 1.5, 0), *ring], [(0, 1+i, 1+(i+1) % count) for i in range(count)])
        result = self.inspect(data)
        self.assertEqual(result["nonmanifold_edges"], count)
        self.assertEqual(result["rings_y"][-1], [1.5, 1.0, count, count])

    def test_degenerate_and_coincident_faces_are_diagnosed(self):
        pts = [(0, 0, 0), (1, 0, 0), (2, 0, 0), (1, 1, 1)]
        result = self.inspect(fixture(pts, [(0, 1, 2)]))
        self.assertEqual(result["degenerate_triangles"], 1)
        repeated = self.inspect(fixture(pts, [(0, 1, 3), (0, 1, 3)]))
        self.assertEqual(repeated["duplicate_triangles"], 1)
        self.assertEqual(repeated["winding_conflicts"], 3)
        self.assertEqual(repeated["boundary_edges"], 0)

    def test_no_external_uris_wrong_digest_or_bad_geometry(self):
        pts = [(0, 0, 0), (0, 1, 0), (1, 0, 1)]
        for data in (b"bad", fixture(pts, [(1, 2, 45)]), fixture(pts, [(0, 1, 2)], uri="https://example.invalid/"),
                     fixture(pts, [(0, 1, 2)], bad_stride=5), fixture([(float('nan'), 0, 0), *pts], [(0, 1, 2)])):
            with self.subTest(size=len(data)):
                self.assertFalse(self.inspect(data)["read_back"])
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            self.inspect(fixture(pts, [(0, 1, 2)]), "0" * 64)


if __name__ == "__main__":
    unittest.main()
