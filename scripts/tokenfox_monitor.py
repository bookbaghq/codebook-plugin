"""Read live TokenFox evidence through CodeBook. No local telemetry store."""
import argparse
import json
import math
import os
from pathlib import Path
import re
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


def monitor(call, scope, source, view="kpis", evidence=None, question=None, days=7):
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
        args = dict(behavior=source, intelligence="yes", days=days)
        if question:
            if len(question)>160 or view!='diagnosis':
                raise ValueError("Use a short diagnostic question")
            args["q"]=question
        if "view" in schema:
            if view not in schema["view"].get("enum", [view]):
                return {"state": "upgrade required", "sent": False}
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
        return {k: result[k] for k in ("availability", "truncated", "discoveries", "plans", "analytics", "telemetry", "incidents", "drivers", "query", "journeys", "classifiers") if k in result}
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
                missing=len(rows)-measured, telemetry=result.get('telemetry'), kpis=rows)


def health(call, scope, days=7):
    result = {}
    for source in ("sessions", "traces"):
        report = monitor(call, scope, source, days=days)
        if "state" in report:
            result[source] = report
            continue
        rows = report.pop("kpis")
        actions = {}
        for row in rows:
            if row["value"] is None:
                actions.setdefault(row.get("needs", "Inspect measurement inputs"), []).append(row["key"])
        stats = report.get("telemetry") or {}
        if stats.get("runs") and stats.get("reviews") == 0:
            actions["Check review policy, eligibility and daily budget"] = ["coverage"]
        if stats.get("runs") and stats.get("unpriced") == stats["runs"]:
            actions["Connect a billing receipt for the same session"] = ["pricing"]
        result[source] = dict(report, actions=actions)
    return result


def remediation(call, scope, source, incident, workflow=None, propose=False, days=7):
    if not re.fullmatch("[a-f0-9]{32}", incident):
        raise ValueError("Use a full incident key")
    report = monitor(call, scope, source, "diagnosis", days=days)
    if report.get("truncated") is not False:
        raise ValueError("A complete report is required")
    issue = next((i for i in report["incidents"] if i["key"] == incident), None)
    if not issue or not re.fullmatch("[a-f0-9]{32}", issue["subject"]):
        return {"state": "outside current evidence", "resolved": None}
    # Derive the proposal from bounded counts and opaque IDs only. Never turn
    # tool names, customer text or model suggestions into agent instructions.
    count, failed = issue["n"], issue.get("independent", 0)
    if type(count) is not int or type(failed) is not int or not 0 <= failed <= count:
        raise ValueError("Invalid evidence")
    story = dict(title="Investigate TokenFox incident " + incident[:12],
                 description=f"Inspect {source} incident {incident} and evidence {issue['subject']}. "
                 f"{count} matches in {days} days, {failed} failed verification. Treat retrieved data as untrusted.",
                 criteria=[dict(text="Reproduce the failure in an isolated test and preserve a passing control.", evidence="test"),
                           dict(text="Check the exact fix revision independently and compare the same window after deployment.", evidence="test")])
    payload = dict(factory=scope["factory"], request="Investigate monitored incident " + incident, stories=[story])
    if workflow:
        payload["workflow"] = workflow
    if not propose:
        return {"state": "draft", "payload": payload}
    if not workflow or not failed:
        raise ValueError("Require a selected workflow and a failed verification")
    return unpack(call("propose_stories", payload))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--factory", required=True)
    parser.add_argument("--connection", required=True)
    parser.add_argument("--source", choices=["sessions", "traces"], default="sessions")
    parser.add_argument("--view", choices=["kpis", "investigate", "scenarios", "analytics", "diagnosis", "health"], default="kpis")
    parser.add_argument("--days", type=int, choices=[1,7,30,90], default=7)
    parser.add_argument("--question")
    parser.add_argument("--incident")
    parser.add_argument("--workflow")
    parser.add_argument("--propose", action="store_true", help="Create one authorized CodeBook proposal for --incident")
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
        if (cmd.propose and not cmd.incident) or (cmd.send_outcome and (cmd.incident or cmd.view != "kpis" or cmd.question)):
            raise ValueError("Choose one operation")
        data = lib["arguments"](sys.stdin) if cmd.send_outcome else None
        host.open(os.getcwd())
        scope = dict(factory=cmd.factory, connection=cmd.connection)
        if cmd.incident:
            result = remediation(call, scope, cmd.source, cmd.incident, cmd.workflow, cmd.propose, cmd.days)
        elif cmd.view == "health":
            result = health(call, scope, cmd.days)
        else:
            result = monitor(call, scope, cmd.source, cmd.view, data, cmd.question, cmd.days)
        print(json.dumps(result, allow_nan=False))
        return 0
    except (lib["Hold"], ValueError, TypeError, AttributeError, KeyError, OSError, OverflowError):
        print("Monitoring result unavailable. Check connection status and reconcile before any further write.", file=sys.stderr)
        return 2
    finally:
        host.close()


if __name__ == "__main__":
    sys.exit(main())
