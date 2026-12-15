"""Offline acceptance test. Run with the Windows community bundle's embedded Python."""
import asyncio
import http.client
import importlib.util
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import time

from mcp import ClientSession
from mcp.client.stdio import StdioServerParameters, stdio_client


PACKAGE = Path(sys.executable).resolve().parents[3]
CLI = PACKAGE / "bin/arachne.exe"
EXAMPLE = Path(__file__).resolve().parents[1] / "plugins/project-summary"
HINT = "可以按需求通过网络搜索技能获取工作所需的插件。若需要下载插件，向用户提问获取批准"


async def check_stdio(data, env, cli):
    # Use the launcher exactly as distributed, including spaces in its package path.
    notifications = asyncio.Queue()

    async def notice(event):
        if event.logger == "arachne.plugins":
            notifications.put_nowait(event.data["plugin_updates"])

    server = StdioServerParameters(
        command=env["COMSPEC"], args=["/d", "/c", "Arachne-MCP.cmd", "--agent-id", "qa",
                                      "--output-dir", str(data.parent)], cwd=PACKAGE, env=env)
    async with stdio_client(server) as (reader, writer):
        async with ClientSession(reader, writer, logging_callback=notice) as session:
            await session.initialize()
            assert {t.name for t in (await session.list_tools()).tools} == {
                "plugin_find", "plugin_info", "plugin_execute", "plugin_job"}

            async def call(tool, **args):
                reply = await session.call_tool(tool, args)
                assert not reply.isError, reply.content
                return reply.structuredContent

            initial = await call("plugin_info", action="list")
            assert initial["online"] and initial["hint"] == HINT
            assert [p["id"] for p in initial["plugins"] if p["enabled"]] == ["camo"]
            assert "hint" not in await call("plugin_info", action="list")
            # This query uses the original material route, which also checks
            # that the headless service and the CLI have the same build ID.
            projects = await call("plugin_info", action="projects")
            assert projects.get("passed", True), projects
            assert (await call("plugin_find", query="camo"))["matches"][0]["command"] == "camo.export"
            archive = data.parent / "summary.zip"
            packed = cli("plugin", "pack", EXAMPLE, "--output", archive)
            plugin = cli("plugin", "install", archive, "--manual")["plugin"]
            assert plugin["hash"] == packed["hash"] and not plugin["enabled"]
            news = await asyncio.wait_for(notifications.get(), 20)
            assert news["user_briefing"]["required"] and news["user_briefing"]["max_sentences_per_plugin"] == 3
            assert news["user_briefing"]["plugin_ids"] == [plugin["id"]]
            assert (await call("plugin_info", action="ack", batch_id=news["batch_id"]))["acknowledged"]
            cli("plugin", "enable", plugin["id"], "--if-hash", plugin["hash"])
            job = await call("plugin_execute", command=plugin["id"] + ".summary",
                             input={"params": {"title": "社区包验证"}}, key="qa-summary", save_as="summary.json")
            assert job["verified"] and job["delivery"] == "saved"
            assert json.loads((data.parent / "summary.json").read_bytes())["title"] == "社区包验证"
            assert (await call("plugin_job", action="verify", job_id=job["job_id"]))["verified"]
            cli("plugin", "uninstall", plugin["id"], "--if-hash", plugin["hash"])


def check(root):
    assert CLI.is_file() and (PACKAGE / "Arachne-MCP.cmd").is_file()
    assert sys.flags.isolated and importlib.util.find_spec("bpy") is None
    assert not (PACKAGE / "resources/runtime/blender").exists()
    assert not any(PACKAGE.rglob("blender.exe"))
    assert not any(PACKAGE.rglob("blender_manifest.toml"))
    assert not any(PACKAGE.rglob("mesh_looptools.py"))
    # Bytecode in an installation can outlive an update or make the version
    # directory look modified. Stdio and Camo must not write below it.
    bytecode = {p: p.stat().st_mtime_ns for p in PACKAGE.rglob("*.pyc")}
    data = root / "data"
    data.mkdir()
    system = os.environ["SystemRoot"]
    env = {k: os.environ[k] for k in ("TEMP", "TMP", "USERPROFILE", "SystemRoot", "WINDIR", "LOCALAPPDATA")
           if k in os.environ}
    env.update(COMSPEC=system + r"\System32\cmd.exe", PATH=system + r"\System32;" + system,
               ARACHNE_USER_DATA_DIR=str(root), ARACHNE_DATA_DIR=str(data), ARACHNE_SERVICE_STDIN="1",
               HTTP_PROXY="http://127.0.0.1:1", HTTPS_PROXY="http://127.0.0.1:1", NO_PROXY="127.0.0.1,localhost")

    def cli(*args):
        result = subprocess.run([CLI, *args], env=env, cwd=root, capture_output=True, timeout=120,
                                creationflags=subprocess.CREATE_NO_WINDOW)
        assert result.returncode == 0, (result.stdout, result.stderr)
        return json.loads(result.stdout)

    initial = cli("plugin", "list")
    assert initial["hint"] == HINT and not initial["online"]
    assert [p["id"] for p in initial["plugins"] if p["enabled"]] == ["camo"]
    assert not any(p["kind"] == "blender" for p in initial["plugins"])
    assert initial["blender_runtime"] == "on_demand"
    assert not (data / "camo-translator").exists()
    camo = next(p for p in initial["plugins"] if p["id"] == "camo")
    assert cli("plugin", "describe", "camo.export")["commands"][0]["id"] == "camo.export"
    cli("plugin", "disable", "camo", "--if-hash", camo["hash"])
    assert not any(p["enabled"] for p in cli("plugin", "list")["plugins"])
    cli("plugin", "enable", "camo", "--if-hash", camo["hash"])
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    with subprocess.Popen([CLI, "plugin", "serve", "--port", str(port)], cwd=root, env=env,
                          creationflags=subprocess.CREATE_NO_WINDOW, stdin=subprocess.PIPE) as service:
        try:
            for _ in range(180):
                if service.poll() is not None:
                    raise RuntimeError("Workbench exited")
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=1)
                try:
                    conn.request("GET", "/api/health")
                    response = conn.getresponse()
                    if response.status == 200:
                        build = json.loads((PACKAGE / "resources/build-info.json").read_bytes())
                        assert json.loads(response.read())["buildId"] == build["buildId"]
                        break
                except OSError:
                    pass
                finally:
                    conn.close()
                time.sleep(.2)
            else:
                raise TimeoutError("Workbench startup")
            asyncio.run(check_stdio(data, env, cli))
            assert [p["id"] for p in cli("plugin", "list")["plugins"] if p["enabled"]] == ["camo"]
        finally:
            service.stdin.close()
            service.wait(timeout=60)
    assert not list((data / "plugin-agent-v1/native").glob("*.json"))
    assert not list((data / "plugin-agent-v1").glob("blender-*"))
    assert bytecode == {p: p.stat().st_mtime_ns for p in PACKAGE.rglob("*.pyc")}
    print("PASS clean default, offline switch, first hint, MCP stdio, user notice, ZIP execution and verification")


if __name__ == "__main__":
    if not __debug__ or os.name != "nt":
        raise SystemExit("Use the bundle's Windows Python without -O.")
    with tempfile.TemporaryDirectory(prefix="Arachne QA ") as folder:
        check(Path(folder))
