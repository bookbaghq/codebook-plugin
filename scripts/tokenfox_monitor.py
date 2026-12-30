"""Read live TokenFox evidence through CodeBook. No local telemetry store."""
import argparse
import json
import math
import os
from pathlib import Path
import runpy
import sys


def unpack(value):
    if isinstance(value, list) and len(value) == 1 and value[0].get("type") == "text":
        value = value[0]["text"]
    if isinstance(value, str):
        value = json.loads(value)
    if not isinstance(value, dict):
        raise ValueError("Unexpected connection result")
    return value


def receipt(data, schema):
    # This lane never duplicates meter counters, native tools or verification receipts.
    keys = {"session_id", "agent", "report_id"}
    if not keys <= data.keys() or data.keys() - keys - {"impact", "behavior"}:
        raise ValueError("Use a stable report_id and only new observations")
    for key in keys:
        if not isinstance(data[key], str) or not data[key].strip() or len(data[key]) > schema[key]["maxLength"]:
            raise ValueError("Invalid identifier")
    if not data.get("impact") and not data.get("behavior"):
        raise ValueError("No evidence")
    for group in ("behavior", "impact"):
        for k, v in data.get(group, {}).items():
            if k not in schema[group]["properties"]:
                raise ValueError("Unsupported observation")
            if group == "behavior" and type(v) is not bool:
                raise ValueError("Omit unknown outcomes")
            if group == "impact" and (type(v) not in (int, float) or not math.isfinite(v) or v < 0):
                raise ValueError("Only measured numeric impact is allowed")
    return data


def monitor(call, scope, source, view="kpis", evidence=None):
    tool = "report_agent_session" if evidence is not None else "agent_problems"
    guide = unpack(call("factory_guide", dict(scope, connection_tool=tool)))["connection_skill"]
    if guide["state"] != "connected":
        return {"state": "off", "sent": False}
    if ("traces" if source == "traces" else "agent sessions") not in guide["sent_automatically"]:
        return {"state": "off", "sent": False}
    spec = next((s for s in guide["tools"] if s["name"] == tool), None)
    if not spec:
        return {"state": "unavailable", "sent": False}
    schema = spec["inputSchema"]["properties"]
    if evidence is not None:
        if source != "sessions":
            raise ValueError("Reports require sessions")
        if any(k.endswith("_usd") for k in evidence.get("impact", {})) and "costs and tokens" not in guide["sent_automatically"]:
            return {"state": "costs off", "sent": False}
        args = receipt(evidence, schema)
    else:
        args = dict(behavior=source, intelligence="yes", days=7)
        if "view" in schema:
            args["view"] = view
        elif view != "kpis":
            return {"state": "upgrade required", "sent": False}
    reply = unpack(call("use_connection", dict(scope, tool=tool, arguments=args)))
    if not reply.get("ok"):
        raise ValueError("Connection refused")
    result = unpack(reply["result"])
    if evidence is not None:
        if result.get("not_kept") or not result.get("data"):
            return {"state": "unconfirmed", "sent": None}
        return {"state": "duplicate" if result.get("duplicate") else "accepted", "sent": not result.get("duplicate")}
    if view != "kpis":
        return {k: result[k] for k in ("availability", "truncated", "discoveries", "plans", "analytics") if k in result}
    rows = result.get("kpis")
    if rows is None:
        rows = result["metrics"] + [dict(r, unit="percent", value=None if r["value"] is None else 100*r["value"])
                                    for r in result["rates"]]
    if not rows or len({r["key"] for r in rows}) != len(rows):
        raise ValueError("Incomplete result")
    measured = sum(r["value"] is not None for r in rows)
    if result.get("availability", {}).get("total", len(rows)) != len(rows):
        raise ValueError("Incomplete result")
    return dict(source=source, partial=result["truncated"], total=len(rows), measured=measured,
                missing=len(rows)-measured, kpis=rows)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--factory", required=True)
    parser.add_argument("--connection", required=True)
    parser.add_argument("--source", choices=["sessions", "traces"], default="sessions")
    parser.add_argument("--view", choices=["kpis", "investigate", "scenarios", "analytics"], default="kpis")
    parser.add_argument("--send-outcome", action="store_true", help="Read one authorized outcome receipt from stdin")
    cmd = parser.parse_args()
    lib = runpy.run_path(str(Path(__file__).with_name("codex-tool.py")))
    host = lib["Host"](os.getcwd())

    def call(name, args):
        result, code = lib["dispatch"](host, "call", name, args)
        if code:
            raise ValueError("Unconfirmed call")
        return result

    try:
        data = lib["arguments"](sys.stdin) if cmd.send_outcome else None
        host.open(os.getcwd())
        result = monitor(call, dict(factory=cmd.factory, connection=cmd.connection), cmd.source, cmd.view, data)
        print(json.dumps(result, allow_nan=False))
        return 0
    except (lib["Hold"], ValueError, TypeError, AttributeError, KeyError, OSError, OverflowError):
        print("Monitoring result unavailable. Check connection status and reconcile before any further write.", file=sys.stderr)
        return 2
    finally:
        host.close()


if __name__ == "__main__":
    sys.exit(main())
