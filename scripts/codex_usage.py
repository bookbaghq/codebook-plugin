#!/usr/bin/env python3
"""Report native usage for monitored, interactive CodeBook claims in Codex rollouts."""
import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import sqlite3
import sys
import time

import native_usage
import command_receipts
from command_receipts import confirms_completion


CONNECTOR = "asdk_app_6ae7a331462c819191be7734d0491085"
METERS = ("input_tokens", "output_tokens", "cached_input_tokens", "total_tokens", "reasoning_output_tokens")
# Desktop sometimes clips a large MCP result between the pretty-printed receipt
# and structuredContent. Only the intact top-level lease and final monitoring
# fields of that specific envelope count. Never search the embedded work brief.
MONITORING = re.compile(r',\s*"(?:activity_cost_source|agent_monitoring|reporting_version|verification_contract)"\s*:')
CASES = dict(version=1, cases=True, max_checks=50, max_cases=500)


def unique_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Ambiguous receipt")
    return fields


def clipped_claim(text):
    start = '{"content":[{"type":"text","text":"'
    split = re.split("…[0-9]+ chars truncated…", text)
    if len(split) != 2 or not text.startswith(start + "{"):
        return {}
    # Close the intact top-level header before the pretty-printed brief. Reopen
    # the structured receipt only at its final, unescaped monitoring fields.
    prefix, boundary, _ = split[0][len(start):].partition(r',\n  \"brief\":')
    tail = MONITORING.search(split[1])
    if not boundary or not tail:
        return {}
    try:
        header = json.loads(json.loads('"' + prefix + '"') + '}', object_pairs_hook=unique_fields)
        envelope = json.loads('{"structuredContent":{' + split[1][tail.start() + 1:], object_pairs_hook=unique_fields)
    except ValueError:
        return {}
    if (set(envelope) != {"structuredContent", "isError", "_meta"} or envelope["isError"] is not False
            or not isinstance(envelope["_meta"], dict)):
        return {}
    server = envelope["_meta"].get("io.modelcontextprotocol/serverInfo")
    if (not isinstance(server, dict) or server.get("name") != "codebook" or server.get("title") != "CodeBook"
            or not re.fullmatch(r"[\d.]+", str(server.get("version")))):
        return {}
    fields = envelope["structuredContent"]
    # Require the known contract exactly, including JSON types (True == 1 in Python).
    allowed = {"agent_monitoring": True, "reporting_version": 2}
    if "activity_cost_source" in fields:
        allowed["activity_cost_source"] = True
        if "native_usage_version" in fields:
            allowed["native_usage_version"] = 1
    if "verification_contract" in fields:
        contract = fields["verification_contract"]
        if not isinstance(contract, dict):
            return {}
        if "evidence" in contract:
            allowed["verification_contract"] = dict(CASES, harness=True, evidence=True)
        else:
            allowed["verification_contract"] = dict(CASES, harness=True) if "harness" in contract else CASES
    if (json.dumps(fields, sort_keys=True) != json.dumps(allowed, sort_keys=True)
            or not isinstance(header.get("story"), str) or not re.fullmatch(r"[\w-]+", header["story"])
            or not isinstance(header.get("lease"), dict) or type(header.get("run")) is not int):
        return {}
    return dict(run=header["run"], story=header["story"], where=header.get("where"),
                lease={"fence": header["lease"].get("fence")}, **fields)


def receipt(result):
    if isinstance(result.get("structuredContent"), dict):
        return result["structuredContent"]
    parts = result.get("content") or []
    text = parts[0].get("text") if len(parts) == 1 and parts[0].get("type") == "text" else None
    if not isinstance(text, str):
        return {}
    try:
        data = json.loads(text)
    except ValueError:
        return clipped_claim(text)
    if not isinstance(data, dict) or data.get("isError"):
        return {}
    return data["structuredContent"] if isinstance(data.get("structuredContent"), dict) else data


def operation(item):
    if (item.get("type") != "McpToolCall" or item.get("status") != "completed"
            or item.get("error") or not isinstance(item.get("result"), dict) or item["result"].get("isError")):
        return None
    if item.get("server") == "codebook":
        return item.get("tool")
    if item.get("server") == "codex_apps" and item.get("connectorId") == CONNECTOR:
        name = item.get("tool") or ""
        if name.startswith("codebook."):
            return name[len("codebook."):]


def counts(raw):
    values = tuple(raw.get(k) for k in METERS)
    if not all(type(n) is int and n >= 0 for n in values):
        return None
    inp, out, cached, total, reasoning = values
    if inp + out == total and cached <= inp and reasoning <= out and not raw.get("cache_write_input_tokens"):
        return values


