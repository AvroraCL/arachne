"""Conservative, non-interactive operator access to the selected Blender module only."""

import json
import math
from pathlib import Path
import re

import bpy

EXPORTS = json.loads(Path(__file__).with_name("exporters.json").read_text(encoding="utf8"))


class InvalidRequest(Exception):
    pass


# User modules are individually trusted by hash. Restrict bundled tools to modelling,
# material, lighting and rigging families. Never expose general bpy.ops as an API.
FAMILIES = {
    "add_camera_rigs", "add_curve_extra_objects", "add_curve_ivygen", "add_curve_sapling",
    "add_mesh_BoltFactory", "add_mesh_discombobulator", "add_mesh_extra_objects",
    "add_mesh_geodesic_domes", "animation_add_corrective_shape_key", "ant_landscape",
    "archimesh", "curve_simplify", "curve_tools", "lighting_dynamic_sky", "lighting_tri_lights",
    "magic_uv", "materials_utils", "mesh_auto_mirror", "mesh_bsurfaces", "mesh_f2", "mesh_inset",
    "mesh_looptools", "mesh_tiny_cad", "mesh_tissue", "mesh_tools", "node_arrange", "node_wrangler",
    "object_boolean_tools", "object_fracture_cell", "object_print3d_utils", "object_skinify",
    "real_snow", "rigify", "space_view3d_align_tools", "space_view3d_modifier_tools",
}
GENERATORS = {
    "add_camera_rigs", "add_curve_extra_objects", "add_curve_sapling", "add_mesh_BoltFactory",
    "add_mesh_extra_objects", "add_mesh_geodesic_domes", "ant_landscape", "archimesh",
}
# Mixed-purpose extensions can include clipboard access, expression evaluators, file loaders,
# renderers or commands that launch another process. Keep their geometry-only subset explicit.
REVIEWED = {
    "amaranth": {"mesh.make_symmetric", "mesh.find_asymmetric", "object.meshlight_add",
                 "object.amaranth_object_material_remove_unassigned", "object.select_meshlights"},
    "animation_animall": {"anim.insert_keyframe_animall"},
    "bone_selection_sets": {"pose.selection_set_add", "pose.selection_set_add_and_assign"},
    "btrace": {"object.btconvertcurve"},
    "camera_turnaround": {"object.rotate_around"},
    "curve_assign_shapekey": {"object.assign_shape_keys"},
    "cycles": {"cycles.use_shading_nodes"},
    "measureit": {"measureit.addsegment", "measureit.addarea", "measureit.addangle", "measureit.addarc"},
    "object_collection_manager": {"view3d.add_collection"},
    "object_color_rules": {"object.color_rules_add"},
    "pose_library": {"poselib.create_pose_asset"},
    "precision_drawing_tools": {"pdt.wave_generator"},
    "space_view3d_copy_attributes": {"object.copy_obj_vis_loc", "object.copy_obj_vis_rot",
                                     "object.copy_obj_vis_sca", "object.copy_obj_col"},
    "space_view3d_pie_menus": {"object.pivotobottom"},
    "space_view3d_spacebar_menu": {"view3d.display_wire_all"},
    "space_view3d_stored_views": {"cameraselector.add_camera_marker", "cameraselector.set_scene_camera"},
}
RESTRICTED = re.compile(
    r"(^|[._])(import|export|open|save|load|reload|write|read|script|execute|eval|encode|"
    r"file|directory|command|preset|presets|install|download|upload|url|clipboard|render|"
    r"expression|function|feature_set|keymap|preferences|dialog|menu)(_|$)"
)
ENUM = re.compile(r"[a-zA-Z0-9_ +.-]{1,96}")


def suggested(module, identifier):
    if module in EXPORTS:
        kind = EXPORTS[module]["kind"]
        return {"scene": "armature" if kind == "skeleton" else "cube", "mode": "OBJECT",
                "selection": "all" if kind in {"geometry", "scene"} else "active"}
    if module == "mesh_looptools" or (module == "amaranth" and identifier.startswith("mesh.")):
        return {"scene": "ring", "mode": "EDIT_MESH"}
    if module in {"object_boolean_tools", "space_view3d_copy_attributes", "space_view3d_align_tools", "mesh_bsurfaces"} \
            or identifier.startswith("object.add_corrective_pose_shape"):
        return {"scene": "pair", "mode": "OBJECT", "selection": "all"}
    if module in {"bone_selection_sets", "pose_library", "object_skinify"}:
        return {"scene": "armature", "mode": "POSE"}
    if module in {"camera_turnaround", "lighting_tri_lights"}:
        return {"scene": "camera", "mode": "OBJECT"}
    if module == "space_view3d_stored_views":
        return {"scene": "camera", "mode": "OBJECT", "activeIndex": 1}
    if module == "curve_assign_shapekey" or identifier in {"curvetools.operatorloftcurves", "curvetools.operatorsweepcurves"}:
        return {"scene": "curves", "mode": "OBJECT", "selection": "all"}
    if module in {"curve_tools", "curve_simplify"}:
        return {"scene": "curves", "mode": "OBJECT"}
    if module == "rigify" and identifier == "pose.rigify_generate":
        return {"scene": "metarig", "mode": "OBJECT"}
    if module in GENERATORS or identifier.startswith("object.armature_"):
        return {"scene": "empty", "mode": "OBJECT"}
    edit = module in {"mesh_tools", "mesh_inset", "mesh_tiny_cad", "mesh_f2", "measureit"} or identifier.startswith("uv.")
    return {"scene": "cube", "mode": "EDIT_MESH" if edit else "OBJECT"}


