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
sys.path.insert(0, str(HERE.parent / "codex"))
import cb_catalog
from cb_catalog import ACTIVITY_FIELDS, EXPECTED, compare_catalog, visible_catalog, missing
import codex_release

cli = runpy.run_path(str(HERE / "codex-tool.py"))
Host, Hold = cli["Host"], cli["Hold"]


def verify(host, reference=None):
    cb_catalog.verify(host, reference, Hold)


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
        rows = [h for h in entry["hooks"] if h.get("pluginId") == codex_release.HOOKS]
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
