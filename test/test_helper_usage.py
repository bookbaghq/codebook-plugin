"""Synthetic Codex Desktop index and host rollouts, with no live project or provider."""
from contextlib import closing
import copy
import json
import os
import runpy
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import Mock, patch

if __package__:
    from .test_codex_usage import THREAD, STAMP, call, event, meter, tick
else:
    from test_codex_usage import THREAD, STAMP, call, event, meter, tick

CHILD = "a" * 8 + THREAD[8:]
NESTED = "b" * 8 + THREAD[8:]
MODEL = "gpt-6.3-astra"
SOL = "gpt-6.2-sol"
TIME = meter.native_usage.unix_ms(STAMP)
LATER = "2026-12-15T01:02:06.000Z"


def spawn(child):
    return event("item_completed", item={"type": "SubAgentActivity", "kind": "started", "agent_thread_id": child})


def context(model):
    return {"type": "turn_context", "timestamp": STAMP, "payload": {"turn_id": "turn", "model": model}}


class HelperTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.root = self.home / "checkout"
        (self.home / "sessions").mkdir()
        self.index = self.home / "state_5.sqlite"
        with closing(sqlite3.connect(self.index)) as db, db:
            db.execute("CREATE TABLE threads(id PRIMARY KEY,rollout_path,cwd,updated_at)")
            db.execute("CREATE TABLE thread_spawn_edges(parent_thread_id,child_thread_id)")
            db.executemany("INSERT INTO thread_spawn_edges VALUES(?,?)", [(THREAD, CHILD), (CHILD, NESTED)])
        self.lead = [event("task_started"), context(MODEL), tick(1), call(4, cost=True, native=True),
                     tick(2), spawn(CHILD), spawn(CHILD), tick(3), call(4, False), tick(4), event("task_complete")]
        self.child = [event("task_started"), context(SOL), tick(1), spawn(NESTED), tick(1), tick(2), event("task_complete")]
        self.write(THREAD, self.lead)
        self.write(CHILD, self.child, THREAD)
        self.write(NESTED, [event("task_started"), context(MODEL), tick(1), event("task_complete")], CHILD, fork=True)

    def write(self, thread, rows, parent=None, fork=False, cwd=None):
        meta = dict(id=thread, cwd=str(cwd or self.root), timestamp=STAMP)
        if parent:
            meta["source"] = {"subagent": {"thread_spawn": {"parent_thread_id": parent}}}
        values = [{"type": "session_meta", "payload": meta}]
        if fork:
            meta["forked_from_id"] = parent
            for row in [event("task_started"), call(50, cost=True, native=True), tick(1)]:
                values.append(dict(row, timestamp="2026-12-14T00:00:00Z"))
        for row in copy.deepcopy(rows):
            if row["type"] == "event_msg":
                row["payload"]["thread_id"] = thread
            values.append(row)
        path = self.home / "sessions" / ("rollout-" + thread + ".jsonl")
        path.write_text("".join(json.dumps(row) + "\n" for row in values))
        with closing(sqlite3.connect(self.index)) as db, db:
            db.execute("INSERT OR REPLACE INTO threads VALUES(?,?,?,?)",
                       (thread, str(path), str(self.root), TIME//1000 + (500 if thread == NESTED else 0)))
        return path

    def reports(self, changed=0):
        return list(meter.discover(self.home, [self.root], 0, changed, []))

    def test_desktop_family_one_receipt_and_retry(self):
        report, = self.reports(TIME//1000 + 499)
        self.assertEqual(report["usage"], dict(input_tokens=48, output_tokens=12, cached_tokens=36, total_tokens=60))
        self.assertEqual(report["activity"], dict(agent="codex", model=MODEL, turns=1, requests={"count": 6},
                         tokens={"reasoning": 6}, cost_usd=.0004428, cost_source="estimated",
                         tools=[dict(name="mcp__codex_apps__codebook." + op, calls=1, failures=0, denied=0)
                                for op in ("claim_work", "complete_work")]))
        self.assertNotIn(CHILD, json.dumps(report))
        self.assertNotIn("NEVER_SEND", json.dumps(report))
        attempts = []

        def send(batch, ack):
            attempts.extend(batch)
            if len(attempts) == 2:
                ack(batch[0], False)

        for offset, expected in [(0, 1), (61, 0), (121, 0)]:
            with patch.object(meter.time, 'time', return_value=TIME//1000 + offset):
                self.assertEqual(meter.sync(self.home, [self.root], 1, [], self.home / "queue", send=send), expected)
        self.assertEqual(attempts, [report, report])

    def test_scheduled_cli_with_clipped_claim_prices_helpers_and_acks_once(self):
        self.lead[3] = call(4, desktop=False, clipped=True, native=True, cost=True,
                            contract=dict(meter.CASES, harness=True, evidence=True))
        self.lead[-3] = call(4, claim=False, desktop=False)
        self.write(THREAD, self.lead)
        sent = []

        def send(batch, ack):
            for reading in batch:
                sent.append(reading)
                ack(reading, False)

        for delta in (0, 90, 180):
            with patch("builtins.print"), patch.object(meter.time, "time", return_value=TIME // 1000 + delta):
                self.assertEqual(meter.sync(self.home, [self.root], 1, [], self.home / "queue", send=send), 0)
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0]["usage"]["total_tokens"], 60)
        self.assertEqual(sent[0]["activity"]["requests"]["count"], 6)
        self.assertEqual(sent[0]["activity"]["cost_usd"], .0004428)
        self.assertEqual(sent[0]["activity"]["cost_source"], "estimated")
        self.assertNotIn("NEVER_SEND", json.dumps(sent))

    def test_delayed_index_and_delayed_ack_at_same_measurement_time(self):
        with closing(sqlite3.connect(self.index)) as db, db:
            db.execute("DELETE FROM threads WHERE id=?", (CHILD,))
        attempts = []

        def send(batch, acknowledge):
            report, = batch
            attempts.append(report["usage"]["total_tokens"])
            if len(attempts) == 1:
                self.write(CHILD, self.child, THREAD)
                self.assertEqual(sync(lambda *args: None), 1)
            acknowledge(report, False)

        def sync(deliver):
            return meter.sync(self.home, [self.root], 1, [], self.home / "queue", send=deliver)

        with patch.object(meter.time, 'time', return_value=TIME//1000) as clock:
            self.assertEqual(sync(send), 1)
            clock.return_value += 61
            self.assertEqual(sync(send), 0)
            self.assertEqual(sync(send), 0)
        self.assertEqual(attempts, [30, 60])

    def test_foreign_or_ambiguous_helper_never_displaces_a_valid_parent(self):
        late = [dict(row, timestamp=LATER) for row in self.child]
        for rows, parent, folder in [(self.child, NESTED, self.root), (self.child, THREAD, self.home),
                                     (late, THREAD, self.root), (self.child[:2] + [tick(9)], THREAD, self.root)]:
            self.write(CHILD, rows, parent, cwd=folder)
            lead, = self.reports()
            self.assertEqual(lead["usage"]["total_tokens"], 30)
            self.assertEqual(lead["activity"]["cost_usd"], .0002952)
        self.write(CHILD, self.child[:2] + [call(9, cost=True, native=True), tick(1), call(9, False), tick(2)], THREAD)
        by_run = {r["run"]: r["usage"]["total_tokens"] for r in self.reports()}
        self.assertEqual(by_run, {4: 30, 9: 20})

    def test_restamped_fork_waits_for_the_child_settings_before_own_or_inherited_work(self):
        for own in [False, True]:
            rows = self.child if not own else [event("task_started"), context(SOL), call(9, cost=True, native=True),
                                               tick(1), call(9, False), tick(2)]
            file = self.write(CHILD, rows, THREAD, fork=True)
            lines = file.read_text().splitlines()
            copied = [{"type": "session_meta", "timestamp": STAMP, "payload": {"id": THREAD}},
                      event("task_started"), context(MODEL), call(111, cost=True, native=True), tick(1)]
            prefix = [lines[0]] + [json.dumps(v) for v in copied]
            file.write_text("\n".join(prefix + lines[4:]) + "\n")
            self.assertEqual([(r["run"], r["usage"]["total_tokens"]) for r in self.reports()], [(4, 30)])
            settings = event("thread_settings_applied")
            settings["payload"]["thread_id"] = CHILD
            file.write_text("\n".join(prefix + [json.dumps(settings)] + lines[4:]) + "\n")
            result = {r["run"]: r["usage"]["total_tokens"] for r in self.reports()}
            self.assertEqual(result, {4: 30, 9: 20} if own else {4: 60})

    def test_supervisor_counts_only_its_bound_turn_and_helpers(self):
        path = self.write(THREAD, self.lead[:2] + [tick(1), spawn(CHILD), tick(2), event("task_complete")])
        activity = {"agent": "codex"}

        def resolve(child):
            return self.home / "sessions" / ("rollout-" + child + ".jsonl"), lambda cwd: cwd == str(self.root), None

        report = meter.native_usage.turn_usage(path, THREAD, 'turn', activity, True, attempt={"expires": TIME + 1000},
                                              supports_cost=True, resolve_helper=resolve)
        self.assertEqual(report["total_tokens"], 50)
        self.assertEqual(activity["requests"]["count"], 5)
        self.assertEqual(activity["cost_usd"], .0003444)
        self.assertEqual(activity["cost_source"], "estimated")

    def test_supervisor_sends_joint_measurement_via_existing_transport(self):
        self.write(THREAD, self.lead[:2] + [tick(1), spawn(CHILD), tick(2), event("task_complete")])
        manager_type = runpy.run_path(str(Path(meter.__file__).with_name("codex-manager.py")))["Manager"]
        manager = manager_type(self.home, {"cwd": str(self.root)}, None)
        manager.queue_usage(dict(thread=THREAD, run=4, native_fence=5, native_usage_version=1, reporting_version=2,
                                 activity_cost_source=True, expires=TIME+20000, agent_monitoring=True),
                            {"id": "turn", "status": "completed", "items": []})
        entry, = manager.state["usage_pending"].values()
        host = Mock()

        def read(name, args):
            self.assertEqual(name, "thread/read")
            thread = args["threadId"]
            return {"thread": {"id": thread, "cwd": str(self.root),
                               "path": str(self.home / "sessions" / ("rollout-" + thread + ".jsonl"))}}

        host.call.side_effect = read
        host.tool.return_value = {"run": 4, "recorded": True}
        with patch.dict(os.environ, {"CODEX_HOME": str(self.home), "HOME": str(self.home)}), \
                patch.dict(manager.deliver_usage.__globals__, {"Host": lambda cwd: host}):
            manager.deliver_usage(entry)
        host.tool.assert_called_once()
        self.assertEqual(host.tool.call_args.args, ("report_native_usage",))
        self.assertEqual(host.tool.call_args.kwargs["usage"]["total_tokens"], 50)
        self.assertEqual(host.tool.call_args.kwargs["activity"]["cost_usd"], .0003444)
        self.assertNotIn(CHILD, json.dumps(host.tool.call_args.kwargs))

    def test_missing_price_unknown_model_and_long_context(self):
        self.write(CHILD, [event("task_started"), context("unpriced"), tick(1)], THREAD)
        report, = self.reports()
        self.assertEqual(report["usage"]["total_tokens"], 40)
        self.assertNotIn("cost_usd", report["activity"])
        large = tick(34001)["payload"]["info"]["total_token_usage"]
        price, source = meter.native_usage.estimate_request(MODEL, large)
        self.assertEqual((float(price), source), (6.6913968, "estimated"))
        earlier, _ = meter.native_usage.estimate_request("gpt-6.2-astra", large)
        self.assertEqual(float(earlier), 5.3313568)
