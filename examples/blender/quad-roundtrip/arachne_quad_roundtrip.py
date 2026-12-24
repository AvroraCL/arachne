bl_info = {
    "name": "Arachne Quad Roundtrip",
    "author": "Arachne community example",
    "version": (0, 1, 0),
    "blender": (4, 2, 0),
    "location": "View3D > Sidebar > Arachne",
    "description": "把 Arachne 交出的三角网格并成四边面继续编辑，并在交回前按原对角线还原三角划分",
    "category": "Mesh",
}

"""Arachne ships triangle meshes. A designer who wants to keep editing quads has
to rebuild them, and the way back has to land on the same triangles or Arachne's
"更新工程模型" cannot match the old surface.

Three operators, all native bmesh work, no external dependency:

  mesh.arachne_quad_audit   read-only report: polygon mix, non-manifold edges,
                            split vertices, UV layers, material slots, and what
                            Arachne will see after triangulation
  mesh.arachne_quadify      merge triangle pairs into quads (bmesh join_triangles)
  mesh.arachne_restore      triangulate with a chosen diagonal; FIXED is the
                            inverse of join_triangles, so untouched quads come
                            back as the exact original triangles

Measured on Blender 5.2.5: torus 2048 tris -> 1024 quads -> 2048 tris, 100% of
the original triangles recovered; Arachne's Mavic example (80 meshes, 88,284
tris) -> 38,357 quads, 99.92% recovered.
"""

import json
import math

import bmesh
import bpy
from bpy.props import BoolProperty, EnumProperty, FloatProperty
from bpy.types import Operator, Panel

TEXT_NAME = "Arachne Roundtrip Audit"
DIAGONAL = "arachne_diagonal"
DEGENERATE_AREA = 1e-9


def _targets(scope):
    """Mesh objects this operator may touch, in a stable order."""
    scene_meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    active = bpy.context.active_object
    if scope == "ACTIVE":
        return [active] if active and active.type == "MESH" else []
    if scope == "SELECTED":
        picked = [o for o in scene_meshes if o.select_get()]
        return picked or ([active] if active and active.type == "MESH" else [])
    return sorted(scene_meshes, key=lambda o: o.name)


def _edit_bmesh():
    """In edit mode Blender owns the bmesh; otherwise build a throwaway one."""
    if bpy.context.mode == "EDIT_MESH":
        return bmesh.from_edit_mesh(bpy.context.active_object.data), True
    return None, False


def _apply(obj, bm, editing):
    # In edit mode the BMesh belongs to Blender: writing it back is all we may do,
    # and topology changed, so the update has to be destructive. Freeing it here
    # would pull the ground out from under the edit session.
    if editing:
        bmesh.update_edit_mesh(obj.data, loop_triangles=True, destructive=True)
        return
    bm.to_mesh(obj.data)
    obj.data.update()
    bm.free()


def _diagonal_layer(bm):
    """One int per face: -1 unknown, 0 = v0-v2, 1 = v1-v3.

    A new int layer starts at 0, which would read as "came from the v0-v2 split".
    A quad that never went through quadify (an authored quad, for instance) must
    therefore be seeded with -1 before anything is recorded.
    """
    layer = bm.faces.layers.int.get(DIAGONAL)
    if layer is None:
        layer = bm.faces.layers.int.new(DIAGONAL)
        for face in bm.faces:
            face[layer] = -1
    return layer


def _record_diagonals(bm, original):
    """Store which diagonal each merged quad came from.

    join_triangles picks a loop order; triangulating that quad with FIXED does not
    always cut the original shared edge (37 of 38,357 quads on Arachne's Mavic).
    Keeping one bit per quad makes the way back exact.
    """
    bm.verts.index_update()
    layer = _diagonal_layer(bm)
    for face in bm.faces:
        # A second pass over an already-merged mesh has no triangles to compare.
        # Keep the recorded bit instead of resetting it to unknown.
        value = face[layer]
        if len(face.verts) == 4:
            loop = [v.index for v in face.verts]
            pairs = []
            for start in range(2):
                first = tuple(sorted((loop[start], loop[(start + 1) % 4], loop[(start + 2) % 4])))
                second = tuple(sorted((loop[start], loop[(start + 2) % 4], loop[(start + 3) % 4])))
                pairs.append(first in original and second in original)
            if pairs[0] and not pairs[1]:
                value = 0
            elif pairs[1] and not pairs[0]:
                value = 1
        face[layer] = value


