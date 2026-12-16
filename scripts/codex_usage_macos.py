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
import tempfile

from command_receipts import LABEL, watch
from installed_meter import FILES, installed


def config(python, script, codex, roots, since):
    args = [python, "-B", str(script), "sync", "--since", str(since)]
    for root in roots:
        args.extend(["--root", str(root)])
    return {"Label": LABEL, "ProgramArguments": args, "StartInterval": 90, "RunAtLoad": True,
            "ProcessType": "Background", "EnvironmentVariables": {
                "PATH": str(Path(codex).parent) + ":/usr/bin:/bin:/usr/sbin:/sbin"}}


def atomic(path, content):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        handle.write(content)
    try:
        os.replace(handle.name, path)
    finally:
        Path(handle.name).unlink(missing_ok=True)


def follow(plist, directory, home):
    """Refresh the launcher and the local host used by command-line clients. Keep the timer, prior consent and pending queue intact."""
    args = watch(plist, directory)
    target = installed(home)
    # Existing scripts can import this host directly. Put dependencies in
    # place before switching the host, without touching approval or journals.
    for name in reversed(FILES[1:]):
        atomic(directory / name, target.with_name(name).read_bytes())
    atomic(directory / FILES[0], Path(__file__).with_name("installed_meter.py").read_bytes())
    return target.parents[1].name, len(args[7::2])


def host_current(directory, target):
    # The launcher follows the enabled release, but local command clients
    # import their own copies of the host and its meter dependencies.
    for name in FILES[1:]:
        copy = directory / name
        if copy.is_symlink() or not copy.is_file() or copy.read_bytes() != target.with_name(name).read_bytes():
            return False
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["install", "refresh", "status", "remove"])
    parser.add_argument("--root", type=Path, action="append", help="Bookbag checkout tree to include (repeatable)")
    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.error("Use codex_usage.py sync with your local scheduler on other systems.")
    os.umask(0o077)
    directory = Path.home() / ".local/share/codebook/codex-usage"
    plist = Path.home() / "Library/LaunchAgents" / (LABEL + ".plist")
    domain = "gui/" + str(os.getuid())
    command = ["/bin/launchctl"]
    files = FILES
    if args.root and args.action != "install":
        parser.error("Only install may change the approved folders.")
    if args.action in ("refresh", "status"):
        if not plist.exists():
            print("Reporting is off. Use install with an explicit --root to enable it.")
            return
        try:
            if args.action == "refresh":
                version, count = follow(plist, directory, Path.home())
                print("Following CodeBook", version, "for", count, "previously approved folders.")
            else:
                approved = watch(plist, directory)
                linked = (directory / files[0]).read_bytes() == Path(__file__).with_name("installed_meter.py").read_bytes()
                target = installed(Path.home()) if linked else None
                version = target.parents[1].name if target else "standalone"
                print("CodeBook usage", version, "since", approved[5], "for", len(approved[7::2]), "folders.")
                if target and not host_current(directory, target):
                    print("The local command host needs an update. Run python3 scripts/codex_usage_macos.py refresh.")
        except (OSError, KeyError, TypeError, ValueError, AttributeError, plistlib.InvalidFileException):
            parser.error("Check the existing timer and enabled CodeBook user plugin. No settings were changed.")
        return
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
        old = watch(plist, directory)
        # Keep outstanding receipts across upgrades with the same scope.
        if old[6:] == config(sys.executable, "", codex, roots, since)["ProgramArguments"][6:]:
            since = int(old[5])
        subprocess.run(command + ["bootout", domain, str(plist)], check=False)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    try:
        linked = installed(Path.home()).parent == Path(__file__).resolve().parent
    except (OSError, KeyError, TypeError, ValueError, AttributeError):
        linked = False
    for name in files:
        source = "installed_meter.py" if linked and name == files[0] else name
        atomic(directory / name, Path(__file__).with_name(source).read_bytes())
    spec = config(sys.executable, directory / files[0], codex, roots, since)
    plist.parent.mkdir(parents=True, exist_ok=True)
    atomic(plist, plistlib.dumps(spec))
    subprocess.run(command + ["bootstrap", domain, str(plist)], check=True)
    print("Reporting monitored Codex claims from", ", ".join(map(str, roots)))


if __name__ == "__main__":
    main()
