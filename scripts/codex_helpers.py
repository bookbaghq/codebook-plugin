"""Join local helper readings to a single monitored station. No agent identifiers leave the host."""
from decimal import Decimal
import json
from pathlib import Path
import re
import sqlite3

import command_receipts
from command_receipts import unix_ms

METERS = ("input_tokens", "output_tokens", "cached_input_tokens", "total_tokens", "reasoning_output_tokens")
ID = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}")


def counts(raw):
    values = tuple(raw.get(k) for k in METERS)
    if not all(type(n) is int and n >= 0 for n in values):
        return None
    inp, out, cached, total, reasoning = values
    if inp + out == total and cached <= inp and reasoning <= out and not raw.get("cache_write_input_tokens"):
        return values


def reconciled_rows(stream, thread):
    """Some Codex builds omit a compaction response from the legacy token counter.
    Require the original response, matching rollover and exact native delta.
    Feed corrected counters through the usual lease and interruption checks.
    """
    zero = (0,) * len(METERS)
    offset = zero
    previous = turn = response = marker = None
    seen = set()
    for line in stream:
        prefix = line[:180]
        if not line.endswith("\n") or not any(t in prefix for t in (
                '"token_usage_record"', '"compacted"', '"token_count"', '"task_started"',
                '"task_complete"', '"turn_aborted"')):
            yield line
            continue
        row = json.loads(line)
        kind, p = row.get("type"), row.get("payload")
        if not isinstance(p, dict):
            yield line
            continue
        if kind == "token_usage_record":
            response = marker = None
            ident = p.get("response_id")
            stamp = unix_ms(row.get("timestamp"))
            if (turn and stamp and p.get("thread_id") == thread and p.get("turn_id") == turn
                    and isinstance(ident, str) and ident and ident not in seen):
                seen.add(ident)
                response = (p, stamp)
        elif kind == "compacted":
            marker = None
            if (response and p.get("compaction_response_id") == response[0]["response_id"]
                    and p.get("latest_token_usage_record") == response[0]
                    and p.get("thread_id", thread) == thread and p.get("turn_id", turn) == turn
                    and isinstance(p.get("window_id"), str) and p["window_id"]):
                marker = unix_ms(row.get("timestamp"))
        elif kind == "event_msg" and p.get("type") in ("task_started", "task_complete", "turn_aborted"):
            turn = p.get("turn_id") if p["type"] == "task_started" else None
            response = marker = None
        elif kind == "event_msg" and p.get("type") == "token_count":
            info = p.get("info") or {}
            raw = info.get("total_token_usage") or {}
            current = counts(raw)
            if current and response:
                record, start = response
                step = counts(record["usage"]) if isinstance(record.get("usage"), dict) else None
                full = record.get("thread_token_usage")
                native = counts(full) if isinstance(full, dict) else None
                at = unix_ms(row.get("timestamp"))
                if (native and step and step[3] and previous and at and marker and start <= marker <= at
                        and p.get("thread_id", thread) == thread and p.get("turn_id", turn) == turn
                        and current == previous and all(n == c + d + s for n, c, d, s in zip(native, current, offset, step))):
                    offset = tuple(d + s for d, s in zip(offset, step))
                    info["last_token_usage"] = dict(zip(METERS, step))
                    # A flat legacy bill cannot establish the price of this extra response.
                    if any(key in raw for key in ("cost_usd", "billed_cost_usd", "cost_source")):
                        info["last_token_usage"]["cost_source"] = None
                elif native == current and offset != zero:
                    # Newer snapshots may have already absorbed the missing delta.
                    offset = zero
            previous, response, marker = current, None, None
            if current and offset != zero:
                raw.update(zip(METERS, (n + d for n, d in zip(current, offset))))
                line = json.dumps(row, separators=(",", ":")) + "\n"
        yield line


def spawn(starts, item, parent, since):
    # Never follow a wait, a copied report, or a message sent to an existing worker.
    if not since:
        return
    if item.get("type") == "SubAgentActivity" and item.get("kind") == "started":
        ids = [item.get("agent_thread_id")]
    elif (item.get("type") == "CollabAgentToolCall" and item.get("sender_thread_id") == parent
          and item.get("tool") in ("spawnAgent", "spawn_agent") and item.get("status") == "completed"):
        ids = item.get("receiver_thread_ids")
    else:
        return
    if isinstance(ids, list):
        for child in ids:
            if isinstance(child, str) and ID.fullmatch(child) and child != parent:
                starts.setdefault(child, (since, 2**63 - 1))


def session_file(home, thread, name):
    path = Path(name)
    if path.suffix == ".jsonl" and not path.exists():
        path = path.with_suffix(".jsonl.zst")
    if (path.is_absolute() and path.resolve() == path and path.is_file()
            and path.name.endswith(("-" + thread + ".jsonl", "-" + thread + ".jsonl.zst"))
            and any(home / d in path.parents for d in ("sessions", "archived_sessions"))):
        return path


