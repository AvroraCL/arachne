"""Bind source indices to Blender data blocks without matching display names.

Blender names objects after nodes and gives each mesh local material slots.
Import a temporary copy tagged in mesh and material extras so that duplicate
names and instanced geometry never cause a join on the wrong mesh.
"""
import json
import shutil
import struct
import tempfile
from pathlib import Path

import bpy


def _tagged_copy(source, target, document, key):
    for table in ("meshes", "materials"):
        for index, item in enumerate(document.get(table, [])):
            extras = item.setdefault("extras", {})
            if not isinstance(extras, dict):
                raise ValueError("网格或材质附加信息不是对象，无法安全匹配面组")
            extras[key] = index
    header = json.dumps(document, ensure_ascii=False, separators=(",", ":")).encode()
    header += b" " * (-len(header) % 4)
    with open(source, "rb") as old, open(target, "xb") as out:
        magic, version, size, length, kind = struct.unpack("<4sIII4s", old.read(20))
        if size != Path(source).stat().st_size:
            raise ValueError("GLB 文件长度不符")
        out.write(struct.pack("<4sIII4s", magic, version, size - length + len(header), len(header), kind))
        out.write(header)
        old.seek(length, 1)
        shutil.copyfileobj(old, out, length=1024 * 1024)


def import_slots(source, document):
    tables = ("meshes", "materials")
    key = "arachne_import_slot"
    while any(key in (item.get("extras") or {}) for table in tables for item in document.get(table, [])
              if isinstance(item.get("extras"), dict)):
        key += "_"
    if any(item.get("uri") and not item["uri"].startswith("data:")
           for table in ("buffers", "images") for item in document.get(table, [])):
        raise ValueError("面组还原需要内嵌缓冲区和贴图的 GLB")
    meshes, materials = {}, {}
    with tempfile.TemporaryDirectory(prefix="arachne-quads-") as folder:
        target = Path(folder) / Path(source).name
        _tagged_copy(source, target, document, key)
        if "FINISHED" not in bpy.ops.import_scene.gltf(filepath=str(target), merge_vertices=False):
            raise ValueError("Blender 未能导入 GLB")
        for data, ids in ((bpy.data.meshes, meshes), (bpy.data.materials, materials)):
            for item in data:
                if key in item:
                    ids[item] = item[key]
                    del item[key]
    return meshes, materials
