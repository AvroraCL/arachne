"""Scene setup and export in a fresh, non-interactive Blender process."""

from array import array
from contextlib import contextmanager
from hashlib import sha256
from pathlib import Path

import bpy

from exports import export
from operators import EXPORTS, InvalidRequest


def add_camera():
    bpy.ops.object.camera_add(location=(4, -6, 4))
    camera = bpy.context.object
    camera.rotation_euler = (-camera.location).to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.camera = camera


def prepare(context, module):
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    scene = context["scene"]
    if scene == "input":
        result = bpy.ops.import_scene.gltf(filepath=str(Path("input.glb").resolve()))
        if "FINISHED" not in result:
            raise InvalidRequest("Blender 无法导入输入 GLB")
    elif scene == "ring":
        mesh = bpy.data.meshes.new("Irregular ring")
        vertices = [(1.4, 0, 0), (0.7, 0.8, 0), (0, 1.1, 0), (-0.6, 0.6, 0),
                    (-1.2, 0, 0), (-0.7, -0.6, 0), (0, -1.1, 0), (0.9, -0.7, 0)]
        mesh.from_pydata(vertices, [], [list(range(len(vertices)))])
        bpy.context.collection.objects.link(bpy.data.objects.new("Ring", mesh))
    elif scene == "metarig":
        bpy.ops.object.armature_basic_human_metarig_add()
    elif scene == "armature":
        bpy.ops.object.armature_add()
        if module in {"pose_library", "io_anim_bvh"}:
            bone = bpy.context.object.pose.bones[0]
            bone.rotation_mode = "XYZ"
            bone.rotation_euler.z = 0.3
            bone.keyframe_insert(data_path="rotation_euler", frame=1)
            if module == "io_anim_bvh":
                bone.rotation_euler.z = -0.3
                bone.keyframe_insert(data_path="rotation_euler", frame=24)
                bpy.context.scene.frame_set(1)
    elif scene == "curves":
        for i in range(2):
            bpy.ops.curve.primitive_bezier_curve_add()
            bpy.ops.object.mode_set(mode="EDIT")
            bpy.ops.curve.select_all(action="SELECT")
            bpy.ops.curve.subdivide(number_cuts=3)
            bpy.ops.object.mode_set(mode="OBJECT")
            for point in bpy.context.object.data.splines[0].bezier_points:
                point.co.z += i * (0.8 + 0.2 * point.co.x)
    elif scene in {"cube", "pair", "camera"}:
        bpy.ops.mesh.primitive_cube_add()
        if scene == "pair":
            bpy.ops.mesh.primitive_cube_add(size=1.5, location=(0.8, 0.45, 0.3))
        if scene == "camera":
            add_camera()
        if module == "space_view3d_modifier_tools" and scene == "cube":
            bpy.context.object.modifiers.new("Bevel", "BEVEL").width = 0.15
    if module in {"camera_turnaround", "lighting_tri_lights"} and scene == "input" and not bpy.context.scene.camera:
        add_camera()
    bpy.context.view_layer.update()
    bpy.ops.object.select_all(action="DESELECT")
    objects = sorted(bpy.context.scene.objects, key=lambda obj: (obj.type != "MESH", obj.name))
    index = context.get("activeIndex", 0)
    if (context["mode"] == "POSE" or module == "io_anim_bvh") and "activeIndex" not in context:
        index = next((i for i, obj in enumerate(objects) if obj.type == "ARMATURE"), 0)
    if objects:
        if index >= len(objects):
            raise InvalidRequest("活动物体编号超出场景范围")
        active = objects[index]
        bpy.context.view_layer.objects.active = active
        if context.get("selection") == "all":
            for obj in objects:
                obj.select_set(True)
        active.select_set(True)
        if module in {"node_wrangler", "node_arrange", "cycles"}:
            if not hasattr(active.data, "materials"):
                raise InvalidRequest("需要可附加材质的活动物体")
            if not active.active_material:
                active.data.materials.append(bpy.data.materials.new("Material"))
        if module in {"node_wrangler", "node_arrange"}:
            active.active_material.use_nodes = True
            for node in active.active_material.node_tree.nodes:
                node.select = True
    elif index or scene == "input":
        raise InvalidRequest("没有可选的场景物体")


def enter_mode(context):
    mode = context["mode"]
    obj = bpy.context.active_object
    if mode == "OBJECT":
        return
    if mode == "POSE":
        if not obj or obj.type != "ARMATURE":
            raise InvalidRequest("姿态操作需要活动骨架")
        bpy.ops.object.mode_set(mode="POSE")
        bpy.ops.pose.select_all(action="SELECT")
        return
    if mode == "EDIT_CURVE":
        if not obj or obj.type != "CURVE":
            raise InvalidRequest("曲线编辑需要活动曲线")
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.curve.select_all(action="SELECT")
        return
    if not obj or obj.type != "MESH":
        raise InvalidRequest("编辑操作需要活动网格物体")
    subset = context.get("vertices")
    if subset and max(subset) >= len(obj.data.vertices):
        raise InvalidRequest("顶点编号超出活动网格的范围")
    if subset:
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="DESELECT")
        bpy.ops.object.mode_set(mode="OBJECT")
        for i in subset:
            obj.data.vertices[i].select = True
    bpy.ops.object.mode_set(mode="EDIT")
    if not subset:
        bpy.ops.mesh.select_all(action="SELECT")