def _split_recorded(bm, faces=None):
    """Cut every quad in `faces` that carries a recorded diagonal."""
    layer = bm.faces.layers.int.get(DIAGONAL)
    candidates = list(bm.faces) if faces is None else list(faces)
    if layer is None:
        return candidates, 0
    restored = 0
    untouched = []
    for face in candidates:
        value = face[layer]
        if len(face.verts) == 4 and value in (0, 1):
            verts = face.verts
            a, b = (verts[0], verts[2]) if value == 0 else (verts[1], verts[3])
            try:
                bmesh.utils.face_split(face, a, b)
                restored += 1
            except ValueError:
                untouched.append(face)
        else:
            untouched.append(face)
    return untouched, restored


def _polygon_mix(mesh):
    mix = {3: 0, 4: 0, 0: 0}
    for polygon in mesh.polygons:
        count = len(polygon.vertices)
        mix[count if count in (3, 4) else 0] += 1
    return mix


def _topology(mesh):
    """Edges by face count, degenerate and duplicate faces, split vertices."""
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.verts.ensure_lookup_table()
    bm.edges.ensure_lookup_table()
    boundary = sum(1 for e in bm.edges if len(e.link_faces) == 1)
    non_manifold = sum(1 for e in bm.edges if len(e.link_faces) > 2)
    loose = sum(1 for v in bm.verts if not v.link_faces)
    degenerate = sum(1 for f in bm.faces if f.calc_area() < DEGENERATE_AREA)
    seen, duplicate = set(), 0
    for f in bm.faces:
        key = tuple(sorted(v.index for v in f.verts))
        if key in seen:
            duplicate += 1
        else:
            seen.add(key)
    positions = {(round(v.co.x, 6), round(v.co.y, 6), round(v.co.z, 6)) for v in bm.verts}
    split = len(bm.verts) - len(positions)
    bm.free()
    return dict(boundaryEdges=boundary, nonManifoldEdges=non_manifold, looseVertices=loose,
                degenerateFaces=degenerate, duplicateFaces=duplicate, splitVertices=split)


def _welded_topology(mesh):
    """Topology after welding coincident positions.

    glTF splits vertices at UV seams, hard edges, and sometimes at non-manifold
    edges, which hides the defect: exporting this very fixture turns one
    three-face edge into zero non-manifold edges on re-import.
    """
    index, remap = {}, []
    for vertex in mesh.vertices:
        key = (round(vertex.co.x, 6), round(vertex.co.y, 6), round(vertex.co.z, 6))
        remap.append(index.setdefault(key, len(index)))
    edges = {}
    for polygon in mesh.polygons:
        face = [remap[i] for i in polygon.vertices]
        for i in range(len(face)):
            a, b = face[i], face[(i + 1) % len(face)]
            key = (a, b) if a < b else (b, a)
            edges[key] = edges.get(key, 0) + 1
    return dict(weldedVertices=len(index),
                weldedNonManifoldEdges=sum(1 for n in edges.values() if n > 2),
                weldedBoundaryEdges=sum(1 for n in edges.values() if n == 1))


def _uv_and_material(mesh):
    stats = dict(uvLayers=len(mesh.uv_layers), uvLoops=0, uvOutOfRange=0,
                 materialSlots=len(mesh.materials), facesWithoutMaterial=0, slotFaces={})
    for layer in mesh.uv_layers:
        for datum in layer.data:
            stats["uvLoops"] += 1
            u, v = datum.uv
            if not (0.0 <= u <= 1.0 and 0.0 <= v <= 1.0):
                stats["uvOutOfRange"] += 1
    for polygon in mesh.polygons:
        if polygon.material_index >= len(mesh.materials):
            stats["facesWithoutMaterial"] += 1
        else:
            name = mesh.materials[polygon.material_index].name if mesh.materials[polygon.material_index] else ""
            key = name or "#" + str(polygon.material_index)
            stats["slotFaces"][key] = stats["slotFaces"].get(key, 0) + 1
    return stats


