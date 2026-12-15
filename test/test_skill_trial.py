import copy
import tempfile
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from skill_trial import upload


class Connection:
    def __init__(self):
        self.sent = []
        self.remaining = 0

    def tool(self, name, **params):
        if name == "factory_guide":
            return {"connection_skill": {"kind": "evalbook", "id": 17, "tools": [
                {"name": params["connection_tool"], "inputSchema": {"type": "object"}}]}}
        assert name == "use_connection" and params["connection"] == "17" and params["factory"] == "fixture"
        tool = params["tool"]
        self.sent.append(tool)
        answer = {"start_skill_trial": {"trial": {"id": "trial", "state": "collecting"}},
                  "skill_trial_remaining": {"total": self.remaining},
                  "skill_trial_result": {"trial": {"state": "scoring"}}}.get(tool, {})
        return {"ok": True, "result": json.dumps(answer)}


class TrialTest(unittest.TestCase):
    def setUp(self):
        self.host = Connection()
        conditions = dict(model="model", harness="fixture", commit_sha="a"*40, config_digest="b"*64)
        self.bundle = {"trial": dict(id="comparison", skill="review", baseline_version="7", candidate_version="8",
                                     tasks=[dict(id="bug", prompt="Review")], repeat_count=2,
                                     checks=[dict(name="found", kind="contains", texts=["found"])], **conditions),
                       "observations": [dict(id=arm+str(i), case="bug", arm=arm, repeat=i, output="found",
                                             run=dict(session_id=arm+str(i), skill_version=version, **conditions))
                                        for arm, version in (("baseline", "7"), ("candidate", "8")) for i in range(2)]}

    def test_complete_and_seal(self):
        result = upload(self.host, "fixture", "17", self.bundle)
        self.assertEqual(result["state"], "scoring")
        self.assertEqual(self.host.sent.count("submit_skill_trial_output"), 4)
        self.assertEqual(self.host.sent[-2], "seal_skill_trial")

    def test_interrupted_32_slots_conflict_rate_limit_and_scoring_replay(self):
        trial = self.bundle["trial"]
        trial["tasks"] = [dict(id=str(i), prompt="Test") for i in range(8)]
        observations = []
        for case in trial["tasks"]:
            for template in self.bundle["observations"]:
                entry = copy.deepcopy(template)
                entry["case"] = case["id"]
                entry["id"] += case["id"]
                entry["run"]["session_id"] = entry["id"]
                observations.append(entry)
        self.bundle["observations"] = observations
        accepted, attempts, times = {}, [], [0] * 30
        now = [0]
        sealed = []
        lose_ack = [True]
        def tool(name, **params):
            if name == "factory_guide":
                return self.host.tool(name, **params)
            if sum(t > now[0] - 60 for t in times) >= 30:
                return {"ok": False, "error": {"code": "RATE_LIMITED"}}
            times.append(now[0])
            operation = params["tool"]
            args = params["arguments"]
            result = {}
            if operation == "start_skill_trial":
                result = {"trial": {"id": "same", "state": "scoring" if sealed else "collecting"}}
            elif operation == "skill_trial_remaining":
                result = {"total": 32 - len(accepted)}
            elif operation == "submit_skill_trial_output":
                attempts.append(args["id"])
                self.assertEqual(accepted.setdefault(args["id"], args), args)
                if len(accepted) == 29 and lose_ack:
                    lose_ack.pop()
                    raise OSError("lost acknowledgement")
            elif operation == "seal_skill_trial":
                self.assertEqual(len(accepted), 32)
                sealed.append(True)
            else:
                result = {"trial": {"state": "scoring"}}
            return {"ok": True, "result": json.dumps(result)}
        host = type("Host", (), {"tool": staticmethod(tool)})()
        with tempfile.TemporaryDirectory() as folder:
            def resume():
                return upload(host, "fixture", "17", self.bundle, Path(folder)/"receipts",
                              clock=lambda: now[0], sleep=lambda delay: now.__setitem__(0, now[0]+delay))
            with self.assertRaises(OSError):
                resume()
            observations[0]["output"] = "changed"
            with self.assertRaisesRegex(ValueError, "Conflicting"):
                resume()
            self.assertFalse(sealed)
            observations[0]["output"] = "found"
            self.assertEqual(resume()["state"], "scoring")
            self.assertEqual(resume()["state"], "scoring")
            self.assertEqual(len(sealed), 1)
            self.assertEqual(len(attempts), 33)
            self.assertGreaterEqual(now[0], 122)

    def test_no_partial_or_reused_sessions(self):
        self.bundle["observations"][1]["run"]["session_id"] = "baseline0"
        with self.assertRaises(ValueError):
            upload(self.host, "fixture", "17", self.bundle)
        self.assertFalse(self.host.sent)

    def test_repeated_case_is_rejected_before_writing(self):
        self.bundle["trial"]["tasks"] *= 2
        with self.assertRaises(ValueError):
            upload(self.host, "fixture", "17", self.bundle)
        self.assertFalse(self.host.sent)

    def test_never_seal_if_server_reports_gaps(self):
        self.host.remaining = 1
        with self.assertRaises(ValueError):
            upload(self.host, "fixture", "17", self.bundle)
        self.assertNotIn("seal_skill_trial", self.host.sent)