def tool_event(item):
    kind = item.get("type", "")
    # Convert rollout casing to app-server casing for the existing activity allowlist.
    return {"type": kind[:1].lower() + kind[1:], "tool": item.get("tool"), "server": item.get("server"),
            "status": item.get("status"), "exitCode": item.get("exit_code"), "success": item.get("success"),
            "error": bool(item.get("error") or (isinstance(item.get("result"), dict) and item["result"].get("isError")))}


def fork_start(meta):
    if not meta.get("forked_from_id"):
        return None
    # A spawned thread may have parent context before its own first turn.
    # A general chat fork, replay or missing lineage is not a new worker.
    source = meta.get("source")
    child = source.get("subagent") if isinstance(source, dict) else None
    spawn = child.get("thread_spawn") if isinstance(child, dict) else None
    if (not isinstance(spawn, dict) or not meta.get("timestamp")
            or spawn.get("parent_thread_id") != meta["forked_from_id"]):
        return False
    return datetime.datetime.fromisoformat(meta["timestamp"].replace("Z", "+00:00"))


def reports(path, thread, since=0, roots=(), markers=None):
    """Count only requests from a verified claim through its matching completion, inclusive."""
    previous = (0,) * len(METERS)
    previous_price = cost = None
    fresh = True
    claim_story = None
    turn = model = active = None
    overlap = False
    with native_usage.rollout(path) as stream:
        first = json.loads(next(stream, "{}"))
        meta = first.get("payload") or {}
        born = fork_start(meta)
        if (first.get("type") != "session_meta" or meta.get("id") != thread or born is False
                or (roots and not within(meta.get("cwd"), roots))):
            return
        for line in stream:
            if not line.endswith("\n"):
                break
            if not any(k in line for k in ('"turn_context"', '"event_msg"', '"session_meta"')):
                continue
            if '"event_msg"' in line and not any(k in line for k in (
                    '"task_started"', '"turn_aborted"', '"task_complete"', '"item_completed"', '"token_count"')):
                continue
            if '"item_completed"' in line and not any(t in line for t in (
                    '"McpToolCall"', '"CommandExecution"', '"FileChange"', '"WebSearch"', '"CollabAgentToolCall"',
                    '"ImageView"', '"DynamicToolCall"')):
                continue
            row = json.loads(line)
            p = row.get("payload") or {}
            if born and datetime.datetime.fromisoformat(row["timestamp"].replace("Z", "+00:00")) < born:
                continue
            if row.get("type") == "session_meta":
                return
            if row.get("type") == "turn_context":
                if turn and p.get("turn_id") == turn:
                    if active and model != p.get("model"):
                        active = None
                    model = p.get("model")
                continue
            if row.get("type") != "event_msg":
                continue
            kind = p.get("type")
            if kind == "task_started":
                if turn:
                    fresh = False
                if born and p.get("thread_id") not in (None, thread):
                    return
                turn, model, active = p.get("turn_id"), None, None
                overlap = False
            elif kind in ("task_complete", "turn_aborted"):
                fresh = False
                turn = model = active = None
            elif kind == "item_completed" and turn and p.get("turn_id") == turn and p.get("thread_id") == thread:
                item = p.get("item") or {}
                op = operation(item)
                boundary = None
                if markers and item.get("type") == "CommandExecution" and isinstance(item.get("id"), str):
                    boundary = markers.get(command_receipts.digest(item["id"]))
                    if boundary:
                        op, marked_run, marked_fence = boundary[:3]
                        if (op not in ("claim_work", "complete_work") or item.get("status") != "completed"
                                or item.get("exit_code") != 0 or not command_receipts.positive(marked_run)
                                or not command_receipts.positive(marked_fence)):
                            active, overlap = None, True
                            continue
                if op in ("claim_work", "complete_work"):
                    if boundary:
                        # Only the host with the full reply can record this boundary.
                        run, fence, valid, story = marked_run, marked_fence, True, None
                    else:
                        args = item.get("arguments") or {}
                        if not isinstance(args, dict):
                            return
                        data = receipt(item.get("result") or {})
                        run, story = args.get("run"), data.get("story")
                        valid = type(run) is int and run > 0 and type(data.get("run")) is int and data["run"] == run
                        if op == "claim_work":
                            fence = (data.get("lease") or {}).get("fence")
                            valid = (valid and data.get("where") == "here" and data.get("agent_monitoring") is True
                                     and data.get("reporting_version") == 2)
                        else:
                            fence = args.get("fence")
                            valid = valid and confirms_completion(args, data, claim_story)
                    if op == "claim_work":
                        if active:
                            active, overlap = None, True
                        if (not valid or overlap or type(fence) is not int or fence < 1 or previous is None
                                or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:/-]{0,99}", model or "")):
                            overlap = True  # No trustworthy boundary for the next lease in this turn.
                            continue
                        active = {"run": run, "fence": fence}
                        claim_story = story
                        supports_cost = (boundary[3:] == (True,) if boundary
                                         else data.get("activity_cost_source") is True)
                        cost = native_usage.CostInterval(previous_price, first=fresh and not born) if supports_cost else None
                        base, items, requests, finished = previous, [], 0, False
                    elif active:
                        if (not valid or run != active["run"] or type(fence) is not int
                                or fence != active["fence"] or finished):
                            active = None
                            continue
                        finished = True
                        completed = datetime.datetime.fromisoformat(row["timestamp"].replace("Z", "+00:00")).timestamp()
                if active:
                    items.append(tool_event(item))
            elif kind == "token_count":
                info = p.get("info") or {}
                cumulative = info.get("total_token_usage") or {}
                previous_price = native_usage.native_price(cumulative)
                fresh = False
                old, previous = previous, counts(cumulative)
                if not active:
                    continue
                recent = info.get("last_token_usage") or {}
                last = counts(recent)
                if cost and (p.get("thread_id", thread) != thread or p.get("turn_id", turn) != turn):
                    cost.valid = False
                # Duplicate cumulative snapshots are common. A zero receipt
                # requires an explicit final all-zero request measurement.
                if previous == old and not (finished and last == (0,) * len(METERS)):
                    if cost:
                        cost.observe(cumulative, recent, False, duplicate=True)
                    continue
                if not previous or not last or tuple(n - b for n, b in zip(previous, old)) != last:
                    active = None
                    continue
                requests += 1
                if cost:
                    cost.observe(cumulative, recent, True)
                if finished:
                    inp, out, cached, total, reasoning = (n - b for n, b in zip(previous, base))
                    if completed >= since and 0 <= total <= 2147483647:
                        activity = native_usage.station_activity({"items": items})
                        activity.update(model=model, requests={"count": requests}, tokens={"reasoning": reasoning})
                        if cost:
                            cost.attach(activity)
                        yield dict(active, usage=dict(input_tokens=inp, output_tokens=out, cached_tokens=cached,
                                                      total_tokens=total), activity=activity)
                    active = None