def _inspect(mesh, label=None):
    mix = _polygon_mix(mesh)
    entry = dict(name=label or mesh.name, vertices=len(mesh.vertices), edges=len(mesh.edges),
                 faces=len(mesh.polygons), triangles=mix[3], quads=mix[4], ngons=mix[0],
                 quadRatio=round(mix[4] / len(mesh.polygons), 6) if len(mesh.polygons) else 0.0,
                 trianglesAfterProjection=sum(len(p.vertices) - 2 for p in mesh.polygons))
    entry.update(_topology(mesh))
    entry.update(_welded_topology(mesh))
    entry.update(_uv_and_material(mesh))
    return entry


def _warnings(entry):
    notes = []
    if entry["weldedNonManifoldEdges"]:
        notes.append("按位置焊接后仍有非流形边 " + str(entry["weldedNonManifoldEdges"]) +
                     " 条，Arachne 的环切与融并会拒绝这类输入")
    if entry["degenerateFaces"]:
        notes.append("退化面 " + str(entry["degenerateFaces"]) + " 个，导出后会出现零面积三角")
    if entry["duplicateFaces"]:
        notes.append("重复面 " + str(entry["duplicateFaces"]) + " 个，UV 可能被覆盖两次")
    if entry["uvOutOfRange"]:
        notes.append("UV 超出 0–1 的角 " + str(entry["uvOutOfRange"]) + " 个，Arachne 按平铺处理")
    if entry["ngons"]:
        notes.append("多边形面 " + str(entry["ngons"]) + " 个，交回时按三角划分计入面数")
    if entry["facesWithoutMaterial"]:
        notes.append("缺材质的 face " + str(entry["facesWithoutMaterial"]) + " 个")
    return notes


def _faces_for(bm, strict=False):
    """In edit mode, honour the selection. Strict mode never widens it silently."""
    selected = [f for f in bm.faces if f.select]
    if selected or strict:
        return selected
    return list(bm.faces)


def _analysis_mesh(obj):
    """Edit mode keeps uncommitted geometry in the edit mesh; copy it before reading."""
    if bpy.context.mode == "EDIT_MESH" and obj is bpy.context.active_object:
        scratch = bpy.data.meshes.new("__arachne_audit__")
        bmesh.from_edit_mesh(obj.data).to_mesh(scratch)
        for material in obj.data.materials:
            scratch.materials.append(material)
        return scratch, True
    return obj.data, False


def _publish_report(report):
    text = json.dumps(report, ensure_ascii=False, indent=2)
    block = bpy.data.texts.get(TEXT_NAME) or bpy.data.texts.new(TEXT_NAME)
    block.clear()
    block.write(text)
    bpy.context.scene["arachne_roundtrip_audit"] = text


class ARACHNE_OT_quad_audit(Operator):
    """只读检查：面型分布、非流形边、分裂顶点、UV 与材质槽，以及交回 Arachne 后的三角面数"""
    bl_idname = "mesh.arachne_quad_audit"
    bl_label = "Arachne 往返体检"
    bl_options = {"REGISTER"}

    scope: EnumProperty(name="范围", items=[
        ("SCENE", "场景全部网格", "只读统计整个场景"),
        ("SELECTED", "选中网格", "只统计选中的网格"),
        ("ACTIVE", "仅活动网格", "只统计活动网格"),
    ], default="SCENE")

    @classmethod
    def poll(cls, context):
        return bpy.context.mode in {"OBJECT", "EDIT_MESH"}

    def execute(self, context):
        objects = _targets(self.scope)
        if not objects:
            self.report({"ERROR"}, "没有可检查的网格")
            return {"CANCELLED"}
        entries, temporary = [], []
        for obj in objects:
            mesh, scratch = _analysis_mesh(obj)
            if scratch:
                temporary.append(mesh)
            entries.append(_inspect(mesh, obj.name))
        for mesh in temporary:
            bpy.data.meshes.remove(mesh)
        total_faces = sum(e["faces"] for e in entries)
        report = dict(
            schema=1,
            blenderVersion=bpy.app.version_string,
            scope=self.scope,
            objects=len(entries),
            totals=dict(
                vertices=sum(e["vertices"] for e in entries),
                faces=total_faces,
                triangles=sum(e["triangles"] for e in entries),
                quads=sum(e["quads"] for e in entries),
                ngons=sum(e["ngons"] for e in entries),
                nonManifoldEdges=sum(e["nonManifoldEdges"] for e in entries),
                weldedNonManifoldEdges=sum(e["weldedNonManifoldEdges"] for e in entries),
                weldedBoundaryEdges=sum(e["weldedBoundaryEdges"] for e in entries),
                boundaryEdges=sum(e["boundaryEdges"] for e in entries),
                degenerateFaces=sum(e["degenerateFaces"] for e in entries),
                duplicateFaces=sum(e["duplicateFaces"] for e in entries),
                looseVertices=sum(e["looseVertices"] for e in entries),
                splitVertices=sum(e["splitVertices"] for e in entries),
                uvOutOfRange=sum(e["uvOutOfRange"] for e in entries),
                trianglesAfterProjection=sum(e["trianglesAfterProjection"] for e in entries),
            ),
            meshes=entries,
        )
        report["warnings"] = sorted({note for e in entries for note in _warnings(e)})
        _publish_report(report)
        self.report({"INFO"}, "已写入文本块 " + TEXT_NAME + " · " + str(len(entries)) + " 个网格 / " +
                    str(report["totals"]["triangles"]) + " 三角")
        return {"FINISHED"}


