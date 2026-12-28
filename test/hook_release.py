"""Prevent accidental Codex consent prompts on ordinary CodeBook releases."""
import json
from pathlib import Path
import subprocess
import sys


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def version(manifest):
    major, minor, patch = map(int, manifest["version"].split("."))
    return major, minor, patch


def check(base):
    manifest = "codex/.codex-plugin/plugin.json"
    current = json.loads(Path(manifest).read_text())
    if not git("ls-tree", base, "--", manifest):
        return  # First release with the separate hook package.
    previous = json.loads(git("show", base + ":" + manifest))
    files = git("diff", "--name-only", base, "HEAD", "--", "codex").splitlines()
    if not files:
        return
    if not set(files) - {manifest}:
        raise SystemExit("Keep the CodeBook Hooks manifest unchanged on a main-only release.")
    if version(current) <= version(previous):
        raise SystemExit("Changed hook runtime requires a new CodeBook Hooks version.")
    main = ".codex-plugin/plugin.json"
    if version(json.loads(Path(main).read_text())) <= version(json.loads(git("show", base + ":" + main))):
        raise SystemExit("Bump CodeBook too so the marketplace refresh finds the new hooks.")


if __name__ == "__main__":
    check(sys.argv[1])
