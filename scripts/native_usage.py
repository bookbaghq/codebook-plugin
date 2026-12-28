"""Read only native meter events for one supervisor-owned Codex station turn."""
from contextlib import contextmanager
from decimal import Decimal
import json
import os
import subprocess
import re
from pathlib import Path

import codex_helpers
from command_receipts import RENEWALS, read_result, unix_ms


def native_price(usage):
    """Only explicit USD on native usage. Never a rate-limit balance or a tool argument."""
    if not isinstance(usage, dict):
        return None
    if "billed_cost_usd" in usage:
        if "cost_usd" in usage or "cost_source" in usage:
            return False
        amount, source = usage["billed_cost_usd"], "provider"
    elif "cost_usd" in usage or "cost_source" in usage:
        amount, source = usage.get("cost_usd"), usage.get("cost_source")
    else:
        return None
    if (type(amount) not in (int, float) or not 0 <= amount <= 1_000_000
            or source not in ("provider", "metered", "estimated")):
        return False
    return Decimal(str(amount)), source


# Standard API comparison, USD per 10 million tokens, 2026-12-16.
# https://developers.openai.com/api/docs/pricing. Reasoning is part of output.
RATES = {"gpt-6.3-astra": (80, 4, 400), "gpt-6.2-astra": (80, 4, 400),
         "gpt-6.2-sol": (20, 1, 100), "gpt-6.1-terra": (10, .5, 50), "gpt-6-luna": (1, .1, 5)}


def estimate_request(model, last):
    if model not in RATES or not codex_helpers.counts(last):
        return None
    inp, cached, out = last["input_tokens"], last["cached_input_tokens"], last["output_tokens"]
    fresh_rate, read_rate, output_rate = (Decimal(str(v)) for v in RATES[model])
    if inp > 272000:
        fresh_rate *= 2
        read_rate *= 2
        # https://developers.openai.com/api/docs/models/gpt-6.2-astra
        output_rate *= Decimal("1.5") if model == "gpt-6.2-astra" else 2
    units = (inp - cached) * fresh_rate + cached * read_rate + out * output_rate
    return units / 10000000, "estimated"


class CostInterval:
    """A single continuous, single-source meter for one verified token interval."""
    def __init__(self, previous, first=False):
        self.previous = previous
        self.first = first
        self.source = None
        self.total = Decimal(0)
        self.valid = True

    def observe(self, cumulative, last, matched, duplicate=False, model=None):
        current, step = native_price(cumulative), native_price(last)
        if not self.valid or current is False or step is False:
            self.valid = False
            return
        if duplicate:
            # A repeated token snapshot is not another charge.
            if current != self.previous:
                self.valid = False
            return
        if step and not matched:
            self.valid = False
            return
        reading = step
        if matched and current is None and step is None and self.previous is None:
            reading = estimate_request(model, last)
        if current and (self.previous or self.first):
            amount, source = current
            base, previous_source = self.previous or (Decimal(0), source)
            delta = amount - base
            if (source != previous_source or delta < 0 or
                    (reading and (reading[1] != source or round(reading[0], 12) != round(delta, 12)))):
                self.valid = False
                return
            reading = delta, source
        self.first, self.previous = False, current
        if not reading or (self.source and reading[1] != self.source):
            self.valid = False
            return
        self.total += reading[0]
        self.source = reading[1]

    def attach(self, activity):
        if self.valid and self.source and self.total <= 1_000_000:
            usd = float(round(self.total, 12))
            if usd or self.total == 0:
                activity.update(cost_usd=usd, cost_source=self.source)


# Report only category names, never matches or prompt text.
PATTERNS = {
    "aws_access_key": r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b",
    "github_token": r"\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})\b",
    "private_key": r"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----",
    "slack_token": r"\bxox[abposr]-[A-Za-z0-9-]{10,}\b",
    "stripe_live_key": r"\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b",
    "api_key": r"\b(?:sk-(?:proj-|ant-[a-z0-9]+-)?|gl(?:pat|oas|dt|rt|cbt|ptt|soat|agent)-)[A-Za-z0-9_-]{20,}\b",
}