@contextmanager
def editor(module):
    # Background Blender can have an in-memory screen even without a visible window.
    if module == "cycles":
        with bpy.context.temp_override(material=bpy.context.active_object.active_material):
            yield
        return
    if module not in {"node_wrangler", "node_arrange", "add_curve_extra_objects", "measureit", "lighting_tri_lights"}:
        yield
        return
    screen = bpy.context.screen
    area = next((a for a in screen.areas if a.type == "VIEW_3D"), None) if screen else None
    nodes = module in {"node_wrangler", "node_arrange"}
    if not area or not hasattr(bpy.context, "temp_override"):
        if nodes:
            raise InvalidRequest("当前 Blender 无法在后台建立节点编辑器上下文")
        yield
        return
    if nodes:
        area.type = "NODE_EDITOR"
        space = area.spaces.active
        space.tree_type = "ShaderNodeTree"
        space.pin = True
        space.node_tree = bpy.context.active_object.active_material.node_tree
    if module == "lighting_tri_lights":
        area.spaces.active.camera = bpy.context.scene.camera
    region = next(r for r in area.regions if r.type == "WINDOW")
    with bpy.context.temp_override(area=area, region=region):
        yield


def stats():
    bpy.context.view_layer.update()
    objects = list(bpy.context.scene.objects)
    result = dict(objects=len(objects), meshes=0, vertices=0, edges=0, faces=0,
                  uvLayers=0, armatures=0, bones=0, curves=0, nodes=0, modifiers=0)
    result.update(
        collections=len(bpy.data.collections), markers=len(bpy.context.scene.timeline_markers),
        cameras=sum(o.type == "CAMERA" for o in objects), wireframeObjects=sum(o.show_wire for o in objects),
        shapeKeys=sum(len(key.key_blocks) for key in bpy.data.shape_keys),
        keyframes=sum(len(fc.keyframe_points) for action in bpy.data.actions for fc in getattr(action, "fcurves", ())),
        poseAssets=sum(bool(getattr(action, "asset_data", None)) for action in bpy.data.actions),
        selectionSets=sum(len(getattr(o, "selection_sets", ())) for o in objects),
        colorRules=len(getattr(bpy.context.scene, "color_rules", ())),
        measurements=sum(group.measureit_num for o in objects for group in getattr(o, "MeasureGenerator", ())),
        lights=sum(o.type == "LIGHT" for o in objects), materialSlots=sum(len(o.material_slots) for o in objects),
        worldNodes=sum(len(w.node_tree.nodes) for w in bpy.data.worlds if w.node_tree),
    )
    digest = sha256()

    def collect(items, key, kind, size):
        values = array(kind, [0]) * (size * len(items))
        items.foreach_get(key, values)
        digest.update(values)

    for obj in sorted(objects, key=lambda o: o.name):
        digest.update(repr((obj.type, obj.name, [tuple(row) for row in obj.matrix_world])).encode())
        result["modifiers"] += len(obj.modifiers)
        if obj.type == "MESH":
            data = obj.data
            result["meshes"] += 1
            result["vertices"] += len(data.vertices)
            result["edges"] += len(data.edges)
            result["faces"] += len(data.polygons)
            result["uvLayers"] += len(data.uv_layers)
            collect(data.vertices, "co", "f", 3)
            collect(data.edges, "vertices", "i", 2)
            collect(data.loops, "vertex_index", "i", 1)
            for layer in data.uv_layers:
                collect(layer.data, "uv", "f", 2)
        elif obj.type == "ARMATURE":
            result["armatures"] += 1
            result["bones"] += len(obj.data.bones)
            for bone in obj.data.bones:
                digest.update(repr((bone.name, tuple(bone.head_local), tuple(bone.tail_local))).encode())
        elif obj.type in {"CURVE", "SURFACE"}:
            result["curves"] += 1
        for slot in obj.material_slots:
            tree = slot.material.node_tree if slot.material else None
            if tree:
                result["nodes"] += len(tree.nodes)
                for node in tree.nodes:
                    digest.update(repr((node.name, node.label, tuple(node.location))).encode())
                for link in tree.links:
                    digest.update(repr((link.from_node.name, link.to_node.name)).encode())
    return dict(result, digest=digest.hexdigest())


