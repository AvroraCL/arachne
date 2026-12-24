"""Drive the addon through Arachne's real background worker, without the Node host.

    python3 verify_host.py --blender /path/to/blender --addon arachne_quad_roundtrip.py \
        --glb assets/mavic-4-pro.glb --out out/host.json

The worker expects cwd/modules/<entry>.py, cwd/input.glb and cwd/request.json, and
writes cwd/response.json. This mirrors workbench/console/plugins/blender/index.mjs
minus hashing and artefact copying, so a failure here is a failure in the host too.
"""

import argparse
import json
import os
import shutil
import subprocess
import tempfile
from pathlib import Path


def find_worker():
    """Locate the real background worker: env override, then any parent that is a clone."""
    override = os.environ.get("ARACHNE_WORKER")
    if override:
        return Path(override)
    for parent in Path(__file__).resolve().parents:
        candidate = parent / "workbench/console/plugins/blender/worker.py"
        if candidate.exists():
            return candidate
    return Path("workbench/console/plugins/blender/worker.py")


WORKER = find_worker()


def call(blender, worker, root, request, addon, glb):
    if root.exists():
        shutil.rmtree(root)
    (root / "modules").mkdir(parents=True)
    shutil.copy(addon, root / "modules" / addon.name)
    if glb:
        shutil.copy(glb, root / "input.glb")
    (root / "request.json").write_text(json.dumps(request), encoding="utf8")
    run = subprocess.run([blender, "--background", "--factory-startup", "--disable-autoexec",
                          "--threads", "2", "--python-exit-code", "81", "--python", str(worker)],
                         cwd=root, capture_output=True, text=True, timeout=600)
    response_file = root / "response.json"
    if not response_file.exists():
        raise SystemExit("worker 未写出 response.json\n" + run.stdout[-2000:] + run.stderr[-2000:])
    return json.loads(response_file.read_text(encoding="utf8")), run


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--blender", default="/home/user/blender-5.2.5-linux-x64/blender")
    parser.add_argument("--addon", default="arachne_quad_roundtrip.py")
    parser.add_argument("--glb", default="assets/mavic-4-pro.glb")
    parser.add_argument("--worker", default=str(WORKER) if WORKER.exists() else "")
    parser.add_argument("--out", default="out/host.json")
    parser.add_argument("--keep", action="store_true")
    args = parser.parse_args()

    addon = Path(args.addon).resolve()
    glb = Path(args.glb).resolve()
    worker = Path(args.worker)
    checks = []

    def record(name, ok, detail):
        checks.append(dict(check=name, ok=bool(ok), detail=detail))

    base = Path(tempfile.gettempdir()) / "arachne-quad-host"
    describe, _ = call(args.blender, worker, base / "describe",
                       {"action": "describe", "module": addon.stem, "source": "user",
                        "entry": addon.name, "operator": "", "params": {}, "context": {},
                        "input": False}, addon, None)
    ops = {item["id"]: item for item in describe.get("operators", [])}
    record("describe.ready", describe.get("status") == "ready", describe.get("status"))
    record("describe.three_operators", len(ops) == 3, sorted(ops))
    record("describe.all_supported", all(item["supported"] for item in ops.values()),
           {k: v["reason"] for k, v in ops.items() if not v["supported"]})
    quadify = ops.get("mesh.arachne_quadify", {}).get("params", {}).get("properties", {})
    record("describe.params", set(quadify) == {"angle", "uv_safe", "material_safe", "scope"}, sorted(quadify))
    record("describe.no_string_params",
           all(spec.get("type") != "string" or "enum" in spec for spec in quadify.values()), quadify)

    first, _ = call(args.blender, worker, base / "quadify",
                    {"action": "run", "module": addon.stem, "source": "user", "entry": addon.name,
                     "operator": "mesh.arachne_quadify", "params": {"angle": 12.0, "scope": "SCENE"},
                     "context": {"scene": "input", "mode": "OBJECT"}, "input": True}, addon, glb)
    files = first.get("files", [])
    record("quadify.files", "result.blend" in files and "result.glb" in files, files)
    record("quadify.changed", first.get("changed") is True, first.get("changed"))
    record("quadify.faces_drop", first["after"]["faces"] < first["before"]["faces"],
           [first["before"]["faces"], first["after"]["faces"]])

    second, _ = call(args.blender, worker, base / "restore",
                     {"action": "run", "module": addon.stem, "source": "user", "entry": addon.name,
                      "operator": "mesh.arachne_restore", "params": {"method": "FIXED", "scope": "SCENE"},
                      "context": {"scene": "input", "mode": "OBJECT"}, "input": True},
                     addon, base / "quadify" / "result.glb")
    record("restore.faces_back", second["after"]["faces"] == first["before"]["faces"],
           [first["before"]["faces"], second["after"]["faces"]])
    # GLB has no place for the diagonal attribute and splits vertices at normals/UV
    # seams, so exact vertex identity is a Blender-session property, not a GLB one.
    record("restore.vertices_not_split_worse", second["after"]["vertices"] >= first["before"]["vertices"],
           [first["before"]["vertices"], second["after"]["vertices"]])

    audit, _ = call(args.blender, worker, base / "audit",
                    {"action": "run", "module": addon.stem, "source": "user", "entry": addon.name,
                     "operator": "mesh.arachne_quad_audit", "params": {"scope": "SCENE"},
                     "context": {"scene": "input", "mode": "OBJECT"}, "input": True}, addon, glb)
    record("audit.read_only", audit.get("changed") is False, audit.get("changed"))
    record("audit.files", set(audit.get("files", [])) <= {"result.blend", "result.glb"}
           and "result.blend" in audit.get("files", []), audit.get("files"))

    # The host returns no operator text; the numbers must exist in the delivered .blend.
    probe = base / "audit" / "probe.py"
    probe.write_text(
        "import bpy,json\n"
        "text=bpy.data.texts.get('Arachne Roundtrip Audit')\n"
        "print('HAS_TEXT', bool(text))\n"
        "print('JSON_OK', bool(text) and json.loads(text.as_string())['totals']['vertices']>0)\n",
        encoding="utf8")
    run = subprocess.run([args.blender, "--background", str(base / "audit" / "result.blend"),
                          "--python", str(probe)], capture_output=True, text=True, timeout=300)
    record("audit.blend_text", "HAS_TEXT True" in run.stdout and "JSON_OK True" in run.stdout,
           run.stdout.strip().splitlines()[-2:])

    bad, _ = call(args.blender, worker, base / "bad",
                  {"action": "run", "module": addon.stem, "source": "user", "entry": addon.name,
                   "operator": "mesh.arachne_quadify", "params": {"angle": 900}, "context": {},
                   "input": False}, addon, None)
    record("negative.rejects_range", bool(bad.get("error")) and bad.get("statusCode") == 400,
           bad.get("error"))

    report = dict(blender=args.blender, addon=str(addon), glb=str(glb), checks=checks,
                  passed=all(item["ok"] for item in checks))
    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8")
    for item in checks:
        print(("PASS " if item["ok"] else "FAIL ") + item["check"] + " · " + str(item["detail"]))
    print("PASSED" if report["passed"] else "FAILED")
    if not args.keep:
        shutil.rmtree(base, ignore_errors=True)
    raise SystemExit(0 if report["passed"] else 1)


if __name__ == "__main__":
    main()
