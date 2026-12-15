"""Host-controlled output profiles for explicitly supported bundled exporters."""

from contextlib import contextmanager, nullcontext
from pathlib import Path

import bpy

from operators import InvalidRequest


@contextmanager
def geometry_only():
    """Export evaluated copies with neutral names, no material/image links or custom object properties."""
    active = bpy.context.view_layer.objects.active
    selected = list(bpy.context.selected_objects)
    sources = [obj for obj in selected if obj.type == "MESH" and obj.data.polygons]
    if not sources:
        raise InvalidRequest("几何导出需要至少一个选中且有面的网格")
    if sum(len(obj.data.loops) for obj in sources) > 3000000:
        raise InvalidRequest("几何导出超过 300 万个面角")
    temporary = []
    graph = bpy.context.evaluated_depsgraph_get()
    try:
        bpy.ops.object.select_all(action="DESELECT")
        for index, source in enumerate(sources):
            mesh = bpy.data.meshes.new_from_object(source.evaluated_get(graph))
            mesh.materials.clear()
            mesh.name = "Mesh_" + str(index)
            clone = bpy.data.objects.new("Object_" + str(index), mesh)
            temporary.append((clone, mesh))
            bpy.context.scene.collection.objects.link(clone)
            clone.matrix_world = source.matrix_world
            clone.select_set(True)
        bpy.context.view_layer.objects.active = temporary[0][0]
        bpy.context.view_layer.update()
        yield
    finally:
        for clone, mesh in temporary:
            bpy.data.objects.remove(clone, do_unlink=True)
            bpy.data.meshes.remove(mesh)
        for obj in selected:
            obj.select_set(True)
        bpy.context.view_layer.objects.active = active


def export(op, profile):
    if bpy.context.mode != "OBJECT":
        raise InvalidRequest("此导出操作需要物体模式")
    scene = bpy.context.scene
    active = bpy.context.active_object
    kind = profile["kind"]
    if kind == "points" and (not active or active.type != "MESH" or not 0 < len(active.data.vertices) <= 200000):
        raise InvalidRequest("点缓存需要含 1 至 200000 个顶点的活动网格")
    target = Path("export").resolve()
    target.mkdir()
    file = target / profile["file"]
    options = dict(profile["options"])
    if "object_types" in options:
        options["object_types"] = set(options["object_types"])
    original = scene.frame_start, scene.frame_end, scene.frame_current
    try:
        if kind == "transform":
            scene.frame_start, scene.frame_end = 1, 24
        with geometry_only() if kind == "geometry" else nullcontext():
            outcome = op("EXEC_DEFAULT", filepath=str(file), **options)
    finally:
        if kind in {"transform", "points", "skeleton"}:
            scene.frame_start, scene.frame_end = original[:2]
            scene.frame_set(original[2])
    if "FINISHED" not in outcome or list(target.iterdir()) != [file] or not file.is_file() or file.is_symlink():
        raise InvalidRequest("导出插件未产生预期的单一文件")
    file.rename(Path.cwd() / file.name)
    return outcome
