"""Report a complete, intentionally prepared comparison through CodeBook.

The input is a trial definition and recorded observations, never executable
instructions. No model runs, file discovery, credentials or direct HTTP here.
"""
import argparse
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
        raise ValueError("Missing paired runs. Complete the comparison before uploading.")


def upload(host, factory, connection, bundle):
    validate(bundle)
    for name in TOOLS:
        skill = host.tool("factory_guide", factory=factory, connection=connection, connection_tool=name)["connection_skill"]
        if (skill.get("kind") != "evalbook" or str(skill["id"]) != connection
                or not any(t["name"] == name and t.get("inputSchema") for t in skill["tools"])):
            raise ValueError("Select a TokenFox connection with all five skill trial tools enabled.")

    def call(name, /, **args):
        reply = host.tool("use_connection", factory=factory, connection=connection, tool=name, arguments=args)
        if not reply.get("ok"):
            raise ValueError(name + " was refused. No further outputs submitted.")
        result = json.loads(reply["result"])
        if result.get("data") is False:
            raise ValueError(name + " did not succeed.")
        return result

    started = call("start_skill_trial", **bundle["trial"])["trial"]
    trial_id = started["id"]
    if started["state"] == "collecting":
        # Stable IDs also let TokenFox reject a changed body after a lost reply.
        for entry in bundle["observations"]:
            call("submit_skill_trial_output", trial_id=trial_id, **entry)
        if call("skill_trial_remaining", trial_id=trial_id, limit=1)["total"] != 0:
            raise ValueError("Runs are missing. Left the trial open.")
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
            print(json.dumps(upload(client, args.factory, args.connection, content)))
        finally:
            client.close()
    except (ValueError, KeyError, TypeError, OSError, RuntimeError) as error:
        raise SystemExit("Could not finish the skill trial (" + type(error).__name__ + "). Check the bundle and connection before resuming.") from None
