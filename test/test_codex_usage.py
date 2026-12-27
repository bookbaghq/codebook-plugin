from contextlib import closing
import copy
import os
import plistlib
import queue
import runpy
import json
from pathlib import Path
import sqlite3
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import codex_usage as meter
import command_receipts
import codex_usage_macos as macos

THREAD = "12345678-1234-1234-1234-123456789012"
MODEL = "example-model"
STAMP = "2026-12-15T01:02:03.000Z"


def event(kind, **args):
    return {"type": "event_msg", "timestamp": STAMP,
            "payload": dict(type=kind, thread_id=THREAD, turn_id="turn", **args)}


def tick(n):
    def usage(v):
        return dict(input_tokens=8*v, cached_input_tokens=6*v, output_tokens=2*v,
                    reasoning_output_tokens=v, total_tokens=10*v)
    return event("token_count", info={"total_token_usage": usage(n), "last_token_usage": usage(1)})


def priced(n, amount, source="metered"):
    row = tick(n)
    row["payload"]["info"]["total_token_usage"].update(cost_usd=amount, cost_source=source)
    return row


def call(run, claim=True, desktop=True, clipped=False, contract=None, cost=False, native=False, compact=False, measurements=None):
    name = "claim_work" if claim else "complete_work"
    result = dict(run=run, where="here")
    args = dict(run=run)
    if claim:
        result = dict(run=run, story="item", where="here", lease=dict(fence=5, expires_at=STAMP), brief="NEVER_SEND")
        if measurements is not None:
            result.update(activity_measurements=measurements)
        if cost:
            result.update(activity_cost_source=True, native_usage_version=1)
        result.update(agent_monitoring=True, reporting_version=2)
    else:
        result["recorded"] = True
        args.update(fence=5, summary="NEVER_SEND")
    reply = {"isError": False, "structuredContent": result}
    if native:
        result.update(native_usage_version=1, lease=dict(fence=5, expires_at="2026-12-15T02:00:00.000Z"))
    if contract is not None:
        result['verification_contract'] = contract
    if clipped:
        envelope = {"content": [{"type": "text", "text": json.dumps(result, separators=(",", ":")) if compact else json.dumps(result, indent=2)}],
                    "structuredContent": result, "isError": False}
        if desktop:
            envelope["_meta"] = {"io.modelcontextprotocol/serverInfo": {
                "name": "codebook", "title": "CodeBook", "version": "1.0.0"}}
        text = json.dumps(envelope, separators=(",", ":"))
        reply = {"isError": False, "content": [{"type": "text",
                 "text": text[:text.index("NEVER_SEND")] + "…200 chars truncated…" + text[text.rindex("NEVER_SEND"):]}]}
    return event("item_completed", item=dict(type="McpToolCall", arguments=args, result=reply,
                 tool="codebook." + name if desktop else name, server="codex_apps" if desktop else "codebook",
                 connectorId=meter.CONNECTOR if desktop else None, status="completed"))


class MeterTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.file = self.home / "sessions" / ("rollout-" + THREAD + ".jsonl")
        self.file.parent.mkdir()
        self.root = self.home / "workspace"
        self.rows = [{"type": "session_meta", "payload": {"id": THREAD, "cwd": str(self.root)}},
                     event("task_started"), {"type": "turn_context", "payload": dict(turn_id="turn", model=MODEL)},
                     tick(1), call(4), tick(2), event("item_completed", item=dict(
                         type="CommandExecution", status="failed", command="NEVER_SEND", exit_code=1)),
                     tick(3), call(4, False), tick(4), tick(5), event("task_complete")]

    def read(self, rows):
        self.file.write_text("".join(json.dumps(r) + "\n" for r in rows))
        return list(meter.reports(self.file, THREAD))

    def compacted(self):
        record = dict(thread_id=THREAD, turn_id="turn", response_id="unique",
                      usage=tick(1)["payload"]["info"]["total_token_usage"],
                      thread_token_usage=tick(3)["payload"]["info"]["total_token_usage"])
        return [dict(type="token_usage_record", timestamp=STAMP, payload=record),
                dict(type="compacted", timestamp=STAMP, payload=dict(window_id="window",
                     compaction_response_id="unique", latest_token_usage_record=copy.deepcopy(record))),
                tick(2)]

    def test_compaction_native_response_corrects_repeated_snapshot_once(self):
        prefix = self.rows[:6]
        prefix[4] = call(4, native=True)
        rows = prefix + self.compacted() + self.compacted() + [tick(3), event("turn_aborted")]
        report, = self.read(rows)
        self.assertEqual(report["usage"]["total_tokens"], 30)
        self.assertEqual(report["activity"]["requests"]["count"], 3)
        self.assertEqual(self.read(rows), [report])
        self.assertNotIn("unique", json.dumps(report))
        for ending in ([event("turn_aborted")], []):
            report, = self.read(prefix + self.compacted() + ending)
            self.assertEqual(report["usage"]["total_tokens"], 20)
            self.assertEqual(report["activity"]["requests"]["count"], 2)

    def test_compaction_evidence_is_scoped_and_does_not_duplicate_caught_up_snapshots(self):
        prefix = self.rows[:6]
        prefix[4] = call(4, native=True)
        for key, val in (("thread_id", "another"), ("turn_id", "old"), ("response_id", "other"),
                         ("thread_token_usage", {}), ("usage", None)):
            chunk = self.compacted()
            chunk[0]["payload"][key] = val
            chunk[1]["payload"]["latest_token_usage_record"][key] = val
            report, = self.read(prefix + chunk)
            self.assertEqual(report["usage"]["total_tokens"], 10)
        chunk = self.compacted()
        chunk[1]["payload"]["latest_token_usage_record"]["usage"] = {}
        report, = self.read(prefix + chunk)
        self.assertEqual(report["usage"]["total_tokens"], 10)
        report, = self.read(prefix + self.compacted()[:-1] + [tick(3)])
        self.assertEqual(report["usage"]["total_tokens"], 20)
        report, = self.read(prefix + self.compacted()[1:])
        self.assertEqual(report["usage"]["total_tokens"], 10)

    def test_supervised_compaction_followed_by_another_turn(self):
        from native_usage import turn_usage
        rows = self.rows[:4] + [tick(2)] + self.compacted() + [tick(3), event("task_complete")]
        rows += [dict(type="event_msg", payload=dict(type="task_started", turn_id="next")),
                 tick(4), dict(type="event_msg", payload=dict(type="task_complete", turn_id="next"))]
        self.read(rows)
        activity = {}
        usage = turn_usage(self.file, THREAD, "turn", activity, attempt=dict(run=4, fence=5))
        self.assertEqual(usage["total_tokens"], 40)
        self.assertEqual(activity["requests"]["count"], 4)
        self.assertEqual(turn_usage(self.file, THREAD, "next")["total_tokens"], 10)

    def test_supervisor_measurements_require_requested_switches(self):
        from native_usage import turn_usage
        now = meter.native_usage.unix_ms(STAMP)
        switches = dict(version=1, compactions=True, active_seconds=True, edit_accepted=False,
                        edit_rejected=False, tool_timings=True, request_timings=False)
        end = "2026-12-15T01:02:04.000Z"
        tool = event("item_completed", item=dict(type="CommandExecution", status="completed",
                     exit_code=0, duration=dict(secs=1, nanos=0)), started_at_ms=now, completed_at_ms=now+1000)
        tool["timestamp"] = end
        rows = self.rows[:4] + [event("item_completed", item=dict(type="ContextCompaction")), tool,
                               event("task_complete")]
        self.read(rows)
        for enabled in [True, False]:
            attempt = dict(run=4, fence=5, expires=now+1000, activity_measurements=switches if enabled else {})
            activity = {}
            turn_usage(self.file, THREAD, "turn", activity, True, attempt=attempt)
            self.assertEqual(activity.get("compactions"), 1 if enabled else None)
            self.assertEqual(activity.get("active_seconds"), 1 if enabled else None)
            self.assertEqual(activity.get("tool_timings"), [{"duration_ms": 1000, "name": "shell"}] if enabled else None)
            self.assertEqual(activity["tools"][0]["calls"], 1)

    def test_rollout_compaction_inside_lease_survives_abort_without_content(self):
        switches = dict(version=1, compactions=True, active_seconds=False, edit_accepted=False,
                        edit_rejected=False, tool_timings=False, request_timings=False)
        rows = self.rows[:6]
        rows[4] = call(4, native=True, measurements=switches)
        marker = dict(type="compacted", timestamp=STAMP,
                      payload=dict(message="NEVER_SEND", replacement_history=[], window_id="first"))
        wrong = dict(marker, payload=dict(marker["payload"], thread_id="foreign"))
        late = dict(marker, timestamp="2026-12-15T02:01:00.000Z")
        early = dict(marker, timestamp="2026-12-15T01:02:02.000Z")
        duplicate = event("item_completed", item=dict(type="ContextCompaction"))
        for extra, expected in (([marker], 1), ([marker, duplicate], 1),
                                ([duplicate, marker], 1), ([marker, marker], 1),
                                ([marker, dict(marker, payload=dict(marker["payload"], window_id="second"))], 2),
                                ([wrong, late, early], None)):
            report, = self.read(rows + extra + [event("turn_aborted"), marker])
            self.assertEqual(report["activity"].get("compactions"), expected)
            self.assertNotIn("NEVER_SEND", json.dumps(report))
        rows[4] = call(4, native=True, measurements=dict(switches, compactions=False))
        report, = self.read(rows + [marker])
        self.assertNotIn("compactions", report["activity"])

    def test_tool_active_seconds_use_only_verified_non_overlapping_intervals(self):
        switches = dict(version=1, compactions=False, active_seconds=True, edit_accepted=False,
                        edit_rejected=False, tool_timings=False, request_timings=False)
        rows = self.rows[:6]
        rows[4] = call(4, native=True, measurements=switches)
        start = meter.native_usage.unix_ms(STAMP)
        def tool(a, b):
            item = dict(type="CommandExecution", command="NEVER_SEND", status="completed",
                        duration=dict(secs=(b-a)//1000, nanos=(b-a)%1000*1000000))
            return dict(event("item_completed", item=item, started_at_ms=start+a, completed_at_ms=start+b),
                        timestamp="2026-12-15T01:02:13.000Z")
        valid = [tool(500, 2500), tool(0, 1200), tool(100, 900), tool(5000, 5250)]
        bad = [tool(-5, 3000), tool(6000, 12000), tool(1, 0), tool(7000, 8000)]
        bad[-1]["payload"]["item"]["duration"]["secs"] = 15
        bad.append(tool(8000, 9000))
        bad[-1]["payload"]["started_at_ms"] = True
        report, = self.read(rows + valid + bad + [event("turn_aborted")])
        self.assertEqual(report["activity"]["active_seconds"], 2.75)
        self.assertNotIn("tool_timings", report["activity"])
        self.assertNotIn("NEVER_SEND", json.dumps(report))
        rows[4] = call(4, native=True, measurements=dict(switches, active_seconds=False))
        report, = self.read(rows + valid)
        self.assertNotIn("active_seconds", report["activity"])

    def test_measured_tool_samples_are_bounded_scoped_and_content_free(self):
        switches = dict(version=1, compactions=True, active_seconds=True, edit_accepted=True,
                        edit_rejected=True, tool_timings=True, request_timings=True)
        for clipped in (False, True):
            rows = self.rows[:8]
            rows[4] = call(4, native=True, clipped=clipped, measurements=switches)
            rows[6]["payload"]["item"]["duration"] = {"secs": 1, "nanos": 345678901}
            compact = event("item_completed", item=dict(type="ContextCompaction", summary="NEVER_SEND"))
            wrong = dict(compact, payload=dict(compact["payload"], thread_id="unrelated"))
            reply, = self.read(rows + [wrong, compact, event("turn_aborted")])
            self.assertEqual(reply["activity"]["tool_timings"], [{"name": "shell", "duration_ms": 1345}])
            self.assertEqual(reply["activity"]["compactions"], 1)
            self.assertNotIn("NEVER_SEND", json.dumps(reply))
            self.assertNotIn("active_seconds", reply["activity"])
            self.assertNotIn("edit_accepted", reply["activity"])
            reply, = self.read(rows + [rows[6]] * 210)
            self.assertEqual(reply["activity"]["tool_timings"], [{"name": "shell", "duration_ms": 1345}] * 200)
            self.assertNotIn("compactions", reply["activity"])
            rows[4] = call(4, native=True, clipped=clipped, measurements=dict(switches, tool_timings=False))
            reply, = self.read(rows + [compact])
            self.assertNotIn("tool_timings", reply["activity"])
            self.assertEqual(reply["activity"]["compactions"], 1)
            rows[4] = call(4, native=True, clipped=clipped)
            reply, = self.read(rows + [compact])
            self.assertNotIn("tool_timings", reply["activity"])
            self.assertNotIn("compactions", reply["activity"])

    @patch("codex_usage.time.time", return_value=1797328800)
    def test_compaction_after_an_acknowledged_checkpoint_is_sent_once(self, clock):
        rows = self.rows[:6]
        switches = dict(version=1, compactions=True, active_seconds=False, edit_accepted=False,
                        edit_rejected=False, tool_timings=False, request_timings=False)
        rows[4] = call(4, native=True, measurements=switches)
        self.read(rows)
        with closing(sqlite3.connect(self.home / "state_5.sqlite")) as db, db:
            db.execute("CREATE TABLE threads(id,rollout_path,cwd,updated_at)")
            db.execute("INSERT INTO threads VALUES(?,?,?,?)", (THREAD, str(self.file), str(self.root), clock.return_value))
        sent = []

        def send(batch, acknowledge):
            for report in batch:
                sent.append(report)
                acknowledge(report, False)

        for extra in ([], [event("item_completed", item=dict(type="ContextCompaction")), event("turn_aborted")], []):
            rows.extend(extra)
            self.read(rows)
            meter.sync(self.home, [self.root], 1, [], self.home / "state", send=send)
            clock.return_value += 60
        self.assertEqual(len(sent), 2)
        self.assertEqual(sent[0]["usage"], sent[1]["usage"])
        self.assertNotIn("compactions", sent[0]["activity"])
        self.assertEqual(sent[1]["activity"]["compactions"], 1)

    def test_duration_and_capabilities_require_typed_values(self):
        self.assertEqual(meter.tool_duration(dict(secs=0, nanos=0)), 0)
        for bad in [None, 1, {}, dict(secs=0, nanos=-1), dict(secs=0, nanos=10**9),
                    dict(secs=1, nanos=True), dict(secs=False, nanos=3), dict(secs=10**8, nanos=4)]:
            self.assertIsNone(meter.tool_duration(bad))
        for invalid in [None, {}, {"version": True}, {"version": 1, "tool_timings": True}]:
            self.assertEqual(meter.measurement_switches(invalid), {})

    def test_negotiated_usd_interval_excludes_setup_follows_claim_through_completion_and_ignores_replays(self):
        baseline = priced(1, 2)
        for clipped in (False, True):
            rows = self.rows[:3] + [baseline, call(4, clipped=clipped, cost=True),
                                    priced(2, 2.0000001), priced(2, 2.0000001), priced(3, 2.00004),
                                    call(4, False), priced(4, 2.000040123456), priced(5, 80), event("task_complete")]
            report, = self.read(rows)
            self.assertEqual(report["activity"]["cost_usd"], 0.000040123456)
            self.assertEqual(report["activity"]["cost_source"], "metered")
            self.assertEqual(report["activity"]["requests"], {"count": 3})
            self.assertNotIn("NEVER_SEND", json.dumps(report))
            rows[4] = call(4, clipped=clipped)
            legacy, = self.read(rows)
            self.assertNotIn("cost_usd", legacy["activity"])
            self.assertNotIn("cost_source", legacy["activity"])

    def test_cost_is_optional_and_never_uses_a_partial_mixed_malformed_or_unscoped_amount(self):
        rows = self.rows[:3] + [priced(1, 2), call(4, cost=True), priced(2, 2.2), priced(3, 2.4),
                               call(4, False), priced(4, 2.5), event("task_complete")]
        rows[7]["payload"]["item"]["arguments"]["activity"] = {"cost_usd": 91, "cost_source": "provider"}
        for bad in [tick(3), priced(3, 1.5), priced(3, 2.4, "provider"), priced(3, 2.4, "private"),
                    *(priced(3, v) for v in (True, "1", -1, 1000001, None, float("nan"), float("inf")))]:
            report, = self.read(rows[:6] + [bad] + rows[7:])
            self.assertNotIn("cost_usd", report["activity"])
            self.assertNotIn("cost_source", report["activity"])
            self.assertEqual(report["usage"]["total_tokens"], 30)
        for i in (3, 5, 6, 8):
            snapshot = rows[i]["payload"]["info"]["total_token_usage"]
            snapshot.pop("cost_usd")
            snapshot.pop("cost_source")
            if i != 3:
                rows[i]["payload"]["info"]["last_token_usage"]["billed_cost_usd"] = 0 if i == 8 else 0.01
        report, = self.read(rows)
        self.assertEqual(report["activity"]["cost_usd"], 0.02)
        self.assertEqual(report["activity"]["cost_source"], "provider")
        rows[6]["payload"]["turn_id"] = "unrelated"
        self.assertEqual(self.read(rows), [])  # A foreign turn invalidates the entire interval.

    def test_exact_intervals_and_clipped_desktop_receipts(self):
        rows = self.rows[:-1] + [call(8, clipped=True), tick(6), call(8, False), tick(7), event("task_complete")]
        first, second = self.read(rows)
        self.assertEqual(first["usage"], dict(input_tokens=24, cached_tokens=18, output_tokens=6, total_tokens=30))
        self.assertEqual(second["usage"]["total_tokens"], 20)
        self.assertEqual(first["activity"]["requests"], {"count": 3})
        self.assertEqual(first["activity"]["tokens"], {"reasoning": 3})
        self.assertEqual(first["activity"]["model"], MODEL)
        self.assertEqual(first["activity"]["tools"][1]["failures"], 1)
        self.assertEqual([first["run"], second["run"]], [4, 8])
        self.assertNotIn("NEVER_SEND", json.dumps([first, second]))
        self.assertNotIn("cost_usd", second["activity"])

    def test_clipped_monitored_claim_with_verification_contract(self):
        contract = dict(version=1, cases=True, max_checks=50, max_cases=500)
        rows = self.rows.copy()
        current = dict(version=1, cases=True, harness=True, max_checks=50, max_cases=500)
        for fields in [contract, current, dict(reversed(current.items())), dict(current, evidence=True)]:
            rows[4] = call(4, clipped=True, contract=fields)
            self.assertEqual(self.read(rows)[0]['usage']['total_tokens'], 30)
        for fields in [dict(contract, other='unverified'), dict(current, harness=1), dict(current, version=True),
                       dict(current, evidence=1), dict(contract, evidence=True)]:
            rows[4] = call(4, clipped=True, contract=fields)
            self.assertEqual(self.read(rows), [])

    def test_compact_completion_needs_same_monitored_claim_and_detail(self):
        for status, outcome in [('completed', 'pass'), ('failed', 'fail'), ('blocked', 'blocked')]:
            for clipped in [True, False]:
                rows = copy.deepcopy(self.rows)
                rows[4] = call(4, clipped=clipped, contract=dict(meter.CASES, harness=True, evidence=True))
                item = rows[8]['payload']['item']
                item['arguments'].update(format='compact', outcome=outcome)
                item['result']['structuredContent'] = dict(
                    story='item', run=4, status=status, outcome=outcome, station_id='work', failure=None,
                    detail=dict(tool='station_detail', arguments=dict(story='item', kind='completion', id=4)))
                self.assertEqual(self.read(rows), self.read(self.rows))
        for change in [
            lambda a, d, c: a.update(format='full'), lambda a, d, c: a.update(outcome='pass'),
            lambda a, d, c: a.update(fence=3), lambda a, d, c: d.update(run=3),
            lambda a, d, c: d.update(story='other'), lambda a, d, c: d.update(recorded=False),
            lambda a, d, c: d.update(status='pending'), lambda a, d, c: d.update(outcome='pass'),
            lambda a, d, c: d.update(where='outside'), lambda a, d, c: d.update(error='refused'),
            lambda a, d, c: d['detail'].update(tool='other'), lambda a, d, c: d.pop('detail'),
            lambda a, d, c: d['detail']['arguments'].update(id=1),
            lambda a, d, c: d['detail']['arguments'].update(story='other'),
            lambda a, d, c: d['detail']['arguments'].update(kind='brief'),
            lambda a, d, c: c.update(agent_monitoring=False), lambda a, d, c: c.update(where='outside'),
            lambda a, d, c: c.pop('story'),
        ]:
            altered = copy.deepcopy(rows)
            completion = altered[8]['payload']['item']
            change(completion['arguments'], completion['result']['structuredContent'],
                   altered[4]['payload']['item']['result']['structuredContent'])
            self.assertEqual(self.read(altered), [])

    def test_compact_clipped_desktop_receipt_keeps_only_authenticated_counters(self):
        rows = self.rows.copy()
        options = dict(clipped=True, native=True, cost=True,
                       contract=dict(meter.CASES, harness=True, evidence=True))
        rows[4] = call(4, **options)
        expected, = self.read(rows)
        rows[4] = call(4, compact=True, **options)
        part = rows[4]["payload"]["item"]["result"]["content"][0]
        original = part["text"]
        self.assertEqual(self.read(rows), [expected])
        self.assertNotIn("NEVER_SEND", json.dumps(expected))
        rows[4] = call(4, compact=True, desktop=False, **options)
        self.assertEqual(self.read(rows), [])
        rows[4] = call(4, compact=True, **options)
        part = rows[4]["payload"]["item"]["result"]["content"][0]
        for altered in (original.replace('"title":"CodeBook"', '"title":"Another"'),
                        original.replace('"agent_monitoring":true', '"agent_monitoring":false'),
                        original.replace(r'\"brief\":', r'\"notes\":'),
                        original.replace(r'\"run\":4', r'\"run\":4,\"run\":4'),
                        original.replace('"isError":false', '"isError":true'),
                        original.replace('"reporting_version":2', '"reporting_version":true'),
                        original.replace('…200 chars truncated…', '…1 chars truncated……2 chars truncated…')):
            self.assertNotEqual(original, altered)
            part["text"] = altered
            self.assertEqual(self.read(rows), [])

    def test_clipped_receipt_requires_unambiguous_monitoring_and_server_identity(self):
        rows = self.rows.copy()
        rows[4] = call(4, clipped=True, contract=dict(meter.CASES, harness=True))
        part = rows[4]["payload"]["item"]["result"]["content"][0]
        text = part["text"].replace('"agent_monitoring":true,"reporting_version":2',
                                    '"reporting_version":2,"agent_monitoring":true')
        part["text"] = text
        self.assertEqual(self.read(rows)[0]["run"], 4)
        for edit in [text.replace('"title":"CodeBook"', '"title":"Other"'),
                     text.replace('"harness":true', '"harness":false,"harness":true'),
                     text.replace('"isError":false', '"isError":true')]:
            part["text"] = edit
            self.assertEqual(self.read(rows), [])

    def test_clipped_direct_claim_requires_the_native_server_and_complete_contract(self):
        rows = self.rows.copy()
        rows[4] = call(4, desktop=False, clipped=True, native=True, cost=True,
                       contract=dict(meter.CASES, harness=True, evidence=True))
        item = rows[4]["payload"]["item"]
        report, = self.read(rows)
        self.assertEqual(report["usage"]["total_tokens"], 30)
        self.assertEqual(report["activity"]["requests"]["count"], 3)
        self.assertNotIn("NEVER_SEND", json.dumps(report))
        # A direct server can omit connector metadata. Never infer connector identity
        # from the embedded text, or ignore conflicting/invalid metadata.
        for change in [dict(server="codex_apps", connectorId=meter.CONNECTOR, tool="codebook.claim_work"),
                       dict(server="other"), dict(connectorId="other"), dict(status="failed"),
                       dict(arguments={"run": 41}), dict(tool="heartbeat_work")]:
            changed = dict(rows[4], payload=dict(rows[4]["payload"], item=dict(item, **change)))
            self.assertEqual(self.read(rows[:4] + [changed] + rows[5:]), [], change)
        part = item["result"]["content"][0]
        text = part["text"]
        for malformed in [text[:-1] + ',"_meta":null}', text[:-1] + ',"extra":1}',
                          text.replace('"isError":false', '"isError":true'),
                          text.replace('"native_usage_version":1,', ''),
                          text.replace('"agent_monitoring":true', '"agent_monitoring":1'),
                          text.replace('"harness":true', '"harness":false,"harness":true'),
                          text.replace('…200 chars truncated…', '…1 chars truncated……2 chars truncated…')]:
            self.assertNotEqual(text, malformed)
            part["text"] = malformed
            self.assertEqual(self.read(rows), [])
        part["text"] = text
        item["result"].pop("isError")
        self.assertEqual(self.read(rows), [])

    def test_large_hosted_completion_keeps_only_the_native_session_counters(self):
        now = int(time.time())
        with closing(sqlite3.connect(self.home / "state_5.sqlite")) as db, db:
            db.execute("CREATE TABLE threads(id,rollout_path,cwd,updated_at)")
            db.execute("INSERT INTO threads VALUES(?,?,?,?)", (THREAD, str(self.file), str(self.root), now))
        rows = self.rows.copy()
        rows[4] = call(4, clipped=True, contract=dict(meter.CASES, harness=True))
        item = rows[8]["payload"]["item"]
        item["arguments"]["verification"] = dict(harness="agentsmith", commit_sha="a"*40,
            cases=[{"name": "subtotal", "status": "passed"}]*50, checks=[{"type": "tests", "status": "passed"}])
        for order in [item, {"tool": item["tool"], **item}]:
            rows[8]["payload"]["item"] = order
            self.read(rows)
            report, = meter.discover(self.home, [self.root], 1, 1, [])
            self.assertEqual((report["run"], report["fence"], report["activity"]["agent"]), (4, 5, "codex"))
            self.assertEqual(report["usage"], dict(input_tokens=24, cached_tokens=18, output_tokens=6, total_tokens=30))
            self.assertNotIn("subtotal", json.dumps(report))
            self.assertNotIn("work_unit", report)

    def test_unknown_and_explicit_zero_usage_are_distinct(self):
        rows = self.rows[:5] + [self.rows[8], tick(1)]
        self.assertEqual(self.read(rows), [])  # Repeated snapshot, no new measurement.
        info = rows[-1]["payload"]["info"]
        info["last_token_usage"] = tick(0)["payload"]["info"]["total_token_usage"]
        self.assertEqual(self.read(rows)[0]["usage"]["total_tokens"], 0)
        self.assertEqual(self.read(self.rows[:7] + [event("token_count", info=None)] + self.rows[7:]), [])

    def test_cli_and_reused_thread(self):
        rows = self.rows + [event("task_started"), self.rows[2], call(9, desktop=False), tick(6),
                            call(9, False, desktop=False), tick(7)]
        self.assertEqual([a["run"] for a in self.read(rows)], [4, 9])

    def test_reject_unverified_or_ambiguous_usage(self):
        for update in [
            lambda rows: rows[0]["payload"].update(forked_from_id="parent"),
            lambda rows: rows[0]["payload"].update(id="different"),
            lambda rows: rows[4]["payload"]["item"].update(connectorId="unknown"),
            lambda rows: rows[4]["payload"]["item"]["result"]["structuredContent"].update(agent_monitoring=False),
            lambda rows: rows[4]["payload"]["item"]["result"]["structuredContent"].update(reporting_version=1),
            lambda rows: rows[4]["payload"].update(turn_id="other"),
            lambda rows: rows[4]["payload"]["item"].update(status="failed"),
            lambda rows: rows[8]["payload"]["item"]["arguments"].update(fence=9),
            lambda rows: rows[8]["payload"]["item"]["result"].update(isError=True),
            lambda rows: rows[8]["payload"]["item"]["result"]["structuredContent"].update(recorded=False),
            lambda rows: rows[9]["payload"]["info"]["last_token_usage"].update(input_tokens=8.0),
            lambda rows: rows.insert(6, call(9)),
            lambda rows: rows.insert(6, {"type": "turn_context", "payload": dict(turn_id="turn", model="other")}),
            lambda rows: rows.pop(7),
            lambda rows: rows.pop(8),
            lambda rows: rows.insert(7, event("turn_aborted")),
        ]:
            rows = copy.deepcopy(self.rows)
            update(rows)
            self.assertEqual(self.read(rows), [])
        self.assertEqual(self.read(self.rows[:9]), [])
        rows = self.rows[:]
        rows[4] = call(4, clipped=True)
        part = rows[4]["payload"]["item"]["result"]["content"][0]
        part["text"] = part["text"].replace('"agent_monitoring":true', '"agent_monitoring":false')
        self.assertEqual(self.read(rows), [])

    def test_owned_spawn_ignores_copied_history_but_never_inherits_a_parent_claim(self):
        rows = copy.deepcopy(self.rows)
        rows[0]["payload"].update(forked_from_id="parent", timestamp=STAMP,
                                  source={"subagent": {"thread_spawn": {"parent_thread_id": "parent"}}})
        for row in rows[1:]:
            row["timestamp"] = STAMP
        copied = copy.deepcopy(rows[1:])
        for row in copied:
            row["timestamp"] = "2026-12-14T00:00:00Z"
        copied[3] = call(77)
        copied[3]["timestamp"] = "2026-12-14T00:00:00Z"
        self.assertEqual([r["run"] for r in self.read(rows[:1] + copied + rows[1:])], [4])
        self.assertEqual(self.read(rows[:1] + copied + rows[1:4] + rows[5:]), [])
        rows[4]["payload"]["thread_id"] = "parent"
        self.assertEqual(self.read(rows), [])
        rows[4]["payload"]["thread_id"] = THREAD
        rows[0]["payload"]["forked_from_id"] = "different"
        self.assertEqual(self.read(rows), [])

    def test_compressed_rollout_direct_and_stale_index_with_corrupt_and_escape_cases(self):
        self.read(self.rows)
        try:
            from compression import zstd
            encoded = zstd.compress(self.file.read_bytes())
        except ImportError:
            if not shutil.which("zstd"):
                self.skipTest("No Zstandard decoder")
            encoded = subprocess.check_output(["zstd", "-qc", str(self.file)])
        archive = self.file.with_suffix(".jsonl.zst")
        self.file.unlink()
        archive.write_bytes(encoded)
        with closing(sqlite3.connect(self.home / "state_5.sqlite")) as db, db:
            db.execute("CREATE TABLE threads(id,rollout_path,cwd,updated_at)")
            for path in (self.file, archive):
                db.execute("DELETE FROM threads")
                db.execute("INSERT INTO threads VALUES(?,?,?,?)", (THREAD, str(path), str(self.root), int(time.time())))
                db.commit()
                report, = meter.discover(self.home, [self.root], 1, 1, [])
                self.assertEqual(report["usage"]["total_tokens"], 30)
                self.assertNotIn("NEVER_SEND", json.dumps(report))
                self.assertEqual(list(meter.discover(self.home, [self.home / "other"], 1, 1, [])), [])
        archive.write_bytes(encoded[:-1])
        self.assertEqual(list(meter.discover(self.home, [self.root], 1, 1, [])), [])
        if sys.platform != "win32":
            outside = self.home / archive.name
            archive.rename(outside)
            outside.write_bytes(encoded)
            archive.symlink_to(outside)
            self.assertEqual(list(meter.discover(self.home, [self.root], 1, 1, [])), [])

    def test_overlapping_discovery_keeps_newest_receipt_and_cursor(self):
        directory = self.home / "state"
        now = int(time.time())
        reading = dict(run=4, fence=1, measured_at=now, activity={"requests": {"count": 1}})
        newer = dict(reading, activity={"requests": {"count": 2}, "tools": [{"calls": 3}]})
        sent = []

        def send(batch, acknowledge):
            for item in batch:
                sent.append(item)
                acknowledge(item, False)

        def sync():
            return meter.sync(self.home, [self.root], 1, [], directory, send=send)

        def slow_scan(*args):
            # A second process must be able to finish while the first still reads a transcript.
            with patch.object(meter, "discover", return_value=iter([newer])), patch.object(time, "time", return_value=now + 2):
                self.assertEqual(sync(), 0)
            yield reading

        with patch.object(meter, "discover", slow_scan), patch.object(time, "time", return_value=now):
            self.assertEqual(sync(), 0)
        self.assertEqual(sent, [newer])
        with closing(sqlite3.connect(directory / "receipts.sqlite")) as db:
            self.assertEqual(db.execute("SELECT checked FROM cursor").fetchall(), [(now + 2,)])
            self.assertEqual(db.execute("SELECT requests, tool_calls, pending FROM receipt").fetchall(), [(2, 3, None)])

    def test_delivery_retry_reservation_starts_after_slow_discovery(self):
        directory = self.home / "state"
        now = int(time.time())
        clock = [now]
        reading = dict(run=4, fence=1, measured_at=now, activity={"requests": {"count": 1}})

        def slow_scan(*args):
            clock[0] += 120
            yield reading

        with patch.object(meter, "discover", slow_scan), patch.object(time, "time", side_effect=lambda: clock[0]):
            self.assertEqual(meter.sync(self.home, [self.root], 1, [], directory, send=lambda *_: None), 1)
        with closing(sqlite3.connect(directory / "receipts.sqlite")) as db:
            self.assertEqual(db.execute("SELECT retry FROM receipt").fetchone()[0], now + 180)
            self.assertEqual(db.execute("SELECT checked FROM cursor").fetchone()[0], now)

    def test_interrupted_discovery_does_not_advance_cursor_or_publish_partial_scan(self):
        directory = self.home / "state"

        def interrupted(*args):
            yield dict(run=4, fence=1, measured_at=42, activity={"requests": {"count": 1}})
            raise InterruptedError("scan stopped")

        with patch.object(meter, "discover", interrupted), self.assertRaises(InterruptedError):
            meter.sync(self.home, [self.root], 1, [], directory, send=Mock(side_effect=AssertionError))
        with closing(sqlite3.connect(directory / "receipts.sqlite")) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM cursor").fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT count(*) FROM receipt").fetchone()[0], 0)

    def test_scoped_sync_retries_and_keeps_receipts_private(self):
        self.read(self.rows)
        now = int(time.time())
        with closing(sqlite3.connect(self.home / "state_5.sqlite")) as db, db:
            db.execute("CREATE TABLE threads(id,rollout_path,cwd,updated_at)")
            db.execute("INSERT INTO threads VALUES(?,?,?,?)", (THREAD, str(self.file), str(self.root), now))
        attempts = []
        def send(batch, ack):
            attempts.append(batch)
            if len(attempts) > 1:
                ack(batch[0], False)
        def sync(roots, since=1):
            return meter.sync(self.home, roots, since, [], self.home / "state", send=send)
        with patch("builtins.print"), patch("codex_usage.time.time", return_value=1797328800) as clock:
            self.assertEqual(sync([self.home / "elsewhere"]), 0)
            self.assertEqual(sync([self.root], 1797328799), 0)
            self.assertFalse(attempts)
            self.assertEqual(sync([self.root]), 1)
            self.assertEqual(sync([self.root]), 1)
            self.assertEqual(len(attempts), 1)
            clock.return_value += 120
            self.assertEqual(sync([self.root]), 0)
            self.assertEqual(sync([self.root]), 0)
            self.assertEqual(len(attempts), 2)
            self.assertEqual(attempts[0], attempts[1])
        self.assertNotIn(b"NEVER_SEND", (self.home / "state/receipts.sqlite").read_bytes())

    def test_transport_calls_only_native_meter_and_requires_matching_receipt(self):
        factory, ack = Mock(), Mock()
        host = factory.return_value
        host.tool.side_effect = [dict(recorded=True, run=7), dict(recorded=True, run=5, duplicate=True)]
        meter.deliver([{"run": 4}, {"run": 5}], ack, {"Host": factory, "Hold": RuntimeError})
        self.assertEqual([c.args for c in host.tool.call_args_list], [("report_native_usage",)] * 2)
        ack.assert_called_once_with({"run": 5}, True)
        host.close.assert_called_once()

    def local_watch(self):
        # Stand in for the app server transport, including clients that invoke
        # Host.call directly and then print only part of its full reply.
        manager = runpy.run_path(str(Path(meter.__file__).with_name("codex-manager.py")))["Host"]
        host = manager.__new__(manager)
        host.observer, host.serial, host.answers, host.send = "observer", 0, queue.Queue(), lambda message: None
        state = self.home / ".local/state/codebook/codex-usage"
        runtime = self.home / ".local/share/codebook/codex-usage"
        plist = self.home / "Library/LaunchAgents" / (macos.LABEL + ".plist")
        plist.parent.mkdir(parents=True)
        codex = self.home / ".codex"
        self.file = codex / "sessions" / self.file.name
        self.file.parent.mkdir(parents=True)
        with closing(sqlite3.connect(codex / "state_5.sqlite")) as db, db:
            db.execute("CREATE TABLE threads(id,rollout_path,cwd,updated_at)")
            db.execute("INSERT INTO threads VALUES(?,?,?,?)", (THREAD, str(self.file), str(self.root), int(time.time())))

        def watch(root):
            spec = macos.config("/python3", runtime / "codex_usage.py", "/codex", [root], 1)
            plist.write_bytes(plistlib.dumps(spec))

        def dispatch(command, tool, arguments, receipt):
            result = {"isError": False, "structuredContent": receipt}
            host.answers.put({"id": host.serial + 1, "result": result})
            params = dict(server="codebook", threadId=host.observer, tool=tool, arguments=arguments)
            with patch.object(Path, "home", return_value=self.home), patch.dict(os.environ, {
                    "CODEX_THREAD_ID": THREAD, "CODEX_TOOL_CALL_ID": command}):
                self.assertEqual(host.call("mcpServer/tool/call", params), result)

        return state, watch, dispatch

    def test_local_host_records_only_confirmed_commands_in_approved_threads(self):
        state, watch, dispatch = self.local_watch()
        start, end = ["exec-" + str(i) * 8 + "-1234-1234-1234-123456789012" for i in (1, 2)]

        def send(command, claim, **changes):
            item = call(400, claim, desktop=False)["payload"]["item"]
            receipt = item["result"]["structuredContent"]
            dispatch(command, item["tool"], item["arguments"], {**receipt, **changes})

        send(start, True)
        watch(self.home / "elsewhere")
        send(start, True)
        watch(self.root)
        send(start, True, agent_monitoring=False)
        self.assertFalse((state / "commands.sqlite").exists())
        send(start, True, activity_cost_source=True)
        send(end, False, recorded=False)
        self.assertEqual(len(command_receipts.markers(state, THREAD)), 1)
        send(end, False)
        self.assertFalse(command_receipts.markers(state, "other"))
        raw = (state / "commands.sqlite").read_bytes()
        for secret in (b"NEVER_SEND", THREAD.encode(), start.encode(), b'"story":"item"'):
            self.assertNotIn(secret, raw)

        def replay(rows):
            self.file.write_text("".join(json.dumps(r) + "\n" for r in rows))
            return list(meter.reports(self.file, THREAD, roots=[self.root], markers=command_receipts.markers(state, THREAD)))

        rows = copy.deepcopy(self.rows)
        for index, n in ((3, 1), (5, 2), (7, 3), (9, 4)):
            rows[index] = priced(n, 1, "provider")
        for index, command in ((4, start), (8, end)):
            rows[index] = event("item_completed", item=dict(type="CommandExecution", id=command, status="completed",
                                                          exit_code=0, command="NEVER_SEND", aggregated_output="NEVER_SEND"))
        self.assertEqual(self.read(rows), [])
        report, = replay(rows)
        self.assertEqual((report["run"], report["fence"], report["usage"]["total_tokens"]), (400, 5, 30))
        self.assertEqual(report["activity"]["cost_usd"], 0)
        self.assertEqual(report["activity"]["cost_source"], "provider")
        self.assertNotIn("NEVER_SEND", json.dumps(report))
        self.assertEqual(replay(rows[:6] + [event("task_complete"), event("task_started")] + rows[6:]), [])
        rows[8]["payload"]["item"]["exit_code"] = 1
        self.assertEqual(replay(rows), [])
        rows[8]["payload"]["item"]["exit_code"] = 0
        send(end, False)
        self.assertEqual(replay(rows), [])

    def test_macos_host_extends_only_its_watched_claim_through_an_interrupted_command_turn(self):
        state, watch, dispatch = self.local_watch()
        watch(self.root)
        start, renew = ["exec-" + str(i) * 8 + "-1234-1234-1234-123456789012" for i in (1, 2)]
        lease = dict(fence=5, expires_at="2026-12-15T01:02:30Z")
        dispatch(start, "claim_work", dict(run=4), dict(
            run=4, where="here", story="item", agent_monitoring=True, reporting_version=2,
            native_usage_version=1, activity_cost_source=True, lease=lease))
        before = command_receipts.markers(state, THREAD)
        dispatch(renew, "heartbeat_work", dict(run=4, fence=5),
                 dict(run=4, lease=dict(fence=5, expires_at="2026-12-15T01:03:30Z")))
        after = command_receipts.markers(state, THREAD)

        def command(identifier):
            return event("item_completed", item=dict(
                type="CommandExecution", id=identifier, status="completed", exit_code=0))

        late = priced(4, 0.4)
        late["timestamp"] = "2026-12-15T01:03:00Z"
        self.read(self.rows[:3] + [priced(1, 0.1), command(start), priced(2, 0.2), command(renew),
                                  priced(3, 0.3), late, event("turn_aborted")])
        early, = meter.reports(self.file, THREAD, roots=[self.root], markers=before)
        report, = meter.reports(self.file, THREAD, roots=[self.root], markers=after)
        self.assertEqual(early["usage"]["total_tokens"], 20)
        self.assertEqual((early["activity"]["cost_usd"], report["activity"]["cost_usd"]), (0.2, 0.3))
        self.assertEqual(report["usage"], dict(input_tokens=24, cached_tokens=18, output_tokens=6, total_tokens=30))
        self.assertEqual(report["activity"]["requests"], {"count": 3})
        self.assertEqual(report["measured_at"], meter.native_usage.unix_ms(late["timestamp"]))
        self.assertEqual(list(meter.reports(self.file, THREAD, roots=[self.home / "elsewhere"], markers=after)), [])

    @patch("codex_usage.time.time", return_value=1797328800)
    def test_interrupted_command_replays_once_under_the_thread_workspace(self, clock):
        state, watch, dispatch = self.local_watch()
        checkout = self.home / "worktrees" / "station"
        checkout.mkdir(parents=True)
        command = "exec-" + THREAD
        claim = call(4, native=True, cost=True)["payload"]["item"]["result"]["structuredContent"]
        with patch("os.getcwd", return_value=str(checkout)):
            watch(checkout)
            dispatch(command, "claim_work", dict(run=4), claim)
            self.assertFalse(command_receipts.markers(state, THREAD))
            watch(self.root)
            dispatch(command, "claim_work", dict(run=4), claim)

        item = dict(type="CommandExecution", id=command, cwd=str(checkout), status="completed", exit_code=0)
        rows = self.rows[:3] + [priced(1, 1), event("item_completed", item=item), priced(2, 1.1), event("turn_aborted")]
        sent = []

        def send(batch, ack):
            sent.extend(batch)
            ack(batch[0], False)

        def sync(root, preview=False):
            with patch("builtins.print") as output:
                self.assertEqual(meter.sync(self.home / ".codex", [root], 1, [4], state, preview=preview, send=send), 0)
            return [json.loads(line.args[0]) for line in output.call_args_list]

        # The index and session must each be in scope, even with a valid command marker.
        self.read([dict(type="session_meta", payload=dict(id=THREAD, cwd=str(checkout)))] + rows[1:])
        self.assertEqual(sync(checkout, preview=True), [])
        self.assertEqual(sync(self.root, preview=True), [])
        self.read(rows)
        sync(checkout)
        report, = sync(self.root, preview=True)
        self.assertFalse(sent)
        self.assertEqual((report["run"], report["fence"], report["usage"]["total_tokens"]), (4, 5, 10))
        self.assertEqual(report["activity"]["cost_usd"], 0.1)
        self.assertNotIn(str(self.home), json.dumps(report))
        sync(self.root)
        self.assertEqual(sent, [report])
        clock.return_value += 90
        sync(self.root)
        self.assertEqual(sent, [report])

    def interrupted_tools(self, desktop=True):
        name = "mcp__codex_apps__codebook.claim_work" if desktop else "mcp__codebook__claim_work"
        return [dict(name=name, calls=1, failures=0, denied=0), dict(name="shell", calls=1, failures=1, denied=0)]

    def test_interrupted_command_and_clipped_station_retry_only_confirmed_requests(self):
        rows = self.rows[:8]
        for desktop in (False, True):
            rows[4] = call(4, desktop=desktop, clipped=desktop, native=True)
            self.assertEqual(self.read(rows[:5]), [])
            report, = self.read(rows)
            self.assertEqual(report["usage"], dict(input_tokens=16, output_tokens=4, cached_tokens=12, total_tokens=20))
            self.assertEqual(report["activity"], dict(agent="codex", model=MODEL, requests={"count": 2}, turns=1,
                                                       tokens={"reasoning": 2}, tools=self.interrupted_tools(desktop)))
            self.assertEqual(self.read(rows + [event("turn_aborted"), event("task_started"), tick(4)]), [report])
            self.assertEqual(self.read(rows + [event("token_count", info=None)]), [])
            late = tick(4)
            late["timestamp"] = "2026-12-15T02:05:00Z"
            self.assertEqual(self.read(rows + [late]), [report])
            self.assertEqual(self.read(rows + [call(5)]), [])
        command = "exec-" + THREAD
        rows[4] = event("item_completed", item=dict(type="CommandExecution", id=command, status="completed", exit_code=0))
        self.read(rows)
        markers = {command_receipts.digest(command): ("claim_work", 4, 5, report["measured_at"] + 5000)}
        report["activity"]["tools"] = [dict(name="shell", calls=2, failures=1, denied=0)]
        self.assertEqual(list(meter.reports(self.file, THREAD, markers=markers)), [report])

    @patch("codex_usage.time.time", return_value=1797328800)
    def test_interrupted_codex_handoff_retries_then_sends_its_latest_total(self, clock):
        rows = self.rows[:8]
        rows[4] = call(4, native=True)
        aborted = dict(event("turn_aborted"), timestamp="2026-12-15T01:02:05.000Z")
        self.read(rows + [aborted])
        with closing(sqlite3.connect(self.home / "state_5.sqlite")) as db, db:
            db.execute("CREATE TABLE threads(id,rollout_path,cwd,updated_at)")
            db.execute("INSERT INTO threads VALUES(?,?,?,?)", (THREAD, str(self.file), str(self.root), clock.return_value))

        sent = []
        def sync(received):
            def send(batch, ack):
                sent.extend(batch)
                if received:
                    ack(batch[0], False)
            with patch("builtins.print"):
                pending = meter.sync(self.home, [self.root], 1, [], self.home / "state", send=send)
            clock.return_value += 80
            return pending

        self.assertEqual(sync(False), 1)
        self.assertEqual(sync(False), 1)
        # The interrupted rollout gains one more confirmed reading before the abort, never a completion.
        self.read(rows + [dict(tick(4), timestamp="2026-12-15T01:02:04.000Z"), aborted])
        self.assertEqual(sync(True), 0)
        self.assertEqual(sync(True), 0)

        # These are the Codex deliveries replayed in native-usage.test.tsx.
        first = dict(run=4, fence=5, measured_at=1797296523001,
                     usage=dict(input_tokens=16, cached_tokens=12, output_tokens=4, total_tokens=20),
                     activity=dict(agent="codex", model=MODEL, turns=1, requests={"count": 2}, tokens={"reasoning": 2}))
        latest = dict(run=4, fence=5, measured_at=1797296524000,
                      usage=dict(input_tokens=24, cached_tokens=18, output_tokens=6, total_tokens=30),
                      activity=dict(agent="codex", model=MODEL, turns=1, requests={"count": 3}, tokens={"reasoning": 3}))
        for reading in (first, latest):
            reading["activity"]["tools"] = self.interrupted_tools()
        self.assertEqual(sent, [first, first, latest])

    def test_native_tools_at_each_checkpoint_and_completion(self):
        for desktop in (False, True):
            claim = call(4, desktop=desktop, native=True)
            done = call(4, False, desktop=desktop)
            denied = event("item_completed", item=dict(type="DynamicToolCall", tool="review",
                           status="denied", arguments={"source": "NEVER_SEND"}))
            secret = event("item_completed", item=dict(type="DynamicToolCall", tool="not a safe name", status="failed"))
            unsafe = event("item_completed", item=dict(type="DynamicToolCall", tool="evb_" + "x" * 16))
            rows = self.rows[:4] + [claim, tick(2), self.rows[6], denied, secret, unsafe, tick(3)]
            partial, = self.read(rows)
            self.assertEqual(partial["activity"]["tools"][:2], self.interrupted_tools(desktop))
            self.assertEqual(len(partial["activity"]["tools"]), 3)
            self.assertEqual(self.read(rows + [event("turn_aborted")]), [partial])
            stopped, = self.read(rows + [done])
            self.assertEqual(stopped["usage"], partial["usage"])
            final, = self.read(rows + [done, tick(4)])
            self.assertEqual(self.read(rows + [done, tick(4), tick(5), event("task_complete")]), [final])
            counts = final["activity"]["tools"]
            self.assertEqual(stopped["activity"]["tools"], counts)
            self.assertEqual(sum(x["calls"] for x in counts), 4)
            self.assertEqual(counts[1:3], [dict(name="shell", calls=1, failures=1, denied=0),
                                          dict(name="review", calls=1, failures=0, denied=1)])
            self.assertTrue(counts[0]["name"].endswith("claim_work"))
            self.assertTrue(counts[-1]["name"].endswith("complete_work"))
            self.assertNotIn("NEVER_SEND", json.dumps(final))
            self.assertNotIn("not a safe name", json.dumps(final))
            self.assertNotIn("evb_", json.dumps(final))
            self.assertNotIn("mcp_servers", final["activity"])

    def test_native_tools_exclude_unrelated_turns_and_new_fences(self):
        rows = self.rows[:8]
        rows[4] = call(4, native=True)
        outside = event("item_completed", item=dict(type="WebSearch", status="completed"))
        resume = [event("turn_aborted"), event("task_started"), self.rows[2], outside, tick(4), call(4, False), tick(5)]
        replacement = call(4, native=True)
        replacement["payload"]["item"]["result"]["structuredContent"]["lease"]["fence"] = 6
        before, final, new = self.read(rows + resume + [replacement, tick(6)])
        self.assertEqual(before["activity"]["tools"], self.interrupted_tools())
        self.assertEqual(new["activity"]["tools"], self.interrupted_tools()[:1])
        self.assertEqual([tool["name"].split(".")[-1] for tool in final["activity"]["tools"]],
                         ["claim_work", "shell", "complete_work"])
        self.assertEqual(final["activity"]["requests"], {"count": 3})

    @patch("codex_usage.time.time", return_value=1797328800)
    def test_tool_after_last_token_survives_abort_retry_and_restart(self, clock):
        rows = self.rows[:6]
        rows[4] = call(4, native=True)
        self.read(rows)
        with closing(sqlite3.connect(self.home / "state_5.sqlite")) as db, db:
            db.execute("CREATE TABLE threads(id,rollout_path,cwd,updated_at)")
            db.execute("INSERT INTO threads VALUES(?,?,?,?)", (THREAD, str(self.file), str(self.root), 1797328800))
        sent = []
        def sync(online=True):
            def deliver(batch, ack):
                for report in batch:
                    sent.append(report)
                    if online:
                        ack(report, False)
            return meter.sync(self.home, [self.root], 1, [], self.home / "state", send=deliver)
        self.assertEqual(sync(), 0)
        rows += [self.rows[6], event("turn_aborted")]
        self.read(rows)
        self.assertEqual(sync(False), 1)
        self.assertEqual(sent[1]["usage"], sent[0]["usage"])
        self.assertEqual(sent[1]["measured_at"], sent[0]["measured_at"])
        self.assertEqual(sent[1]["activity"]["tools"], self.interrupted_tools())
        self.file.unlink()
        clock.return_value += 90
        self.assertEqual(sync(), 0)
        self.assertEqual(sent[1], sent[2])
        self.read(rows)
        self.assertEqual(sync(), 0)
        self.assertEqual(len(sent), 3)

    @patch("codex_usage.time.time", return_value=1797328800)
    def test_upgrade_keeps_acknowledged_history_closed_and_enriches_pending(self, clock):
        rows = self.rows[:8]
        rows[4] = call(4, native=True)
        record, = self.read(rows)
        old = copy.deepcopy(record)
        del old["activity"]["tools"]
        for acknowledged in (False, True):
            directory = self.home / str(acknowledged)
            directory.mkdir()
            with closing(sqlite3.connect(directory / "receipts.sqlite")) as db, db:
                db.execute("CREATE TABLE receipt(scope TEXT,run INTEGER,fence INTEGER,created INTEGER,pending TEXT,"
                           "attempts INTEGER DEFAULT 0,retry INTEGER DEFAULT 0, measured_at INTEGER,requests INTEGER,"
                           "PRIMARY KEY(scope,run,fence))")
                scope = meter.hashlib.sha256(json.dumps([[str(self.root)], 1, []]).encode()).hexdigest()
                db.execute("INSERT INTO receipt VALUES(?,4,5,?,?,0,0,?,2)",
                           (scope, int(clock()), None if acknowledged else json.dumps(old), old["measured_at"]))
            sent = []
            def deliver(batch, ack):
                sent.extend(batch)
                for report in batch:
                    ack(report, False)
            with patch.object(meter, "discover", return_value=[record]):
                for _ in range(2):
                    self.assertEqual(meter.sync(self.home, [self.root], 1, [], directory, send=deliver), 0)
            self.assertEqual(sent, [] if acknowledged else [record])

    def test_supervisor_uses_existing_counts_without_adding_rollout_again(self):
        rows = self.rows[:4] + [self.rows[6], tick(2), event("turn_aborted")]
        self.read(rows)
        tools = self.interrupted_tools()[1:]
        activity = dict(agent="codex", tools=copy.deepcopy(tools))
        usage = meter.native_usage.turn_usage(self.file, THREAD, "turn", activity, True,
                                             attempt={"expires": meter.native_usage.unix_ms(STAMP) + 5000})
        self.assertIsNotNone(usage)
        self.assertEqual(activity["tools"], tools)

    def test_no_tools_outside_lease_or_from_another_thread(self):
        rows = self.rows[:6]
        rows[4] = call(4, native=True)
        other = event("item_completed", item=dict(type="WebSearch"))
        other["payload"]["thread_id"] = "other"
        late = dict(self.rows[6], timestamp="2026-12-15T03:00:00Z")
        before = dict(self.rows[6], timestamp="2026-12-15T00:00:00Z")
        report, = self.read(rows + [other, before, late, event("turn_aborted")])
        self.assertEqual(report["activity"]["tools"], self.interrupted_tools()[:1])

    def test_resumed_attempt_supersedes_its_receipt_and_keeps_replacement_separate(self):
        rows = self.rows[:8]
        rows[4] = call(4, native=True)
        prefix, = self.read(rows)
        resume = [event("turn_aborted"), event("task_started"), self.rows[2], tick(4), call(4, False), tick(5)]
        replacement = call(4, native=True)
        replacement["payload"]["item"]["result"]["structuredContent"]["lease"]["fence"] = 6
        before, final, extra = self.read(rows + resume + [replacement, tick(6)])
        self.assertEqual(before, prefix)
        self.assertGreater(final["measured_at"], prefix["measured_at"])
        self.assertEqual((final["usage"]["total_tokens"], extra["usage"]["total_tokens"]), (30, 10))
        self.assertEqual(extra["fence"], 6)

    def test_resumed_price_skips_unrelated_turns_and_keeps_cumulative_attempts_separate(self):
        rows = self.rows[:3] + [priced(1, 10), call(4, native=True, cost=True), priced(2, 10.15),
                               event("turn_aborted"), event("task_started"), self.rows[2], priced(3, 80),
                               call(4, False), priced(4, 80.25), call(5, native=True, cost=True), priced(5, 80.3)]
        reports = self.read(rows)
        self.assertEqual([(r["run"], r["usage"]["total_tokens"], r["activity"]["cost_usd"]) for r in reports],
                         [(4, 10, 0.15), (4, 20, 0.4), (5, 10, 0.05)])
        rows[-3] = priced(4, 80.25, "provider")
        _, resumed, _ = self.read(rows)
        self.assertEqual(resumed["usage"]["total_tokens"], 20)
        self.assertNotIn("cost_usd", resumed["activity"])

    def test_pending_measurement_survives_restart_and_slow_ack_cannot_delete_later_snapshot(self):
        self.rows[4] = call(4, native=True)
        self.read(self.rows[:8])
        with closing(sqlite3.connect(self.home / "state_5.sqlite")) as db, db:
            db.execute("CREATE TABLE threads(id,rollout_path,cwd,updated_at)")
            db.execute("INSERT INTO threads VALUES(?,?,?,?)", (THREAD, str(self.file), str(self.root), 1797328800))
        attempts = []
        def sync(send):
            return meter.sync(self.home, [self.root], 1, [], self.home / "state", send=send)
        def outage(batch, ack):
            attempts.extend(batch)
        def delayed(batch, ack):
            self.assertEqual(batch, attempts)
            self.read(self.rows)
            self.assertEqual(sync(outage), 1)
            ack(batch[0], True)
        with patch("builtins.print"), patch("codex_usage.time.time", return_value=1797328800) as clock:
            self.assertEqual(sync(outage), 1)
            clock.return_value += 80
            self.assertEqual(sync(delayed), 1)
            self.assertEqual([r["usage"]["total_tokens"] for r in attempts], [20, 30])
            clock.return_value += 80
            self.assertEqual(sync(lambda batch, ack: ack(batch[0], False)), 0)
            self.assertEqual(sync(outage), 0)
            self.assertEqual(len(attempts), 2)

    def test_supervisor_replays_interrupted_turn_in_existing_queue_and_skips_unmonitored_claims(self):
        manager_type = runpy.run_path(str(Path(meter.__file__).with_name("codex-manager.py")))["Manager"]
        manager = manager_type(self.home, {"cwd": str(self.root)}, None)
        worker = dict(thread=THREAD, run=4, native_fence=5, native_usage_version=1, reporting_version=2,
                      expires=meter.native_usage.unix_ms(STAMP) + 20000, agent_monitoring=False)
        turn = {"id": "turn", "status": "interrupted", "items": []}
        manager.queue_usage(worker, turn)
        self.assertFalse(manager.state.get("usage_pending"))
        worker.update(agent_monitoring=True, activity_cost_source=True, turn="turn")
        (self.home / "status.json").write_text(json.dumps({"workers": {"worker": worker}, "notices": {}}))
        manager = manager_type(self.home, {"cwd": str(self.root)}, None)
        manager.recover_usage()
        entry, = manager.state["usage_pending"].values()
        self.read(self.rows[:3] + [priced(1, 0.25), priced(2, 0.45), self.rows[6], event("turn_aborted")])
        host = Mock()
        host.call.return_value = {"thread": {"id": THREAD, "path": str(self.file)}}
        host.tool.side_effect = [OSError(), dict(recorded=True, run=4)]
        with patch.dict(manager.deliver_usage.__globals__, {"Host": lambda cwd: host}):
            manager.deliver_usage(entry)
            retry = json.loads(json.dumps(manager.usage_results.get_nowait()))
            self.file.unlink()
            manager.deliver_usage(retry)
        first, second = host.tool.call_args_list
        self.assertEqual(first, second)
        self.assertEqual(first.kwargs["activity"]["tools"], self.interrupted_tools()[1:])
        self.assertEqual(first.args, ("report_native_usage",))
        self.assertEqual(first.kwargs["measured_at"], meter.native_usage.unix_ms(STAMP))
        self.assertEqual(first.kwargs["usage"]["total_tokens"], 20)
        self.assertEqual(first.kwargs["activity"]["cost_usd"], 0.45)
        self.assertEqual(first.kwargs["activity"]["cost_source"], "metered")
        self.assertEqual(first.kwargs["activity"]["tokens"], {"reasoning": 2})
        self.assertTrue(manager.usage_results.get_nowait()["delivered"])

    def test_timer_uses_literal_paths_and_an_explicit_start(self):
        spec = macos.config("/bin/python3", "/my dir/plugin.py", "/cli path/codex", ["/my checkout"], 100)
        self.assertEqual(spec["ProgramArguments"][-5:], ["sync", "--since", "100", "--root", "/my checkout"])
        self.assertEqual(spec["StartInterval"], 90)


if __name__ == "__main__":
    unittest.main()