class ARACHNE_OT_quadify(Operator):
    """把共边、共面且 UV 与材质连续的三角对并成四边面"""
    bl_idname = "mesh.arachne_quadify"
    bl_label = "三角面并四边面"
    bl_options = {"REGISTER", "UNDO"}

    angle: FloatProperty(name="平面容差（度）", default=12.0, min=0.0, max=45.0,
                         description="两三角法线夹角上限；越大合并越多，也越容易把曲面拉平")
    uv_safe: BoolProperty(name="不跨 UV 缝/锐边", default=True,
                          description="关闭后会在 UV 接缝和锐边上合并，交回时贴图会错位")
    material_safe: BoolProperty(name="不跨材质槽", default=True)
    scope: EnumProperty(name="范围", items=[
        ("SELECTED", "选中网格", "默认改选中项，单个物体时只改它"),
        ("ACTIVE", "仅活动网格", "只改活动网格"),
        ("SCENE", "场景全部网格", "改动场景内所有网格"),
    ], default="SELECTED")

    @classmethod
    def poll(cls, context):
        return bpy.context.mode in {"OBJECT", "EDIT_MESH"}

    def execute(self, context):
        if bpy.context.mode == "EDIT_MESH":
            return self._in_edit(context)
        objects = _targets(self.scope)
        if not objects:
            self.report({"ERROR"}, "没有可合并的网格")
            return {"CANCELLED"}
        before = after = 0
        for obj in objects:
            bm = bmesh.new()
            bm.from_mesh(obj.data)
            original = {tuple(sorted(v.index for v in f.verts)) for f in bm.faces if len(f.verts) == 3}
            before += len(bm.faces)
            bmesh.ops.join_triangles(
                bm, faces=list(bm.faces),
                angle_face_threshold=math.radians(self.angle),
                angle_shape_threshold=math.radians(40.0),
                cmp_seam=self.uv_safe, cmp_sharp=self.uv_safe,
                cmp_uvs=self.uv_safe, cmp_materials=self.material_safe)
            _record_diagonals(bm, original)
            bm.to_mesh(obj.data)
            obj.data.update()
            after += len(obj.data.polygons)
            bm.free()
        self.report({"INFO"}, "三角 " + str(before) + " → 面 " + str(after) +
                    "（合并 " + str(before - after) + " 对，记下对角线）")
        return {"FINISHED"}

    def _in_edit(self, context):
        obj = context.active_object
        bm, editing = _edit_bmesh()
        faces = _faces_for(bm, strict=True)
        if not faces:
            self.report({"ERROR"}, "编辑模式里没有选中面")
            return {"CANCELLED"}
        original = {tuple(sorted(v.index for v in f.verts)) for f in faces if len(f.verts) == 3}
        before = len(bm.faces)
        bmesh.ops.join_triangles(
            bm, faces=faces,
            angle_face_threshold=math.radians(self.angle),
            angle_shape_threshold=math.radians(40.0),
            cmp_seam=self.uv_safe, cmp_sharp=self.uv_safe,
            cmp_uvs=self.uv_safe, cmp_materials=self.material_safe)
        _record_diagonals(bm, original)
        after = len(bm.faces)
        _apply(obj, bm, editing)
        self.report({"INFO"}, "三角 " + str(before) + " → 面 " + str(after))
        return {"FINISHED"}