def own_rows(stream, thread, meta):
    """Desktop can restamp copied parent events to *after* the helper's birth.
    In that format wait for the pinned child settings event before parsing a turn."""
    parent = meta.get("forked_from_id")
    if parent:
        first = next(stream, "")
        if first:
            row = json.loads(first)
            if row.get("type") == "session_meta":
                if (row.get("payload") or {}).get("id") != parent:
                    return
                for line in stream:
                    if '"thread_settings_applied"' not in line[:180] or not line.endswith("\n"):
                        continue
                    row = json.loads(line)
                    p = row.get("payload") or {}
                    if (row.get("type") == "event_msg" and p.get("type") == "thread_settings_applied"
                            and p.get("thread_id") == thread and unix_ms(row.get("timestamp"))
                            and unix_ms(row["timestamp"]) >= unix_ms(meta.get("timestamp"))):
                        break
                else:
                    return
            else:
                yield first
    yield from stream


def helper(stream, parent, child, since, until, authorized, markers):
    from native_usage import CostInterval
    first = json.loads(next(stream, "{}"))
    meta = first.get("payload") or {}
    born = unix_ms(meta.get("timestamp"))
    origin = ((meta.get("source") or {}).get("subagent") or {}).get("thread_spawn") or {}
    if (first.get("type") != "session_meta" or meta.get("id") != child or not born or not since <= born <= until
            or origin.get("parent_thread_id") != parent or meta.get("forked_from_id") not in (None, parent)
            or not authorized(meta.get("cwd"))):
        return
    previous = (0,) * len(METERS)
    cost = CostInterval(None, first=True)
    starts = {}
    turn = model = None
    requests = measured = 0
    for line in reconciled_rows(own_rows(stream, child, meta), child):
        if not line.endswith("\n"):
            break
        if not any(t in line[:140] for t in ('"event_msg"', '"session_meta"', '"turn_context"')):
            continue
        row = json.loads(line)
        at = unix_ms(row.get("timestamp"))
        if not at:
            return
        if at < born:  # Copied parent context is never part of the child.
            continue
        if at > until:
            break
        p = row.get("payload") or {}
        if row.get("type") == "session_meta" or p.get("thread_id", child) != child:
            return
        if row.get("type") == "turn_context" and turn and p.get("turn_id") == turn:
            model = p.get("model")
        if row.get("type") != "event_msg":
            continue
        kind = p.get("type")
        if kind == "task_started":
            turn, model = p.get("turn_id"), None
        elif kind in ("turn_aborted", "task_complete"):
            turn = model = None
        elif kind == "item_completed":
            item = p.get("item") or {}
            # The child owns any station it claims. Its claim request and
            # following work are handled by its own reporter.
            if (item.get("type") == "McpToolCall" and str(item.get("tool")).split(".")[-1] == "claim_work"
                    or item.get("type") == "CommandExecution" and markers
                    and command_receipts.digest(item.get("id", "")) in markers):
                break
            if turn and p.get("turn_id") == turn:
                spawn(starts, item, child, born)
        elif kind == "token_count" and turn:
            info = p.get("info")
            if info is None:
                return
            cumulative = info.get("total_token_usage") or {}
            current = counts(cumulative)
            if not current or p.get("turn_id", turn) != turn:
                return
            if previous == current:
                cost.observe(cumulative, {}, False, duplicate=True)
                continue
            last = info.get("last_token_usage") or {}
            if not model or counts(last) != tuple(a - b for a, b in zip(current, previous)):
                return
            cost.observe(cumulative, last, True, model=model)
            previous, measured = current, at
            requests += 1
    if measured:
        return previous, requests, measured, cost, starts


def combined(report, parent, starts, until, resolve):
    """Work on a copy so a resumed parent always starts with its own baseline."""
    if not starts or not resolve or not until:
        return report
    from native_usage import rollout
    pending = [(parent, c, since, min(stop, until)) for c, (since, stop) in starts.items()]
    seen = {parent}
    usage = dict(report["usage"])
    activity = dict(report["activity"])
    at = report["measured_at"]
    while pending:
        owner, child, since, deadline = pending.pop()
        if child in seen:
            continue
        seen.add(child)
        try:
            found = resolve(child)
            if not found:
                continue
            path, authorized, markers = found
            with rollout(path) as stream:
                result = helper(stream, owner, child, since, deadline, authorized, markers)
            if not result:
                continue
        except (OSError, EOFError, TypeError, KeyError, ValueError, AttributeError, sqlite3.Error):
            continue  # A missing, malformed or truncated child cannot erase its lead.
        (inp, out, cached, total, reasoning), requests, measured, cost, children = result
        pending.extend((child, c, start, deadline) for c, (start, _) in children.items())
        usage["input_tokens"] += inp
        usage["cached_tokens"] += cached
        usage["output_tokens"] += out
        usage["total_tokens"] += total
        activity["requests"] = {**activity.get("requests", {}), "count": activity.get("requests", {}).get("count", 0) + requests}
        activity["tokens"] = {"reasoning": activity.get("tokens", {}).get("reasoning", 0) + reasoning}
        at = max(at, measured)
        if "cost_usd" in activity:
            cost.total += Decimal(str(activity.pop("cost_usd")))
            if cost.source == activity.pop("cost_source", None):
                cost.attach(activity)
    if (usage["total_tokens"] > 2147483647 or max(usage["input_tokens"] - usage["cached_tokens"],
            usage["cached_tokens"], usage["output_tokens"]) > 10**9):
        return report
    return dict(report, usage=usage, activity=activity, measured_at=at)
