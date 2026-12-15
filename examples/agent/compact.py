"""Compact discovery and verified execution. All authority remains in the CLI."""

import asyncio
import hashlib
import os
from pathlib import Path
import re
import tempfile

from glb_metrics import inspect_glb

NAME = re.compile(r"[\w-][\w.-]{0,110}\.(?:glb|blend|fbx|ply|obj|stl|dxf|bvh|chan|mdd|pc2|png|json|txt)", re.I)
RESERVED = re.compile(r"^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)", re.I)


def safe_name(name):
    return isinstance(name, str) and NAME.fullmatch(name) and not RESERVED.match(name)


def copy_verified(config, result, filename):
    """Copy a single declared top-level output to a host-selected folder."""
    base = config.output_dir
    if not base or not safe_name(filename):
        raise ValueError("请指定导出目录内的单个文件名")
    selected = [f for f in result["artifacts"] if Path(f["path"]).suffix.lower() == Path(filename).suffix.lower()]
    if len(selected) != 1 or not safe_name(selected[0]["path"]):
        raise ValueError("请从任务结果中选择只有一个同类文件的格式")
    item = selected[0]
    root = config.data_dir / "plugin-agent-v1" / "artifacts" / result["job_id"]
    source = root / item["path"]
    if root.resolve() != root or source.resolve() != source or not source.is_file() or source.stat().st_nlink != 1:
        raise ValueError("产物路径无效")
    if not base.is_dir() or base.resolve() != base:
        raise ValueError("导出目录已不可用")
    target = base / filename
    tmp = None
    try:
        digest = hashlib.sha256()
        with tempfile.NamedTemporaryFile(dir=base, delete=False) as dest, source.open("rb") as src:
            tmp = Path(dest.name)
            while block := src.read(1024 * 1024):
                digest.update(block)
                dest.write(block)
            dest.flush()
            os.fsync(dest.fileno())
        if digest.hexdigest() != item["sha256"] or tmp.stat().st_size != item["size"]:
            raise ValueError("导出前文件摘要发生变化")
        try:
            if os.name == "nt":
                # Windows rename is non-replacing, including on removable exFAT media.
                tmp.rename(target)
                tmp = None
            else:
                os.link(tmp, target)
        except FileExistsError:
            if target.is_symlink() or not target.is_file() or target.stat().st_size != item["size"]:
                raise
            with target.open("rb") as f:
                if hashlib.file_digest(f, "sha256").hexdigest() != item["sha256"]:
                    raise
        return {**item, "path": str(target)}
    finally:
        if tmp:
            tmp.unlink(missing_ok=True)


def compact_params(schema):
    """Retain exact API keys, defaults, boundaries and options without repeated prose."""
    params = schema.get("properties", {})
    result = {}
    for k, v in params.items():
        result[k] = {key: v[key] for key in ("type", "default", "minimum", "maximum", "enum", "minItems", "maxItems", "items")
                     if key in v}
        if v.get("title") and v["title"].casefold().replace(" ", "_") != k.casefold():
            result[k]["label"] = v["title"]
    return result


def _score(content, name, groups):
    if not groups:
        return 0
    best = 0
    for terms in groups:
        if all(word in content for word in terms):
            phrase = " ".join(terms)
            score = (5 if phrase == name else 4 if phrase in name.split() else
                     3 if phrase in name else 2 if all(word in content.replace("_", " ").split() for word in terms) else 1)
            best = max(score, best)
    return best


def _partial(words, label):
    # Long queries often describe a workflow. Count words from the operation
    # itself without treating generic module descriptions as a close match.
    tokens = set(re.findall(r"[^\W_]+", label.casefold()))
    return sum(3 if term in tokens else 1 if any(
        min(len(term), len(token)) >= 3 and (term.startswith(token) or token.startswith(term))
        for token in tokens) else 0 for term in words)


