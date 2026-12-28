"""Live server discovery shared by the standalone hooks and interactive CLI."""
import time

SERVERS = {
    "codebook": ("CodeBook", "https://app.codebook.work/mcp"),
    "skillboard": ("Skillboard", "https://app.skillboard.work/mcp"),
}


def connection(host, key, Hold):
    # Startup checks use direct server discovery. An observer thread would start its own session hook.
    if getattr(host, "observer", None):
        params = {"threadId": host.observer, "limit": 100}
    else:
        params = {"serverName": key, "limit": 100}
    seen = set()
    while True:
        page = host.call("mcpServerStatus/list", params)
        for server in page["data"]:
            if server.get("name") == key:
                return server
        cursor = page.get("nextCursor")
        if not cursor or cursor in seen:
            raise Hold(f"Check that the {SERVERS[key][0]} MCP server is enabled in Codex.")
        seen.add(cursor)
        params = dict(params, cursor=cursor)


def catalog(host, key, Hold):
    label, endpoint = SERVERS[key]
    # Some Codex versions publish an OAuth server before its tools are ready.
    # Poll only pending discovery, never failed authentication or a tool call.
    for attempt in range(4):
        server = connection(host, key, Hold)
        if server.get("httpUrl") != endpoint or server.get("authStatus") != "oAuth":
            raise Hold(f"Check the {label} endpoint and OAuth sign-in in Codex.")
        if server.get("toolsError"):
            if "429" in str(server["toolsError"]):
                raise Hold(f"{label} hit a request limit. Wait before checking again. No tool was called.")
            raise Hold(f"Codex could not connect to the {label} tool catalog. No tool was called.")
        if server.get("runtimeStatus") != "starting":
            break
        if attempt < 3:
            time.sleep(0.5 * (attempt + 1))
    else:
        raise Hold(f"{label} is still starting. No tool was called.")
    info, tools = server.get("serverInfo"), server.get("tools")
    # A live response without a thread has no thread runtime state. Still require the expected
    # HTTPS endpoint, OAuth, server identity and nonempty live tool definitions.
    connected = server.get("runtimeStatus") == "connected" or (
        not getattr(host, "observer", None) and server.get("runtimeStatus") is None)
    if (not connected or not isinstance(info, dict)
            or info.get("name") != key or not isinstance(tools, dict) or not tools):
        raise Hold(f"Codex could not verify the connected {label} server and its tools.")
    return tools


ACTIVITY_FIELDS = {
    "compactions": "integer", "active_seconds": "number", "edit_accepted": "integer",
    "edit_rejected": "integer", "tool_timings": "array", "request_log": "array",
}
ACTIVITY_TOOLS = ("report_native_usage", "complete_work", "report_agent_job")

EXPECTED = {
    "codebook": {
        "workflow_skills": {"include_folders": "boolean", "folder": "string", "skill_id": "string", "file": "string"},
        "write_skill": {"factory": "string", "workflow": "string", "folder": "string", "action": "string",
                        "title": "string", "description": "string", "instructions": "string",
                        "skill_id": "string", "skill_version": "integer", "files": "array",
                        "run": "integer", "fence": "integer", "owner_approval": "integer"},
        "connect_workflow_skills": {"target_factory_id": "string", "disconnect": "string", "owner_approval": "integer"},
        "create_agent": {"factory": "string", "workflow": "string", "name": "string",
                         "specialty": "string", "skill": "string"},
        "answer_question": {"factory": "string", "question": "integer", "kind": "string",
                            "answer": "string", "approve": "boolean"},
        "install_agent": {"another": "boolean"},
        **{name: {"activity": "object"} for name in ACTIVITY_TOOLS},
        "suggest_memory": {}, "lessons": {}, "decide_lesson": {},
        "agent": {"factory": "string", "agent": "string", "file": "string"}, "agent_versions": {}, "factory_memory": {},
        "edit_agent": {"factory": "string", "agent": "string", "action": "string",
                       "skill_id": "string", "skill_version": "integer", "path": "string", "add_file": "boolean",
                       "before": "string", "after": "string", "run": "integer", "fence": "integer"},
    },
    "skillboard": {
        "find_skill": {"about": "string", "warehouse": "string"},
        "open_skill": {"skill": "string", "files": "array", "warehouse": "string"},
        "new_skill": {"files": "array", "warehouse": "string"},
        "suggest_change": {"skill": "string", "base": "integer", "files": "array",
                           "why": "string", "warehouse": "string"},
        "list_skill_folders": {"factory": "string"},
        "move_skills": {"skills": "array"},
        "move_skill_file": {"path": "string", "into": "string"},
    },
}


