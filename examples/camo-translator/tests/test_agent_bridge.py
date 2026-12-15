"""Only local synthetic files and test-owned child processes are used."""

import subprocess
import struct
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent_bridge import AgentBridge, inspect, verify_dds
from example import example


class AgentTests(unittest.TestCase):
    def test_truncated_texture_cannot_pass_header_verification(self):
        with tempfile.TemporaryDirectory() as folder:
            dds = Path(folder) / "sample.dds"
            header = struct.pack("<4s5I", b"DDS ", 124, 4111, 512, 512, 2048)
            dds.write_bytes(header.ljust(128, b"\0") + b"x")
            with self.assertRaisesRegex(ValueError, "DDS"):
                verify_dds(dds, 512)

    def test_plan_does_not_initialize_inbox_or_output(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            cfg = example(root)
            (root / "inbox" / "swatches.zip").unlink()
            for name in ("inbox", "out", "sources"):
                (root / name).rmdir()
            bridge = AgentBridge(cfg)
            bridge.cli = sys.executable
            self.assertEqual(inspect(bridge, "Swatches")["report"]["scale"], 130)
            self.assertEqual(sorted(x.name for x in root.iterdir()), ["demo.json", "projects"])

    def test_cancellation_stops_the_child_before_return(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            bridge = AgentBridge(example(root))
            marker = root / "completed"
            command = [sys.executable, "-c", "import sys,time,pathlib; time.sleep(0.9);"
                       "pathlib.Path(sys.argv[1]).touch()", str(marker)]
            timer = threading.Timer(0.15, bridge.cancelled.set)
            timer.start()
            try:
                with self.assertRaises(InterruptedError):
                    bridge._invoke(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            finally:
                timer.cancel()
            time.sleep(1.0)
            self.assertFalse(marker.exists())


if __name__ == "__main__":
    unittest.main()