def deliver(batch, acknowledge, manager=None):
    """Reuse Codex OAuth, with no checkout, model turn, work tools or saved credentials."""
    if not batch:
        return
    manager = manager or runpy.run_path(str(Path(__file__).with_name("codex-manager.py")))
    cwd = str(Path.home())
    host = manager["Host"](cwd)
    try:
        host.open(cwd)
        for report in batch:
            try:
                reply = host.tool("report_native_usage", **report)
                if reply.get("recorded") is True and reply.get("run") == report["run"]:
                    acknowledge(report, reply.get("duplicate") is True)
            except manager["Hold"]:
                continue
    except manager["Hold"]:
        return
    finally:
        host.close()



def within(cwd, roots):
    if not cwd or not Path(cwd).is_absolute():
        return False
    folder = Path(os.path.normpath(cwd))
    return any(root == folder or root in folder.parents for root in roots)


def discover(home, roots, since, changed, runs, directory=None):
    """Use Codex's read-only index. A workspace path alone never authorizes a report."""
    paths = [p for p in home.glob("state_*.sqlite") if p.stem[6:].isdigit()]
    latest = max(paths, key=lambda p: int(p.stem[6:]))
    db = sqlite3.connect(latest.as_uri() + "?mode=ro", uri=True)
    try:
        rows = db.execute("SELECT id, rollout_path, cwd FROM threads WHERE updated_at >= ?", (changed,))
        for thread, name, cwd in rows:
            if not within(cwd, roots) or not name or not re.fullmatch(r"[0-9a-f-]{36}", thread):
                continue
            path = Path(name)
            if path.suffix == ".jsonl" and not path.exists():
                path = path.with_suffix(".jsonl.zst")
            if not path.is_absolute() or path.resolve() != path:
                continue
            if (not path.name.endswith(("-" + thread + ".jsonl", "-" + thread + ".jsonl.zst")) or not path.is_file()
                    or not any(home / d in path.parents for d in ("sessions", "archived_sessions"))):
                continue
            try:
                # Buffer only meter rows until the decoder reaches EOF. A
                # corrupt or truncated compressed file must leave no receipt.
                markers = command_receipts.markers(directory, thread) if directory else None
                batch = list(reports(path, thread, since, roots, markers))
                for report in batch:
                    if not runs or report["run"] in runs:
                        yield report
            except (OSError, EOFError, AttributeError, TypeError, KeyError, ValueError):
                print("Skipped an unreadable Codex meter.", file=sys.stderr)
    finally:
        db.close()