def scan_prompt(parts):
    kinds = []
    for part in parts:
        if not isinstance(part, dict) or part.get("type") != "text" or not isinstance(part.get("text"), str):
            continue
        for name, pattern in PATTERNS.items():
            for _ in re.finditer(pattern, part["text"]):
                kinds.append(name)
                if len(kinds) == 12:
                    return kinds
    return kinds


def server_result(params):
    name = params.get("name")
    if (params.get("threadId") and params.get("status") in ("ready", "failed")
            and isinstance(name, str) and re.fullmatch(r"[A-Za-z0-9_.-]{1,100}", name)):
        return {"name": name, "success": params["status"] == "ready"}
    return None


def record_reply(decisions, item, position, moderation=None):
    parts = item.get("content") or []
    types = {p.get("type") for p in parts if isinstance(p, dict) and isinstance(p.get("type"), str)}
    block = "refusal" in types
    explicit = isinstance(moderation, dict) and type(moderation.get("moderated")) is bool
    if explicit:
        block |= (moderation.get("display") or {}).get("mode") == "block"
    if explicit or block or "output_text" in types:
        reply_id = item.get("id")
        key = (position, reply_id)
        for old_key in decisions:
            old_position, old_id = old_key
            if (reply_id and old_id == reply_id) or (old_position == position and not (reply_id and old_id)):
                key = old_key
                break
        decisions[key] = decisions.get(key, False) or block


@contextmanager
def rollout(path):
    """Read in place, including when Desktop has compressed the indexed path."""
    path = Path(path)
    if path.suffix == ".jsonl" and not path.exists():
        path = path.with_suffix(".jsonl.zst")
    if path.is_symlink():
        raise OSError("Unexpected Codex rollout link")
    if path.suffix != ".zst":
        with path.open(encoding="utf8") as stream:
            yield stream
        return
    try:
        from compression import zstd
    except ImportError:
        # launchd's PATH excludes Homebrew. Do not execute a program supplied
        # by the checkout or a relative path from the environment.
        executable = next((p for p in ("/usr/bin/zstd", "/opt/homebrew/bin/zstd", "/usr/local/bin/zstd")
                           if os.access(p, os.X_OK)), None)
        if not executable:
            raise OSError("Zstandard reader unavailable")
        with subprocess.Popen([executable, "-qdc", "--", str(path)], stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL, encoding="utf8") as proc:
            try:
                yield proc.stdout
                # A supervised turn can finish before the archive ends.
                # Drain and check the entire frame before accepting it.
                while proc.stdout.read(65536):
                    pass
                if proc.wait() != 0:
                    raise OSError("Incomplete Codex archive")
            finally:
                proc.stdout.close()
        return
    try:
        with zstd.open(path, "rt", encoding="utf8") as stream:
            yield stream
            while stream.read(65536):
                pass
    except (zstd.ZstdError, EOFError) as error:
        raise OSError("Incomplete Codex archive") from error


