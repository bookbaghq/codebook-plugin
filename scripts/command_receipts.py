"""Correlate an opted-in local CodeBook host with the Codex command which invoked it.

No shell parsing. A marker has no counters or authority on its own. It is
usable only with the original native rollout and matching thread and command.
"""
from contextlib import closing
import datetime
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import sqlite3
import time

RENEWALS = ("heartbeat_work", "run_tasks", "run_note", "run_artifact", "declare_work")
LABEL = "work.codebook.codex-usage"
LIFETIME = 31 * 86400


def unix_ms(stamp):
    """Only host timestamps with an explicit zone, or server Unix milliseconds."""
    if type(stamp) is int and stamp > 0:
        return stamp
    if isinstance(stamp, str):
        try:
            value = datetime.datetime.fromisoformat(stamp.replace("Z", "+00:00"))
            if value.tzinfo:
                return round(value.timestamp() * 1000)
        except (ValueError, OverflowError):
            pass
    return None


def watch(plist, directory):
    if plist.is_symlink() or directory.resolve() != directory:
        raise ValueError("unexpected service path")
    spec = plistlib.loads(plist.read_bytes())
    args = spec["ProgramArguments"]
    if (spec.get("Label") != LABEL or len(args) < 8 or len(args) % 2 or args[1:5] !=
            ["-B", str(directory / "codex_usage.py"), "sync", "--since"] or int(args[5]) <= 0 or
            any(flag != "--root" for flag in args[6::2]) or
            any(not Path(root).is_absolute() for root in args[7::2])):
        raise ValueError("unexpected service arguments")
    return args


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def positive(n):
    return type(n) is int and 0 < n <= 2147483647


def read_result(result):
    data = result.get("structuredContent")
    if not isinstance(data, dict):
        parts = result.get("content") or []
        if len(parts) != 1 or parts[0].get("type") != "text":
            return {}
        data = json.loads(parts[0]["text"])
    return data if isinstance(data, dict) and not data.get("error") else {}


def confirms_completion(args, data, story):
    """A compact disposition replaces recorded + where with a scoped station_detail reference."""
    if "recorded" in data or "where" in data or args.get("format") != "compact":
        return data.get("recorded") is True and data.get("where") == "here"
    if not isinstance(story, str) or not story or data.get("story") != story or "error" in data:
        return False
    status = data.get("status")
    outcome = {"completed": "pass", "failed": "fail", "blocked": "blocked"}.get(status) if isinstance(status, str) else None
    detail = data.get("detail")
    ref = detail.get("arguments") if isinstance(detail, dict) else None
    return (outcome is not None and outcome == data.get("outcome") == args.get("outcome")
            and isinstance(ref, dict) and detail.get("tool") == "station_detail"
            and ref.get("story") == story and ref.get("kind") == "completion"
            and type(ref.get("id")) is int and ref["id"] == args["run"])