def sync(home, roots, since, runs, directory, preview=False, send=deliver):
    now = int(time.time())
    # TokenFox's report window is 31 days. Never opt earlier sessions into a new watch.
    cutoff = max(since, now - 31 * 86400)
    if preview:
        for report in discover(home, roots, cutoff, cutoff, runs, directory):
            print(json.dumps(report))
        return 0
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    fingerprint = hashlib.sha256(json.dumps([list(map(str, roots)), since, runs]).encode()).hexdigest()
    # Only failed deliveries retain counters. Acknowledgements keep just the claim ID.
    db = sqlite3.connect(directory / "receipts.sqlite")
    try:
        db.execute("CREATE TABLE IF NOT EXISTS cursor (scope TEXT PRIMARY KEY, checked INTEGER)")
        db.execute("CREATE TABLE IF NOT EXISTS receipt (scope TEXT, run INTEGER, fence INTEGER, created INTEGER, "
                   "pending TEXT, attempts INTEGER DEFAULT 0, retry INTEGER DEFAULT 0, PRIMARY KEY(scope,run,fence))")
        db.execute("BEGIN IMMEDIATE")
        db.execute("DELETE FROM receipt WHERE created < ?", (now - 31 * 86400,))
        # Revisit previously skipped archives once, retaining every pending
        # receipt and acknowledgement in the user's original journal.
        cursor = fingerprint + ":archives-v1"
        last = db.execute("SELECT checked FROM cursor WHERE scope=?", (cursor,)).fetchone()
        changed = max(cutoff, last[0] - 300) if last else cutoff
        for report in discover(home, roots, cutoff, changed, runs, directory):
            db.execute("INSERT OR IGNORE INTO receipt(scope,run,fence,created,pending) VALUES(?,?,?,?,?)",
                       (fingerprint, report["run"], report["fence"], now, json.dumps(report)))
        db.execute("INSERT OR REPLACE INTO cursor VALUES(?,?)", (cursor, now))
        due = db.execute("SELECT pending FROM receipt WHERE scope=? AND pending IS NOT NULL AND retry<=? "
                         "ORDER BY retry LIMIT 12", (fingerprint, now)).fetchall()
        batch = [json.loads(r[0]) for r in due]
        for report in batch:
            db.execute("UPDATE receipt SET retry=? + min(3600, 60 << min(attempts,6)), attempts=attempts+1 "
                       "WHERE scope=? AND run=? AND fence=?", (now, fingerprint, report["run"], report["fence"]))
        db.commit()

        def acknowledge(report, duplicate):
            db.execute("UPDATE receipt SET pending=NULL WHERE scope=? AND run=? AND fence=?",
                       (fingerprint, report["run"], report["fence"]))
            db.commit()
            print(json.dumps({"run": report["run"], "recorded": True, "duplicate": duplicate}))

        if batch:
            send(batch, acknowledge)
        pending = db.execute("SELECT count(*) FROM receipt WHERE scope=? AND pending IS NOT NULL", (fingerprint,)).fetchone()[0]
        print(json.dumps({"checked": now, "pending": pending}))
        return 1 if pending else 0
    finally:
        db.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["preview", "sync"])
    parser.add_argument("--root", action="append", required=True, type=Path, help="Allowed checkout tree (repeatable)")
    parser.add_argument("--since", type=int, required=True, help="Earliest completion to include, in Unix seconds")
    parser.add_argument("--run", type=int, action="append", help="Limit to a specific run (repeatable)")
    args = parser.parse_args()
    home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex").resolve()
    roots = sorted({p.expanduser().resolve() for p in args.root})
    directory = Path.home() / ".local/state/codebook/codex-usage"
    os.umask(0o077)
    try:
        return sync(home, roots, args.since, sorted(set(args.run or [])), directory, args.mode == "preview")
    except (OSError, ValueError, sqlite3.Error):
        parser.exit(2, "Codex usage unavailable. Check the local Codex index, CLI and private receipt directory.\n")


if __name__ == "__main__":
    sys.exit(main())
