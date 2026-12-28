#!/usr/bin/env python3
"""Verify Codex's live CodeBook and Skillboard tools. No workflow or skill writes."""
import argparse
import json
import os
from pathlib import Path
import runpy
import sys

# Load before an upgrade can replace the versioned plugin directory.
HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import codex_release

cli = runpy.run_path(str(HERE / "codex-tool.py"))
Host, Hold, catalog = cli["Host"], cli["Hold"], cli["catalog"]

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


def verify(host, reference=None):
    # Refresh at most once, only for stale definitions on an authenticated connection.
    # In particular, never retry a refused login, a rate limit or a tool invocation.
    pending = list(EXPECTED)
    errors = []
    differences = []
    for attempt in range(2):
        for key in pending.copy():
            try:
                tools = catalog(host, key)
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


def read(host, key, name, args):
    if (key, name) not in {("codebook", "list_factories"), ("codebook", "workflow_skills"),
                          ("skillboard", "list_skill_folders")}:
        raise Hold("Only folder discovery is allowed.")
    value, status = cli["dispatch"](host, "call", name, args, key)
    if status:
        raise Hold(f"{key}.{name} refused the read. Check the account and warehouse.")
    if not isinstance(value, dict):
        value = json.loads(next(part["text"] for part in value if part.get("type") == "text"))
    return value


def folders(host, factory, workflow):
    factories = read(host, "codebook", "list_factories", {})["factories"]
    matches = [f for f in factories if factory in (f.get("factory"), f.get("name"))]
    if len(matches) != 1:
        raise Hold("Use the exact ID of one available CodeBook factory.")
    scope = {"warehouse": matches[0]["warehouse"]["name"]}
    params = {"factory": matches[0]["factory"], "include_folders": True}
    if workflow:
        params["workflow"] = workflow
    reply = read(host, "codebook", "workflow_skills", params)
    connected = [w for w in reply["workflows"] if w.get("connected")]
    ids = {w.get("folder_id") for w in connected}
    for w in connected:
        ids.update(link.get("id") for link in w.get("folders", []))
    if not ids or None in ids or not ids <= {f["id"] for f in reply.get("folders", [])}:
        raise Hold("Check that every connected folder appears in CodeBook.")
    data = read(host, "skillboard", "list_skill_folders", scope)
    # A workflow can link folders in several factories, even when its default is local.
    groups = {}
    for folder_id in ids:
        places = [p["id"] for p in data["factories"] if any(i["id"] == folder_id for i in p["tree"])]
        if len(places) != 1:
            raise Hold("Check that CodeBook and Skillboard use the same warehouse.")
        groups.setdefault(places[0], set()).add(folder_id)
    for place, wanted in sorted(groups.items()):
        tree = read(host, "skillboard", "list_skill_folders", {**scope, "factory": place})["factory"]["tree"]
        if not wanted <= {f["id"] for f in tree}:
            raise Hold("The two services returned different folder IDs.")
    print("PASS CodeBook and Skillboard returned the same connected folder IDs.")


def pending_hooks(host):
    """Advisory only. Startup never changes hook trust or exposes commands to the model."""
    try:
        entry, = host.call("hooks/list", {"cwds": [os.getcwd()]})["data"]
        rows = [h for h in entry["hooks"] if h.get("pluginId") == codex_release.PLUGIN]
        return (not entry["errors"] and len(rows) == 5
                and all(h["enabled"] is True and not h["isManaged"] for h in rows)
                and any(h["trustStatus"] in ("modified", "untrusted") for h in rows))
    except (Hold, OSError, ValueError, KeyError, TypeError, AttributeError):
        return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ensure", action="store_true", help="Install or upgrade the official CodeBook plugin if needed")
    parser.add_argument("--full-catalog", action="store_true", help="Compare all CodeBook tool and argument names with this release")
    parser.add_argument("--factory", help="Also compare connected folder IDs for this factory")
    parser.add_argument("--workflow", help="Limit the comparison to this workflow")
    args = parser.parse_args()
    if args.workflow and not args.factory:
        parser.error("Supply --factory with --workflow.")
    status = 0
    try:
        codex_release.check(args.ensure)
    except codex_release.ReleaseError as exc:
        print(exc, file=sys.stderr)
        status = 1
    except (OSError, ValueError, KeyError, IndexError, TypeError):
        print("Could not verify the installed and published versions.", file=sys.stderr)
        status = 1
    try:
        host = Host(os.getcwd())
        try:
            # Only explicit folder reads need a thread. Startup never creates one.
            host.open(os.getcwd(), observe=bool(args.factory))
            reference = None
            if args.full_catalog:
                snapshot = HERE.parent / "test/fixtures/connector-tools.json"
                if not snapshot.is_file():
                    raise Hold("Reopen the latest installed plugin to compare its CodeBook catalog.")
                reference = json.loads(snapshot.read_text(encoding="utf-8"))
            verify(host, reference)
            if pending_hooks(host):
                print("CodeBook hooks need review.")
            if args.factory:
                folders(host, args.factory, args.workflow)
        finally:
            host.close()
    except Hold as exc:
        print(exc, file=sys.stderr)
        return 2
    except (OSError, ValueError, KeyError, IndexError, TypeError, StopIteration):
        print("Could not verify the Codex connections and response shapes.", file=sys.stderr)
        return 2
    return status


if __name__ == "__main__":
    sys.exit(main())
