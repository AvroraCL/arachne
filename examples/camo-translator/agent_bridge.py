"""Fixed local adapter. Only the trusted launcher supplies settings and scratch paths."""

import argparse
import hashlib
import io
import json
import os
import struct
import subprocess
import sys
import threading
import time
from pathlib import Path
from zipfile import ZipFile, ZipInfo

from PIL import Image

from bridge import CHANNELS, MIB, Bridge, digest, inside, leaf, read_json, require


class PlanChanged(ValueError):
    pass


class AgentBridge(Bridge):
    def __init__(self, settings):
        super().__init__(settings, create_dirs=False)
        self.cancelled = threading.Event()

    def watch_host(self):
        # The host sends a single JSON line and leaves the pipe open until
        # cancellation. Read the raw handle, never hold a buffered stream lock.
        try:
            os.read(sys.stdin.fileno(), 1)
        finally:
            self.cancelled.set()

    def active(self):
        if self.cancelled.is_set():
            raise InterruptedError("任务已取消")

    def _invoke(self, command, **options):
        self.active()
        deadline = time.monotonic() + 900
        with subprocess.Popen(command, **options) as child:
            try:
                while True:
                    self.active()
                    try:
                        stdout, stderr = child.communicate(timeout=0.25)
                        return subprocess.CompletedProcess(command, child.returncode, stdout, stderr)
                    except subprocess.TimeoutExpired:
                        if time.monotonic() >= deadline:
                            raise
            finally:
                if child.poll() is None:
                    child.kill()
                    child.communicate()


def inspect(bridge, project):
    folder, report_path, report = bridge.report(project)
    cli = Path(bridge.cli or "")
    require(cli.is_absolute() and cli.is_file(), "请配置 Camo 0.6 CLI")
    slots = []
    for row in report["slots"]:
        require(isinstance(row.get("name"), str) and row["name"]
                and (row.get("game_texture") is None or isinstance(row["game_texture"], str)),
                "准备报告的材质槽无效")
        tiles = row["tiles"]
        require(isinstance(tiles, list) and len(set(tiles)) == len(tiles)
                and all(type(n) is int and 1001 <= n <= 1999 for n in tiles), "准备报告的 UDIM 无效")
        slots.append({key: row.get(key) for key in ("name", "game_texture", "tiles",
                                                    "matched_uv2", "reused_triangles")})
    return {
        "project_sha256": digest(inside(folder, "project.json")),
        "report_sha256": digest(report_path),
        "cli_sha256": digest(cli),
        "report": {"vehicle": report["vehicle"], "slots": slots,
                   "scale": (report.get("uv2_overlaps") or {}).get("scale_percent")},
    }


def verify_source(bridge, project, binding):
    current = inspect(bridge, project)
    if any(current[k] != binding[k] for k in ("report_sha256", "project_sha256", "cli_sha256")):
        raise PlanChanged("Camo 工程、准备报告或 CLI 已变化，请重新计划")


def texture_bytes(stage, entry):
    size = (entry["size"],) * 2
    if "color" in entry:
        image = Image.new("RGBA", size, entry["color"])
    else:
        path = inside(stage, entry["file"])
        if path.suffix == ".png":
            data = path.read_bytes()
            if entry.get("asset") and hashlib.sha256(data).hexdigest() != entry["asset"]:
                raise PlanChanged("输入 PNG 已变化")
            return data
        require(path.suffix == ".rgba", "未知的纹理格式")
        image = Image.frombytes("RGBA", size, path.read_bytes())
    with image, io.BytesIO() as output:
        image.save(output, format="PNG", compress_level=2)
        return output.getvalue()


def package(bridge, stage, manifest, entries):
    # A stable ZIP timestamp keeps check_id reproducible across equivalent exports.
    path = stage / "snapshot.zip"
    hashes = {}
    with ZipFile(path, "x") as archive:
        archive.writestr(ZipInfo("manifest.json"), json.dumps(manifest).encode())
        for entry in entries:
            bridge.active()
            slot, tile, channel = entry["index"], entry["tile"], entry["channel"]
            data = texture_bytes(stage, entry)
            require(archive.fp.tell() + len(data) <= 512 * MIB, "交接包超过 512 MiB，请分批导出")
            archive.writestr(ZipInfo(f"s{slot}/{channel}.{tile}.png"), data)
            hashes[(slot, tile, channel)] = hashlib.sha256(data).hexdigest()
    return [path.name], hashes


