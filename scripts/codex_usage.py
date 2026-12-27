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
import codex_helpers
from codex_helpers import METERS, counts
import command_receipts
from command_receipts import confirms_completion


CONNECTOR = "asdk_app_6ae7a331462c819191be7734d0491085"
# Codex can clip a large MCP result between the serialized receipt
# and structuredContent. Only the intact top-level lease and final monitoring
# fields of that specific envelope count. Never search the embedded work brief.
MONITORING = re.compile(r',\s*"(?:activity_measurements|activity_cost_source|agent_monitoring|native_usage_version|request_log|reporting_version|verification_contract)"\s*:')
CASES = dict(version=1, cases=True, max_checks=50, max_cases=500)


def measurement_switches(raw):
    fields = {"compactions", "active_seconds", "edit_accepted", "edit_rejected", "tool_timings", "request_timings"}
    if (isinstance(raw, dict) and set(raw) == fields | {"version"}
            and type(raw["version"]) is int and raw["version"] == 1
            and all(type(raw[name]) is bool for name in fields)):
        return raw
    return {}


def tool_duration(raw):
    # Only Codex's measured Duration, never a time between unrelated events.
    if not isinstance(raw, dict):
        return None
    sec, ns = raw.get("secs"), raw.get("nanos")
    if type(sec) is not int or type(ns) is not int or sec < 0 or not 0 <= ns < 1_000_000_000:
        return None
    ms = sec * 1000 + ns // 1_000_000
    return ms if ms <= 1_000_000_000 else None


def tool_interval(payload, duration, start, at):
    """Require matching host clocks and a complete interval inside this claim."""
    begin, end = payload.get("started_at_ms"), payload.get("completed_at_ms")
    if (type(begin) is int and type(end) is int and start <= begin < end <= at
            and duration is not None and duration > 0 and abs(end - begin - duration) <= 1):
        return begin, end


def active_millis(items):
    """Only observed tool execution. Concurrent tools share the same clock."""
    total = through = 0
    for begin, end in sorted(item["interval"] for item in items if item.get("interval")):
        total += max(0, end - max(begin, through))
        through = max(through, end)
    return total


def observed_activity(items, switches):
    tools = native_usage.observed_tools(items)
    activity = {"tools": tools} if tools else {}
    if switches.get("compactions"):
        # Some hosts persist both an item and a rollover record for the
        # same compaction. Use the larger observation, never add the two.
        windows = {item["window"] for item in items if item.get("type") == "rolloutCompaction"}
        count = max(len(windows), sum(item.get("type") == "contextCompaction" for item in items))
        if count:
            activity["compactions"] = count
    if switches.get("active_seconds"):
        elapsed = active_millis(items)
        if 0 < elapsed <= 31 * 86400000:
            activity["active_seconds"] = elapsed / 1000
    if switches.get("tool_timings") and tools:
        names = {tool["name"] for tool in tools}
        timings = []
        for item in items:
            if item.get("duration_ms") is None:
                continue
            safe = native_usage.observed_tools([item])
            if safe and safe[0]["name"] in names:
                timings.append({"name": safe[0]["name"], "duration_ms": item["duration_ms"]})
                if len(timings) == 200:
                    break
        if timings:
            activity["tool_timings"] = timings
    return activity


def unique_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Ambiguous receipt")
    return fields