async def find(config, args, invoke):
    """Search lightweight operator indexes first and expand only the current result page."""
    listed = await invoke(config, "plugin_list", {})
    if not listed.get("passed"):
        return listed
    groups = [p.split() for p in re.split(r"\s+or\s+|[,，|]", args.get("query", "").strip().casefold()) if p.strip()]
    compact = getattr(config, "profile", "full") == "compact"
    limit = args.get("limit", 3 if compact else 8)
    offset = args.get("offset", 0)
    enabled = [p for p in listed["plugins"] if p["enabled"] and (not args.get("plugin") or p["id"] == args["plugin"])]
    matches, candidates, related, failures, unindexed = [], [], [], [], []
    indexed = {}
    if groups and any(p["kind"] == "blender" for p in enabled):
        catalog = await invoke(config, "plugin_capabilities", {})
        indexed = {p["id"]: p for p in catalog.get("plugins", [])}
    terms = {word for group in groups for word in group if len(word) >= 2}

    def consider(plugin, command, item=None):
        name = (item or plugin)["name"].casefold()
        content = " ".join([plugin["id"], plugin["name"], command["id"], command.get("description", ""),
                            item["id"] if item else "", name]).casefold()
        score = _score(content, name, groups)
        if score or not groups:
            candidates.append((score, plugin, command, item))
        elif terms:
            label = name + " " + (item["id"] if item else command["id"] + " " + command.get("description", ""))
            weight = _partial(terms, label)
            if weight:
                related.append((weight, plugin, command, item))

    for plugin in enabled:
        for command in plugin["commands"]:
            if plugin["kind"] != "blender" or not groups:
                consider(plugin, command)
                continue
            cached = indexed.get(plugin["id"], {})
            operators = cached.get("operator_index") if cached.get("hash") == plugin.get("hash") else None
            if operators is None:
                if not args.get("plugin") and not _score(plugin["id"]+" "+plugin["name"].casefold(),
                                                         plugin["name"].casefold(), groups):
                    unindexed.append(plugin["id"])
                    continue
                detail = await invoke(config, "plugin_describe", {"id": plugin["id"], "operators": True})
                if "blender" not in detail:
                    failures.append({"id": plugin["id"], "code": detail.get("error", {}).get("code", "unavailable")})
                    continue
                operators = [o for o in detail["blender"]["operators"] if o["supported"]]
            for op in operators:
                consider(plugin, command, op)

    fallback = not candidates and bool(related)
    if fallback:
        best = max(row[0] for row in related)
        candidates = [row for row in related if row[0] == best]
    candidates.sort(key=lambda row: -row[0])
    for _, plugin, command, op in candidates[offset:offset+limit]:
        if op is None:
            if plugin["kind"] == "blender":
                matches.append({"command": command["id"], "name": plugin["name"]})
                continue
            detail = await invoke(config, "plugin_describe", {"id": command["id"]})
            if detail.get("commands"):
                matches.append({"command": command["id"], "description": command["description"],
                                "input_schema": detail["commands"][0]["input_schema"]})
            else:
                failures.append({"id": command["id"], "code": detail.get("error", {}).get("code", "unavailable")})
            continue
        detail = await invoke(config, "plugin_describe", {"id": plugin["id"], "operator": op["id"]})
        operators = detail.get("blender", {}).get("operators", [])
        if not operators or not operators[0].get("supported", True):
            failures.append({"id": op["id"], "code": detail.get("error", {}).get("code", "unavailable")})
            continue
        item = operators[0]
        context = dict(item["context"])
        scene = context.pop("scene", None)
        matches.append({"command": command["id"], "name": item["name"], "default_scene": scene,
                        "input": {"operator": item["id"], "params": {}, "context": context},
                        "params": compact_params(item["params"])})
    result = {"passed": True, "matches": matches, "total": len(candidates)}
    if fallback:
        result["partial_match"] = True
    if unindexed:
        result["unindexed"] = unindexed[:12]
    if any("default_scene" in m for m in matches):
        result["usage"] = "按 input 模板调用 plugin_execute。操作符自动导出已有网格的 GLB，save_as 只传文件名。指定工程时附 project 和 if_revision。"
    if len(candidates) > offset+limit:
        result["next_offset"] = offset+limit
    if not matches:
        result["enabled"] = [p["id"] for p in enabled]
    if failures:
        result["unavailable"] = failures[:8]
    for field in ("hint", "plugin_updates"):
        if field in listed:
            result[field] = listed[field]
    return result


async def execute(config, args, invoke):
    name = args.get("save_as")
    if name is not None and (not config.output_dir or not safe_name(name)):
        return {"passed": False, "error": {"code": "invalid_input", "message": "请指定单个导出文件名"}}
    request = {k: args[k] for k in ("command", "input", "expected") if k in args}
    planned = await invoke(config, "plugin_plan", request)
    if not planned.get("passed"):
        return planned
    # Only the artifact-producing command path is available. No job apply, installation or auto-retry.
    job = await invoke(config, "plugin_run", {"plan_id": planned["plan_id"], "key": args["key"], "wait": True})
    if not job.get("passed"):
        return job
    if not job.get("terminal"):
        if name:
            compact = config.profile == "compact"
            job["delivery"] = "pending"
            job["resume"] = {"tool": "plugin_job" if compact else "job_verify",
                             "arguments": {**({"action": "verify"} if compact else {}),
                                           "job_id": job["job_id"], "save_as": name}}
        return job
    result = await invoke(config, "job_verify", {"job_id": job["job_id"]})
    return await deliver(config, result, name, planned)


async def deliver(config, result, name=None, planned=None):
    """Only deliver files from an independently verified job, including after a timeout."""
    if not result.get("passed"):
        return result
    if not result.get("verified"):
        if name:
            return {**result, "passed": False, "delivery": "failed",
                    "error": {"code": "no_artifact", "message": "任务没有可交付的已核验文件"}}
        return result
    short = {k: result[k] for k in ("passed", "terminal", "status", "job_id", "verified", "project_changed",
                                   "artifacts_published", "command", "output_directory", "plugin_updates") if k in result}
    short["verification"] = result.get("verification")
    short["file_count"] = len(result["artifacts"])
    short["artifacts"] = result["artifacts"][:8]
    summary = result.get("result", {})
    for key in ("changed", "report", "after", "message"):
        if key in summary:
            short[key] = summary[key]
    try:
        if name:
            short["saved"] = await asyncio.to_thread(copy_verified, config, result, name)
            short["delivery"] = "saved"
        glbs = [item for item in result["artifacts"] if item["path"].lower().endswith(".glb")]
        if len(glbs) == 1 and safe_name(glbs[0]["path"]):
            folder = config.data_dir / "plugin-agent-v1" / "artifacts" / result["job_id"]
            path = config.output_dir / name if name and name.lower().endswith(".glb") else folder / glbs[0]["path"]
            short["geometry"] = await asyncio.to_thread(inspect_glb, path, glbs[0]["sha256"])
        if "operator" in summary:
            short["operator"] = summary["operator"]
            if planned:
                short["parameters"] = planned["input"].get("params", {})
            short["context"] = summary.get("context", {})
        if getattr(config, "profile", "full") == "compact":
            if "after" in short:
                short["after"] = {k: v for k, v in short["after"].items() if v and k != "digest"}
            if "saved" in short:
                del short["artifacts"]
                short.pop("output_directory", None)
    except (ValueError, OSError) as exc:
        short["passed"] = False
        short["delivery"] = "failed"
        code = "already_exists" if isinstance(exc, FileExistsError) else "delivery_failed"
        short["error"] = {"code": code, "message": str(exc)[:300]}
    return short
