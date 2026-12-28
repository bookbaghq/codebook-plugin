"""Check the published CodeBook marketplace manifest without modifying the user's checkout."""
import contextlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

REPO = "bookbaghq/codebook-plugin"
ORIGIN = f"https://github.com/{REPO}.git"
PLUGIN = "codebook@codebook"
HOOKS = "codebook-hooks@codebook"
MANIFEST = ".codex-plugin/plugin.json"


class ReleaseError(Exception):
    pass


def run(*command):
    try:
        return subprocess.run(command, stdin=subprocess.DEVNULL, capture_output=True, text=True,
                              check=True, timeout=60, env={**os.environ, "GIT_TERMINAL_PROMPT": "0",
                                                         "GCM_INTERACTIVE": "never"}).stdout
    except (OSError, subprocess.SubprocessError) as exc:
        raise ReleaseError(f"Could not run {' '.join(command[:3])}. Check the CLI and network.") from exc


def plugin(*args):
    result = json.loads(run("codex", "plugin", *args, "--json"))
    if result.get("errors"):
        raise ReleaseError("Codex reported a marketplace error. Check the CodeBook installation.")
    return result


def number(version):
    if not isinstance(version, str) or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ReleaseError("Cannot compare this release version. Leaving the installation unchanged.")
    return tuple(map(int, version.split(".")))


def published(root):
    # Read the manifest at the exact published commit. Usually it is already in the marketplace.
    revision = run("git", "ls-remote", "--exit-code", ORIGIN, "refs/heads/main").split()[0]
    if not re.fullmatch(r"[0-9a-f]{40}", revision):
        raise ReleaseError("Could not verify the marketplace revision.")
    def read(directory):
        return json.loads(run("git", "-C", str(directory), "show", f"{revision}:{MANIFEST}"))
    try:
        if not root:
            raise ReleaseError("No local marketplace")
        manifest = read(root)
    except ReleaseError:
        # No checkout, hooks or changes to the installed snapshot, including for a read-only check.
        with tempfile.TemporaryDirectory() as directory:
            run("git", "clone", "--bare", "--depth=1", "--branch=main", ORIGIN, directory)
            manifest = read(directory)
    if manifest["name"] != "codebook":
        raise ReleaseError("Unexpected published manifest.")
    number(manifest["version"])
    return manifest["version"]


def installation(plugin_id=PLUGIN):
    markets = plugin("marketplace", "list")["marketplaces"]
    market = next((m for m in markets if m["name"] == "codebook"), None)
    if not market:
        return None, None
    source = market["marketplaceSource"]
    if (source.get("sourceType") != "git" or source.get("source") not in
            (ORIGIN, ORIGIN[:-4], f"git@github.com:{REPO}.git") or source.get("ref") not in (None, "main")):
        raise ReleaseError("Custom or pinned CodeBook marketplace. Preserving it. Check its release manually.")
    # Some Codex releases omit the configured ref in marketplace list. Preserve branch and tag installs.
    if run("git", "-C", market["root"], "branch", "--show-current").strip() != "main":
        raise ReleaseError("CodeBook is pinned outside main. Leaving the marketplace unchanged.")
    entries = plugin("list", "--marketplace", "codebook")["installed"]
    entry = next((p for p in entries if p["pluginId"] == plugin_id), None)
    if entry and not entry["enabled"]:
        raise ReleaseError(f"{plugin_id} {entry['version']} is disabled. Leaving it disabled.")
    return market["root"], entry["version"] if entry else None


@contextlib.contextmanager
def update_lock():
    # Parallel Codex sessions share one installation. The OS releases this lock even on interruption.
    home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
    with (home / ".codebook-update.lock").open("a+b") as lock:
        if os.name == "nt":
            import msvcrt
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def ensure_hooks(root, install=False):
    """Upgrade a previously installed companion. Only explicit setup may add it."""
    market, current = installation(HOOKS)
    if not market or market != root:
        raise ReleaseError("The official CodeBook marketplace is required.")
    if current is None and not install:
        return None
    manifest = json.loads(run("git", "-C", root, "show", "HEAD:codex/" + MANIFEST))
    target = manifest["version"]
    number(target)
    if manifest["name"] != "codebook-hooks" or (current and number(current) > number(target)):
        raise ReleaseError("Unexpected CodeBook Hooks release. Keeping the installed version.")
    if current != target:
        plugin("add", HOOKS)
        if installation(HOOKS) != (market, target):
            raise ReleaseError("Could not confirm the CodeBook Hooks installation.")
    return target


def check(ensure=False):
    root, installed = installation()
    print(f"CodeBook installed: {installed or 'missing'}", flush=True)
    latest = published(root)
    print(f"Official marketplace: {latest}", flush=True)
    if ensure and (not installed or number(installed) < number(latest)):
        with update_lock():
            root, installed = installation()
            if not root:
                plugin("marketplace", "add", REPO)
                root, installed = installation()
                if not root:
                    raise ReleaseError("CodeBook marketplace registration failed.")
            if not installed or number(installed) < number(latest):
                plugin("marketplace", "upgrade", "codebook")
                _, installed = installation()
                if not installed or number(installed) < number(latest):
                    plugin("add", PLUGIN)
                    _, installed = installation()
                print(f"After update: {installed or 'missing'}", flush=True)
    if not installed or number(installed) < number(latest):
        raise ReleaseError("CodeBook needs installation or an upgrade. Run the check with --ensure.")
    if number(installed) > number(latest):
        raise ReleaseError("Installed version is ahead of the marketplace. No downgrade performed.")
    return installed