def clipped_claim(text, *, direct=False):
    start = '{"content":[{"type":"text","text":"'
    split = re.split("…[0-9]+ chars truncated…", text)
    if len(split) != 2 or not text.startswith(start + "{"):
        return {}
    # Desktop may serialize the inner JSON compactly or with indentation.
    # Select one exact delimiter from the opening bytes, then validate the
    # entire header. Never retry on a later match inside a brief.
    body = split[0][len(start):]
    compact = body.startswith(r'{\"')
    delimiter = r',\"brief\":' if compact else r',\n  \"brief\":'
    prefix, boundary, _ = body.partition(delimiter)
    tail = MONITORING.search(split[1])
    if not boundary or not tail:
        return {}
    try:
        header = json.loads(json.loads('"' + prefix + '"') + '}', object_pairs_hook=unique_fields)
        envelope = json.loads('{"structuredContent":{' + split[1][tail.start() + 1:], object_pairs_hook=unique_fields)
    except ValueError:
        return {}
    if envelope.get("isError") is not False:
        return {}
    fields = envelope["structuredContent"]
    if "_meta" in envelope:
        if set(envelope) != {"structuredContent", "isError", "_meta"} or not isinstance(envelope["_meta"], dict):
            return {}
        server = envelope["_meta"].get("io.modelcontextprotocol/serverInfo")
        if (not isinstance(server, dict) or server.get("name") != "codebook" or server.get("title") != "CodeBook"
                or not re.fullmatch(r"[\d.]+", str(server.get("version")))):
            return {}
    else:
        # Direct CLI replies lack the Desktop connector's serverInfo. Only the
        # successful native claim event itself can establish the server here.
        if (compact or not direct or set(envelope) != {"structuredContent", "isError"}
                or "native_usage_version" not in fields or header.get("where") != "here"
                or set(header) - {"governance", "run", "story", "where", "lease", "deadline_at"}):
            return {}
    # Require the known contract exactly, including JSON types (True == 1 in Python).
    allowed = {"agent_monitoring": True, "reporting_version": 2}
    if "native_usage_version" in fields:
        allowed["native_usage_version"] = 1
        if "activity_measurements" in fields:
            switches = measurement_switches(fields["activity_measurements"])
            if not switches:
                return {}
            allowed["activity_measurements"] = switches
        if "request_log" in fields:
            allowed["request_log"] = True
    if "activity_cost_source" in fields:
        allowed["activity_cost_source"] = True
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
                lease=header["lease"], **fields)


def receipt(result, *, direct_claim=False):
    if isinstance(result.get("structuredContent"), dict):
        return result["structuredContent"]
    parts = result.get("content") or []
    text = parts[0].get("text") if len(parts) == 1 and parts[0].get("type") == "text" else None
    if not isinstance(text, str):
        return {}
    try:
        data = json.loads(text)
    except ValueError:
        return clipped_claim(text, direct=direct_claim and result.get("isError") is False)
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


