"""Clipped claims from the direct CodeBook server, with synthetic rollouts and a delivery stand-in."""
from contextlib import closing
import hashlib
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import codex_usage as meter

THREAD = "12345678-1234-1234-1234-123456789012"
STAMP = "2026-12-15T01:02:03.000Z"
NOW = 1797328800
IDENTITY = {"io.modelcontextprotocol/serverInfo": {"name": "codebook", "title": "CodeBook", "version": "1.0.0"}}
CLIP = "…54321 chars truncated…"
SUFFIX = (',"activity_cost_source":true,"native_usage_version":1,"agent_monitoring":true,"reporting_version":2,'
          '"verification_contract":{"version":1,"evidence":true,"cases":true,"harness":true,'
          '"max_checks":50,"max_cases":500}},"isError":false}')


def event(kind, **args):
    return {"type": "event_msg", "timestamp": STAMP, "payload": dict(type=kind, thread_id=THREAD, turn_id="turn", **args)}


def tick(n):
    def usage(v):
        return dict(input_tokens=8*v, cached_input_tokens=6*v, output_tokens=2*v, reasoning_output_tokens=v, total_tokens=10*v)
    return event("token_count", info={"total_token_usage": usage(n), "last_token_usage": usage(1)})


def clipped(meta=None):
    """The reported envelope: governance first, clipped within the brief, no _meta unless given."""
    claim = dict(governance=dict(repository="example/shop", actions=[]), run=4, story="item", where="here",
                 lease=dict(fence=5, expires_at="2026-12-15T02:00:00.000Z", seconds=900),
                 deadline_at="2026-12-16T01:00:00.000Z", brief=dict(title="NEVER_SEND", notes="NEVER_SEND"), next="NEVER_SEND",
                 activity_cost_source=True, native_usage_version=1, agent_monitoring=True, reporting_version=2,
                 verification_contract=dict(version=1, evidence=True, cases=True, harness=True, max_checks=50, max_cases=500))
    envelope = dict(content=[dict(type="text", text=json.dumps(claim, indent=2))], structuredContent=claim, isError=False)
    if meta is not None:
        envelope["_meta"] = meta
    text = json.dumps(envelope, separators=(",", ":"))
    return text[:text.index("NEVER_SEND") + 5] + CLIP + text[text.rindex("NEVER_SEND") + 5:]


def claim(text, **changes):
    return event("item_completed", item=dict(dict(
        type="McpToolCall", server="codebook", tool="claim_work", status="completed", arguments=dict(run=4),
        result=dict(content=[dict(type="text", text=text)], isError=False)), **changes))


HOSTED = dict(server="codex_apps", tool="codebook.claim_work", connectorId=meter.CONNECTOR)


class ClippedClaimTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.root = self.home / "workspace"
        self.file = self.home / "sessions" / ("rollout-" + THREAD + ".jsonl")
        self.file.parent.mkdir()

    def read(self, row):
        rows = [{"type": "session_meta", "payload": {"id": THREAD, "cwd": str(self.root)}}, event("task_started"),
                {"type": "turn_context", "payload": dict(turn_id="turn", model="example-model")},
                tick(1), row, tick(2), tick(3), event("turn_aborted"), tick(4)]
        self.file.write_text("".join(json.dumps(r) + "\n" for r in rows))
        return list(meter.reports(self.file, THREAD))

    def test_interrupted_direct_claim_keeps_its_confirmed_tokens(self):
        text = clipped()
        self.assertTrue(text.endswith(SUFFIX))
        report, = self.read(claim(text))
        self.assertEqual((report["run"], report["fence"]), (4, 5))
        self.assertEqual(report["usage"], dict(input_tokens=16, cached_tokens=12, output_tokens=4, total_tokens=20))
        self.assertEqual(report["activity"]["requests"], {"count": 2})
        self.assertNotIn("NEVER", json.dumps(report))
        self.assertEqual(self.read(claim(clipped(IDENTITY))), [report])

    def test_request_log_requires_the_exact_native_contract(self):
        marker = '"native_usage_version":1,'
        logged = marker + '"request_log":true,'
        for meta, source in ((None, {}), (IDENTITY, HOSTED)):
            text = clipped(meta)
            self.assertEqual(self.read(claim(text.replace(marker, logged), **source)),
                             self.read(claim(text, **source)))
            for bad in ('"request_log":true,', marker + '"request_log":1,', marker + '"request_log":"true",',
                        marker + '"request_log":false,', logged + '"request_log":true,', logged + '"extra":true,'):
                with self.subTest(source=source, bad=bad):
                    self.assertEqual(self.read(claim(text.replace(marker, bad), **source)), [])

    def test_hosted_claim_still_requires_its_server_identity(self):
        self.assertEqual(len(self.read(claim(clipped(IDENTITY), **HOSTED))), 1)
        self.assertEqual(self.read(claim(clipped(), **HOSTED)), [])
        self.assertEqual(self.read(claim(clipped(IDENTITY), **dict(HOSTED, connectorId="other"))), [])

    def test_unexpected_identity_is_refused_for_both_sources(self):
        server = IDENTITY["io.modelcontextprotocol/serverInfo"]
        bad = [{}, [], "codebook", {"io.modelcontextprotocol/serverInfo": None},
               *({"io.modelcontextprotocol/serverInfo": dict(server, **c)}
                 for c in (dict(name="other"), dict(title="Other"), dict(version="latest")))]
        for source in ({}, HOSTED):
            for meta in bad:
                with self.subTest(source=source, meta=meta):
                    self.assertEqual(self.read(claim(clipped(meta), **source)), [])
            self.assertEqual(self.read(claim(clipped()[:-1] + ',"_meta":null}', **source)), [])

    def test_failed_or_untrusted_direct_call_is_refused(self):
        text = clipped()
        for change in (dict(server="other"), dict(server="codebook2"), dict(server=None), dict(status="failed"),
                       dict(error="refused"), dict(tool="read_file"), dict(arguments=dict(run=9)),
                       dict(result=dict(content=[dict(type="text", text=text)], isError=True)),
                       dict(result=dict(content=[dict(type="text", text=text)] * 2, isError=False))):
            with self.subTest(change=list(change)):
                self.assertEqual(self.read(claim(text, **change)), [])

    def test_ambiguous_or_unmonitored_direct_claim_is_refused(self):
        text = clipped()
        for old, new in [
            (CLIP, CLIP + "x" + CLIP), (CLIP, ""), ('"isError":false}', '"isError":true}'),
            ('"isError":false}', '"isError":0}'), ('"isError":false}', '"isError":false,"isError":false}'),
            ('"isError":false}', '"isError":false,"other":1}'), ('"isError":false}', '"isError":false'),
            (',"isError":false}', "}"), ('"agent_monitoring":true', '"agent_monitoring":false'),
            ('"agent_monitoring":true,', ""), ('"reporting_version":2', '"reporting_version":1'),
            ('"native_usage_version":1', '"native_usage_version":true'),
            ('"agent_monitoring":true', '"agent_monitoring":false,"agent_monitoring":true'),
            ('"harness":true', '"harness":1'), (r'\"run\": 4', r'\"run\": 9'),
            (r'\"run\": 4', r'\"run\": 9,\n  \"run\": 4'), (r'\"where\": \"here\"', r'\"where\": \"outside\"'),
            (r',\n  \"brief\":', r',\n  \"other\":'), (r'\"fence\": 5', r'\"fence\": 0'),
        ]:
            with self.subTest(old=old, new=new):
                self.assertIn(old, text)
                self.assertEqual(self.read(claim(text.replace(old, new))), [])

    def index(self, updated):
        with closing(sqlite3.connect(self.home / "state_5.sqlite")) as db, db:
            db.execute("CREATE TABLE threads(id,rollout_path,cwd,updated_at)")
            db.execute("INSERT INTO threads VALUES(?,?,?,?)", (THREAD, str(self.file), str(self.root), updated))

    def sync(self, since=1, roots=None):
        sent = []

        def send(batch, acknowledge):
            for report in batch:
                sent.append(report)
                acknowledge(report, False)
        with patch("builtins.print"), patch("codex_usage.time.time", return_value=NOW):
            self.assertEqual(meter.sync(self.home, roots or [self.root], since, [], self.home / "state", send=send), 0)
        return sent

    def old_cursor(self, since=1):
        """Leave the journal as 0.68.1 does after it checked and skipped this session."""
        scope = hashlib.sha256(json.dumps([[str(self.root)], since, []]).encode()).hexdigest()
        with closing(sqlite3.connect(self.home / "state/receipts.sqlite")) as db, db:
            db.execute("DELETE FROM cursor")
            db.execute("INSERT INTO cursor VALUES(?,?)", (scope + ":native-v2", NOW))

    def journal(self):
        with closing(sqlite3.connect(self.home / "state/receipts.sqlite")) as db:
            return db.execute("SELECT * FROM receipt").fetchall()

    def test_upgrade_recovers_a_skipped_session_once(self):
        report, = self.read(claim(clipped().replace('"agent_monitoring":', '"request_log":true,"agent_monitoring":')))
        self.index(NOW - 3600)
        with patch.object(meter, "discover", return_value=[]):
            self.assertEqual(self.sync(), [])
        self.old_cursor()
        self.assertEqual(self.sync(), [report])
        with patch.object(meter, "discover", wraps=meter.discover) as discover:
            self.assertEqual(self.sync(), [])
        self.assertEqual(discover.call_args.args[3], NOW - 300)  # Back to the usual incremental scan.

    def test_upgrade_leaves_an_acknowledged_receipt_unchanged(self):
        self.read(claim(clipped(IDENTITY)))
        self.index(NOW - 3600)
        self.assertEqual(len(self.sync()), 1)
        before = self.journal()
        self.old_cursor()
        self.assertEqual(self.sync(), [])
        self.assertEqual(self.journal(), before)
        self.assertIsNone(before[0][4])

    def test_recovery_stays_within_the_approved_folders_and_start_time(self):
        self.read(claim(clipped()))
        self.index(NOW - 3600)
        self.assertEqual(self.sync(roots=[self.home / "elsewhere"]), [])
        self.assertEqual(self.sync(since=NOW - 60), [])
        with closing(sqlite3.connect(self.home / "state_5.sqlite")) as db, db:
            db.execute("UPDATE threads SET updated_at=?", (NOW - 32 * 86400,))
        self.assertEqual(self.sync(), [])


if __name__ == "__main__":
    unittest.main()
