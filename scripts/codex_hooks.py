"""Preview or apply one person's approval of the installed CodeBook hooks through Codex."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import sys

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import codex_release as release

manager = runpy.run_path(str(HERE / "codex-manager.py"))
Host, Hold = manager["Host"], manager["Hold"]
EVENTS = ("SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PostCompact")
HOME = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex").resolve()
FALLBACK = "Review CodeBook in Settings > Hooks or /hooks."


def official():
    """Use the official main commit, including modules and scripts invoked by the hook."""
    market, version = release.installation()
    if not market or not version:
        raise Hold("Install CodeBook from its official marketplace first.")
    release.number(version)
    root = HOME / "plugins/cache/codebook/codebook" / version
    if os.name != "nt" and any(c in str(root) for c in ('"', '$', chr(96), chr(92), chr(10))):
        raise Hold("This installation path needs manual hook review.")
    revision = release.run("git", "ls-remote", "--exit-code", release.ORIGIN, "refs/heads/main").split()[0]
    if not re.fullmatch("[0-9a-f]{40}", revision):
        raise Hold("Could not verify the CodeBook release.")
    git = ["git", "--no-replace-objects", "-C", market]
    files = release.run(*git, "ls-tree", "-r", "--name-only", revision, "--",
                        release.MANIFEST, "codex", "hooks/shared", "scripts").splitlines()
    if not {release.MANIFEST, "codex/hooks.json", "codex/hook.mjs"} <= set(files):
        raise Hold("Incomplete CodeBook release.")
    for name in files:
        path = root / name
        if (path.resolve() != path or not path.is_file() or path.read_bytes() !=
                subprocess.check_output([*git, "show", revision + ":" + name], stderr=subprocess.DEVNULL, timeout=10)):
            raise Hold("Installed files differ from the published plugin. Refresh CodeBook and check again.")
    return root, revision


def review(root, revision, entry):
    if entry["errors"]:
        raise Hold("Codex reported errors loading hooks.")
    manifest = root / "codex/hooks.json"
    definitions = json.loads(manifest.read_text(encoding="utf-8"))["hooks"]
    ours = [row for row in entry["hooks"] if row.get("pluginId") == release.PLUGIN]
    if set(definitions) != set(EVENTS) or len(ours) != len(EVENTS):
        raise Hold("Expected exactly five installed CodeBook hooks.")
    changes, states = [], {}
    for event in EVENTS:
        group, = definitions[event]
        spec, = group["hooks"]
        key = release.PLUGIN + ":codex/hooks.json:" + re.sub(r"(?<!^)[A-Z]", r"_\g<0>", event).lower() + ":0:0"
        row, = [h for h in ours if h["key"] == key]
        command = (spec["commandWindows"].replace("%PLUGIN_ROOT%", str(root)) if os.name == "nt"
                   else spec["command"].replace("${PLUGIN_ROOT}", str(root)))
        if (row["source"] != "plugin" or Path(row["sourcePath"]) != manifest or row["handlerType"] != "command"
                or row["command"] != command or row["matcher"] != group.get("matcher") or row["async"]
                or row["timeoutSec"] != spec["timeout"] or row["eventName"] != event[0].lower() + event[1:]):
            raise Hold("Unexpected CodeBook hook definition.")
        status = row["trustStatus"]
        if row["enabled"] is not True or row["isManaged"] or status not in ("trusted", "untrusted", "modified"):
            raise Hold(f"{event} is disabled or managed. Its settings were preserved.")
        states[event] = status
        if status != "trusted":
            value = row["currentHash"]
            if not isinstance(value, str) or not re.fullmatch(r"sha256:[0-9a-f]{64}(/sha256:[0-9a-f]{64})?", value):
                raise Hold("Codex did not supply a supported hook fingerprint.")
            changes.append({"keyPath": "hooks.state." + json.dumps(key) + ".trusted_hash",
                            "mergeStrategy": "replace", "value": value})
    result = {"version": root.name, "hooks": states, "status": "approval_required" if changes else "trusted"}
    if changes:
        # Bind a yes to this installation, release, and exact set of pending fingerprints.
        data = json.dumps([str(root), revision, changes], sort_keys=True).encode()
        result["review_id"] = hashlib.sha256(data).hexdigest()
    return result, changes


def check(approval=None):
    root, revision = official()
    cwd = str(Path.home())
    host = Host(cwd)
    try:
        host.call("initialize", {"clientInfo": {"name": "codebook_setup", "version": "1"},
                                 "capabilities": {"experimentalApi": True}})
        host.send({"method": "initialized", "params": {}})
        if approval:
            config = host.call("config/read", {"includeLayers": True})
            user, = [x for x in config["layers"] if x["name"]["type"] == "user"]
            if not user.get("version") or Path(user["name"]["file"]) != HOME / "config.toml":
                raise Hold("Unable to identify this Codex profile.")
        entry, = host.call("hooks/list", {"cwds": [cwd]})["data"]
        result, edits = review(root, revision, entry)
        if not approval or not edits:
            return result
        if approval != result["review_id"]:
            raise Hold("The reviewed hooks have changed. Check again and ask for a new decision.")
        response = host.call("config/batchWrite", {"edits": edits, "expectedVersion": user["version"],
                                                   "reloadUserConfig": True})
        if response["status"] != "ok" or response.get("overriddenMetadata"):
            raise Hold("Codex did not confirm the hook settings.")
    finally:
        host.close()
    verified = check()
    if verified["status"] != "trusted" or verified["version"] != root.name:
        raise Hold("Codex has not confirmed all five hooks. Check again before continuing.")
    return verified


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--approve", metavar="REVIEW_ID", help="Only after the person approves this preview in chat")
    args = parser.parse_args()
    try:
        if args.approve:
            with release.update_lock():
                result = check(args.approve)
        else:
            result = check()
        print(json.dumps(result))
        return 0
    except (Hold, release.ReleaseError) as exc:
        print(f"{exc} {FALLBACK}", file=sys.stderr)
    except (OSError, ValueError, TypeError, KeyError, IndexError, subprocess.SubprocessError):
        print(f"Could not verify hook trust. {FALLBACK}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