def verify_png(folder, manifest, hashes, normal):
    expected = {}
    for row in manifest["rows"]:
        for tile in row["tiles"]:
            for channel in manifest["channels"]:
                name = f"Painter_{row['slot']}_{CHANNELS[channel]}.{tile}.png"
                expected[name] = hashes[(row["index"], tile, channel)]
                actual = digest(inside(folder, name))
                if channel != "normal" or normal == "keep":
                    require(actual == expected[name], "输出 PNG 与快照不一致 " + name)
    require(set(expected) == {p.name for p in folder.iterdir()}, "输出 PNG 清单有差异")
    return expected


def verify_dds(path, side):
    # Camo 0.6 emits 32-bit uncompressed DDS with a 128-byte header.
    with path.open("rb") as file:
        header = file.read(24)
    require(path.suffix == ".dds" and len(header) == 24 and header[:4] == b"DDS "
            and struct.unpack_from("<I", header, 4)[0] == 124
            and struct.unpack_from("<III", header, 12) == (side, side, side * 4)
            and path.stat().st_size >= 128 + side * side * 4, "无效的 DDS " + path.name)


def verify_skin(folder, info, summary):
    report = read_json(inside(folder, "export-report.json"))
    require(info["base_size"] == summary["size"] and info["camo_size"] == summary["camo_size"]
            and report.get("camo_scale_percent", info["scale"]) == summary["scale"]
            and info["color_adjustment"] == summary["color_adjustment"]
            and info["remove_vehicle_decals"] == summary["remove_vehicle_decals"],
            "导出报告的参数与计划不符")
    require(sorted(r["slot"] for r in report["slots"]) == sorted(summary["materials"]),
            "导出报告中的材质槽与计划不符")
    config = leaf(report["skin_config"])
    require(config.endswith(".blk") and inside(folder, config).stat().st_size > 0, "缺少有效 BLK")
    expected = {config, "export-report.json"}
    for row in report["slots"]:
        expected.add(row["file"])
        if "normal" in summary["channels"]:
            require(row.get("material_file"), "缺少材质 DDS")
        expected.update(row[k] for k in ("material_file", "camo_base_file") if row.get(k))
    if report.get("camo_pixels") or (folder / "camo.dds").exists():
        expected.add("camo.dds")
    require(expected == {p.name for p in folder.iterdir()}, "导出目录和报告的文件清单不符")
    for name in expected - {config, "export-report.json"}:
        side = summary["camo_size" if name == "camo.dds" else "size"]
        verify_dds(inside(folder, name), side)
    return expected


def export(bridge, request, stage):
    # Reuse Bridge.check and Bridge.publish, keeping their inbox, locks, PNGs
    # and temporary output under the host's unpublished, per-run directory.
    bridge.dirs.update(inbox=stage, out=stage)
    args = request["input"]
    project, normal = args["camo_project"], args["normal"]
    manifest, binding, summary = request["manifest"], request["binding"], request["summary"]
    packages, hashes = package(bridge, stage, manifest, request["entries"])
    options = {"legacy_scale": args.get("legacy_scale")}
    check = bridge.check(project, packages, normal, **options)
    bridge.active()
    verify_source(bridge, project, binding)
    info = bridge.publish(project, packages, check["check_id"], normal, args["size"],
                          camo_size=args["camo_size"], color_adjustment=args["color_adjustment"],
                          remove_vehicle_decals=args["remove_vehicle_decals"],
                          source=(args["project"], args["if_revision"]), **options)
    bridge.active()
    verify_source(bridge, project, binding)
    skin, png = Path(info["skin"]), Path(info["png"])
    images = verify_png(png, manifest, hashes, normal)
    files = verify_skin(skin, info, summary)
    require(info["png_count"] == len(images) == summary["png_count"], "PNG 数量不符")
    info.update(skin="skin", png="png", skin_count=len(files), shared=summary["shared"],
                files=sorted(["skin/" + f for f in files] + ["png/" + f for f in images]) + ["receipt.json"])
    receipt = {**info, "binding": binding, "input": args, "source_png_sha256": images}
    (skin.parent / "receipt.json").write_text(json.dumps(receipt, ensure_ascii=False, indent=2), encoding="utf-8")
    skin.parent.rename(stage / "result")
    return info


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--settings", required=True, type=Path)
    parser.add_argument("--stage", type=Path)
    params = parser.parse_args()
    try:
        b = AgentBridge(params.settings)
        message = json.loads(sys.stdin.buffer.readline())
        if params.stage:
            threading.Thread(target=b.watch_host, daemon=True).start()
            result = export(b, message, params.stage)
        else:
            result = inspect(b, message["project"])
        print(json.dumps(result))
    except Exception as exc:
        code = "plan_changed" if isinstance(exc, PlanChanged) else "camo_failed"
        print(json.dumps({"code": code, "error": str(exc)[:1200]}))
        sys.exit(1)