def supported(module, identifier, cls, props, user):
    if module in {"mesh_auto_mirror", "object_skinify"}:
        return False, "此插件依赖交互式三维视图，后台进程不稳定，请在 Blender 界面中操作"
    if module == "mesh_bsurfaces" and identifier != "mesh.surfsk_add_modifiers":
        return False, "依赖交互绘制或批注上下文"
    has_modal = callable(getattr(cls, "modal", None))
    if not callable(getattr(cls, "execute", None)) or (has_modal and identifier != "mesh.insetstraightskeleton"):
        return False, "此操作依赖界面、鼠标或模态事件"
    if not user and module not in FAMILIES and identifier not in REVIEWED.get(module, ()):
        return False, "该插件的操作尚未开放后台执行"
    if identifier.split(".")[0] in {"wm", "script", "preferences", "console", "io_export", "io_import"} \
            or identifier.startswith(("import_", "export_")) or RESTRICTED.search(identifier):
        return False, "不开放文件、脚本、外部命令或界面操作"
    if any(prop.subtype in {"FILE_PATH", "FILE_NAME", "DIR_PATH", "BYTE_STRING"}
           or prop.identifier in {"directory", "filepath", "filename", "command", "python", "script"}
           for prop in props):
        return False, "操作包含路径或脚本参数"
    if module == "rigify" and not (identifier.endswith("_metarig_add") or identifier == "pose.rigify_generate"):
        return False, "需要已有 Rigify 骨架或交互面板"
    if module == "add_curve_sapling" and identifier != "curve.tree_add":
        return False, "不开放预设文件读写"
    if module == "add_mesh_discombobulator" and identifier != "discombobulate.ops":
        return False, "依赖插件的交互式对象列表"
    if module == "object_print3d_utils" and identifier.startswith("mesh.print3d_scale_to_"):
        return False, "缩放前需要界面对话框计算原始尺寸"
    if module == "mesh_tissue" and identifier not in {
        "object.dual_mesh", "object.dual_mesh_tessellated", "object.uv_to_mesh",
        "object.random_materials", "object.polyhedra_wireframe"
    }:
        return False, "仅开放已审查的 Tissue 网格操作"
    if module == "node_wrangler" and identifier not in {
        "node.nw_align_nodes", "node.nw_frame_selected", "node.nw_clear_label", "node.nw_add_reroutes",
        "node.nw_del_unused", "node.nw_swap_links", "node.nw_link_active_to_selected"
    }:
        return False, "需要交互式节点编辑器或外部资源"
    if module == "object_boolean_tools" and identifier not in {
        "object.booltool_auto_difference", "object.booltool_auto_union", "object.booltool_auto_intersect"
    }:
        return False, "需要交互式布尔工具上下文"
    return True, ""


def property_schema(prop):
    if prop.is_hidden or prop.is_readonly or prop.identifier == "rna_type":
        return None
    if prop.type == "ENUM":
        if prop.is_enum_flag:
            return None
        values = [item.identifier for item in prop.enum_items if ENUM.fullmatch(item.identifier)]
        if not values:
            return None
        spec = {"type": "string", "enum": values}
    elif prop.type == "BOOLEAN":
        spec = {"type": "boolean"}
    elif prop.type in {"INT", "FLOAT"}:
        limit = 512 if prop.type == "INT" else 100000
        if prop.type == "INT":
            if prop.identifier in {"subdivision_x", "subdivision_y"}:
                limit = 256
            elif re.search("subdiv|recurs|iteration|level|depth", prop.identifier, re.I):
                limit = 3 if prop.identifier == "level" else 5
        spec = {"type": "integer" if prop.type == "INT" else "number",
                "minimum": max(-limit, prop.hard_min), "maximum": min(limit, prop.hard_max)}
        if spec["minimum"] > spec["maximum"]:
            return None
    else:
        # In particular, no free-form strings, Python expressions, paths, pointers or nested structures.
        return None
    length = getattr(prop, "array_length", 0)
    if length:
        if length > 32:
            return None
        spec = {"type": "array", "items": spec, "minItems": length, "maxItems": length}
        default = list(prop.default_array)
    else:
        default = prop.default
    if valid(default, spec):
        spec["default"] = default
    return dict(spec, title=prop.name, description=prop.description[:240])


