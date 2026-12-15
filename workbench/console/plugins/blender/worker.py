"""Blender --background entry point. All paths and the command line are host-owned."""

import importlib.util
import json
from pathlib import Path
import re
import sys

import addon_utils
import bpy

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).parent))
import operators
import scene
sys.path.pop(0)


def message(error):
    detail = str(error).split("\nLocation:", 1)[0].strip()
    if "Traceback" in detail:
        detail = detail.splitlines()[-1]
    text = re.sub(r"[\x00-\x1f\x7f]+", " ", detail).replace(str(Path.cwd()), "<临时目录>")
    text = text.replace(str(Path(bpy.app.binary_path).parent), "<Blender>")
    return type(error).__name__ + " " + text[:420]


def enable(request):
    module = request["module"]
    existing = sys.modules.get(module)
    if existing:
        if request["source"] == "bundled" and getattr(existing, "__addon_enabled__", False):
            return
        raise RuntimeError("模块名称与 Blender 运行时冲突")
    stage = Path("modules").resolve()
    sys.path.insert(0, str(stage))
    # Never append the original user extension directory or its unapproved siblings to sys.path.
    spec = importlib.util.find_spec(module)
    if not spec or not spec.origin or Path(spec.origin).resolve() != stage / request["entry"]:
        raise RuntimeError("所选插件的导入入口不匹配")
    failures = []
    loaded = addon_utils.enable(module, default_set=True, persistent=False, handle_error=failures.append)
    if failures:
        raise failures[0]
    if not loaded:
        raise RuntimeError("Blender 无法注册此插件，请检查插件与 Blender 版本")


def execute(request):
    if request.get("nativeExport") and request["source"] == "bundled":
        available = operators.native_export(request["module"])
        if request["action"] == "describe":
            return {"status": "ready", "message": "Blender 内置导出", "operators": [v[1] for v in available.values()]}
        op, context = operators.selection(available, request)
        return scene.run(request, op, context)
    try:
        enable(request)
    except Exception as error:
        if request["action"] == "run":
            raise
        return {"status": "missing-dependency" if isinstance(error, ImportError) else "registration-failed",
                "message": message(error), "operators": []}
    available = operators.operators(request["module"], request["source"] == "user")
    if request["action"] == "describe":
        items = [item for _, item in available.values()]
        if any(item["supported"] for item in items):
            status, note = "ready", "已注册，执行时还会检查操作符和场景上下文"
        elif all("交互" in item["reason"] or "模态" in item["reason"] for item in items):
            status, note = "ui-only", "插件已注册，没有可直接执行的后台操作"
        else:
            status, note = "restricted", "插件已注册，当前仅开放操作符查询"
        return {"status": status, "message": note, "operators": items}
    op, context = operators.selection(available, request)
    return scene.run(request, op, context)


if __name__ == "__main__":
    try:
        response = execute(json.loads(Path("request.json").read_text(encoding="utf8")))
    except operators.InvalidRequest as error:
        response = {"error": str(error), "statusCode": 400}
    except Exception as error:
        response = {"error": message(error), "statusCode": 422}
    response["blenderVersion"] = bpy.app.version_string
    Path("response.json").write_text(json.dumps(response, ensure_ascii=False, allow_nan=False), encoding="utf8")