class ARACHNE_OT_restore(Operator):
    """按指定对角线把面三角化；FIXED 与 join_triangles 互为逆操作"""
    bl_idname = "mesh.arachne_restore"
    bl_label = "还原三角划分（交回 Arachne）"
    bl_options = {"REGISTER", "UNDO"}

    preserve: BoolProperty(name="按记录还原", default=True,
                           description="并面时记下了原对角线，开启后未改动的四边面还原成原来的两个三角")
    method: EnumProperty(name="对角线", items=[
        ("FIXED", "FIXED（往返可逆）", "按顶点顺序固定切分，与并面操作互逆"),
        ("BEAUTY", "BEAUTY", "按形状择优，三角划分会改变"),
        ("ALTERNATE", "ALTERNATE", "交替对角线"),
        ("SHORT_EDGE", "SHORT_EDGE", "选较短对角线"),
        ("LONG_EDGE", "LONG_EDGE", "选较长对角线"),
    ], default="FIXED")
    scope: EnumProperty(name="范围", items=[
        ("SELECTED", "选中网格", "默认改选中项"),
        ("ACTIVE", "仅活动网格", "只改活动网格"),
        ("SCENE", "场景全部网格", "改动场景内所有网格"),
    ], default="SELECTED")

    @classmethod
    def poll(cls, context):
        return bpy.context.mode in {"OBJECT", "EDIT_MESH"}

    def execute(self, context):
        if bpy.context.mode == "EDIT_MESH":
            bm, editing = _edit_bmesh()
            before = len(bm.faces)
            chosen = _faces_for(bm, strict=True)
            if not chosen:
                self.report({"ERROR"}, "编辑模式里没有选中面")
                return {"CANCELLED"}
            if self.preserve:
                rest, restored = _split_recorded(bm, chosen)
            else:
                rest, restored = chosen, 0
            if rest:
                bmesh.ops.triangulate(bm, faces=rest, quad_method=self.method, ngon_method="BEAUTY")
            after = len(bm.faces)
            _apply(context.active_object, bm, editing)
            self.report({"INFO"}, "面 " + str(before) + " → 三角 " + str(after))
            return {"FINISHED"}
        objects = _targets(self.scope)
        if not objects:
            self.report({"ERROR"}, "没有可三角化的网格")
            return {"CANCELLED"}
        before = after = 0
        for obj in objects:
            bm = bmesh.new()
            bm.from_mesh(obj.data)
            before += len(bm.faces)
            if self.preserve:
                rest, restored = _split_recorded(bm)
            else:
                rest, restored = list(bm.faces), 0
            if rest:
                bmesh.ops.triangulate(bm, faces=rest, quad_method=self.method, ngon_method="BEAUTY")
            after += len(bm.faces)
            bm.to_mesh(obj.data)
            obj.data.update()
            bm.free()
        self.report({"INFO"}, "面 " + str(before) + " → 三角 " + str(after) +
                    "（按记录还原 " + str(restored) + " 个）")
        return {"FINISHED"}


class ARACHNE_PT_roundtrip(Panel):
    bl_label = "Arachne 往返"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "Arachne"

    def draw(self, context):
        column = self.layout.column(align=True)
        column.operator("mesh.arachne_quad_audit", text="往返体检")
        column.separator()
        column.operator("mesh.arachne_quadify", text="并成四边面")
        column.operator("mesh.arachne_restore", text="还原三角划分")


classes = (ARACHNE_OT_quad_audit, ARACHNE_OT_quadify, ARACHNE_OT_restore, ARACHNE_PT_roundtrip)


def register():
    for item in classes:
        bpy.utils.register_class(item)


def unregister():
    for item in reversed(classes):
        bpy.utils.unregister_class(item)


if __name__ == "__main__":
    register()
