import json
from pathlib import Path
import plistlib
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import codex_usage_macos as timer
from installed_meter import installed, NAME, FILES


class InstalledMeter(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.base = self.home / ".claude"
        self.timer = self.home / "watch.plist"
        self.runtime = self.home / "runtime"
        self.runtime.mkdir()
        spec = timer.config("/python3", self.runtime / FILES[0], "/bin/codex", ["/my folder", "/other"], 12345)
        self.timer.write_bytes(plistlib.dumps(spec))
        self.install("0.48.0")

    def install(self, version):
        package = self.base / "plugins/cache/codebook/codebook" / version
        (package / "scripts").mkdir(parents=True)
        (package / ".claude-plugin").mkdir()
        (package / ".claude-plugin/plugin.json").write_text(json.dumps({"name": "codebook", "version": version}))
        for name in FILES:
            (package / "scripts" / name).write_text("")
        (self.base / "settings.json").write_text(json.dumps({"enabledPlugins": {NAME: True}}))
        self.registry = self.base / "plugins/installed_plugins.json"
        self.row = {"scope": "user", "version": version, "installPath": str(package)}
        self.registry.write_text(json.dumps({"plugins": {NAME: [self.row]}}))
        return package

    def test_refresh_preserves_consent_and_follows_releases(self):
        before = self.timer.read_bytes()
        self.assertEqual(timer.follow(self.timer, self.runtime, self.home), ("0.48.0", 2))
        self.assertEqual(self.timer.read_bytes(), before)
        self.assertEqual((self.runtime / FILES[0]).stat().st_mode & 0o777, 0o600)
        for name in FILES[1:]:
            self.assertEqual((self.runtime / name).read_bytes(), installed(self.home).with_name(name).read_bytes())
        successor = self.install("0.49.0")
        self.assertEqual(installed(self.home), successor / "scripts/codex_usage.py")
        (self.base / "settings.json").write_text("{}")
        with self.assertRaises(ValueError):
            installed(self.home)

    def test_never_loads_project_or_unexpected_source(self):
        for changes in [{"scope": "project"}, {"installPath": str(self.home)}, {"version": "../plugin"}]:
            self.registry.write_text(json.dumps({"plugins": {NAME: [{**self.row, **changes}]}}))
            with self.assertRaises(ValueError):
                timer.follow(self.timer, self.runtime, self.home)
            self.assertFalse((self.runtime / FILES[0]).exists())

    def test_prior_timer_refresh_updates_the_cost_meter_and_command_host_in_place(self):
        before = self.timer.read_bytes()
        timer.follow(self.timer, self.runtime, self.home)
        package = self.install("0.48.7")
        for name in FILES:
            (package / "scripts" / name).write_bytes((Path(timer.__file__).parent / name).read_bytes())
        target = installed(self.home)
        self.assertFalse(timer.host_current(self.runtime, target))
        self.assertEqual(timer.follow(self.timer, self.runtime, self.home), ("0.48.7", 2))
        self.assertEqual(self.timer.read_bytes(), before)
        self.assertTrue(timer.host_current(self.runtime, target))
        self.assertIn("class CostInterval", (self.runtime / "native_usage.py").read_text())
        self.assertIn("activity_cost_source", (self.runtime / "codex-manager.py").read_text())
        self.assertIn("activity_cost_source", (self.runtime / "command_receipts.py").read_text())

    def test_missing_station_adapter_and_symlinks_stop_reporting(self):
        adapter = installed(self.home).with_name("station_host.py")
        adapter.unlink()
        with self.assertRaises(ValueError):
            installed(self.home)
        adapter.symlink_to(self.timer)
        with self.assertRaises(ValueError):
            installed(self.home)

    def test_refresh_never_installs_or_expands_scope(self):
        spec = plistlib.loads(self.timer.read_bytes())
        spec["ProgramArguments"][6] = "--run"
        self.timer.write_bytes(plistlib.dumps(spec))
        with self.assertRaises(ValueError):
            timer.follow(self.timer, self.runtime, self.home)
        self.timer.unlink()
        with self.assertRaises(FileNotFoundError):
            timer.follow(self.timer, self.runtime, self.home)
        self.assertFalse(self.timer.exists())


if __name__ == "__main__":
    unittest.main()
