#!/usr/bin/env python3
"""Discover or call one current CodeBook tool from a local Codex conversation."""
import argparse
import json
import os
from pathlib import Path
import runpy
import sys
import time

manager = runpy.run_path(str(Path(__file__).with_name("codex-manager.py")))
Host, Hold = manager["Host"], manager["Hold"]


def connection(host):
    params = {"threadId": host.observer, "limit": 100}
    seen = set()
    while True:
        page = host.call("mcpServerStatus/list", params)
        for server in page["data"]:
            if server.get("name") == "codebook":
                return server
        cursor = page.get("nextCursor")
        if not cursor or cursor in seen:
            raise Hold("Check that the CodeBook MCP server is enabled in Codex.")
        seen.add(cursor)
        params = dict(params, cursor=cursor)


def catalog(host):
    # Some Codex versions publish an OAuth server before its tools are ready.
    # Poll only pending discovery, never failed authentication or a tool call.
    for attempt in range(4):
        server = connection(host)
        if server.get("httpUrl") != "https://app.codebook.work/mcp" or server.get("authStatus") != "oAuth":
            raise Hold("Check the CodeBook endpoint and OAuth sign-in in Codex.")
        if server.get("toolsError"):
            if "429" in str(server["toolsError"]):
                raise Hold("CodeBook hit a request limit. Wait before checking again. No tool was called.")
            raise Hold("Codex could not connect to the CodeBook tool catalog. No tool was called.")
        if server.get("runtimeStatus") != "starting":
            break
        if attempt < 3:
            time.sleep(0.5 * (attempt + 1))
    else:
        raise Hold("CodeBook is still starting. No tool was called.")
    info, tools = server.get("serverInfo"), server.get("tools")
    if (server.get("runtimeStatus") != "connected" or not isinstance(info, dict)
            or info.get("name") != "codebook" or not isinstance(tools, dict) or not tools):
        raise Hold("Codex could not verify the connected CodeBook server and its tools.")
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


def dispatch(host, action, name, args):
    tools = catalog(host)
    if action == "list":
        return sorted(tools), 0
    if action == "schemas":
        return tools, 0
    if name not in tools or tools[name].get("name") != name:
        raise Hold("That tool is absent from the signed-in CodeBook catalog.")
    if action == "schema":
        return tools[name], 0
    if action != "call" or not isinstance(args, dict):
        raise Hold("Invalid tool call.")
    reply = host.call("mcpServer/tool/call", {"threadId": host.observer, "server": "codebook",
                                             "tool": name, "arguments": args})
    # Preserve non-JSON content and structured refusals. Never retry a write.
    result = reply.get("structuredContent")
    return (reply.get("content") if result is None else result), int(bool(reply.get("isError")))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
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
            result, code = dispatch(host, cmd.action, getattr(cmd, "name", None), args)
            print(json.dumps(result, ensure_ascii=False, allow_nan=False))
            return code
        finally:
            host.close()
    except Hold as exc:
        print(str(exc), file=sys.stderr)
    except (OSError, KeyError, ValueError, TypeError):
        print("Check the Codex installation and the CodeBook connection.", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
