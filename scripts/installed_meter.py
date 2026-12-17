"""Stable entry point for a previously opted-in, per-user usage reporter.

Only a user-scoped CodeBook installation in the normal Claude cache can
supply code. Never consult a checkout, the current working directory,
project settings, or a version supplied on the command line.
"""
import json
import os
from pathlib import Path
import re
import sys

NAME = "codebook@codebook"
FILES = ("codex_usage.py", "codex-manager.py", "paired_git.py", "native_usage.py", "station_host.py", "command_receipts.py", "codex_helpers.py")


def installed(home):
    base = home / ".claude"
    settings = json.loads((base / "settings.json").read_text())
    if settings.get("enabledPlugins", {}).get(NAME) is not True:
        raise ValueError("plugin disabled")
    registry = json.loads((base / "plugins/installed_plugins.json").read_text())
    user, = [p for p in registry["plugins"][NAME] if p.get("scope") == "user"]
    version = user["version"]
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError("unexpected release")
    package = base / "plugins/cache/codebook/codebook" / version
    if str(package) != user["installPath"] or package.resolve() != package:
        raise ValueError("unexpected cache location")
    files = [package / "scripts" / name for name in FILES]
    manifest = package / ".claude-plugin/plugin.json"
    for file in [manifest, *files]:
        if not file.is_file() or file.resolve() != file:
            raise ValueError("missing release file")
        for part in (file, file.parent, package):
            record = part.stat()
            if record.st_uid != os.getuid() or record.st_mode & 0o022:
                raise ValueError("untrusted release permissions")
    metadata = json.loads(manifest.read_text())
    if metadata.get("name") != "codebook" or metadata.get("version") != version:
        raise ValueError("release mismatch")
    return files[0]


def main():
    try:
        script = installed(Path.home())
    except (OSError, KeyError, TypeError, ValueError, AttributeError):
        print("CodeBook usage paused. Check the enabled user plugin and its installation.", file=sys.stderr)
        return 2
    os.execv(sys.executable, [sys.executable, "-B", str(script), *sys.argv[1:]])


if __name__ == "__main__":
    sys.exit(main())
