"""Report a complete, intentionally prepared comparison through CodeBook.

The input is a trial definition and recorded observations, never executable
instructions. No model runs, file discovery, credentials or direct HTTP here.
"""
import argparse
import hashlib
import sqlite3
import sys
import time
from collections import deque
import json
from pathlib import Path
import runpy

TOOLS = ("start_skill_trial", "skill_trial_remaining", "submit_skill_trial_output",
         "seal_skill_trial", "skill_trial_result")


def validate(bundle):
    trial = bundle["trial"]
    observations = bundle["observations"]
    if not trial.get("id") or not trial.get("tasks") or trial["repeat_count"] < 2:
        raise ValueError("Give a stable trial id, tasks and at least two repeats.")
    if len({task["id"] for task in trial["tasks"]}) != len(trial["tasks"]):
        raise ValueError("Each case needs its own id.")
    versions = {"baseline": trial["baseline_version"], "candidate": trial.get("candidate_version")}
    if versions["baseline"] == versions["candidate"]:
        raise ValueError("The skill versions must differ.")
    expected = {(task["id"], arm, repeat) for task in trial["tasks"]
                for arm in versions for repeat in range(trial["repeat_count"])}
    sessions, ids = set(), set()
    for entry in observations:
        run = entry["run"]
        key = (entry["case"], entry["arm"], entry["repeat"])
        if key not in expected or "output" not in entry or "trial_id" in entry:
            raise ValueError("Every observation must match a distinct case, arm and repeat.")
        if not entry.get("id") or entry["id"] in ids or not run.get("session_id") or run["session_id"] in sessions:
            raise ValueError("Give each observation its own id and fresh session.")
        if any(run[k] != trial[k] for k in ("model", "commit_sha", "harness", "config_digest")) or run["skill_version"] != versions[entry["arm"]]:
            raise ValueError("The recorded conditions or loaded skill do not match the trial.")
        expected.remove(key)
        sessions.add(run["session_id"])
        ids.add(entry["id"])
    if expected:
        raise TrialError(f"Missing paired runs: {sorted(expected)}. Complete the comparison before uploading.")


class TrialError(ValueError):
    """Safe diagnostic containing only the operation or slot."""


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def upload(host, factory, connection, bundle, journal=":memory:", *, clock=time.monotonic, sleep=time.sleep):
    with sqlite3.connect(journal) as db:
        db.execute("CREATE TABLE IF NOT EXISTS receipts (scope TEXT, slot TEXT, body TEXT, PRIMARY KEY(scope,slot))")
        return report(host, factory, connection, bundle, db, clock, sleep)


def report(host, factory, connection, bundle, db, clock, sleep):
    validate(bundle)
    for name in TOOLS:
        skill = host.tool("factory_guide", factory=factory, connection=connection, connection_tool=name)["connection_skill"]
        if (skill.get("kind") != "evalbook" or str(skill["id"]) != connection
                or not any(t["name"] == name and t.get("inputSchema") for t in skill["tools"])):
            raise ValueError("Select a TokenFox connection with all five skill trial tools enabled.")

    window = deque()
    def call(name, /, **args):
        for attempt in range(3):
            if len(window) == 30:
                delay = window.popleft() + 61 - clock()
                if delay > 0:
                    print(f"Connection allowance reached. Continuing in {delay:.0f}s.", file=sys.stderr)
                    sleep(delay)
            window.append(clock())
            reply = host.tool("use_connection", factory=factory, connection=connection, tool=name, arguments=args)
            error = reply.get("error")
            code = error.get("code") if isinstance(error, dict) else error
            if code in ("RATE_LIMIT", "RATE_LIMITED", "TOO_MANY_REQUESTS", 429) and attempt < 2:
                print("Connection rate limited. Retrying in 61s.", file=sys.stderr)
                sleep(61)
                continue
            if not reply.get("ok"):
                raise TrialError(f"{name} refused. Resume with the same bundle.")
            result = json.loads(reply["result"])
            if result.get("data") is False or result.get("error"):
                raise TrialError(f"{name} did not succeed.")
            return result

    started = call("start_skill_trial", **bundle["trial"])["trial"]
    trial_id = started["id"]
    scope = digest([factory, connection, trial_id])
    receipts = dict(db.execute("SELECT slot, body FROM receipts WHERE scope=?", (scope,)))
    outstanding = []
    for entry in bundle["observations"]:
        slot = json.dumps([entry["case"], entry["arm"], entry["repeat"]])
        body = digest(entry)
        if slot in receipts and receipts[slot] not in (body, "pending:" + body):
            raise TrialError(f"Conflicting accepted observation {slot}.")
        if receipts.get(slot) != body:
            outstanding.append((slot, body, entry))
    if set(receipts) - {json.dumps([e["case"], e["arm"], e["repeat"]]) for e in bundle["observations"]}:
        raise TrialError("The bundle omits previously recorded slots.")
    if outstanding and started["state"] != "collecting":
        raise TrialError("Closed trial has observations without matching local receipts.")
    if started["state"] == "collecting":
        remaining = call("skill_trial_remaining", trial_id=trial_id, limit=1)["total"]
        print(f"{len(bundle['observations']) - remaining}/{len(bundle['observations'])} accepted.", file=sys.stderr)
        if outstanding:
            print("Awaiting confirmation: " + ", ".join(slot for slot, _, _ in outstanding), file=sys.stderr)
        for slot, body, entry in outstanding:
            # A lost acknowledgement leaves a pending digest. TokenFox compares the full
            # body on stable-id replay before we record the acknowledgement.
            db.execute("INSERT OR IGNORE INTO receipts VALUES (?,?,?)", (scope, slot, "pending:" + body))
            db.commit()
            stored = db.execute("SELECT body FROM receipts WHERE scope=? AND slot=?", (scope, slot)).fetchone()[0]
            if stored not in (body, "pending:" + body):
                raise TrialError(f"Conflicting observation {slot}.")
            try:
                call("submit_skill_trial_output", trial_id=trial_id, **entry)
            except TrialError as error:
                raise TrialError(f"Could not confirm observation {slot}. {error}") from error
            db.execute("UPDATE receipts SET body=? WHERE scope=? AND slot=?", (body, scope, slot))
            db.commit()
        remaining = call("skill_trial_remaining", trial_id=trial_id, limit=1)
        if remaining["total"] != 0:
            raise TrialError(f"{remaining['total']} runs missing. Left the trial open.")
        call("seal_skill_trial", trial_id=trial_id)
    result = call("skill_trial_result", trial_id=trial_id)
    return {"id": trial_id, "state": result["trial"]["state"],
            "verdict": (result.get("recommendation") or {}).get("verdict")}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--factory", required=True)
    parser.add_argument("--connection", required=True, help="Numeric TokenFox connection id")
    parser.add_argument("bundle", type=Path)
    args = parser.parse_args()
    try:
        content = json.loads(args.bundle.read_text(encoding="utf8"))
        validate(content)
        client = runpy.run_path(str(Path(__file__).with_name("codex-manager.py")))["Host"](str(Path.cwd()))
        try:
            client.open(str(Path.cwd()))
            print(json.dumps(upload(client, args.factory, args.connection, content, args.bundle.with_suffix(args.bundle.suffix + ".receipts.sqlite3"))))
        finally:
            client.close()
    except TrialError as error:
        raise SystemExit(str(error)) from None
    except (ValueError, KeyError, TypeError, OSError, RuntimeError) as error:
        raise SystemExit("Could not finish the skill trial (" + type(error).__name__ + "). Check the bundle and connection before resuming.") from None
