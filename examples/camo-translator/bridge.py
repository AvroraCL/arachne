"""Camo Translator 0.6 / Arachne 0.2.5. Local bridge, usable without MCP."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
from contextlib import ExitStack
from pathlib import Path, PureWindowsPath
from zipfile import ZIP_DEFLATED, ZIP_STORED, BadZipFile, ZipFile

from PIL import Image

SETTINGS = Path(__file__).with_name("settings.json")
CHANNELS = {
    "color": "BaseColor",
    "metallic": "Metallic",
    "roughness": "Roughness",
    "normal": "Normal",
}
SCALES = [
    20,
    28,
    36,
    44,
    52,
    60,
    68,
    76,
    84,
    92,
    100,
    110,
    120,
    130,
    140,
    150,
    160,
    170,
    180,
    190,
    200,
]
SIZES = [512, 1024, 2048, 4096, 8192]
ADJUSTMENTS = ("full-v2", "a3-shadows")
MIB = 1024**2


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def leaf(name):
    require(
        isinstance(name, str)
        and 0 < len(name) <= 195
        and not re.search(r'[<>:"/\\|?*\x00-\x1f]', name)
        and name[0] not in " -"
        and name[-1] not in ". "
        and not PureWindowsPath(name).is_reserved(),
        f"需要单个有效文件名或目录名 · {name!r}",
    )
    return name


def inside(root, name):
    path = root / leaf(name)
    require(
        not path.is_symlink() and path.resolve().parent == root.resolve(), "路径指向工作目录外部"
    )
    return path


def read_json(path, limit=64 * MIB):
    require(path.is_file() and path.stat().st_size <= limit, f"找不到文件或文件过大 · {path.name}")
    data = json.loads(path.read_bytes())
    require(isinstance(data, dict), f"JSON 格式不符 · {path.name}")
    return data


def digest(path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def convert_png(raw, size, flip, dest=None, *, normal_map=False):
    require(raw[:8] == b"\x89PNG\r\n\x1a\n" and len(raw) > 25 and raw[24] == 8, "需要 8 位 PNG")
    with Image.open(io.BytesIO(raw), formats=["PNG"]) as im:
        require(
            im.size == (size, size)
            and im.mode in {"L", "RGB", "RGBA", "LA"}
            and not im.is_animated,
            "PNG 尺寸、模式或帧数与清单不符",
        )
        im.load()
        if flip or normal_map:
            require(im.mode in ("RGB", "RGBA"), "法线必须有 RGB 通道")
        if dest is not None:
            if flip:
                ramp = list(range(256))
                lut = ramp + ramp[::-1] + ramp * (len(im.getbands()) - 2)
                with im.point(lut) as adjusted:
                    adjusted.save(dest, format="PNG", compress_level=2)
            else:
                dest.write_bytes(raw)


class Bridge:
    def __init__(self, settings=SETTINGS):
        cfg = read_json(Path(settings), MIB)
        self.root = Path(cfg["workspace"]).expanduser()
        require(self.root.is_absolute(), "workspace 必须是绝对路径")
        self.root = self.root.resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.dirs = {}
        for name in ["projects", "sources", "inbox", "out"]:
            folder = inside(self.root, name)
            folder.mkdir(exist_ok=True)
            self.dirs[name] = folder
        self.cli = cfg.get("cli")
        self.game = cfg.get("game_root")
        self.arachne = cfg.get("arachne_cli")
        self.data = cfg.get("arachne_data")
        self.port = cfg.get("arachne_port", 8766)
        self.blender = cfg.get("blender")
        self.c4dpy = cfg.get("c4dpy")

    def cli_version(self):
        version = self.run("--version")
        require(re.fullmatch(r"camo-translator 0\.6\.\d+", version),
                f"需要 Camo Translator CLI 0.6.x，当前为 {version[:80]}")
        return version

    def run(self, *args, ara=False):
        if not ara and args != ("--version",):
            self.cli_version()
        executable = self.arachne if ara else self.cli
        key = "arachne_cli" if ara else "cli"
        require(
            executable and Path(executable).is_absolute() and Path(executable).is_file(),
            "请在 settings.json 中设置 " + key + " 的绝对路径",
        )
        require(
            Path(executable).suffix.lower() not in {".cmd", ".bat"}
            and (os.name != "nt" or Path(executable).suffix.lower() == ".exe"),
            "请直接指定可执行文件",
        )
        if ara and self.data:
            require(Path(self.data).is_absolute() and Path(self.data).is_dir(),
                    "arachne_data 必须是工作台数据目录的绝对路径")
            args = ("--data-dir", self.data, *args)
        result = subprocess.run(
            [executable, *map(str, args)],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            check=False,
            text=True,
            encoding="utf-8",
            errors="replace",
            shell=False,
            timeout=900,
            cwd=Path(executable).parent,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if result.returncode:
            raise RuntimeError(
                f"{key} 退出码 {result.returncode} · " + (result.stderr or result.stdout)[-2000:]
            )
        return result.stdout.strip()

    @staticmethod
    def painter_model(folder):
        for name in ("Painter.fbx", "Painter.obj"):
            path = inside(folder, name)
            if path.is_file():
                return path
        return None

    @staticmethod
    def tool(value, key):
        require(value and Path(value).is_absolute() and Path(value).is_file()
                and Path(value).suffix.lower() not in {".cmd", ".bat"}
                and (os.name != "nt" or Path(value).suffix.lower() == ".exe"),
                f"请在 settings.json 配置 {key} 可执行文件的绝对路径")
        return value

    def paint_glb(self, fbx, scratch):
        """Create an isolated geometry-only GLB for the existing workbench importer."""
        blender = self.tool(self.blender, "blender")
        target = scratch / "Painter.glb"
        # Keep Blender's temporary files and any embedded media away from the source.
        isolated = scratch / fbx.name
        shutil.copyfile(fbx, isolated)
        script = Path(__file__).resolve().with_name("fbx_to_glb.py")
        result = subprocess.run(
            [blender, "--background", "--factory-startup", "--disable-autoexec",
             "--python-exit-code", "1", "--python", str(script), "--", str(isolated), str(target)],
            cwd=scratch, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            timeout=420, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if result.returncode or not target.is_file():
            raise RuntimeError("FBX 导入失败 · " + result.stdout.decode("utf-8", "replace")[-1200:])
        require(0 < target.stat().st_size <= 128 * MIB, "绘制模型为空或超过工作台 128 MiB 限制")
        return target

    def import_model(self, project, up="y"):
        """Use the local GLB or OBJ/MTL import route. Never follow redirects."""
        import httpx

        folder, _, _ = self.report(project)
        model = self.painter_model(folder)
        require(model, "请提供 Painter.fbx 或 Painter.obj 和 Painter.mtl")
        require(up in ("y", "z"), "模型向上轴应为 y 或 z")
        require(type(self.port) is int and 1024 <= self.port <= 65535, "arachne_port 无效")
        origin = f"http://127.0.0.1:{self.port}"
        try:
            health = httpx.get(origin + "/api/health", trust_env=False, timeout=5)
            health.raise_for_status()
            status = health.json()
        except (ValueError, httpx.HTTPError) as exc:
            raise RuntimeError(f"请先启动本地 Arachne 工作台 · {origin}") from exc
        require(isinstance(status, dict) and status.get("product") == "Arachne"
                and status.get("ok") and status.get("localOnly"), "端口未提供本机 Arachne 服务")
        with ExitStack() as stack:
            params = {"name": project, "projectTemplate": "texture"}
            headers = {"Origin": origin}
            if model.suffix == ".fbx":
                scratch = stack.enter_context(tempfile.TemporaryDirectory(dir=self.dirs["out"]))
                glb = self.paint_glb(model, Path(scratch))
                route = "/api/projects/model-import"
                headers["Content-Type"] = "model/gltf-binary"
                payload = {"content": stack.enter_context(glb.open("rb"))}
            else:
                route = "/api/projects/obj-import"
                params["up"] = up
                mtl = inside(folder, "Painter.mtl")
                require(mtl.is_file(), "Painter.obj 需要配套的 Painter.mtl")
                payload = {"files": {
                    "model": (model.name, stack.enter_context(model.open("rb"))),
                    "attachment": (mtl.name, stack.enter_context(mtl.open("rb"))),
                }}
            try:
                response = httpx.post(
                    origin + route, params=params, headers=headers, **payload,
                    trust_env=False, follow_redirects=False,
                    timeout=httpx.Timeout(420, connect=5),
                )
            except httpx.HTTPError as exc:
                raise RuntimeError(f"请核对本地工作台 {origin} 及其项目列表，避免重复导入 · {exc}") from exc
        require(response.status_code == 201, "工作台导入失败 · " + response.text[:400])
        doc = response.json()
        return {"project": project, "model": model.name, "id": doc["id"], "revision": doc["revision"],
                "material": doc["source"]["material"], "url": f"{origin}/paint.html?project={doc['id']}"}

    def inventory(self):
        return {
            k: sorted(
                p.name
                for p in path.iterdir()
                if not p.is_symlink()
                and (
                    (k == "projects" and p.is_dir() and (p / "prepare-report.json").is_file())
                    or (k == "inbox" and p.is_file() and p.suffix.lower() == ".zip")
                    or (k == "sources" and p.is_file() and p.suffix.lower() in (".obj", ".c4d"))
                )
            )[:200]
            for k, path in self.dirs.items()
            if k != "out"
        }

    def game_path(self):
        require(
            self.game and Path(self.game).is_absolute() and Path(self.game).is_dir(),
            "请先配置 game_root",
        )
        return self.game

    def vehicles(self, query):
        require(
            isinstance(query, str) and 0 < len(query.strip()) <= 100 and not query.startswith("-"),
            "请输入检索词",
        )
        results = self.run("vehicles", "--game-root", self.game_path(), query).splitlines()
        return {"matches": len(results), "rows": [line.split("\t", 2) for line in results[:50]]}

    def extract(self, vehicle):
        leaf(vehicle)
        folder = Path(tempfile.mkdtemp(prefix="extract-", dir=self.dirs["out"]))
        self.run("extract", "--game-root", self.game_path(), "--vehicle", vehicle, "--out", folder)
        zips = [str(p) for p in folder.glob("*.zip") if p.is_file()]
        require(zips, "CLI 未生成模型 ZIP")
        return {"archives": zips, "next": "手动整理 Reused 对象并把 OBJ 放到 sources。"}

    def prepare(self, vehicle, source, project, scale=200):
        leaf(vehicle)
        path = inside(self.dirs["sources"], source)
        suffix = path.suffix.lower()
        require(path.is_file() and suffix in (".obj", ".c4d"), "仅接受 sources 下的 OBJ 或 C4D 场景")
        extra = ["--c4dpy", self.tool(self.c4dpy, "c4dpy")] if suffix == ".c4d" else []
        folder = inside(self.dirs["projects"], project)
        require(not folder.exists(), "项目已经存在，请指定新名称")
        require(scale in SCALES, "无效 Camo 比例")
        self.run(
            "prepare",
            "--name",
            project,
            "--scene",
            path,
            "--game-root",
            self.game_path(),
            "--vehicle",
            vehicle,
            "--out",
            folder,
            "--hidden-faces",
            "keep",
            "--camo-scale",
            scale,
            *extra,
        )
        expected = "Painter.fbx" if suffix == ".c4d" else "Painter.obj"
        require(inside(folder, expected).is_file(), "CLI 未生成 " + expected)
        return self.inspect(project)

    def report(self, project):
        folder = inside(self.dirs["projects"], project)
        require(inside(folder, "project.json").is_file(), "缺少 Camo Translator project.json")
        path = inside(folder, "prepare-report.json")
        r = read_json(path)
        require(
            isinstance(r.get("slots"), list) and r["slots"] and r.get("vehicle"), "无效的准备报告"
        )
        return folder, path, r

    def inspect(self, project):
        folder, path, r = self.report(project)
        uv = r.get("uv2_overlaps") or {}
        model = self.painter_model(folder)
        return {
            "vehicle": r["vehicle"],
            "report": str(path),
            "model": str(model) if model else None,
            "scale": uv.get("scale_percent"),
            "overlap_pairs": len(uv.get("overlaps", [])),
            "reused_without_uv2": uv.get("reused_without_uv2"),
            "slots": r["slots"][:120],
            "slot_count": len(r["slots"]),
        }

    def check(self, project, packages, normal="flip-green", stage=None, *, for_blender=False,
              legacy_scale=None):
        require(normal in ["flip-green", "keep"], "normal 只支持 flip-green 或 keep")
        folder, report_path, report = self.report(project)
        scale = (report.get("uv2_overlaps") or {}).get("scale_percent")
        if scale is None:
            require(type(legacy_scale) is int and legacy_scale in SCALES,
                    "旧报告缺少缩放，请显式选择原工程档位（legacy_scale）")
            scale = legacy_scale
        else:
            require(type(scale) is int and scale in SCALES, "报告中的缩放档位无效")
            require(legacy_scale is None, "报告已有缩放档位，无需指定 legacy_scale")
        report_hash = digest(report_path)
        require(isinstance(packages, list) and 1 <= len(packages) <= 32, "需要 1 到 32 个交接包")
        token = hashlib.sha256()
        token.update(json.dumps([project, packages]).encode())
        token.update((digest(folder / "project.json") + report_hash + normal).encode())
        if legacy_scale is not None:
            token.update(f"legacy_scale={scale};".encode())
        selected, source_names, seen_names, shared, images = [], set(), set(), [], []
        ref = None
        total = 0
        with ExitStack() as stack:
            for package in packages:
                path = inside(self.dirs["inbox"], package)
                require(
                    path.suffix.lower() == ".zip"
                    and path.is_file()
                    and path.stat().st_size <= 512 * MIB,
                    "请使用 inbox 下的扩展 ZIP，每个文件最大 512 MiB",
                )
                token.update(digest(path).encode())
                z = stack.enter_context(ZipFile(path))
                items = z.infolist()
                require(
                    1 < len(items) <= 4097
                    and len({i.filename for i in items}) == len(items)
                    and all(
                        i.compress_type in (ZIP_STORED, ZIP_DEFLATED)
                        and not i.flag_bits & 1
                        and i.file_size <= 300 * MIB
                        for i in items
                    ),
                    "交接包有重复条目、加密或文件超限",
                )
                total += sum(i.file_size for i in items)
                require(
                    total <= 2 * 1024 * MIB and sum(i.file_size for i in items) <= 513 * MIB,
                    "交接包解压后过大",
                )
                require(
                    "manifest.json" in z.namelist() and z.getinfo("manifest.json").file_size <= MIB,
                    "缺少扩展清单。请从 Camo Translator 按钮导出",
                )
                m = json.loads(z.read("manifest.json"))
                require(
                    isinstance(m, dict)
                    and m.get("format") == "camo-arachne/1"
                    and m.get("reportSha256") == report_hash
                    and m.get("vehicle") == report["vehicle"],
                    "包与当前准备报告不匹配，请核对工程后重新导出",
                )
                require(
                    isinstance(m.get("project"), str)
                    and 0 < len(m["project"]) <= 150
                    and type(m.get("revision")) is int
                    and m["revision"] >= 0
                    and m.get("channels") in (["color"], list(CHANNELS)),
                    "来源工程、修订号或通道无效",
                )
                identity = (m["project"], m["revision"], m["channels"])
                if ref is None:
                    ref = identity
                require(ref == identity, "禁止混用不同工程、修订或通道组合的包")
                require(
                    isinstance(m.get("shared"), list)
                    and all(isinstance(v, str) for v in m["shared"]),
                    "共享图层记录无效",
                )
                shared.extend(m["shared"])
                expected = {"manifest.json"}
                require(isinstance(m.get("rows"), list) and m["rows"], "没有材质槽")
                for row in m["rows"]:
                    i = row["index"]
                    require(type(i) is int and 0 <= i < len(report["slots"]), "材质槽索引无效")
                    slot = report["slots"][i]
                    name = leaf(slot["name"])
                    require(
                        name == row["slot"]
                        and slot.get("game_texture")
                        and slot["tiles"]
                        and row["tiles"] == slot["tiles"]
                        and len(row["tiles"]) <= 100,
                        "槽名、游戏贴图绑定或瓦片与准备报告不符 · " + name,
                    )
                    source = row["source"]
                    require(
                        isinstance(source, str)
                        and source
                        and source not in source_names
                        and name.casefold() not in seen_names,
                        "重复映射 · " + name,
                    )
                    selected.append(name)
                    source_names.add(source)
                    seen_names.add(name.casefold())
                    side = row["size"]
                    require(type(side) is int and side in SIZES, "无效的源贴图尺寸")
                    require(len(set(slot["tiles"])) == len(slot["tiles"]), "报告中的 UDIM 重复")
                    for t in slot["tiles"]:
                        require(type(t) is int and 1001 <= t <= 1999, "无效 UDIM")
                        for ch in m["channels"]:
                            key = f"s{i}/{ch}.{t}.png"
                            expected.add(key)
                            filename = f"Painter_{name}_{CHANNELS[ch]}.{t}.png"
                            images.append((z, key, side, ch == "normal", filename))
                actual = set(z.namelist())
                require(
                    actual == expected,
                    "瓦片缺失或存在额外文件 · " + str(sorted(actual ^ expected)[:5]),
                )
            for archive, key, side, is_normal, filename in images:
                # The game consumes DirectX. Blender consumes OpenGL, including
                # older builds without ShaderNodeSeparateColor.
                flip = is_normal and ((normal == "flip-green") != for_blender)
                convert_png(
                    archive.read(key), side, flip, None if stage is None else stage / filename,
                    normal_map=is_normal,
                )
        missing = [s["name"] for s in report["slots"] if s["name"] not in selected]
        destinations = {s["game_texture"].casefold() for s in report["slots"] if s["name"] in selected}
        linked = [
            s["name"]
            for s in report["slots"]
            if s["name"] in missing and (s.get("game_texture") or "").casefold() in destinations
        ]
        require(not linked, "请一并导出共用游戏贴图的槽 · " + ", ".join(linked))
        return {
            "project": project,
            "arachne_project": ref[0],
            "revision": ref[1],
            "channels": ref[2],
            "slots": selected,
            "skipped": missing,
            "shared_color": shared,
            "png_count": len(images),
            "normal": normal if "normal" in ref[2] else None,
            "scale": scale,
            "check_id": token.hexdigest(),
        }

    def publish(self, project, packages, check_id, normal="flip-green", size=4096, png_only=False,
                *, camo_size=None, color_adjustment=None, remove_vehicle_decals=False, source=None,
                legacy_scale=None):
        require(type(size) is int and size in SIZES, "输出尺寸不受支持")
        require(camo_size is None or type(camo_size) is int and camo_size in SIZES, "Camo 尺寸不受支持")
        require(color_adjustment is None or color_adjustment in ADJUSTMENTS, "未知色彩补偿")
        require(type(remove_vehicle_decals) is bool, "去贴纸选项应为布尔值")
        require(not (png_only and (color_adjustment or remove_vehicle_decals or camo_size)),
                "只输出 PNG 时不可指定 DDS 选项")
        require(
            isinstance(check_id, str) and len(check_id) == 64,
            "请先执行 check，使用本次返回的 check_id",
        )
        with tempfile.TemporaryDirectory(prefix="camo-", dir=self.dirs["out"]) as tmp:
            work = Path(tmp)
            png = work / "png"
            png.mkdir()
            info = self.check(project, packages, normal, png, legacy_scale=legacy_scale)
            require(info["check_id"] == check_id, "输入或法线选项有变化，请重新检查")
            if source is not None:
                require(source == (info["arachne_project"], info["revision"]), "不是当前工程或修订")
            if not png_only:
                out = work / "skin"
                args = [
                    "export",
                    "--project",
                    inside(self.dirs["projects"], project),
                    "--textures",
                    png,
                    "--out",
                    out,
                    "--size",
                    size,
                    "--camo-scale",
                    info["scale"],
                ]
                for slot in info["slots"]:
                    args.extend(["--slot", slot])
                if "normal" in info["channels"]:
                    args.append("--material")
                if camo_size is not None:
                    args.extend(["--camo-size", camo_size])
                if color_adjustment:
                    args.extend(["--color-adjustment", color_adjustment])
                if remove_vehicle_decals:
                    args.append("--remove-vehicle-decals")
                self.run(*args)
                receipt = read_json(out / "export-report.json")
                files = [receipt["skin_config"]]
                for row in receipt["slots"]:
                    files.append(row["file"])
                    files.extend(row[k] for k in ("material_file", "camo_base_file") if row.get(k))
                require(receipt["slots"] and all(inside(out, f).is_file() for f in files),
                        "找不到报告中列出的 BLK 或 DDS")
                info["files"] = sorted(f.name for f in out.iterdir() if f.suffix in {".dds", ".blk"})
                info["color_adjustment"] = receipt.get("color_adjustment")
                info["remove_vehicle_decals"] = receipt.get("remove_vehicle_decals", False)
                info["base_size"] = receipt.get("base_size")
                info["camo_size"] = receipt.get("camo_size")
                info["conflict_pixels"] = receipt.get("camo_shared_color_conflicts")
                info["missing_uv2_pixels"] = sum(
                    s["reused_pixels_missing_uv2"] for s in receipt["slots"]
                )
                info["shared_uv_pixels"] = sum(
                    s["reused_pixels_sharing_unmarked_uv"] for s in receipt["slots"]
                )
            dest = work.with_name(f"r{info['revision']}-" + work.name.removeprefix("camo-"))
            require(not dest.exists(), "输出目录冲突，请重试")
            info["png"] = str(dest / "png")
            if not png_only:
                info["skin"] = str(dest / "skin")
            (work / "receipt.json").write_text(
                json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8"
            )
            # Publish the entire result atomically. Windows may briefly lock a new file.
            for delay in (0.05, 0.15, 0.35, None):
                try:
                    work.rename(dest)
                    break
                except PermissionError:
                    if delay is None:
                        raise
                    time.sleep(delay)
            return info

    def render(self, project, packages, check_id, normal="flip-green", *, legacy_scale=None):
        """Keep the linked PNGs in their final location for both Blender and FBX."""
        self.tool(self.blender, "blender")
        folder, _, _ = self.report(project)
        model = self.painter_model(folder)
        require(model and (model.suffix == ".fbx" or inside(folder, "Painter.mtl").is_file()),
                "需要 Painter.fbx 或配套的 Painter.obj 和 Painter.mtl")
        dest = Path(tempfile.mkdtemp(prefix="render-", dir=self.dirs["out"]))
        try:
            png, out = dest / "png", dest / "model"
            png.mkdir()
            info = self.check(project, packages, normal, png, for_blender=True, legacy_scale=legacy_scale)
            require(info["check_id"] == check_id, "输入或法线选项有变化，请重新检查")
            self.run("render", "--painter", model, "--textures", png, "--blender", self.blender,
                     "--normal-format", "opengl", "--out", out)
            report = read_json(out / "render-report.json")
            require(all((out / name).is_file() for name in ("Render.blend", "Render.fbx")),
                    "未生成完整的 Blender 和 FBX 文件")
            require(report["linked_pngs"], "渲染模型未关联贴图，请检查槽名")
            return {"painter": str(model), "blend": str(out / "Render.blend"), "fbx": str(out / "Render.fbx"),
                    "report": str(out / "render-report.json"), "normal_format": "opengl",
                    "links": len(report["linked_pngs"]), "slots": report["material_slots"],
                    "missing": report["missing_pngs"][:100], "unused": report.get("unused_pngs", [])[:100]}
        except Exception:
            shutil.rmtree(dest)
            raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--settings", type=Path, default=SETTINGS)
    parser.add_argument("action", choices=["list", "inspect", "import", "check", "png", "export", "render"])
    parser.add_argument("project", nargs="?")
    parser.add_argument("packages", nargs="*")
    parser.add_argument("--normal", choices=["flip-green", "keep"], default="flip-green")
    parser.add_argument("--size", type=int, default=4096, choices=SIZES)
    parser.add_argument("--check-id")
    parser.add_argument("--up", choices=["y", "z"], default="y")
    parser.add_argument("--camo-size", type=int, choices=SIZES)
    parser.add_argument("--legacy-scale", type=int, choices=SCALES,
                        help="仅用于未记录缩放的旧工程，校验与导出须指定相同档位")
    parser.add_argument("--color-adjustment", choices=ADJUSTMENTS)
    parser.add_argument("--remove-vehicle-decals", action="store_true")
    args = parser.parse_args()
    try:
        b = Bridge(args.settings)
        if args.action == "list":
            result = b.inventory()
        elif args.action == "inspect":
            result = b.inspect(args.project)
        elif args.action == "import":
            result = b.import_model(args.project, args.up)
        elif args.action == "check":
            result = b.check(args.project, args.packages, args.normal, legacy_scale=args.legacy_scale)
        elif args.action == "render":
            result = b.render(args.project, args.packages, args.check_id, args.normal,
                              legacy_scale=args.legacy_scale)
        else:
            result = b.publish(
                args.project,
                args.packages,
                args.check_id,
                args.normal,
                args.size,
                args.action == "png",
                camo_size=args.camo_size, color_adjustment=args.color_adjustment,
                remove_vehicle_decals=args.remove_vehicle_decals,
                legacy_scale=args.legacy_scale,
            )
        print(json.dumps(result, ensure_ascii=False, indent=2))
    except (
        ValueError,
        OSError,
        KeyError,
        TypeError,
        RuntimeError,
        BadZipFile,
        subprocess.TimeoutExpired,
    ) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
