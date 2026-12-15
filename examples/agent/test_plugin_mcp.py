"""End-to-end contract with the real Rust binary and a disposable workbench."""
import asyncio
import io
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import unittest
import zipfile
from urllib.request import Request, urlopen

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

ROOT = Path(__file__).resolve().parents[2] / "workbench" / "console"
CLI = ROOT / ("arachne.exe" if os.name == "nt" else "arachne")
NODE = os.environ.get("ARACHNE_NODE", "node")
SERVER = Path(__file__).with_name("plugin_mcp.py")


def package(plugin_id):
    manifest = dict(id=plugin_id, api=2, version="1.0.0", name="工程清单", point="workspace.command",
                    permissions=["download"], commands=[dict(id="save", description="Save a text receipt",
                    inputSchema=dict(type="object", properties={}, additionalProperties=False))])
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as f:
        f.writestr("plugin.json", json.dumps(manifest, ensure_ascii=False))
        f.writestr("main.mjs", 'async function run(api){return {file:{name:"ok.txt",blob:new Blob(["saved"])}}}')
    return stream.getvalue()


class TestGateway(unittest.IsolatedAsyncioTestCase):
    async def test_session(self):
        with tempfile.TemporaryDirectory() as folder, socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
            sock.close()
            base = f"http://127.0.0.1:{port}"
            env = dict(os.environ, ARACHNE_DATA_DIR=folder, ARACHNE_ALLOW_EXTERNAL_DATA="1",
                       ARACHNE_NODE=NODE, ARACHNE_SERVICE_STDIN="1")
            host = subprocess.Popen([NODE, "server.mjs", "--port", str(port)], stdin=subprocess.PIPE,
                                    cwd=ROOT, env=env, stdout=subprocess.DEVNULL, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            try:
                for _ in range(160):
                    try:
                        with urlopen(base + "/api/health", timeout=1) as r:
                            self.assertEqual(r.status, 200)
                        break
                    except OSError:
                        await asyncio.sleep(0.1)
                else:
                    self.fail("Workbench did not start")
                args = StdioServerParameters(command=sys.executable, args=["-u", str(SERVER), "--cli", str(CLI),
                    "--data-dir", folder, "--profile", "full", "--agent-id", "test-agent", "--output-dir", folder], env=env)
                log = asyncio.Queue()

                async def delivered(msg):
                    if msg.logger == "arachne.plugins":
                        log.put_nowait(msg.data)

                async with stdio_client(args) as (reader, writer):
                    async with ClientSession(reader, writer, logging_callback=delivered) as session:
                        hello = await session.initialize()
                        self.assertTrue(hello.capabilities.tools.listChanged)
                        tools = {t.name for t in (await session.list_tools()).tools}
                        self.assertTrue({"plugin_list", "plugin_capabilities", "plugin_source", "job_verify",
                                        "job_cancel", "plugin_plan", "plugin_run", "plugin_ack"} <= tools)
                        self.assertNotIn("plugin_install", tools)
                        self.assertNotIn("job_apply", tools)

                        async def call(name, **params):
                            result = await session.call_tool(name, params)
                            self.assertFalse(result.isError, result.content)
                            return result.structuredContent

                        first = await call("plugin_list")
                        self.assertIn("向用户提问获取批准", first["hint"])
                        self.assertNotIn("hint", await call("plugin_list"))
                        payload = package("demo.mcp")
                        request = Request(base + "/api/plugins/install", data=payload,
                                          headers={"Origin": base, "Content-Type": "application/zip"})
                        with urlopen(request, timeout=5) as response:
                            p = json.load(response)
                        self.assertEqual(p["installed_by"], "user")
                        notice = (await asyncio.wait_for(log.get(), 15))["plugin_updates"]
                        self.assertEqual(notice["user_briefing"]["max_sentences_per_plugin"], 3)
                        self.assertIn("每个插件最多 3 句话", notice["user_briefing"]["guidance"])
                        self.assertEqual(notice["added"][0]["id"], "demo.mcp")
                        self.assertEqual(notice["batch_id"], (await call("plugin_news"))["plugin_updates"]["batch_id"])
                        info = await call("plugin_describe", id="demo.mcp")
                        self.assertFalse(info["enabled"])
                        src = await call("plugin_source", id="demo.mcp", hash=info["hash"])
                        self.assertIn("async function run", src["source"])
                        self.assertTrue((await call("plugin_ack", batch_id=notice["batch_id"]))["acknowledged"])
                        self.assertNotIn("plugin_updates", await call("plugin_news"))
                        bad = await session.call_tool("plugin_plan", {"command": "demo.mcp.save", "input": {}})
                        self.assertTrue(bad.isError)
                        self.assertEqual(bad.structuredContent["error"]["code"], "plugin_disabled")
                        subprocess.run([CLI, "--data-dir", folder, "plugin", "enable", p["id"], "--if-hash", p["hash"]],
                                       cwd=ROOT, env=env, check=True, capture_output=True)
                        plan = await call("plugin_plan", command="demo.mcp.save", input={})
                        job = await call("plugin_run", plan_id=plan["plan_id"], key="test-key", wait=True)
                        self.assertTrue(job["verified"])
                        self.assertTrue((await call("job_status", key="test-key"))["terminal"])
                        self.assertTrue((await call("job_verify", job_id=job["job_id"]))["verified"])
                        self.assertEqual((Path(job["output_directory"]) / "ok.txt").read_bytes(), b"saved")
                        found = await call("plugin_find", query="receipt")
                        self.assertEqual(found["matches"][0]["command"], "demo.mcp.save")
                        task = dict(command="demo.mcp.save", input={}, key="publish", save_as="demo.txt")
                        short = await call("plugin_execute", **task)
                        self.assertTrue(short["verified"])
                        self.assertEqual(Path(short["saved"]["path"]).read_bytes(), b"saved")
                        self.assertEqual((await call("plugin_execute", **task))["job_id"], short["job_id"])
                        (Path(folder) / "demo.txt").write_bytes(b"custom")
                        refused = await session.call_tool("plugin_execute", task)
                        self.assertTrue(refused.isError)
                        self.assertEqual(refused.structuredContent["error"]["code"], "already_exists")
                        self.assertTrue(refused.structuredContent["artifacts_published"])
                        self.assertEqual((Path(folder) / "demo.txt").read_bytes(), b"custom")
                        self.assertTrue((await session.call_tool("plugin_execute", {**task, "save_as": "../demo.txt"})).isError)
                        file = Path(folder) / "local.zip"
                        file.write_bytes(package("demo.agent"))
                        subprocess.run([CLI, "--data-dir", folder, "plugin", "install", file], cwd=ROOT,
                                       env=env, check=True, capture_output=True)
                        update = (await asyncio.wait_for(log.get(), 15))["plugin_updates"]
                        self.assertFalse(update["user_briefing"]["required"])
                        self.assertEqual([i["id"] for i in update["added"]], ["demo.agent"])
                        await call("plugin_ack", batch_id=update["batch_id"])
                async with stdio_client(args) as (reader, writer):
                    async with ClientSession(reader, writer) as second:
                        await second.initialize()
                        self.assertNotIn("plugin_updates", (await second.call_tool("plugin_news", {})).structuredContent)
                index = args.args.index("--profile")
                del args.args[index:index+2]
                async with stdio_client(args) as (reader, writer):
                    async with ClientSession(reader, writer) as compact:
                        await compact.initialize()
                        self.assertEqual({t.name for t in (await compact.list_tools()).tools},
                                         {"plugin_find", "plugin_info", "plugin_execute", "plugin_job"})
                        self.assertTrue((await compact.call_tool("plugin_info", {"action": "source"})).isError)
                        desc = await compact.call_tool("plugin_info", {"action": "usage", "id": p["id"]})
                        self.assertEqual(desc.structuredContent["id"], p["id"])
                        self.assertFalse((await compact.call_tool("plugin_info", {"action": "news"})).isError)
                        selected = (await compact.call_tool("plugin_find", {"query": "receipt"})).structuredContent
                        request = dict(command=selected["matches"][0]["command"], key="short", input={}, save_as="short.txt")
                        reply = await compact.call_tool("plugin_execute", request)
                        self.assertEqual(Path(reply.structuredContent["saved"]["path"]).read_bytes(), b"saved")
                        self.assertTrue(reply.structuredContent["verified"])
                        self.assertTrue(reply.structuredContent["terminal"])
                        self.assertEqual(reply.structuredContent["delivery"], "saved")
                        verify = await compact.call_tool("plugin_job", {"action": "verify", "key": "short"})
                        self.assertTrue(verify.structuredContent["verified"])
                        resend = await compact.call_tool("plugin_job", {"action": "verify", "key": "short", "save_as": "later.txt"})
                        self.assertTrue(resend.structuredContent["verified"], resend.content)
                        self.assertEqual(Path(resend.structuredContent["saved"]["path"]).read_bytes(), b"saved")
                        self.assertEqual(reply.structuredContent["job_id"], resend.structuredContent["job_id"])
                        bad = await compact.call_tool("plugin_job", {"action": "cancel", "key": "short", "save_as": "wrong.txt"})
                        self.assertTrue(bad.isError)
                        self.assertFalse((Path(folder) / "wrong.txt").exists())
            finally:
                host.stdin.close()
                try:
                    host.wait(20)
                except subprocess.TimeoutExpired:
                    host.kill()
                    host.wait()
                    raise


if __name__ == "__main__":
    unittest.main()
