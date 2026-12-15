"""Set ARACHNE_PYTHON_ARCHIVE to the official embeddable ZIP for the Windows test."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch
import stage_python


AGENT = Path(__file__).resolve().parent
CAMO = AGENT.parent / "camo-translator"
ARCHIVE = os.environ.get("ARACHNE_PYTHON_ARCHIVE")


def build(root, archive):
    return subprocess.run(
        [sys.executable, "-B", AGENT / "stage_python.py", root, "--archive", archive],
        capture_output=True, text=True, timeout=120,
    )


class PortablePython(unittest.TestCase):
    def test_stage_retries_only_transient_locked_directory_and_never_replaces_output(self):
        src, dst = Mock(), Mock()
        src.rename.side_effect = [PermissionError("busy"), None]
        dst.exists.return_value = False
        with patch("time.sleep") as wait:
            stage_python.publish(src, dst)
            self.assertEqual(src.rename.call_count, 2)
            wait.assert_called_once()
        dst.exists.return_value = True
        with self.assertRaises(FileExistsError):
            stage_python.publish(src, dst)
        self.assertEqual(src.rename.call_count, 2)
        dst.exists.return_value = False
        src.rename.side_effect = OSError("broken filesystem")
        with self.assertRaisesRegex(OSError, "broken filesystem"):
            stage_python.publish(src, dst)
        self.assertEqual(src.rename.call_count, 3)

    def test_wrong_archive_is_rejected_before_unpacking(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            bad = root / "wrong.zip"
            bad.write_bytes(b"not the embedded runtime")
            result = build(root, bad)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("SHA-256", result.stderr)
            self.assertFalse((root / "runtime/python").exists())

    @unittest.skipUnless(os.name == "nt" and ARCHIVE, "needs the Windows x64 Python archive")
    def test_relocated_interpreter_loads_both_servers_without_a_system_python(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            root = folder / "resources"
            result = build(root, ARCHIVE)
            self.assertEqual(result.returncode, 0, result.stderr)
            runtime = root / "runtime/python"
            paths = (runtime / "python312._pth").read_text().splitlines()
            self.assertFalse(any(Path(p).is_absolute() or p.startswith("import ") for p in paths))
            for name in ("pyvenv.cfg", "settings.json", "direct_url.json", "*.pth", "*.pyc", "pip"):
                self.assertFalse(list(runtime.rglob(name)), name)
            workspace = root / "workspace/examples"
            for src in (AGENT / "plugin_mcp.py", AGENT / "compact.py", AGENT / "glb_metrics.py",
                        CAMO / "camo_mcp.py", CAMO / "bridge.py",
                        CAMO / "agent_bridge.py", CAMO / "panel.py", CAMO / "start_workbench.py"):
                dest = workspace / src.parent.name / src.name
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(src, dest)
            moved = root.rename(folder / "便携 副本")
            env = dict(os.environ, PATH="", PYTHONHOME=str(folder), PYTHONPATH=str(folder))
            (folder / "bridge.py").write_text("raise RuntimeError('foreign import')", encoding="utf-8")

            def run(*args):
                return subprocess.run(
                    [moved / "runtime/python/python.exe", "-B", "-X", "utf8", *args],
                    cwd=folder, env=env, check=True, timeout=60, stdout=subprocess.PIPE,
                ).stdout.decode("utf-8")

            for script, flag in (("agent/plugin_mcp.py", "--cli"), ("camo-translator/camo_mcp.py", "--settings")):
                self.assertIn(flag, run(moved / "workspace/examples" / script, "--help"))
            script = folder / "ordinary.py"
            script.write_text("""
import io, json, sys, ssl
from pathlib import Path
import agent_bridge, bridge, camo_mcp, httpx, panel, plugin_mcp, start_workbench
from PIL import Image
from mcp.client.stdio import stdio_client
from mcp.server.fastmcp import FastMCP
stream = io.BytesIO()
Image.new('RGB', (4, 4), 'red').save(stream, 'PNG')
bridge.convert_png(stream.getvalue(), 4, False)
with httpx.Client(trust_env=False):
    pass
print(json.dumps([sys.flags.isolated, sys.prefix, sys.path, bridge.__file__]))
""", encoding="utf-8")
            isolated, prefix, paths, source = json.loads(run(script))
            self.assertEqual(isolated, 1)
            self.assertEqual(Path(prefix), moved / "runtime/python")
            self.assertTrue(all(Path(p).resolve().is_relative_to(moved) for p in paths))
            self.assertEqual(Path(source).resolve(), moved / "workspace/examples/camo-translator/bridge.py")


if __name__ == "__main__":
    unittest.main()
