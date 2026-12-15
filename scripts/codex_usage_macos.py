#!/usr/bin/env python3
"""Install or remove a per-user macOS timer for the CodeBook Codex meter."""
import argparse
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys
import time


LABEL = "work.codebook.codex-usage"


def config(python, script, codex, roots, since):
    args = [python, "-B", str(script), "sync", "--since", str(since)]
    for root in roots:
        args.extend(["--root", str(root)])
    return {"Label": LABEL, "ProgramArguments": args, "StartInterval": 90, "RunAtLoad": True,
            "ProcessType": "Background", "EnvironmentVariables": {
                "PATH": str(Path(codex).parent) + ":/usr/bin:/bin:/usr/sbin:/sbin"}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["install", "remove"])
    parser.add_argument("--root", type=Path, action="append", help="Bookbag checkout tree to include (repeatable)")
    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.error("Use codex_usage.py sync with your local scheduler on other systems.")
    os.umask(0o077)
    directory = Path.home() / ".local/share/codebook/codex-usage"
    plist = Path.home() / "Library/LaunchAgents" / (LABEL + ".plist")
    domain = "gui/" + str(os.getuid())
    command = ["/bin/launchctl"]
    files = ["codex_usage.py", "codex-manager.py", "native_usage.py", "paired_git.py"]
    if args.action == "remove":
        if plist.exists():
            subprocess.run(command + ["bootout", domain, str(plist)], check=False)
            plist.unlink()
        for name in files:
            (directory / name).unlink(missing_ok=True)
        return
    codex = shutil.which("codex")
    if not codex or not args.root or not all(p.is_dir() for p in args.root):
        parser.error("Install Codex and give at least one existing --root directory.")
    if os.environ.get("CODEX_HOME") and Path(os.environ["CODEX_HOME"]).resolve() != Path.home() / ".codex":
        parser.error("For a custom CODEX_HOME schedule codex_usage.py sync directly.")
    roots = sorted({p.resolve() for p in args.root})
    since = int(time.time())
    if plist.exists():
        old = plistlib.loads(plist.read_bytes())["ProgramArguments"]
        # Keep outstanding receipts across upgrades with the same scope.
        if old[6:] == config(sys.executable, "", codex, roots, since)["ProgramArguments"][6:]:
            since = int(old[5])
        subprocess.run(command + ["bootout", domain, str(plist)], check=False)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    for name in files:
        shutil.copyfile(Path(__file__).with_name(name), directory / name)
    spec = config(sys.executable, directory / files[0], codex, roots, since)
    plist.parent.mkdir(parents=True, exist_ok=True)
    plist.write_bytes(plistlib.dumps(spec))
    subprocess.run(command + ["bootstrap", domain, str(plist)], check=True)
    print("Reporting monitored Codex claims from", ", ".join(map(str, roots)))


if __name__ == "__main__":
    main()