def missing(key, tools):
    problems = []
    for name, fields in EXPECTED[key].items():
        tool = tools.get(name) or {}
        if tool.get("name") != name:
            problems.append(name)
            continue
        properties = tool.get("inputSchema", {}).get("properties", {})
        for field, kind in fields.items():
            if properties.get(field, {}).get("type") != kind:
                problems.append(f"{name}.{field}")
        if key == "codebook" and name == "edit_agent" and "publish" not in properties.get("action", {}).get("enum", []):
            problems.append("edit_agent.action.publish")
        if key == "codebook" and name == "write_skill":
            actions = properties.get("action", {}).get("enum", [])
            for action in ("create", "publish"):
                if action not in actions:
                    problems.append(f"write_skill.action.{action}")
            file_fields = properties.get("files", {}).get("items", {}).get("properties", {})
            for field in ("path", "text", "before", "after"):
                if file_fields.get(field, {}).get("type") != "string":
                    problems.append(f"write_skill.files.{field}")
        if key == "codebook" and name in ACTIVITY_TOOLS:
            activity = properties.get("activity", {}).get("properties", {})
            for field, kind in ACTIVITY_FIELDS.items():
                if activity.get(field, {}).get("type") != kind:
                    problems.append(f"{name}.activity.{field}")
            for group, fields in (("tool_timings", ("duration_ms",)), ("request_log", ("duration_ms", "first_token_ms"))):
                item = activity.get(group, {}).get("items", {}).get("properties", {})
                for field in fields:
                    if item.get(field, {}).get("type") != "integer":
                        problems.append(f"{name}.activity.{group}.{field}")
    return problems


def visible_catalog(reference, tools):
    """ReviewBook adds a tool and one optional setting argument together for eligible accounts."""
    if "review_change" not in tools or "change_factory_setting" not in reference:
        return reference
    return {**reference, "review_change": ["factory!", "run!", "tool!", "input!"],
            "change_factory_setting": [*reference["change_factory_setting"], "station"]}


def compare_catalog(reference, tools):
    """Compare names and presence requirements, without invoking any of the tools."""
    changes = []
    for name in sorted(set(reference) | set(tools)):
        if name not in tools:
            changes.append(f"missing tool {name}")
            continue
        if name not in reference:
            changes.append(f"new tool {name}")
            continue
        schema = tools[name]["inputSchema"]
        expected = {arg.rstrip("!"): arg.endswith("!") for arg in reference[name]}
        fields = schema.get("properties", {})
        required = set(schema.get("required", []))
        for key in sorted(set(expected) | set(fields) | required):
            if key not in fields:
                changes.append(f"missing {name}.{key}")
            elif key not in expected:
                changes.append(f"new {name}.{key}")
            elif expected[key] != (key in required):
                changes.append(f"required status changed for {name}.{key}")
    return changes


def verify(host, reference, Hold):
    # Refresh at most once, only for stale definitions on an authenticated connection.
    # In particular, never retry a refused login, a rate limit or a tool invocation.
    pending = list(EXPECTED)
    errors = []
    differences = []
    for attempt in range(2):
        for key in pending.copy():
            try:
                tools = catalog(host, key, Hold)
            except Hold as exc:
                errors.append(str(exc))
                pending.remove(key)
                continue
            absent = missing(key, tools)
            if reference is not None and key == "codebook":
                visible = visible_catalog(reference, tools)
                differences = compare_catalog(visible, tools)
            if not absent:
                print(f"PASS {key} OAuth and live definitions ({len(tools)} tools).")
                pending.remove(key)
            elif attempt:
                errors.append(f"{key} missing or incompatible: {', '.join(absent)}.")
        if not pending or attempt or errors:
            break
        print("Refreshing the check's MCP catalogs once.")
        host.call("config/mcpServer/reload", None)
    if pending and not attempt:
        errors.append("Check deferred for " + ", ".join(pending) + " while another connection is unavailable.")
    if errors:
        raise Hold(" ".join(errors))
    if reference is not None:
        if differences:
            raise Hold("CodeBook catalog differs from this release. " + ", ".join(differences[:20]) +
                       (" (more differences omitted)" if len(differences) > 20 else ""))
        print(f"PASS CodeBook catalog matched {len(visible)} tools and "
              f"{sum(map(len, visible.values()))} arguments, including required fields.")