def configure(request, op, context):
    # These plugins normally take settings from their panels. Supply only fixed, local scene data.
    module, identifier, params = request["module"], request["operator"], request["params"]
    obj = bpy.context.active_object
    scene = bpy.context.scene
    if module == "ant_landscape" and identifier == "mesh.landscape_add":
        params.setdefault("refresh", True)
    elif module == "add_curve_ivygen":
        params.setdefault("updateIvy", True)
    elif module == "materials_utils" and identifier in {
            "view3d.materialutilities_assign_material_object", "view3d.materialutilities_assign_material_edit"}:
        params["material_name"] = "Arachne"
    elif module == "add_mesh_discombobulator":
        cls = getattr(bpy.types, op.get_rna_type().identifier)
        cls.DISC_doodads = scene.discombobulator.DISC_doodads
    elif module == "object_boolean_tools":
        if not obj or obj.type != "MESH" or sum(o.type == "MESH" for o in bpy.context.selected_objects) < 2:
            raise InvalidRequest("布尔运算至少需要两个选中网格，其中一个为活动网格")
    elif module == "animation_add_corrective_shape_key" and identifier.startswith("object.add_corrective_pose_shape"):
        selected = bpy.context.selected_objects
        if len(selected) != 2 or any(o.type != "MESH" for o in selected) or \
                len(selected[0].data.vertices) != len(selected[1].data.vertices):
            raise InvalidRequest("校正形态键需要两个顶点数相同的选中网格")
    elif module == "animation_animall":
        if sum(len(o.data.vertices) for o in bpy.context.selected_objects if o.type == "MESH") > 4096:
            raise InvalidRequest("逐顶点关键帧最多支持 4096 个顶点")
        properties = bpy.context.window_manager.animall_properties
        properties.key_points = True
        properties.key_selected = bool(context.get("vertices"))
    elif module == "camera_turnaround":
        if not obj or obj.type == "CAMERA" or not scene.camera:
            raise InvalidRequest("相机环绕需要一个目标物体和场景相机")
        scene.turn_camera.use_cursor = True
        scene.cursor.location = obj.matrix_world.translation
    elif module == "precision_drawing_tools":
        if not obj or obj.type != "MESH":
            raise InvalidRequest("绘制波形需要活动网格")
        scene.pdt_pg.trig_obj = obj
        scene.pdt_pg.trig_del = False
    elif module == "btrace":
        bpy.context.window_manager.curve_tracer.convert_edgetype = "EDGEALL"
    elif module == "object_collection_manager":
        # No list item is highlighted when the Collection Manager popup is closed.
        scene.collection_manager.cm_list_index = -1
    elif module == "mesh_bsurfaces":
        if not obj or obj.type != "MESH":
            raise InvalidRequest("Bsurfaces 需要活动网格")
        scene.bsurfaces.SURFSK_mesh = obj
        cls = getattr(bpy.types, op.get_rna_type().identifier)
        cls.active_object = next((o for o in bpy.context.selected_objects if o != obj and o.type == "MESH"), None)
    elif module == "real_snow":
        meshes = [o for o in bpy.context.selected_objects if o.type == "MESH"]
        if not meshes or sum(len(o.data.polygons) for o in meshes) > 50000 or \
                sum(sum(face.area for face in o.data.polygons) * max(o.matrix_world.to_scale()) ** 2 for o in meshes) > 128:
            raise InvalidRequest("积雪粒子计算需要较小的网格和表面积")
        scene.snow.coverage = 35
    elif module == "space_view3d_stored_views" and (not obj or obj.type != "CAMERA"):
        raise InvalidRequest("时间标记需要活动相机")


def run(request, op, context):
    module = request["module"]
    profile = EXPORTS.get(module) if request["source"] == "bundled" else None
    if profile and request.get("nativeExport"):
        profile = {**profile, "options": profile["native"]["options"]}
    prepare(context, module)
    if request["source"] == "bundled":
        configure(request, op, context)
    before = stats()
    enter_mode(context)
    with editor(module):
        if not op.poll():
            raise InvalidRequest("操作符 poll() 未通过，请检查活动物体、模式和选区")
        outcome = export(op, profile) if profile else op("EXEC_DEFAULT", **request["params"])
    if "FINISHED" not in outcome:
        raise InvalidRequest("Blender 未完成操作 " + ", ".join(sorted(outcome)))
    if module == "lighting_dynamic_sky" and request["source"] == "bundled":
        # The desktop add-on asks the user to select its newly generated world.
        bpy.context.scene.world = bpy.data.worlds[bpy.context.scene.dynamic_sky_name]
    if bpy.context.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    after = stats()
    files = ["result.blend"]
    if profile:
        files.insert(0, profile["file"])
    saved = bpy.ops.wm.save_as_mainfile(filepath=str(Path("result.blend").resolve()), copy=True,
                                        check_existing=False, compress=False, relative_remap=False)
    if "FINISHED" not in saved:
        raise RuntimeError("Blender 无法保存工程")
    if after["faces"] and "result.glb" not in files:
        result = bpy.ops.export_scene.gltf(filepath=str(Path("result.glb").resolve()),
                                           export_format="GLB", export_apply=True, check_existing=False)
        if "FINISHED" not in result:
            raise RuntimeError("Blender 无法导出 GLB")
        files.insert(0, "result.glb")
    result = {"operator": request["operator"], "context": context, "files": files,
              "before": before, "after": after, "changed": before != after}
    if module == "object_print3d_utils" and request["source"] == "bundled":
        from object_print3d_utils import report
        result["report"] = [str(item[0])[:260] for item in report.info()[:64]]
    return result
