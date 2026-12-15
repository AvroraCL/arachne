#!/usr/bin/env python3
import collections
import json
import sys

request = json.load(sys.stdin)
colors = collections.Counter(
    item["values"]["color"]
    for slot in request["params"]["slots"] for item in slot["layers"]
    if item.get("values", {}).get("color")
)
print(json.dumps({"jsonrpc": "2.0", "id": request["id"], "result": {"colors": colors}}))
