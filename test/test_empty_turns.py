from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import Mock

api = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'scripts/codex-manager.py'))


class EmptyTurns(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name)
        self.manager = api['Manager'](self.root, {}, None)
        self.empty = dict(status="completed", items=[dict(type="userMessage")])

    def finish(self, seq, key="abc:14", **fields):
        turn = dict(self.empty, id=str(seq))
        turn.update(fields)
        self.manager.note_station_result(key+":expiry:"+str(seq), turn)

    def test_unique_empty_turns_have_one_limit_across_expiries_and_restarts(self):
        self.finish(1)
        self.finish(2)
        self.finish(2)
        self.manager.record("restart")
        self.manager = api['Manager'](self.root, {}, None)
        self.assertFalse(self.manager.holds)
        self.finish(3)
        self.assertEqual(set(self.manager.holds), {"abc:14"})
        self.assertTrue(self.manager.state['interaction_required'])
        self.assertNotIn("abc:15", self.manager.holds)

    def test_completed_activity_resets_the_count_and_a_retry_starts_clean(self):
        for i in [1, 2]:
            self.finish(i)
        self.finish(3, items=[dict(type="mcpToolCall")])
        self.finish(4)
        self.finish(5)
        self.assertFalse(self.manager.holds)
        self.finish(6)
        self.assertTrue(self.manager.holds)
        self.manager.holds.clear()
        self.finish(7)
        self.assertFalse(self.manager.holds)

    def test_only_explicit_full_turns_with_no_output_count(self):
        for i in range(4):
            self.finish(i, items=[], status="inProgress")
            self.finish(i, items=None)
            self.finish(i, items=[dict(type="agentMessage")])
        self.assertFalse(self.manager.holds)

    def test_finished_worker_is_checked_once_and_still_queues_its_measurements(self):
        m = self.manager
        m.queue_usage, m.approvals = Mock(), Mock()
        m.host = Mock()
        for i in range(3):
            key = f"abc:14:expiry:{i}"
            m.state['workers'][key] = dict(thread="thread", turn=str(i), run=14, agent_monitoring=True)
            m.host.call.return_value = dict(data=[dict(self.empty, id=str(i))])
            m.observe_workers()
        self.assertEqual(m.queue_usage.call_count, 3)
        self.assertEqual(set(m.holds), {"abc:14"})
        self.assertFalse(m.state["workers"])
