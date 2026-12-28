"""Startup has no dependency on the separately updated worker or CLI scripts."""
import json
import os
from pathlib import Path
import subprocess
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import cb_catalog
import codex_release as release


class Hold(Exception):
    pass


class Discovery:
    """Short-lived discovery only. The parent enforces a hard time limit."""
    def __init__(self):
        env = {k: v for k, v in os.environ.items() if k not in ("OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL")}
        self.proc = subprocess.Popen(["codex", "app-server", "--stdio"], env=env,
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.DEVNULL, text=True)
        self.serial = 0

    def send(self, msg):
        self.proc.stdin.write(json.dumps(msg) + "\n")
        self.proc.stdin.flush()

    def call(self, method, params):
        if method not in ("initialize", "mcpServerStatus/list", "config/mcpServer/reload", "hooks/list"):
            raise Hold()
        self.serial += 1
        self.send({"id": self.serial, "method": method, "params": params})
        for line in self.proc.stdout:
            msg = json.loads(line)
            if "method" in msg:
                if "id" in msg:
                    self.send({"id": msg["id"], "error": {"code": -32603, "message": "Discovery only"}})
                continue
            if msg.get("id") == self.serial:
                if "error" in msg:
                    raise Hold()
                return msg["result"]
        raise Hold()

    def close(self):
        self.proc.stdin.close()
        try:
            self.proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()


def main():
    failed = False
    try:
        # Removing CodeBook must never cause its companion to reinstall it.
        if not release.installation()[1]:
            return 1
        release.check(ensure=True)
        # A marketplace refresh may have replaced this version. All Python
        # dependencies are already in memory before updating either package.
        with release.update_lock():
            market, _ = release.installation()
            release.ensure_hooks(market)
    except (release.ReleaseError, ValueError, KeyError, OSError):
        failed = True
    host = Discovery()
    try:
        host.call("initialize", {"clientInfo": {"name": "codebook_startup", "version": "1"},
                                 "capabilities": {"experimentalApi": True}})
        host.send({"method": "initialized", "params": {}})
        cb_catalog.verify(host, None, Hold)
        entry, = host.call("hooks/list", {"cwds": [os.getcwd()]})["data"]
        hooks = [h for h in entry["hooks"] if h.get("pluginId") == release.HOOKS]
        if (not entry["errors"] and len(hooks) == 5 and all(h["enabled"] and not h["isManaged"] for h in hooks)
                and any(h["trustStatus"] in ("modified", "untrusted") for h in hooks)):
            print("CodeBook hooks need review.")
    finally:
        host.close()
    return int(failed)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (Hold, OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
        sys.exit(2)
