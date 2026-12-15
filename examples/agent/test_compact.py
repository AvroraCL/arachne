import unittest
from pathlib import Path
from types import SimpleNamespace
from compact import execute, find
from plugin_mcp import tools_for


class Discovery(unittest.IsolatedAsyncioTestCase):
    async def test_fast_profile_keeps_cli_commands_and_splits_search_from_execution(self):
        config = SimpleNamespace(profile="compact", manage=False, allow_apply=False, output_dir=Path.cwd())
        tools = tools_for(config)
        self.assertEqual(set(tools), {"plugin_find", "plugin_execute", "plugin_info", "plugin_job"})
        self.assertIn("source", tools["plugin_info"].inputSchema["properties"]["action"]["enum"])
        self.assertIn("verify", tools["plugin_job"].inputSchema["properties"]["action"]["enum"])
        self.assertFalse(tools["plugin_info"].annotations.destructiveHint)
        self.assertNotIn("apply", tools["plugin_job"].inputSchema["properties"]["action"]["enum"])
        config.profile = "full"
        self.assertIn("plugin_plan", tools_for(config))
        self.assertIn("plugin_source", tools_for(config))

    async def test_multiple_queries_are_ranked_short_and_only_hit_operators_are_expanded(self):
        config = SimpleNamespace(profile="compact")
        expanded = []

        async def invoke(_, name, args):
            if name in ("plugin_list", "plugin_capabilities"):
                return {"passed": True, "hint": "one-time", "plugins": [
                    {"enabled": True, "name": "Test", "id": "blender.demo", "kind": "blender",
                     "operator_index": [dict(id="mesh.primitive_cone_" + str(i), name="Cone " + str(i)) for i in range(10)]
                         + [dict(id="mesh.primitive_tree", name="Forest")],
                     "commands": [{"id": "blender.demo.run"}]},
                    {"enabled": False, "name": "Excluded", "id": "blender.off", "kind": "blender",
                     "commands": [{"id": "blender.off.run"}]}]}
            self.assertEqual(args["id"], "blender.demo")
            self.assertFalse(args.get("operators"), "an existing index should avoid additional registrations")
            expanded.append(args["operator"])
            return {"blender": {"operators": [dict(id=args["operator"], name="Mesh",
                    params={"properties": {"size": dict(type="number", default=2, minimum=0)}},
                    context={"scene": "empty", "mode": "OBJECT"})]}}
        page = await find(config, {"query": "cone OR forest", "limit": 3}, invoke)
        self.assertEqual(page["hint"], "one-time")
        self.assertEqual(len(page["matches"]), 3)
        self.assertEqual(page["total"], 11)
        self.assertEqual(len(expanded), 3)
        self.assertIn("mesh.primitive_tree", expanded)
        self.assertNotIn("scene", page["matches"][0]["input"]["context"])
        self.assertEqual(page["matches"][0]["default_scene"], "empty")
        self.assertEqual(page["matches"][0]["params"]["size"]["default"], 2)
        self.assertEqual(len((await find(config, {"query": "cone", "offset": 9}, invoke))["matches"]), 1)
        self.assertEqual(len(expanded), 4)
        page = await find(config, {"query": "create mesh forest curved export preview GLB"}, invoke)
        self.assertEqual(page["matches"][0]["input"]["operator"], "mesh.primitive_tree")
        self.assertTrue(page["partial_match"])

    async def test_community_queries_never_register_unrelated_modules(self):
        config = SimpleNamespace(profile="compact")
        async def invoke(_, name, args):
            if name in ("plugin_list", "plugin_capabilities"):
                return {"passed": True, "plugins": [
                    {"enabled": True, "id": "blender.user.hair", "name": "Hair", "kind": "blender",
                     "commands": [{"id": "blender.user.hair.run"}]},
                    {"enabled": True, "id": "community.tools", "name": "Inventory", "kind": "zip",
                     "commands": [{"id": "community.tools.count", "description": "Inventory"}]}]}
            self.assertEqual(args["id"], "community.tools.count")
            return {"commands": [{"input_schema": {}}]}
        result = await find(config, {"query": "inventory"}, invoke)
        self.assertEqual(result["matches"][0]["command"], "community.tools.count")
        self.assertEqual(result["unindexed"], ["blender.user.hair"])

    async def test_timeout_has_a_recoverable_delivery_reference(self):
        async def invoke(_, name, args):
            if name == "plugin_plan":
                return {"passed": True, "plan_id": "a"*64}
            self.assertEqual(name, "plugin_run")
            return {"passed": True, "terminal": False, "job_id": "b"*64, "wait_timed_out": True}
        config = SimpleNamespace(profile="compact", output_dir=Path.cwd())
        result = await execute(config, {"input": {}, "command": "demo.save", "key": "first", "save_as": "later.glb"}, invoke)
        self.assertEqual(result["delivery"], "pending")
        self.assertEqual(result["resume"], {"tool": "plugin_job", "arguments": {
            "action": "verify", "job_id": "b"*64, "save_as": "later.glb"}})


if __name__ == "__main__":
    unittest.main()
