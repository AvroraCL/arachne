"""Blender subprocess for painting only. Preserve UVs, slot names and transforms."""

import sys

import bpy


def convert(source, destination):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    result = bpy.ops.import_scene.fbx(filepath=source, use_image_search=False, use_anim=False)
    if "FINISHED" not in result:
        raise RuntimeError("无法读取 Painter.fbx")
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == "MESH" and obj.data.polygons]
    if not meshes or any(not obj.data.uv_layers.active for obj in meshes):
        raise ValueError("Painter.fbx 没有可绘制的网格或缺少 UV")
    # FBX files can reference missing external JPGs. Only the user's Painter
    # maps should supply texture data. Keep distinct materials even if empty.
    for material in bpy.data.materials:
        if material.node_tree:
            material.node_tree.nodes.clear()
    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        obj.select_set(True)
    result = bpy.ops.export_scene.gltf(
        filepath=destination, export_format="GLB", use_selection=True,
        export_texcoords=True, export_normals=True, export_materials="EXPORT",
        export_animations=False, export_skins=False, export_morph=False,
    )
    if "FINISHED" not in result:
        raise RuntimeError("无法生成临时 GLB")


if __name__ == "__main__":
    convert(*sys.argv[sys.argv.index("--") + 1:])
