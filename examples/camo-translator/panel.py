"""One local panel request on stdin. First line is JSON, followed only by ZIP bytes."""

import argparse
import json
import sys
import tempfile
from pathlib import Path

from bridge import SETTINGS, MIB, SCALES, Bridge, digest, require


def receive(bridge, project, normal, source, stream, length, *, legacy_scale=None):
    require(0 < length <= 512 * MIB, "交接包为空或超过 512 MiB")
    output = tempfile.NamedTemporaryFile(dir=bridge.dirs["inbox"], prefix="Camo-", suffix=".zip",
                                         delete=False)
    path = Path(output.name)
    try:
        with output:
            left = length
            while left:
                block = stream.read(min(MIB, left))
                require(block, "交接包传输中断")
                output.write(block)
                left -= len(block)
            require(not stream.read(1), "交接包长度不符")
        info = bridge.check(project, [path.name], normal, legacy_scale=legacy_scale)
        require(source == (info["arachne_project"], info["revision"]), "不是当前工程或修订")
        return {**info, "package": path.name}
    except Exception:
        path.unlink(missing_ok=True)
        raise


def handle(bridge, request, stream):
    action = request["action"]
    if action == "list":
        return {"enabled": True, "projects": bridge.inventory()["projects"]}
    project = request["project"]
    if action == "import":
        return bridge.import_model(project)
    if action == "report":
        folder, path, report = bridge.report(project)
        model = bridge.painter_model(folder)
        return {"hash": digest(path), "model": model.name if model else None,
                "scales": SCALES, "report": {
            "vehicle": report["vehicle"],
            "slots": report["slots"],
            "scale": (report.get("uv2_overlaps") or {}).get("scale_percent"),
        }}
    source = (request["source"], request["revision"])
    normal = request["normal"]
    legacy = request.get("legacy_scale")
    if action == "check":
        # The upload carries query parameters, while export uses typed JSON.
        if legacy is not None:
            require(legacy in {str(n) for n in SCALES}, "缩放档位无效")
            legacy = int(legacy)
        return receive(bridge, project, normal, source, stream, request["length"], legacy_scale=legacy)
    require(action == "export", "未知面板操作")
    return bridge.publish(project, [request["package"]], request["check_id"], normal,
                          request["size"], source=source, legacy_scale=legacy,
                          camo_size=request.get("camo_size"),
                          color_adjustment=request.get("color_adjustment"),
                          remove_vehicle_decals=request.get("remove_vehicle_decals", False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--settings", type=Path, default=SETTINGS)
    try:
        b = Bridge(parser.parse_args().settings)
        message = json.loads(sys.stdin.buffer.readline(16384))
        print(json.dumps(handle(b, message, sys.stdin.buffer)))
    except Exception as error:
        print(json.dumps({"error": str(error)[:1200]}))
        sys.exit(1)