def valid(value, spec):
    kind = spec["type"]
    if kind == "array":
        return isinstance(value, list) and len(value) == spec["minItems"] and all(
            valid(item, spec["items"]) for item in value)
    if kind == "string":
        return isinstance(value, str) and value in spec["enum"]
    if kind == "boolean":
        return isinstance(value, bool)
    return (type(value) is int or (kind == "number" and type(value) is float)) and \
        math.isfinite(value) and spec["minimum"] <= value <= spec["maximum"]


def native_export(module):
    profile = EXPORTS[module]
    native = profile["native"]
    if bpy.app.version[0] != 5:
        raise InvalidRequest("需要 Blender 5 内置导出器")
    op = getattr(bpy.ops.wm, native["op"])
    rna = op.get_rna_type()
    if not {"filepath", *native["options"]}.issubset(rna.properties.keys()):
        raise InvalidRequest("当前 Blender 版本缺少此导出配置所需的选项")
    key = profile["operator"]
    return {key: (op, {"id": key, "name": rna.name, "description": rna.description[:320],
                       "supported": True, "reason": "", "context": suggested(module, key),
                       "params": {"type": "object", "properties": {}, "additionalProperties": False},
                       "artifact": profile["file"]})}


def operators(module, user):
    result = {}
    profile = None if user else EXPORTS.get(module)
    for name in dir(bpy.types):
        if "_OT_" not in name:
            continue
        cls = getattr(bpy.types, name)
        owner = getattr(cls, "__module__", "")
        if owner != module and not owner.startswith(module + "."):
            continue
        identifier = getattr(cls, "bl_idname", "")
        if not isinstance(identifier, str) or not re.fullmatch(r"[a-z]\w*\.[a-z]\w*", identifier):
            continue
        namespace, key = identifier.split(".")
        op = getattr(getattr(bpy.ops, namespace), key)
        rna = op.get_rna_type()
        if rna.identifier != cls.bl_rna.identifier:
            continue
        # Keep the three approved command IDs stable across Bool Tool 0.4 and 2.x.
        # The actual operator still comes from the checked Blender RNA class above.
        if not user and module == "object_boolean_tools":
            identifier = {
                "object.boolean_auto_difference": "object.booltool_auto_difference",
                "object.boolean_auto_intersect": "object.booltool_auto_intersect",
                "object.boolean_auto_union": "object.booltool_auto_union",
            }.get(identifier, identifier)
        fixed = profile and profile["operator"] == identifier
        if fixed:
            allowed = {"filepath", *profile["options"]}.issubset(rna.properties.keys())
            reason = "" if allowed else "当前 Blender 版本缺少此导出配置所需的选项"
        else:
            allowed, reason = supported(module, identifier, cls, rna.properties, user)
        properties = {}
        for prop in (() if fixed else rna.properties):
            spec = property_schema(prop)
            if spec is not None:
                properties[prop.identifier] = spec
            elif prop.is_required:
                allowed, reason = False, "包含后台不支持的必填参数"
        if not user and module == "ant_landscape" and identifier == "mesh.landscape_add" and "refresh" in properties:
            properties["refresh"]["default"] = True
        if not user and module == "add_curve_ivygen" and "updateIvy" in properties:
            properties["updateIvy"]["default"] = True
        result[identifier] = (op, {
            "id": identifier, "name": rna.name, "description": rna.description[:320],
            "supported": allowed, "reason": reason, "context": suggested(module, identifier),
            "params": {"type": "object", "properties": properties, "additionalProperties": False},
        })
        if fixed:
            result[identifier][1]["artifact"] = profile["file"]
    return result


def selection(available, request):
    identifier = request["operator"]
    if identifier not in available:
        raise InvalidRequest("操作符未在所选插件中注册")
    op, spec = available[identifier]
    if not spec["supported"]:
        raise InvalidRequest(spec["reason"])
    properties = spec["params"]["properties"]
    for key, value in request["params"].items():
        if key not in properties or not valid(value, properties[key]):
            raise InvalidRequest("参数未在插件中声明或超出允许范围 " + key)
    context = {**spec["context"], **request["context"]}
    if request["input"]:
        context["scene"] = "input"
    if context["scene"] == "metarig" and identifier != "pose.rigify_generate":
        raise InvalidRequest("只有 Rigify 生成操作可以使用预置骨架")
    if request["module"] == "rigify" and identifier == "pose.rigify_generate" and context["scene"] != "metarig":
        raise InvalidRequest("生成 Rigify 控制骨架需要预置元骨架，GLB 不包含所需的 Rigify 设置")
    if context["mode"] != "EDIT_MESH" and context.get("vertices"):
        raise InvalidRequest("顶点选择需要网格编辑模式")
    return op, context
