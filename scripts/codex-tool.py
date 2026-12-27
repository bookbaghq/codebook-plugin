#!/usr/bin/env python3
"""Discover or call one current CodeBook or Skillboard tool from a local Codex conversation."""
import argparse
import json
import os
from pathlib import Path
import runpy
import sys
import time

manager = runpy.run_path(str(Path(__file__).with_name("codex-manager.py")))
Host, Hold = manager["Host"], manager["Hold"]


SERVERS = {
    "codebook": ("CodeBook", "https://app.codebook.work/mcp"),
    "skillboard": ("Skillboard", "https://app.skillboard.work/mcp"),
}


def connection(host, key="codebook"):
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


def catalog(host, key="codebook"):
    label, endpoint = SERVERS[key]
    # Some Codex versions publish an OAuth server before its tools are ready.
    # Poll only pending discovery, never failed authentication or a tool call.
    for attempt in range(4):
        server = connection(host, key)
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
    cmd = parser.parse_args()
    try:
        args = arguments(sys.stdin) if cmd.action == "call" else None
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
