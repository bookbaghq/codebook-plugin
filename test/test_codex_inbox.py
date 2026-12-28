"""An interrupted read has no authority to clear or answer a question."""
from pathlib import Path
import queue
import runpy
import tempfile
import unittest
from unittest.mock import Mock, call, patch

root = Path(__file__).resolve().parents[1] / "scripts"
api = runpy.run_path(str(root / "codex-manager.py"))
scope = {"factory": "factoryA", "workflow": "wf9"}
row = dict(kind="question", on_you=True, delivery="chat", question="Which option?", question_id=7, run=7,
           factory={"factory": "factoryA"}, workflow={"workflow": "wf9"}, story={"story": "card"},
           answer_args={"story": "card", "kind": "run", "question": 7}, **{"for": "person"})


def snapshot(*rows):
    return dict(view="person", items=list(rows), total=len(rows), counts={"for_person": len(rows)},
                on_you=sum(r["on_you"] for r in rows))


class InboxTests(unittest.TestCase):
    @patch("time.sleep")
    def test_recovers_read_only_on_same_scope(self, sleep):
        expected = snapshot(row)
        for broken in [api["ConnectorInterrupted"]("timeout"), OSError(), {}, None, {"view": "person", "items": []},
                       dict(expected, items=[]), dict(expected, on_you=0), dict(expected, counts={"for_person": 0}),
                       dict(expected, total=True), dict(expected, items=[None]), snapshot(dict(row, question=None))]:
            host = Mock()
            host.tool.side_effect = [broken, expected]
            self.assertEqual(api["read_inbox"](host, **scope), expected)
            self.assertEqual(host.tool.call_args_list, [call("needs_you", **scope, view="person")]*2)

    def test_no_retry_on_refusal_or_wrong_scope(self):
        for result in [api["MonitorReadFailed"]("refused"), {"error": "denied"}, {"view": "manager"},
                       snapshot(dict(row, factory={"factory": "other"})),
                       snapshot(row, dict(row, workflow={"workflow": "wf2"}, question_id=9))]:
            host = Mock()
            host.tool.side_effect = [result]
            with self.assertRaises(api["Hold"]):
                api["read_inbox"](host, **scope)
            self.assertEqual(host.tool.call_count, 1)

    @patch("time.sleep")
    def test_rpc_error_is_bounded_and_never_claims_an_empty_inbox(self, sleep):
        host = api["Host"].__new__(api["Host"])
        host.observer = "observer"
        for code in [503, "SSO_UNAVAILABLE"]:
            sleep.reset_mock()
            host.call = Mock(return_value={"isError": True, "structuredContent": {"error": {"code": code}}})
            with self.assertRaisesRegex(api["IncompleteInbox"], "unverified"):
                api["read_inbox"](host, **scope)
            self.assertEqual(host.call.call_count, 2)
            sleep.assert_called_once()
        host.call = Mock(return_value={"isError": True, "structuredContent": {"error": {"code": 403}}})
        with self.assertRaisesRegex(api["MonitorReadFailed"], "refused"):
            api["read_inbox"](host, **scope)
        host.call.assert_called_once()

    def test_supervisor_retains_then_recovers_and_renotifies_only_changed_question(self):
        host, notify = Mock(), Mock()
        config = dict(scope, stories=["card"], manage_ready=False)
        expected = snapshot(row)
        changed = snapshot(dict(row, question="Another choice?"))
        with tempfile.TemporaryDirectory() as folder:
            manager = api["Manager"](Path(folder), config, host, notify)
            manager.observe_settings_questions(expected)
            saved = manager.state["settings_questions"]
            self.assertEqual(len(saved), 1)
            manager.next_settings_read = 0
            host.tool.side_effect = [api["ConnectorInterrupted"]("lost"), dict(expected, items=[]), expected]
            for failure in (1, 2):
                manager.observe_settings_questions()
                self.assertEqual(manager.state["inbox"], "unavailable")
                self.assertEqual(manager.state["settings_questions"], saved)
                self.assertEqual(manager.state["inbox_failures"], failure)
                self.assertGreater(manager.next_settings_read, 0)
                manager.observe_settings_questions()  # a guide callback on the same tick must not poll twice
                self.assertEqual(host.tool.call_count, failure)
                manager.next_settings_read = 0
            self.assertEqual(notify.call_count, 2)  # one question, one outage
            manager = api["Manager"](Path(folder), config, host, notify)
            manager.observe_settings_questions()
            self.assertEqual(manager.state["inbox"], "current")
            self.assertEqual(manager.state["inbox_failures"], 0)
            self.assertEqual(notify.call_count, 2)
            manager.observe_settings_questions(changed)
            manager.observe_settings_questions(changed)
            self.assertEqual(notify.call_count, 3)
            manager.observe_settings_questions(snapshot())
            self.assertFalse(manager.state["settings_questions"])
            self.assertFalse(manager.state["interaction_required"])

    def test_interrupted_startup_guide_cannot_hide_a_question_or_dispatch(self):
        def respond(name, **args):
            if name == "factory_events":
                return {"last_event": 10, "events": []}
            if name == "factory_guide":
                raise api["ConnectorInterrupted"]("guide offline")
            self.assertEqual(name, "needs_you")
            return snapshot(row)
        host = Mock(approval_threads=set(), git_requests=queue.Queue())
        host.tool.side_effect = respond
        with tempfile.TemporaryDirectory() as folder:
            config = dict(scope, stories=["card"], running=True, manage_ready=False)
            manager = api["Manager"](Path(folder), config, host, Mock())
            with self.assertRaises(api["ConnectorInterrupted"]):
                manager.tick()
            self.assertEqual(manager.state["inbox"], "current")
            self.assertEqual(len(manager.state["settings_questions"]), 1)
            self.assertFalse(manager.state.get("active"))
            host.tool_in.assert_not_called()
