"""Start the source workbench with the optional local Camo panel enabled."""

import argparse
import os
import subprocess
import sys
import webbrowser
from pathlib import Path

from bridge import SETTINGS, Bridge, require


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--settings", type=Path, default=SETTINGS)
    parser.add_argument("--node", default="node")
    parser.add_argument("--open", action="store_true", help="Open the workspace in the default browser")
    args = parser.parse_args()
    bridge = Bridge(args.settings)
    require(type(bridge.port) is int and 1024 <= bridge.port <= 65535, "arachne_port 无效")
    print(bridge.cli_version(), flush=True)
    console = Path(__file__).resolve().parents[2] / "workbench" / "console"
    env = dict(os.environ, ARACHNE_CAMO_PYTHON=sys.executable,
               ARACHNE_CAMO_SETTINGS=str(args.settings.resolve()))
    if bridge.data:
        require(Path(bridge.data).is_absolute(), "arachne_data 必须为绝对路径")
        env["ARACHNE_DATA_DIR"] = bridge.data
        env["ARACHNE_ALLOW_EXTERNAL_DATA"] = "1"
    entry = Path(__file__).resolve().with_name("plugin") / "register.mjs"
    cmd = [args.node, "--import", entry.as_uri(), "server.mjs", "--port", str(bridge.port)]
    if not args.open:
        return subprocess.call(cmd, cwd=console, env=env)
    url = f"http://127.0.0.1:{bridge.port}"
    with subprocess.Popen(cmd, cwd=console, env=env, stdout=subprocess.PIPE, encoding="utf-8") as server:
        for line in server.stdout:
            print(line, end="", flush=True)
            if url in line:
                webbrowser.open(url)
                break
        for line in server.stdout:
            print(line, end="", flush=True)
        return server.wait()


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, RuntimeError, OSError) as exc:
        sys.exit(str(exc))
    except KeyboardInterrupt:
        pass
