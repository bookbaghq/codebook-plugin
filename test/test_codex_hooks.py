"""Hook approval is limited to the reviewed CodeBook events in this profile."""
import json
import os
from pathlib import Path
import re
import runpy
import unittest
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
api = runpy.run_path(str(ROOT / "scripts/codex_hooks.py"))
check = api["check"]
Hold = api["Hold"]


def fixture():
    rows = []
    for event, groups in json.loads((ROOT / "codex/hooks.json").read_text())["hooks"].items():
        spec = groups[0]["hooks"][0]
        key = re.sub("[A-Z]", lambda m: "_" + m[0].lower(), event).lstrip("_")
        command = (spec["commandWindows"].replace("%PLUGIN_ROOT%", str(ROOT/"codex")) if os.name == "nt"
                   else spec["command"].replace("${PLUGIN_ROOT}", str(ROOT/"codex")))
        rows.append(dict(pluginId="codebook-hooks@codebook", source="plugin", sourcePath=str(ROOT/"codex/hooks.json"),
                         key=f"codebook-hooks@codebook:hooks.json:{key}:0:0",
                         eventName=event[0].lower()+event[1:], command=command, timeoutSec=spec["timeout"],
                         handlerType="command", matcher=groups[0].get("matcher"), enabled=True, isManaged=False,
                         trustStatus="untrusted", currentHash="sha256:"+"a"*64, **{"async": False}))
    return rows


class Setup(unittest.TestCase):
    def setUp(self):
        self.rows = fixture()
        self.writes = []
        self.persist = True
        self.revision = "a"*40

        def respond(method, params):
            if method == "initialize":
                return {}
            if method == "hooks/list":
                return {"data": [{"errors": [], "hooks": self.rows + [dict(self.rows[0], pluginId="other")]}]}
            if method == "config/read":
                return {"layers": [{"name": {"type": "user", "file": str(api["HOME"]/"config.toml")}, "version": "v1"}]}
            if method == "config/batchWrite":
                self.writes.append(params)
                if self.persist:
                    for row in self.rows:
                        row["trustStatus"] = "trusted"
                return {"status": "ok"}
            self.fail(method)
        self.host = Mock(side_effect=lambda cwd: Mock(call=Mock(side_effect=respond)))
        mocks = patch.dict(check.__globals__, Host=self.host, official=lambda: (ROOT/"codex", self.revision))
        mocks.start()
        self.addCleanup(mocks.stop)

    def test_preview_only_then_one_batch_then_fresh_read(self):
        self.rows[0]["trustStatus"] = "trusted"
        self.rows[1]["trustStatus"] = "modified"
        preview = check()
        self.assertFalse(self.writes)
        self.assertEqual(preview["status"], "approval_required")
        self.assertEqual(check(preview["review_id"])["status"], "trusted")
        self.assertEqual(self.host.call_count, 3)
        batch, = self.writes
        self.assertEqual(batch["expectedVersion"], "v1")
        self.assertEqual([e["keyPath"] for e in batch["edits"]],
                         ['hooks.state.' + json.dumps(r['key']) + '.trusted_hash' for r in self.rows[1:]])
        self.assertNotIn("review_id", check())
        check(preview["review_id"])
        self.assertEqual(len(self.writes), 1)

    def test_change_after_yes_requires_another_preview(self):
        before = check()["review_id"]
        self.rows[1]["currentHash"] = "sha256:"+"b"*64
        with self.assertRaises(Hold):
            check(before)
        new = check()["review_id"]
        self.revision = "b"*40
        with self.assertRaises(Hold):
            check(new)
        self.assertFalse(self.writes)

    def test_unsupported_or_unsafe_rows_are_preserved(self):
        before = check()["review_id"]
        for change in (dict(isManaged=True), dict(enabled=False), dict(source="project"), dict(pluginId="other"),
                       dict(handlerType="prompt"), dict(command="other"), dict(sourcePath="/tmp/hooks.json"),
                       dict(matcher=".*"), dict(trustStatus="managed"), dict(currentHash=None), dict(timeoutSec=1)):
            with self.subTest(change=change), patch.dict(self.rows[1], change), self.assertRaises(Hold):
                check(before)
        self.rows.pop()
        with self.assertRaises(Hold):
            check(before)
        self.assertFalse(self.writes)

    def test_no_false_success_or_second_write(self):
        self.persist = False
        with self.assertRaises(Hold):
            check(check()["review_id"])
        self.assertEqual(len(self.writes), 1)


if __name__ == "__main__":
    unittest.main()
