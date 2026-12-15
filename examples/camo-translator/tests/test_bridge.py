"""Tests use synthetic flat swatches, never a game installation."""

import asyncio
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from bridge import Bridge
from example import example
from panel import handle, receive


class BridgeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.cfg = example(self.root)
        self.b = Bridge(self.cfg)
        self.args = ("Swatches", ["swatches.zip"])
        self.input = self.root / "inbox" / "swatches.zip"

    def altered(self, patch_manifest=None, remove=None, extra=None):
        folder = self.root / "inbox"
        with zipfile.ZipFile(self.input) as src, zipfile.ZipFile(folder / "other.zip", "w") as out:
            for path in src.namelist():
                if path == remove:
                    continue
                data = src.read(path)
                if path == "manifest.json" and patch_manifest:
                    data = json.dumps({**json.loads(data), **patch_manifest})
                out.writestr(path, data)
            if extra:
                out.writestr(extra, b"unexpected")

    def test_two_tiles_with_normal_conventions(self):
        for mode, g in [("keep", 64), ("flip-green", 191)]:
            checked = self.b.check(*self.args, normal=mode)
            result = self.b.publish(*self.args, checked["check_id"], normal=mode, png_only=True)
            png = Path(result["png"])
            self.assertEqual(len(list(png.glob("*.png"))), 8)
            for key, expected in [
                ("BaseColor.1001", (239, 68, 68)),
                ("BaseColor.1002", (13, 148, 136)),
                ("Normal.1001", (128, g, 237)),
                ("Roughness.1001", (114, 114, 114)),
            ]:
                with Image.open(png / f"Painter_Swatch_{key}.png") as im:
                    self.assertEqual(im.getpixel((4, 4))[:3], expected)

    def test_missing_tile(self):
        self.altered(remove="s0/color.1001.png")
        with self.assertRaisesRegex(ValueError, "瓦片缺失"):
            self.b.check("Swatches", ["other.zip"])

    def test_publish_handles_a_transient_output_lock(self):
        original = Path.rename
        blocked = True

        def locked_once(path, target):
            nonlocal blocked
            if blocked:
                blocked = False
                raise PermissionError("locked")
            return original(path, target)

        token = self.b.check(*self.args)["check_id"]
        with patch.object(Path, "rename", locked_once):
            receipt = self.b.publish(*self.args, token, png_only=True)
        folder = Path(receipt["png"]).parent
        self.assertEqual(list((self.root / "out").iterdir()), [folder])
        self.assertEqual(json.loads((folder / "receipt.json").read_bytes()), receipt)
        self.assertEqual(len(list((folder / "png").glob("*.png"))), 8)

    def test_failed_publication_leaves_no_partial_result(self):
        token = self.b.check(*self.args)["check_id"]
        with patch.object(Path, "rename", side_effect=PermissionError("locked")):
            with self.assertRaises(PermissionError):
                self.b.publish(*self.args, token, png_only=True)
        self.assertFalse(list((self.root / "out").iterdir()))

    def test_fbx_project_does_not_need_companion_obj(self):
        folder = self.root / "projects" / "Swatches"
        fbx = folder / "Painter.fbx"
        fbx.write_bytes(b"model for discovery")
        self.assertEqual(self.b.inspect("Swatches")["model"], str(fbx))
        for name in ("Painter.obj", "Painter.mtl"):
            (folder / name).unlink()
        self.assertEqual(self.b.inspect("Swatches")["model"], str(fbx))
        info = handle(self.b, {"action": "report", "project": "Swatches"}, None)
        self.assertEqual(info["model"], "Painter.fbx")

    @unittest.skipUnless(os.getenv("ARACHNE_CAMO_BLENDER") and os.getenv("ARACHNE_CAMO_CLI"),
                         "Requires Blender and Camo 0.6 CLI")
    def test_real_fbx_paint_copy_and_render_source(self):
        folder = self.root / "projects" / "Swatches"
        fbx = folder / "Painter.fbx"
        self.b.blender = os.environ["ARACHNE_CAMO_BLENDER"]
        self.b.cli = os.environ["ARACHNE_CAMO_CLI"]
        # A real FBX, including UVs, made entirely from a synthetic plane.
        script = """
import bpy, sys
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_plane_add()
bpy.context.object.data.materials.append(bpy.data.materials.new("Swatch"))
bpy.ops.export_scene.fbx(filepath=sys.argv[-1], bake_anim=False)
"""
        subprocess.run([self.b.blender, "--background", "--factory-startup", "--disable-autoexec",
                        "--python-exit-code", "1", "--python-expr", script, "--", str(fbx)],
                       check=True, timeout=120, capture_output=True,
                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        for name in ("Painter.obj", "Painter.mtl"):
            (folder / name).unlink()
        original = fbx.read_bytes()
        with tempfile.TemporaryDirectory(dir=self.root) as tmp:
            data = self.b.paint_glb(fbx, Path(tmp)).read_bytes()
            self.assertEqual(data[:4], b"glTF")
            gltf = json.loads(data[20:20 + int.from_bytes(data[12:16], "little")])
            self.assertIn("TEXCOORD_0", gltf["meshes"][0]["primitives"][0]["attributes"])
            self.assertEqual(gltf["materials"][0]["name"], "Swatch")
        result = self.b.render(*self.args, self.b.check(*self.args)["check_id"])
        self.assertEqual(result["painter"], str(fbx))
        self.assertTrue(Path(result["blend"]).is_file())
        self.assertEqual(fbx.read_bytes(), original)
        self.assertFalse((folder / "Painter.obj").exists())

    def test_prepare_from_c4d_requires_local_c4dpy(self):
        (self.root / "sources" / "test.c4d").touch()
        self.assertIn("test.c4d", self.b.inventory()["sources"])
        with self.assertRaisesRegex(ValueError, "c4dpy"):
            self.b.prepare("example", "test.c4d", "NewProject")
        self.assertFalse((self.root / "projects" / "NewProject").exists())

    def test_legacy_scale_is_explicit_and_bound_to_the_check(self):
        path = self.root / "projects" / "Swatches" / "prepare-report.json"
        report = json.loads(path.read_bytes())
        del report["uv2_overlaps"]
        raw = json.dumps(report).encode()
        path.write_bytes(raw)
        from hashlib import sha256
        self.altered({"reportSha256": sha256(raw).hexdigest()})
        args = ("Swatches", ["other.zip"])
        for value in (None, 101, 100.0, True):
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "缩放"):
                self.b.check(*args, legacy_scale=value)
        check = self.b.check(*args, legacy_scale=100)
        self.assertEqual(check["scale"], 100)
        with self.assertRaisesRegex(ValueError, "重新检查"):
            self.b.publish(*args, check["check_id"], png_only=True, legacy_scale=200)
        result = self.b.publish(*args, check["check_id"], png_only=True, legacy_scale=100)
        self.assertEqual(result["scale"], 100)
        self.assertEqual(path.read_bytes(), raw)

    def test_legacy_scale_cannot_override_prepared_project(self):
        with self.assertRaisesRegex(ValueError, "缩放"):
            self.b.check(*self.args, legacy_scale=100)

    def test_panel_rejects_unknown_options_before_export(self):
        check = self.b.check(*self.args)
        req = dict(action="export", project="Swatches", source="mock-swatches", revision=7,
                   package="swatches.zip", check_id=check["check_id"], normal="flip-green", size=512)
        for key, value, error in [("color_adjustment", "invalid", "色彩补偿"),
                                  ("remove_vehicle_decals", "false", "布尔")]:
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, error):
                handle(self.b, {**req, key: value}, None)
        self.assertFalse(list((self.root / "out").iterdir()))

    def test_panel_rejects_truncated_data_and_wrong_revision_without_leaving_zip(self):
        data = self.input.read_bytes()
        for revision, length in [(7, len(data) + 1), (7, len(data) - 1), (8, len(data))]:
            with self.assertRaises(ValueError):
                receive(self.b, "Swatches", "flip-green", ("mock-swatches", revision),
                        io.BytesIO(data), length)
            self.assertEqual(self.b.inventory()["inbox"], ["swatches.zip"])
        checked = receive(self.b, "Swatches", "flip-green", ("mock-swatches", 7),
                          io.BytesIO(data), len(data))
        self.assertEqual(checked["png_count"], 8)
        with self.assertRaisesRegex(ValueError, "当前工程"):
            self.b.publish("Swatches", [checked["package"]], checked["check_id"],
                           source=("different-project", 7))
        self.assertFalse(list((self.root / "out").iterdir()))

    def test_render_normal_direction(self):
        for mode, green in [("keep", 191), ("flip-green", 64)]:
            output = self.root / "out" / mode
            output.mkdir()
            self.b.check(*self.args, normal=mode, stage=output, for_blender=True)
            with Image.open(output / "Painter_Swatch_Normal.1001.png") as image:
                self.assertEqual(image.getpixel((4, 4))[:3], (128, green, 237))

    def test_reject_old_cli(self):
        with patch.object(self.b, "run", return_value="camo-translator 0.2.2"):
            with self.assertRaisesRegex(ValueError, "0.6"):
                self.b.cli_version()

    def test_cannot_publish_incomplete_material(self):
        def simulate(*args):
            self.assertIn("--remove-vehicle-decals", args)
            self.assertEqual(args[args.index("--color-adjustment") + 1], "full-v2")
            self.assertEqual(args[args.index("--camo-size") + 1], 1024)
            path = Path(args[args.index("--out") + 1])
            path.mkdir()
            (path / "swatch.blk").write_bytes(b"test")
            (path / "swatch_c.dds").write_bytes(b"test")
            report = {"skin_config": "swatch.blk",
                      "slots": [{"file": "swatch_c.dds", "material_file": "missing_n.dds"}]}
            (path / "export-report.json").write_text(json.dumps(report))

        with patch.object(self.b, "run", side_effect=simulate):
            with self.assertRaisesRegex(ValueError, "DDS"):
                self.b.publish(*self.args, self.b.check(*self.args)["check_id"], camo_size=1024,
                               color_adjustment="full-v2", remove_vehicle_decals=True)
        self.assertFalse(list((self.root / "out").iterdir()))

    def test_invalid_paths(self):
        self.altered(extra="../unsafe")
        for name in ["other.zip", "../../swatches.zip", r"..\unsafe.zip", "NUL.zip", "C:/test.zip"]:
            with self.assertRaises(ValueError):
                self.b.check("Swatches", [name])
        self.assertFalse((self.root / "unsafe").exists())

    def test_revision_mix(self):
        self.altered({"revision": 8})
        with self.assertRaisesRegex(ValueError, "修订"):
            self.b.check("Swatches", ["swatches.zip", "other.zip"])

    def test_report_mismatch(self):
        self.altered({"reportSha256": "0" * 64})
        with self.assertRaisesRegex(ValueError, "准备报告"):
            self.b.check("Swatches", ["other.zip"])

    def test_recheck_input_before_publish(self):
        token = self.b.check(*self.args)["check_id"]
        project = self.root / "projects" / "Swatches" / "project.json"
        project.write_bytes(project.read_bytes() + b"\n")
        with self.assertRaisesRegex(ValueError, "重新检查"):
            self.b.publish(*self.args, token, png_only=True)
        self.assertFalse(list((self.root / "out").iterdir()))

    def test_cli_arguments_and_receipt(self):
        def simulate(*args):
            self.assertEqual(args[0], "export")
            self.assertIn("--material", args)
            self.assertEqual(args[args.index("--slot") + 1], "Swatch")
            self.assertEqual(args[args.index("--camo-scale") + 1], 130)
            path = Path(args[args.index("--out") + 1])
            self.assertFalse(path.exists())
            path.mkdir()
            (path / "swatch.blk").write_bytes(b"test")
            (path / "swatch_c.dds").write_bytes(b"test")
            data = {
                "skin_config": "swatch.blk",
                "camo_shared_color_conflicts": 5,
                "slots": [
                    {
                        "file": "swatch_c.dds",
                        "reused_pixels_missing_uv2": 2,
                        "reused_pixels_sharing_unmarked_uv": 3,
                    }
                ],
            }
            (path / "export-report.json").write_text(json.dumps(data))

        with patch.object(self.b, "run", side_effect=simulate):
            r = self.b.publish(*self.args, self.b.check(*self.args)["check_id"])
        self.assertEqual(
            (r["conflict_pixels"], r["missing_uv2_pixels"], r["shared_uv_pixels"]), (5, 2, 3)
        )

    def test_mcp_stdio(self):
        async def smoke():
            params = StdioServerParameters(
                command=sys.executable,
                args=[str(ROOT / "camo_mcp.py"), "--settings", str(self.cfg)],
            )
            async with (
                stdio_client(params) as (reader, writer),
                ClientSession(reader, writer) as client,
            ):
                await client.initialize()
                self.assertEqual({t.name for t in (await client.list_tools()).tools}, {
                    "camo_status", "camo_list", "camo_vehicles", "camo_extract", "camo_prepare",
                    "camo_inspect", "camo_check", "camo_export", "camo_render", "camo_import",
                    "arachne_projects",
                })
                payload = {"project": "Swatches", "packages": ["swatches.zip"]}
                check = await client.call_tool("camo_check", payload)
                self.assertFalse(check.isError, check.content)
                result = await client.call_tool(
                    "camo_export",
                    {**payload, "check_id": check.structuredContent["check_id"], "png_only": True},
                )
                self.assertFalse(result.isError, result.content)
                self.assertEqual(result.structuredContent["png_count"], 8)

        asyncio.run(smoke())

    @unittest.skipUnless(os.getenv("ARACHNE_CAMO_CLI"), "Requires Camo 0.6 CLI")
    def test_real_mcp_cli(self):
        blender = os.getenv("ARACHNE_CAMO_BLENDER")
        self.cfg.write_text(json.dumps({"workspace": str(self.root), "cli": os.environ["ARACHNE_CAMO_CLI"],
                                        "blender": blender}), encoding="utf-8")

        async def real():
            params = StdioServerParameters(
                command=sys.executable,
                args=[str(ROOT / "camo_mcp.py"), "--settings", str(self.cfg)],
            )
            async with (
                stdio_client(params) as (reader, writer),
                ClientSession(reader, writer) as client,
            ):
                await client.initialize()

                async def call(name, args):
                    result = await client.call_tool(name, args)
                    self.assertFalse(result.isError, result.content)
                    return result.structuredContent

                self.assertIn("0.6.", (await call("camo_status", {}))["version"])
                payload = {"project": "Swatches", "packages": ["swatches.zip"]}
                payload["check_id"] = (await call("camo_check", payload))["check_id"]
                result = await call("camo_export", {**payload, "size": 512, "camo_size": 1024,
                                                    "color_adjustment": "a3-shadows"})
                self.assertEqual(result["base_size"], 512)
                self.assertEqual(result["camo_size"], 1024)
                self.assertEqual(result["color_adjustment"], "a3-shadows")
                self.assertEqual(result["files"], ["swatch_c.dds", "swatch_demo.blk", "swatch_n.dds"])
                if blender:
                    render = await call("camo_render", payload)
                    self.assertEqual((render["links"], render["slots"], render["missing"]), (8, 2, []))
                    self.assertTrue(Path(render["blend"]).is_file() and Path(render["fbx"]).is_file())

        asyncio.run(real())


if __name__ == "__main__":
    unittest.main()