def turn_usage(path, thread, turn, activity=None, reporting_v2=False, reply_decisions=None, attempt=None, supports_cost=False, resolve_helper=None):
    """An opted-in supervisor has an independent, persisted claim before turn/start.
    For that worker only, EOF or interruption can seal the last confirmed reading."""
    starts = {}
    recovered_items = []
    switches = {}
    if attempt and reporting_v2 and attempt.get("activity_measurements"):
        import codex_usage
        switches = codex_usage.measurement_switches(attempt["activity_measurements"])
    started = ended = None
    measured_at = None
    expires = attempt.get("expires") if attempt else None
    fields = {"input_tokens": "input_tokens", "output_tokens": "output_tokens",
              "cached_tokens": "cached_input_tokens", "total_tokens": "total_tokens"}
    reasoning = reasoning_base = None
    persisted = {(pos, ident): blocked for pos, ident, blocked in (reply_decisions or [])}
    decisions = persisted.copy()
    position = 0
    requests = 0
    previous = None
    previous_price = cost = None
    if activity is not None:
        # A failed archive read may be retried with the same activity object.
        activity.pop("cost_usd", None)
        activity.pop("cost_source", None)
    baseline = None
    active = observed = matched = prior_turn = completed = False
    with rollout(path) as stream:
        for line in codex_helpers.reconciled_rows(stream, thread):
            if not line.endswith("\n") and attempt:
                break
            prefix = line[:320]
            if '"session_meta"' in prefix and not matched:
                row = json.loads(line)
                if row.get("type") == "session_meta":
                    if row["payload"].get("id") != thread:
                        return None
                    matched = True
                continue
            if active and reporting_v2 and activity is not None and '"response_item"' in prefix:
                row = json.loads(line)
                item = row.get("payload") or {}
                if (row.get("type") == "response_item" and item.get("type") == "message"
                        and item.get("role") == "assistant" and item.get("status", "completed") == "completed"):
                    position += 1
                    record_reply(decisions, item, position)
                continue
            if active and reporting_v2 and activity is not None and '"turn_context"' in prefix:
                row = json.loads(line)
                context = row.get("payload") or {}
                if (row.get("type") == "turn_context" and context.get("turn_id") == turn
                        and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:/-]{0,99}", context.get("model") or "")):
                    if attempt and activity.get("model") not in (None, context["model"]):
                        return None
                    activity["model"] = context["model"]
                    continue
            if active and attempt and '"item_completed"' in prefix:
                row = json.loads(line)
                payload = row.get("payload") or {}
                item = payload.get("item") or {}
                if (row.get("type") == "event_msg" and payload.get("thread_id") == thread
                        and payload.get("turn_id") == turn):
                    codex_helpers.spawn(starts, item, thread, started)
                    at = unix_ms(row.get("timestamp"))
                    if reporting_v2 and expires and started and at and started <= at <= expires:
                        event = tool_event(item)
                        if switches.get("active_seconds") or switches.get("tool_timings"):
                            duration = codex_usage.tool_duration(item.get("duration"))
                            event["duration_ms"] = duration
                            if switches.get("active_seconds") and observed_tools([event]):
                                event["interval"] = codex_usage.tool_interval(payload, duration, started, at)
                        recovered_items.append(event)
                if (row.get("type") == "event_msg" and payload.get("thread_id") == thread
                        and payload.get("turn_id") == turn and item.get("type") == "McpToolCall"
                        and item.get("server") == "codebook" and item.get("status") == "completed"
                        and not item.get("error") and not (item.get("result") or {}).get("isError")):
                    if item.get("tool") == "claim_work":
                        return None  # A different station entered the supervisor's turn.
                    if item.get("tool") in RENEWALS:
                        args = item.get("arguments") or {}
                        data = read_result(item.get("result") or {})
                        lease = data.get("lease") or {}
                        if (data.get("run") == args.get("run") == attempt["run"]
                                and lease.get("fence") == args.get("fence") == attempt["fence"]
                                and expires and (unix_ms(row.get("timestamp")) or expires + 1) <= expires):
                            expires = max(expires, unix_ms(lease.get("expires_at")) or expires)
                continue
            if not matched or '"event_msg"' not in prefix or not any(
                    tag in prefix for tag in ('"token_count"', '"task_started"', '"task_complete"', '"turn_aborted"')):
                continue
            row = json.loads(line)
            if row.get("type") != "event_msg":
                continue
            msg = row.get("payload") or {}
            if msg.get("type") == "task_started":
                if active and attempt:
                    break
                if active:
                    return None
                active = msg.get("turn_id") == turn
                if active and prior_turn and previous is None:
                    return None  # An earlier turn has no validated usage baseline.
                if active:
                    started = unix_ms(row.get("timestamp"))
                    baseline = previous or dict.fromkeys(fields, 0)
                    reasoning_base = reasoning if previous is not None else 0
                    if supports_cost and reporting_v2 and activity is not None:
                        cost = CostInterval(previous_price, first=previous is None and not prior_turn)
                prior_turn = True
            elif msg.get("type") == "token_count":
                if active and attempt:
                    stamp = unix_ms(row.get("timestamp"))
                    if not stamp or msg.get("turn_id", turn) != turn or msg.get("thread_id", thread) != thread:
                        return None
                    if expires and stamp > expires:
                        break
                info = msg.get("info") or {}
                counts = info.get("total_token_usage") or {}
                previous_price = native_price(counts)
                if (not all(type(counts.get(key)) is int and counts[key] >= 0 for key in fields.values())
                        or counts["cached_input_tokens"] > counts["input_tokens"]
                        or counts["total_tokens"] != counts["input_tokens"] + counts["output_tokens"]):
                    # A malformed final snapshot must never leave the earlier
                    # partial reading looking like the completed turn's total.
                    if active:
                        return None
                    previous = None
                    continue
                reasoning = counts.get("reasoning_output_tokens")
                if active and previous and any(counts[raw] < previous[key] for key, raw in fields.items()):
                    return None  # A reset breaks the cumulative interval.
                if active and cost:
                    old = previous or baseline
                    last = info.get("last_token_usage") or {}
                    exact = isinstance(last, dict) and all(type(last.get(raw)) is int
                            and last[raw] == counts[raw] - old[key] for key, raw in fields.items())
                    if msg.get("thread_id", thread) != thread or msg.get("turn_id", turn) != turn:
                        cost.valid = False
                    cost.observe(counts, last, exact, model=activity.get("model"), duplicate=observed and counts["total_tokens"] == old["total_tokens"])
                if active and counts["total_tokens"] > (previous or baseline)["total_tokens"]:
                    last = (msg.get("info") or {}).get("last_token_usage")
                    if attempt and last is not None and any(
                            type(last.get(raw)) is not int or last[raw] != counts[raw] - (previous or baseline)[key]
                            for key, raw in fields.items()):
                        return None
                    requests += 1
                    if attempt:
                        measured_at = stamp
                elif active and attempt and not observed:
                    last = (msg.get("info") or {}).get("last_token_usage") or {}
                    if all(type(last.get(k)) is int and last[k] == 0 for k in fields.values()):
                        measured_at, requests = stamp, 1
                previous = {key: counts[raw] for key, raw in fields.items()}
                if active:
                    observed = True
            elif active and msg.get("turn_id") == turn and msg.get("type") in ("task_complete", "turn_aborted"):
                ended = unix_ms(row.get("timestamp"))
                completed = msg["type"] == "task_complete"
                if reporting_v2 and activity is not None and decisions and completed:
                    activity["model_refusals"] = min(64, max(activity.get("model_refusals", 0), sum(decisions.values())))
                break
        else:
            if not attempt:
                return None
    if attempt:
        if not measured_at:
            return None
        attempt["measured_at"] = measured_at
    if not observed:
        return None
    result = {key: previous[key] - baseline[key] for key in fields}
    if (min(result.values()) < 0 or result["cached_tokens"] > result["input_tokens"]
            or result["total_tokens"] != result["input_tokens"] + result["output_tokens"]):
        return None
    if activity is not None:
        # A restarted supervisor may have the durable turn id but no live items.
        # Never add a second copy of tools already counted from the host turn.
        if recovered_items and not activity.get("tools"):
            tools = observed_tools(recovered_items)
            if tools:
                activity["tools"] = tools
        if switches and recovered_items:
            extra = codex_usage.observed_activity(recovered_items, switches)
            # Keep the live host's tools. Attach timings only to an identical list of calls.
            if extra.pop("tools", None) != activity.get("tools"):
                extra.pop("tool_timings", None)
            activity.update(extra)
        failed = activity.get("requests", {}).get("errors", 0)
        if cost and not failed and (attempt or completed):
            cost.attach(activity)
        if requests or failed:
            activity.setdefault("requests", {})["count"] = requests + failed
        if type(reasoning) is int and type(reasoning_base) is int and 0 <= reasoning - reasoning_base <= result["output_tokens"]:
            activity["tokens"] = {"reasoning": reasoning - reasoning_base}
        if attempt and starts and expires:
            joined = codex_helpers.combined(dict(usage=result, activity=activity, measured_at=measured_at),
                                            thread, starts, min(ended or expires, expires), resolve_helper)
            attempt["measured_at"] = joined["measured_at"]
            activity.update(joined["activity"])
            if "cost_usd" not in joined["activity"]:
                activity.pop("cost_usd", None)
                activity.pop("cost_source", None)
            result = joined["usage"]
    return result


