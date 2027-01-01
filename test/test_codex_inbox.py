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
    def test_retry_links_only_the_owned_card_and_never_sends_an_answer(self):
        url = "https://app.codebook.work/factories/factoryA/board?card=card&board=9"
        story = dict(story="card", reference="#50", url=url)
        item = dict(row, story=story, station="Fix", kind="blocked", failure_code="retries_exhausted",
                    reserved="person_approval", answer_with=["start_card", "move_card"],
                    why='"Fix" has worked this story 3 times, the most it may before a person decides. Nothing more is tried until they do.')
        del item["answer_args"]
        host, notify = Mock(), Mock()
        with tempfile.TemporaryDirectory() as folder:
            manager = api["Manager"](Path(folder), dict(scope, stories=["card"], manage_ready=False), host, notify)
            manager.observe_settings_questions(snapshot(item))
            manager.observe_settings_questions(snapshot(item))
            notice = manager.state["settings_questions"]["blocked:card:7"]
            self.assertEqual(notice["retry"], dict(attempts=3, story_url=url))
            self.assertIn("exhausted its 3 permitted Fix attempts", notice["question"])
            self.assertIn(f"[Open story #50]({url})", notice["question"])
            self.assertNotIn("answer", notice)
            self.assertEqual(notice["review"]["tool"], "story_status")
            self.assertFalse(host.mock_calls)
            notify.assert_called_once()
            self.assertIn("3 permitted attempts", notify.call_args.args[0])
            self.assertNotRegex(notify.call_args.args[0], "card|Fix|#50|https")
            manager.observe_settings_questions(snapshot())
            self.assertFalse(manager.state["settings_questions"])
        single = api["retry_notice"](dict(item, why=item["why"].replace("3 times", "once")), scope)
        self.assertIn("1 permitted Fix attempt and", single["question"])
        for unsafe in (None, url + "&next=/other", url.replace("card=card", "card=other"),
                       url.replace("board=9", "board=1"), url.replace(".work", ".work.example")):
            result = api["retry_notice"](dict(item, story=dict(story, url=unsafe), why="3 untrusted"), scope)
            self.assertEqual(result["retry"], dict(attempts=None, story_url=None))
            self.assertNotRegex(result["question"], "https|untrusted|3 permitted")

    def test_watch_retry_through_web_question_queue_and_active_claim(self):
        url = "https://app.codebook.work/factories/factoryA/board?card=card&board=9"
        story = dict(story="card", reference="#50", url=url)
        args = dict(scope, story="card")
        action = dict(tool="start_card", args=args)
        binding = dict(story="card", question=7, kind="escalation")
        live = dict(row, story=story, run=None, answer_args=binding, proposed_action=action)
        host = Mock()
        def collect(item):
            return api["Manager"].scoped_questions(host, scope, [item], {"#50"}, False)
        questions = collect(live)
        approval = questions["question:card:escalation:7"]
        self.assertIn(url, approval["retry_link"])
        self.assertIn("**Yes**", approval["retry_link"])
        self.assertEqual(approval["question"], row["question"])
        self.assertEqual(approval["answer_args"], binding)
        for other in (dict(action, args=dict(args, workflow="wf1")), dict(action, tool="move_card")):
            wrong = collect(dict(live, proposed_action=other))
            self.assertNotIn("retry_link", next(iter(wrong.values())))
        def watch(previous, items):
            return api["watch_retries"](host, scope, previous, items, {"#50"}, False)
        def status(number, state, station="fix"):
            host.tool.return_value = dict(factory=row["factory"], workflow=row["workflow"], story=story,
                station=dict(station=station), run=dict(run=number, status=state, activity=dict(
                    state=state, active=state == "claimed")))
        status(50, "blocked")
        pending, seen = watch({}, {"blocked": dict(story="card", run=50, retry={})})
        self.assertEqual(seen, [])
        self.assertEqual(watch(pending, questions), (pending, []))
        self.assertEqual(watch({}, questions), (pending, []))
        self.assertEqual(watch(pending, {}), ({}, []))  # declined, no replacement
        status(51, "claimed", station="other")
        self.assertEqual(watch(pending, {}), ({}, []))
        for phase in ("queued", "waiting_agent"):
            status(51, phase)
            self.assertEqual(watch(pending, {}), (pending, []))
        host.tool.side_effect = OSError()
        self.assertEqual(watch(pending, {}), (pending, []))
        host.tool.side_effect = None
        status(51, "claimed")
        self.assertEqual(watch(pending, {}), ({}, [{"story":"card", "station":"fix", "run":51}]))
        self.assertEqual(watch({}, {}), ({}, []))
        self.assertTrue(all(c == call("story_status", **args, limit=1) for c in host.tool.call_args_list))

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
