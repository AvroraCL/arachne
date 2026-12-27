"""Minimal GLB writer: enough of glTF 2.0 to exercise `primitive.extras.arachneFaceGroups`.

Arachne writes one u16 per triangle into `primitives[i].extras.arachneFaceGroups`
(workbench/console/native-paint/primitive_glb.rs): a quad `a,b,c,d` becomes
triangles `[a,b,d]` and `[b,c,d]`, both carrying the same group id. This writer
reproduces exactly that layout so fixtures match the real exporter, including the
triangulation order. `write_glb_scene` also emits several meshes, because Arachne
splits a scene into one glTF mesh per object and the importer keeps that split.
"""

import json
import struct

COMPONENT_FLOAT = 5126
COMPONENT_UINT16 = 5123
TARGET_ARRAY = 34962
TARGET_ELEMENT = 34963


def _pad(data, fill=b"\x00"):
    return data + fill * ((4 - len(data) % 4) % 4)


def quad_tris(a, b, c, d):
    """Same split as primitive_glb.rs: (a,b,d) and (b,c,d)."""
    return [(a, b, d), (b, c, d)]


def write_glb(path, primitives, name="Fixture"):
    """One mesh, several primitives: the shape Arachne uses per object."""
    return write_glb_scene(path, [dict(name=name, primitives=primitives)])


def write_glb_scene(path, meshes):
    """meshes: [{name, primitives: [{positions, uvs, normals?, tris, groups, material}]}]"""
    blob, views, accessors, packed = bytearray(), [], [], []
    top_material = 0
    for mesh in meshes:
        parts = []
        for primitive in mesh["primitives"]:
            positions = primitive["positions"]
            uvs = primitive.get("uvs") or [(0.0, 0.0)] * len(positions)
            normals = primitive.get("normals") or [(0.0, 0.0, 1.0)] * len(positions)
            tris = primitive["tris"]
            groups = primitive["groups"]
            # One entry per UV layer: TEXCOORD_0, TEXCOORD_1, ... Real assets carry
            # several (base colour plus lightmap or trim sheet), and the importer
            # makes one Blender UV layer per attribute.
            uv_layers = primitive.get("uv_layers") or [uvs]
            attributes = {}
            for key, values, kind, component, width in (
                [("POSITION", positions, "VEC3", COMPONENT_FLOAT, 3),
                 ("NORMAL", normals, "VEC3", COMPONENT_FLOAT, 3)]
                + [("TEXCOORD_%d" % index, layer, "VEC2", COMPONENT_FLOAT, 2)
                   for index, layer in enumerate(uv_layers)]
            ):
                offset = len(blob)
                flat = [float(item) for vector in values for item in vector[:width]]
                blob += struct.pack("<%df" % len(flat), *flat)
                blob += b"\x00" * ((4 - len(blob) % 4) % 4)
                views.append(dict(buffer=0, byteOffset=offset, byteLength=len(blob) - offset,
                                  target=TARGET_ARRAY))
                attributes[key] = len(accessors)
                accessors.append(dict(bufferView=len(views) - 1, componentType=component,
                                      count=len(values), type=kind))
            indices = [index for tri in tris for index in tri]
            offset = len(blob)
            blob += struct.pack("<%dH" % len(indices), *indices)
            blob += b"\x00" * ((4 - len(blob) % 4) % 4)
            views.append(dict(buffer=0, byteOffset=offset, byteLength=len(blob) - offset,
                              target=TARGET_ELEMENT))
            accessors.append(dict(bufferView=len(views) - 1, componentType=COMPONENT_UINT16,
                                  count=len(indices), type="SCALAR"))
            material = primitive.get("material", 0)
            top_material = max(top_material, material)
            parts.append(dict(attributes=attributes, indices=len(accessors) - 1,
                              material=material,
                              extras={"arachneFaceGroups": list(groups)}))
        packed.append(dict(name=mesh["name"], primitives=parts))
    document = dict(
        asset={"version": "2.0", "generator": "arachne quad fixture"},
        scene=0,
        scenes=[{"nodes": list(range(len(packed)))}],
        nodes=[{"mesh": index, "name": mesh["name"]} for index, mesh in enumerate(packed)],
        meshes=packed,
        materials=[{"name": "m%d" % i, "pbrMetallicRoughness": {"baseColorFactor": [0.8, 0.8, 0.8, 1]}}
                   for i in range(top_material + 1)],
        buffers=[{"byteLength": len(blob)}],
        bufferViews=views,
        accessors=accessors,
    )
    binary = _pad(bytes(blob))
    text = _pad(json.dumps(document, separators=(",", ":")).encode("utf8"), b" ")
    total = 12 + 8 + len(text) + 8 + len(binary)
    with open(path, "wb") as handle:
        handle.write(struct.pack("<III", 0x46546C67, 2, total))
        handle.write(struct.pack("<II", len(text), 0x4E4F534A))
        handle.write(text)
        handle.write(struct.pack("<II", len(binary), 0x004E4942))
        handle.write(binary)
    return path


def read_face_groups(path):
    """What a Blender-side reader needs: per primitive, the group id of each triangle."""
    with open(path, "rb") as handle:
        magic, version, _size, length, kind = struct.unpack("<4sIII4s", handle.read(20))
        if magic != b"glTF" or version != 2 or kind != b"JSON":
            raise ValueError("需要二进制 glTF 2.0 文件")
        document = json.loads(handle.read(length))
    primitives = []
    for mesh_id, mesh in enumerate(document.get("meshes", [])):
        for part in mesh.get("primitives", []):
            extras = part.get("extras") or {}
            groups = extras.get("arachneFaceGroups") if isinstance(extras, dict) else None
            indices = part.get("indices", part["attributes"]["POSITION"])
            count = document["accessors"][indices]["count"]
            primitives.append(dict(
                mesh=mesh.get("name", ""),
                mesh_index=mesh_id,
                material=part.get("material"),
                triangles=count // 3 if part.get("mode", 4) == 4 and count % 3 == 0 else None,
                groups=groups,
            ))
    return document, primitives


if __name__ == "__main__":
    import sys

    groups = read_face_groups(sys.argv[1])
    print(json.dumps(groups[1], ensure_ascii=False, indent=2))