def reports(path, thread, since=0, roots=(), markers=None, resolve_helper=None):
    """Count only confirmed requests in a verified claim. An open interval ends at the
    last complete native reading. Never carry its baseline into another conversation."""
    starts = {}
    started = None

    def reading(end=None):
        report = snapshot
        if expires:
            # Tool results and model measurements are independent. A completed tool
            # may be the last durable event before an abort or a truncated record.
            observed = observed_activity(items, switches)
            if observed:
                report = dict(snapshot, activity=dict(snapshot["activity"], **observed))
        if not starts or not expires:
            return report
        return codex_helpers.combined(report, thread, starts, min(end or expires, expires), resolve_helper)

    snapshot = None
    expires = None
    resumed = None
    previous = (0,) * len(METERS)
    previous_price = cost = None
    fresh = True
    switches = {}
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
        for line in codex_helpers.reconciled_rows(codex_helpers.own_rows(stream, thread, meta), thread):
            if not line.endswith("\n"):
                break
            if (active and expires and not finished and switches.get("compactions")
                    and '"compacted"' in line[:180]):
                marker = json.loads(line)
                if marker.get("type") == "compacted":
                    # Desktop's rollover record can contain the prior conversation.
                    # Keep only a local marker, never its message or replacement history.
                    data = marker.get("payload")
                    at = native_usage.unix_ms(marker.get("timestamp"))
                    if (isinstance(data, dict) and at and started and started <= at <= expires
                            and data.get("thread_id", thread) == thread and data.get("turn_id", turn) == turn):
                        window = data.get("window_id")
                        if isinstance(window, str) and window:
                            items.append({"type": "rolloutCompaction", "window": window})
                    continue
            if not any(k in line for k in ('"turn_context"', '"event_msg"', '"session_meta"')):
                continue
            if '"event_msg"' in line and not any(k in line for k in (
                    '"task_started"', '"turn_aborted"', '"task_complete"', '"item_completed"', '"token_count"')):
                continue
            if '"item_completed"' in line and not any(t in line for t in (
                    '"McpToolCall"', '"CommandExecution"', '"FileChange"', '"WebSearch"', '"CollabAgentToolCall"',
                    '"ImageView"', '"DynamicToolCall"', '"ContextCompaction"', '"SubAgentActivity"')):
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
            if kind in ("task_started", "task_complete", "turn_aborted") and active:
                if snapshot:
                    until = native_usage.unix_ms(row.get("timestamp")) or snapshot["measured_at"]
                    yield reading(until)
                    starts = {child: (begin, min(stop, until)) for child, (begin, stop) in starts.items()}
                    # A subsequent turn needs a new fenced receipt before counting again.
                    resumed = (active, snapshot, model, expires, items)
                snapshot = active = None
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
                lease_end = None
                if markers and item.get("type") == "CommandExecution" and isinstance(item.get("id"), str):
                    boundary = markers.get(command_receipts.digest(item["id"]))
                    if boundary:
                        op, marked_run, marked_fence, lease_end = boundary[:4]
                        if (op not in ("claim_work", "complete_work", *command_receipts.RENEWALS) or item.get("status") != "completed"
                                or item.get("exit_code") != 0 or not command_receipts.positive(marked_run)
                                or not command_receipts.positive(marked_fence)):
                            active, overlap = None, True
                            continue
                if op in ("claim_work", "complete_work", *command_receipts.RENEWALS):
                    if boundary:
                        # Only the host with the full reply can record this boundary.
                        run, fence, valid, story = marked_run, marked_fence, True, None
                    else:
                        args = item.get("arguments") or {}
                        if not isinstance(args, dict):
                            return
                        direct_claim = (op == "claim_work" and item.get("server") == "codebook"
                                        and item.get("connectorId") is None)
                        data = receipt(item["result"], direct_claim=direct_claim)
                        run, story = args.get("run"), data.get("story")
                        valid = type(run) is int and run > 0 and type(data.get("run")) is int and data["run"] == run
                        lease = data.get("lease") or {}
                        if op == "claim_work":
                            fence = lease.get("fence")
                            if type(data.get("native_usage_version")) is int and data["native_usage_version"] == 1:
                                lease_end = native_usage.unix_ms(lease.get("expires_at"))
                                valid = valid and bool(lease_end) and not lease.get("expired")
                            valid = (valid and data.get("where") == "here" and data.get("agent_monitoring") is True
                                     and data.get("reporting_version") == 2)
                        elif op in command_receipts.RENEWALS:
                            fence = args.get("fence")
                            valid = valid and type(fence) is int and lease.get("fence") == fence
                            lease_end = native_usage.unix_ms(lease.get("expires_at"))
                        else:
                            fence = args.get("fence")
                            valid = valid and confirms_completion(args, data, claim_story)
                    if op != "claim_work" and valid and resumed and not active and not overlap:
                        prior, saved, old_model, until, saved_items = resumed
                        at = native_usage.unix_ms(row.get("timestamp"))
                        if (prior == {"run": run, "fence": fence} and model == old_model and previous
                                and at and at <= until and (op == "complete_work" or lease_end)):
                            # Exclude any intervening requests. Only the fenced request reopens it.
                            usage = saved["usage"]
                            offset = (usage["input_tokens"], usage["output_tokens"], usage["cached_tokens"],
                                      usage["total_tokens"], saved["activity"]["tokens"]["reasoning"])
                            base = tuple(n - d for n, d in zip(previous, offset))
                            active, snapshot, expires = prior, saved, until
                            started = at
                            if cost:
                                # Keep the earlier segment's total, skip intervening chat charges.
                                cost.previous, cost.first = previous_price, False
                            items, requests, finished = saved_items, saved["activity"]["requests"]["count"], False
                            resumed = None
                    if op in command_receipts.RENEWALS:
                        if (valid and expires and active == {"run": run, "fence": fence} and lease_end
                                and (native_usage.unix_ms(row.get("timestamp")) or expires + 1) <= expires):
                            expires = max(expires, lease_end)
                    elif op == "claim_work":
                        resumed = snapshot = None
                        if active:
                            active, overlap = None, True
                        if (not valid or overlap or type(fence) is not int or fence < 1 or previous is None
                                or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:/-]{0,99}", model or "")):
                            overlap = True  # No trustworthy boundary for the next lease in this turn.
                            continue
                        active = {"run": run, "fence": fence}
                        claim_story, expires = story, lease_end
                        switches = measurement_switches(data.get("activity_measurements")) if lease_end and not boundary else {}
                        started, starts = native_usage.unix_ms(row.get("timestamp")), {}
                        supports_cost = (boundary[4:] == (True,) if boundary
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
                    if expires and not finished:
                        codex_helpers.spawn(starts, item, thread, started)
                    at = native_usage.unix_ms(row.get("timestamp"))
                    if not expires or (at and started and started <= at <= expires):
                        event = native_usage.tool_event(item)
                        if switches.get("tool_timings"):
                            event["duration_ms"] = tool_duration(item.get("duration"))
                        if switches.get("active_seconds") and native_usage.observed_tools([event]):
                            event["interval"] = tool_interval(p, tool_duration(item.get("duration")), started, at)
                        items.append(event)
            elif kind == "token_count":
                info = p.get("info") or {}
                cumulative = info.get("total_token_usage") or {}
                previous_price = native_usage.native_price(cumulative)
                fresh = False
                old, previous = previous, counts(cumulative)
                if not active or p.get("turn_id", turn) != turn or p.get("thread_id", thread) != thread:
                    if active:
                        active = None
                    continue
                at = native_usage.unix_ms(row.get("timestamp"))
                if expires and (not at or at > expires):
                    if snapshot:
                        yield reading()
                    active = snapshot = None
                    continue
                recent = info.get("last_token_usage") or {}
                last = counts(recent)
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
                    cost.observe(cumulative, recent, True, model=model)
                if finished or expires:
                    inp, out, cached, total, reasoning = (n - b for n, b in zip(previous, base))
                    if (at / 1000 if expires else completed) >= since and 0 <= total <= 2147483647:
                        activity = {"agent": "codex", "turns": 1} if expires else native_usage.station_activity({"items": items})
                        activity.update(model=model, requests={"count": requests}, tokens={"reasoning": reasoning})
                        if cost:
                            cost.attach(activity)
                        report = dict(active, usage=dict(input_tokens=inp, output_tokens=out, cached_tokens=cached,
                                                         total_tokens=total), activity=activity)
                        if expires:
                            report["measured_at"] = max(at, snapshot["measured_at"] + 1 if snapshot else 0)
                        snapshot = report
                    if finished:
                        if snapshot:
                            yield reading(at)
                        snapshot = active = None
    if active and snapshot:
        yield reading()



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
        def resolve_helper(child):
            row = db.execute("SELECT rollout_path, cwd FROM threads WHERE id=?", (child,)).fetchone()
            if not row or not row[0] or not within(row[1], roots):
                return
            filename = codex_helpers.session_file(home, child, row[0])
            if filename:
                return filename, lambda cwd: within(cwd, roots), command_receipts.markers(directory, child) if directory else None

        # A long-running helper may be the only thread whose index entry changed.
        query = "SELECT id, rollout_path, cwd FROM threads WHERE updated_at >= ?"
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='thread_spawn_edges'").fetchone():
            query = """WITH RECURSIVE changed(id) AS (
                     SELECT id FROM threads WHERE updated_at >= ?
                     UNION SELECT parent_thread_id FROM thread_spawn_edges JOIN changed ON child_thread_id=changed.id)
                     SELECT id, rollout_path, cwd FROM threads JOIN changed USING(id)"""
        for thread, name, cwd in db.execute(query, (changed,)):
            if not within(cwd, roots) or not name or not re.fullmatch(r"[0-9a-f-]{36}", thread):
                continue
            path = codex_helpers.session_file(home, thread, name)
            if not path:
                continue
            try:
                # Buffer only meter rows until the decoder reaches EOF. A
                # corrupt or truncated compressed file must leave no receipt.
                markers = command_receipts.markers(directory, thread) if directory else None
                batch = list(reports(path, thread, since, roots, markers, resolve_helper))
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
    # After acknowledgement keep only progress counters. Tool completions
    # and helper requests may arrive without another parent token reading.
    db = sqlite3.connect(directory / "receipts.sqlite")
    try:
        db.execute("CREATE TABLE IF NOT EXISTS cursor (scope TEXT PRIMARY KEY, checked INTEGER)")
        db.execute("CREATE TABLE IF NOT EXISTS receipt (scope TEXT, run INTEGER, fence INTEGER, created INTEGER, "
                   "pending TEXT, attempts INTEGER DEFAULT 0, retry INTEGER DEFAULT 0, PRIMARY KEY(scope,run,fence))")
        db.execute("BEGIN IMMEDIATE")
        if not any(r[1] == "measured_at" for r in db.execute("PRAGMA table_info(receipt)")):
            db.execute("ALTER TABLE receipt ADD COLUMN measured_at INTEGER DEFAULT 0")
        if not any(r[1] == "requests" for r in db.execute("PRAGMA table_info(receipt)")):
            db.execute("ALTER TABLE receipt ADD COLUMN requests INTEGER")
        if not any(r[1] == "tool_calls" for r in db.execute("PRAGMA table_info(receipt)")):
            # Legacy acknowledgements stay closed at the same timestamp. Pending
            # payloads may still be enriched without replaying acknowledged history.
            db.execute("ALTER TABLE receipt ADD COLUMN tool_calls INTEGER")
        if not any(r[1] == "compactions" for r in db.execute("PRAGMA table_info(receipt)")):
            db.execute("ALTER TABLE receipt ADD COLUMN compactions INTEGER DEFAULT 0")
        db.commit()
        # Revisit previously skipped archives once, retaining every pending
        # receipt and acknowledgement in the user's original journal.
        cursor = fingerprint + ":native-v3"
        last = db.execute("SELECT checked FROM cursor WHERE scope=?", (cursor,)).fetchone()
        changed = max(cutoff, last[0] - 300) if last else cutoff
        # A scan may take much longer than SQLite's busy timeout. Close the
        # schema transaction before reading any transcripts. A competing scan
        # can finish first, so keep both receipts and the cursor monotonic.
        reports = list(discover(home, roots, cutoff, changed, runs, directory))
        db.execute("BEGIN IMMEDIATE")
        db.execute("DELETE FROM receipt WHERE created < ?", (now - 31 * 86400,))
        for report in reports:
            db.execute("INSERT INTO receipt(scope,run,fence,created,pending,measured_at,requests,tool_calls,compactions) VALUES(?,?,?,?,?,?,?,?,?) "
                       "ON CONFLICT(scope,run,fence) DO UPDATE SET pending=excluded.pending, "
                       "measured_at=excluded.measured_at, requests=excluded.requests, tool_calls=excluded.tool_calls, "
                       "compactions=excluded.compactions, attempts=0, retry=0 "
                       "WHERE excluded.measured_at > receipt.measured_at OR "
                       "(excluded.measured_at > 0 AND excluded.measured_at = receipt.measured_at "
                       "AND (excluded.requests > receipt.requests OR (excluded.requests = receipt.requests AND "
                       "excluded.tool_calls > COALESCE(receipt.tool_calls, CASE WHEN receipt.pending IS NOT NULL THEN 0 END) "
                       "OR (excluded.tool_calls = receipt.tool_calls AND excluded.compactions > receipt.compactions))))",
                       (fingerprint, report["run"], report["fence"], now, json.dumps(report), report.get("measured_at", 0),
                        report["activity"]["requests"]["count"], sum(t["calls"] for t in report["activity"].get("tools", [])),
                        report["activity"].get("compactions", 0)))
        db.execute("INSERT INTO cursor(scope,checked) VALUES(?,?) ON CONFLICT(scope) DO UPDATE "
                   "SET checked=excluded.checked WHERE excluded.checked > cursor.checked", (cursor, now))
        # Reserve delivery from the end of the scan, even if it took a minute.
        delivery_time = int(time.time())
        due = db.execute("SELECT pending FROM receipt WHERE scope=? AND pending IS NOT NULL AND retry<=? "
                         "ORDER BY retry LIMIT 12", (fingerprint, delivery_time)).fetchall()
        batch = [json.loads(r[0]) for r in due]
        for report in batch:
            db.execute("UPDATE receipt SET retry=? + min(3600, 60 << min(attempts,6)), attempts=attempts+1 "
                       "WHERE scope=? AND run=? AND fence=?", (delivery_time, fingerprint, report["run"], report["fence"]))
        db.commit()

        def acknowledge(report, duplicate):
            db.execute("UPDATE receipt SET pending=NULL WHERE scope=? AND run=? AND fence=? AND measured_at=? AND pending=?",
                       (fingerprint, report["run"], report["fence"], report.get("measured_at", 0), json.dumps(report)))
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