def observe(params, result, home=None):
    """Do nothing without an installed watch, a matching indexed cwd and a successful live lease."""
    thread, command = os.getenv("CODEX_THREAD_ID", ""), os.getenv("CODEX_TOOL_CALL_ID", "")
    if (not re.fullmatch(r"[a-f0-9-]{36}", thread) or not re.fullmatch(r"exec-[a-f0-9-]{36}", command)
            or params.get("server") != "codebook" or result.get("isError")):
        return
    home = home or Path.home()
    plist = home / "Library/LaunchAgents" / (LABEL + ".plist")
    if not plist.is_file():
        return
    watch_args = watch(plist, home / ".local/share/codebook/codex-usage")
    now = int(time.time())
    if now < int(watch_args[5]):
        return
    roots = [Path(root) for root in watch_args[7::2]]
    indexes = [p for p in (home / ".codex").glob("state_*.sqlite") if p.stem[6:].isdigit()]
    if not indexes:
        return
    latest = max(indexes, key=lambda p: int(p.stem[6:]))
    with closing(sqlite3.connect(latest.as_uri() + "?mode=ro", uri=True, timeout=0.5)) as index:
        row = index.execute("SELECT cwd FROM threads WHERE id=?", (thread,)).fetchone()
    if not row or not row[0] or not any(Path(row[0]).resolve().is_relative_to(root) for root in roots):
        return
    args, op = params.get("arguments") or {}, params["tool"]
    data = read_result(result)
    run = args.get("run")
    if not positive(run) or not positive(data.get("run")) or data["run"] != run:
        return
    story = data.get("story")
    identity = digest(story) if isinstance(story, str) and story else None
    lease = data.get("lease") or {}
    expiry = unix_ms(lease.get("expires_at"))
    if op == "claim_work":
        fence = lease.get("fence")
        if lease.get("expired") is True:
            return
        if type(data.get("native_usage_version")) is not int or data["native_usage_version"] != 1:
            expiry = None
        if data.get("where") != "here" or data.get("agent_monitoring") is not True or data.get("reporting_version") != 2:
            return
    elif op in RENEWALS:
        fence = args.get("fence")
        if not expiry or lease.get("fence") != fence:
            return
    elif op == "complete_work":
        fence = args.get("fence")
        if not confirms_completion(args, data, story):
            return
    else:
        return
    if not positive(fence):
        return
    directory = home / ".local/state/codebook/codex-usage"
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = directory / "commands.sqlite"
    if directory.resolve() != directory or directory.stat().st_mode & 0o077 or path.is_symlink():
        return
    with closing(sqlite3.connect(path, timeout=0.5)) as db, db:
        path.chmod(0o600)
        db.execute("CREATE TABLE IF NOT EXISTS marker(thread TEXT, command TEXT, op TEXT, run INTEGER, "
                   "fence INTEGER, story TEXT, at INTEGER, PRIMARY KEY(thread,command))")
        # Separate table so older installed host copies can still insert their seven columns.
        db.execute("CREATE TABLE IF NOT EXISTS lease(thread TEXT, command TEXT, expiry INTEGER, PRIMARY KEY(thread,command))")
        db.execute("DELETE FROM marker WHERE at < ?", (now - LIFETIME,))
        db.execute("DELETE FROM lease WHERE NOT EXISTS (SELECT 1 FROM marker m WHERE m.thread=lease.thread AND m.command=lease.command)")
        # Keep the original marker schema writable by an older local host.
        db.execute("CREATE TABLE IF NOT EXISTS cost_claim(thread TEXT, command TEXT, at INTEGER, PRIMARY KEY(thread,command))")
        db.execute("DELETE FROM cost_claim WHERE at < ?", (now - LIFETIME,))
        owner = digest(thread)
        if op != "claim_work":
            claim = db.execute("SELECT story FROM marker WHERE thread=? AND op='claim_work' AND run=? AND fence=?",
                               (owner, run, fence)).fetchall()
            if len(claim) != 1 or (identity and identity != claim[0][0]):
                return
        if expiry and op != "complete_work":
            db.execute("INSERT OR IGNORE INTO lease VALUES(?,?,?)", (owner, digest(command), expiry))
        # Multiple boundaries in one command have no separable request meter.
        db.execute("INSERT INTO marker VALUES(?,?,?,?,?,?,?) ON CONFLICT(thread,command) DO UPDATE SET op='ambiguous'",
                   (owner, digest(command), op, run, fence, identity, now))
        if op == "claim_work" and data.get("activity_cost_source") is True:
            db.execute("INSERT OR IGNORE INTO cost_claim VALUES(?,?,?)", (owner, digest(command), now))


def markers(directory, thread):
    path = directory / "commands.sqlite"
    if not path.is_file() or path.resolve() != path or path.stat().st_mode & 0o077:
        return {}
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=0.5)) as db:
        capable = set()
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='cost_claim'").fetchone():
            capable = {row[0] for row in db.execute("SELECT command FROM cost_claim WHERE thread=? AND at>=?",
                                                  (digest(thread), int(time.time()) - LIFETIME))}
        join = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='lease'").fetchone()
        sql = ("SELECT command, op, run, fence, expiry FROM marker LEFT JOIN lease USING(thread,command)"
               if join else "SELECT command, op, run, fence, NULL FROM marker")
        return {command: (op, run, fence, expiry, command in capable) for command, op, run, fence, expiry in
                db.execute(sql + " WHERE thread=? AND at>=?", (digest(thread), int(time.time()) - LIFETIME))}
