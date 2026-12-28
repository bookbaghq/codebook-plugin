#!/usr/bin/env python3
"""Discover or call one current CodeBook or Skillboard tool from a local Codex conversation."""
import argparse
import json
import os
from pathlib import Path
import runpy
import sys

manager = runpy.run_path(str(Path(__file__).with_name("codex-manager.py")))
Host, Hold = manager["Host"], manager["Hold"]


sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "codex"))
import cb_catalog

SERVERS = cb_catalog.SERVERS


def catalog(host, key="codebook"):
    return cb_catalog.catalog(host, key, Hold)


def unique(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError
    return obj


def arguments(stream):
    try:
        obj = json.load(stream, object_pairs_hook=unique)
        json.dumps(obj, allow_nan=False)
        if isinstance(obj, dict):
            return obj
    except ValueError:
        pass
    raise Hold("Supply one JSON object on stdin with unique keys and finite numbers.")


def dispatch(host, action, name, args, key="codebook"):
    tools = catalog(host, key)
    if action == "list":
        return sorted(tools), 0
    if action == "schemas":
        return tools, 0
    if name not in tools or tools[name].get("name") != name:
        raise Hold(f"That tool is absent from the signed-in {SERVERS[key][0]} catalog.")
    if action == "inbox" and key == "codebook" and name == "needs_you":
        return manager["read_inbox"](host, **args), 0
    if action == "schema":
        return tools[name], 0
    if action != "call" or not isinstance(args, dict):
        raise Hold("Invalid tool call.")
    reply = host.call("mcpServer/tool/call", {"threadId": host.observer, "server": key,
                                             "tool": name, "arguments": args})
    # Preserve non-JSON content and structured refusals. Never retry a write.
    result = reply.get("structuredContent")
    return (reply.get("content") if result is None else result), int(bool(reply.get("isError")))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", choices=SERVERS, default="codebook")
    sub = parser.add_subparsers(dest="action", required=True)
    sub.add_parser("list", help="List names from the live signed-in connection")
    sub.add_parser("schemas", help="Read all current definitions in one session")
    sub.add_parser("schema", help="Show one complete tool definition").add_argument("name")
    sub.add_parser("call", help="Read one JSON object from stdin and call once").add_argument("name")
    inbox = sub.add_parser("inbox", help="Verify the current personal inbox with one bounded read retry")
    inbox.add_argument("--factory", required=True)
    inbox.add_argument("--workflow", required=True)
    cmd = parser.parse_args()
    try:
        args = arguments(sys.stdin) if cmd.action == "call" else None
        if cmd.action == "inbox":
            if cmd.server != "codebook" or not cmd.factory.strip() or not cmd.workflow.strip():
                raise Hold("Choose a CodeBook factory and workflow for the inbox.")
            cmd.name = "needs_you"
            args = {"factory": cmd.factory, "workflow": cmd.workflow}
        cwd = os.getcwd()
        host = Host(cwd)
        try:
            host.open(cwd)
            result, code = dispatch(host, cmd.action, getattr(cmd, "name", None), args, cmd.server)
            print(json.dumps(result, ensure_ascii=False, allow_nan=False))
            return code
        finally:
            host.close()
    except Hold as exc:
        print(str(exc), file=sys.stderr)
    except (OSError, KeyError, ValueError, TypeError):
        print("Check the Codex installation and the selected connection.", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