def completion_fence(turn, run):
    for item in turn.get("items", []):
        args = item.get("arguments")
        if (item.get("type") == "mcpToolCall" and item.get("server") == "codebook"
                and item.get("tool") == "complete_work" and item.get("status") == "completed"
                and not item.get("error") and not (item.get("result") or {}).get("isError")
                and isinstance(args, dict) and args.get("run") == run and type(args.get("fence")) is int):
            return args["fence"]
    return None


def tool_event(item):
    kind = item.get("type", "")
    # Convert rollout casing to app-server casing for the existing activity allowlist.
    return {"type": kind[:1].lower() + kind[1:], "tool": item.get("tool"), "server": item.get("server"),
            "status": item.get("status"), "exitCode": item.get("exit_code"), "success": item.get("success"),
            "error": bool(item.get("error") or (isinstance(item.get("result"), dict) and item["result"].get("isError")))}


def observed_tools(items):
    """Match CodeBook's identifier guard without dropping the rest of the reading."""
    return [t for t in station_activity({"items": items})["tools"] if not re.search(
        r"(?:evb_|fmc_|sk-|gh[pousr]_|gl[a-z]{2,5}-)[A-Za-z0-9_-]{12,}", t["name"], re.I)]


def station_activity(turn, reporting_v2=False, reply_decisions=None):
    """Allowlist observed tool counts. Never persist call arguments, text, paths or results."""
    tools, servers, skills = {}, {}, {}
    scans = []
    decisions = {}
    position = 0
    kinds = {"commandExecution": "shell", "fileChange": "file_change", "webSearch": "web_search",
             "collabAgentToolCall": "subagent", "imageView": "image_view"}
    for item in turn.get("items") or []:
        kind = item.get("type")
        name = kinds.get(kind)
        if reporting_v2 and kind == "agentMessage":
            position += 1
            record_reply(decisions, item, position, item.get("moderation"))
        if reporting_v2 and kind == "userMessage" and len(scans) < 64:
            parts = item.get("content") or []
            if any(isinstance(p, dict) and p.get("type") == "text" and isinstance(p.get("text"), str) for p in parts):
                scans.append(scan_prompt(parts))
        if kind == "userMessage":
            for part in item.get("content") or []:
                if not isinstance(part, dict) or part.get("type") != "skill":
                    continue
                skill = part.get("name")
                if isinstance(skill, str) and re.fullmatch(r"[a-zA-Z0-9_.:-]{1,100}", skill) and (skill in skills or len(skills) < 32):
                    skills[skill] = skills.get(skill, 0) + 1
        if kind == "dynamicToolCall":
            tool = item.get("tool")
            if isinstance(tool, str) and re.fullmatch(r"[a-zA-Z0-9_.-]{1,80}", tool):
                name = tool
        if kind == "mcpToolCall":
            server, tool = item.get("server"), item.get("tool")
            if not all(isinstance(v, str) and re.fullmatch(r"[a-zA-Z0-9_.-]{1,45}", v) for v in (server, tool)):
                continue
            name = f"mcp__{server}__{tool}"
            if server in servers or len(servers) < 32:
                servers[server] = servers.get(server, 0) + 1
        if not name or (name not in tools and len(tools) >= 32):
            continue
        entry = tools.setdefault(name, {"name": name, "calls": 0, "failures": 0, "denied": 0})
        entry["calls"] += 1
        if item.get("status") in ("declined", "denied"):
            entry["denied"] += 1
        elif (item.get("status") == "failed" or item.get("error") or item.get("success") is False
              or (kind == "commandExecution" and item.get("exitCode") not in (0, None))
              or (kind == "mcpToolCall" and isinstance(item.get("result"), dict) and item["result"].get("isError"))):
            entry["failures"] += 1
    result = {"agent": "codex", "turns": 1, "tools": list(tools.values()),
              "skills": [{"name": k, "uses": n} for k, n in skills.items()],
              "mcp_servers": [{"name": k, "calls": n} for k, n in servers.items()]}
    if scans:
        result["prompt_scans"] = scans
    if reply_decisions is not None:
        reply_decisions.extend([pos, ident, blocked] for (pos, ident), blocked in decisions.items())
    if decisions:
        result["model_refusals"] = min(sum(decisions.values()), 64)
    # A terminal provider error is one observed failure. Do not guess the number of internal retries.
    error = turn.get("error") or {}
    info = error.get("codexErrorInfo") if isinstance(error, dict) else None
    if isinstance(info, dict):
        info = next(iter(info), None)
    if info in ("responseStreamDisconnected", "responseStreamConnectionFailed", "responseTooManyFailedAttempts",
                "serverOverloaded", "modelNotFound", "rateLimitExceeded", "contextWindowExceeded"):
        result["requests"] = {"count": 1, "errors": 1}
    return result
