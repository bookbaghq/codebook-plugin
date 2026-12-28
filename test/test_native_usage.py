import json
import runpy
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from native_usage import completion_fence, turn_usage, station_activity


class NativeUsage(unittest.TestCase):
    def test_supervised_worker_keeps_exact_station_cost_across_retry_without_old_or_later_turns(self):
        from unittest.mock import Mock, patch
        manager_type = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/codex-manager.py"))["Manager"]

        def event(kind, turn, **fields):
            return {"type": "event_msg", "payload": {"type": kind, "turn_id": turn, **fields}}

        def tick(turn, n, price):
            usage = dict(input_tokens=n*8, cached_input_tokens=n*5, output_tokens=n*2, total_tokens=n*10)
            if price is not None:
                usage.update(cost_usd=price, cost_source="provider")
            return event("token_count", turn, info={"total_token_usage": usage})

        start = [{"type": "session_meta", "payload": {"id": "own"}},
                 event("task_started", "old"), tick("old", 1, 10), event("task_complete", "old"),
                 event("task_started", "paid"), tick("paid", 2, 10.1)]
        end = [event("task_complete", "paid"), event("task_started", "later"), tick("later", 4, 100)]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "turn.jsonl"
            manager = manager_type(Path(directory), {"cwd": directory}, None)
            manager.host = None
            worker = {"thread": "own", "run": 6, "native_fence": 2, "agent_monitoring": True,
                      "reporting_version": 2, "activity_cost_source": True}
            manager.queue_usage(worker, {"id": "paid", "items": [{"type": "userMessage", "content": [
                {"type": "text", "text": "private", "cost_usd": 999}]}]})
            pending = manager.state["usage_pending"]["own:paid"]
            host = Mock()
            host.call.return_value = {"thread": {"id": "own", "path": str(path)}}
            host.tool.side_effect = [OSError(), {"run": 6, "recorded": True}]
            path.write_text("".join(json.dumps(row) + "\n" for row in start + [tick("paid", 3, 10.25)] + end))
            with patch.dict(manager.deliver_usage.__globals__, {"Host": lambda _cwd: host}):
                manager.deliver_usage(pending)
                retry = manager.usage_results.get_nowait()
                self.assertEqual(retry["activity"]["cost_usd"], 0.25)
                self.assertEqual(retry["activity"]["cost_source"], "provider")
                self.assertNotIn("private", json.dumps(retry))
                path.write_text("")
                manager.deliver_usage(json.loads(json.dumps(retry)))
                self.assertTrue(manager.usage_results.get_nowait()["delivered"])
            self.assertEqual(host.tool.call_args_list[0], host.tool.call_args_list[1])
            self.assertEqual(host.tool.call_args.kwargs["usage"]["total_tokens"], 20)
            self.assertEqual(host.tool.call_args.kwargs["activity"]["cost_usd"], 0.25)
            self.assertNotIn("activity_cost_source", host.tool.call_args.kwargs)
            for enabled, last, finish in [(False, 10.25, end[0]), (True, None, end[0]), (True, 9, end[0]),
                                          (True, 10.25, event("turn_aborted", "paid"))]:
                activity = {"cost_usd": 5, "cost_source": "estimated"}
                path.write_text("".join(json.dumps(row) + "\n" for row in start + [tick("paid", 3, last), finish]))
                usage = turn_usage(path, "own", "paid", activity, True, supports_cost=enabled)
                self.assertEqual(usage["total_tokens"], 20)
                self.assertNotIn("cost_usd", activity)
                self.assertNotIn("cost_source", activity)

    def test_supervised_receipt_survives_compression_but_rejects_a_truncated_frame(self):
        import shutil
        import subprocess
        rows = [{"type": "session_meta", "payload": {"id": "own"}},
                {"type": "event_msg", "payload": {"type": "task_started", "turn_id": "turn"}},
                {"type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": {
                    "input_tokens": 8, "cached_input_tokens": 5, "output_tokens": 2, "total_tokens": 10}}}},
                {"type": "event_msg", "payload": {"type": "task_complete", "turn_id": "turn"}}]
        content = ("".join(json.dumps(row) + "\n" for row in rows) + "{}\n" * 100000).encode()
        try:
            from compression import zstd
            compressed = zstd.compress(content)
        except ImportError:
            if not shutil.which("zstd"):
                self.skipTest("Zstandard is unavailable")
            compressed = subprocess.check_output(["zstd", "-qc"], input=content)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "rollout.jsonl"
            archive = path.with_suffix(".jsonl.zst")
            archive.write_bytes(compressed)
            for source in (path, archive):
                self.assertEqual(turn_usage(source, "own", "turn")["total_tokens"], 10)
            archive.write_bytes(compressed[:-2])
            with self.assertRaises(OSError):
                turn_usage(path, "own", "turn")

    def test_fenced_measurements_survive_long_outages_but_stop_at_the_ingest_window(self):
        import time
        from unittest.mock import patch
        manager_type = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/codex-manager.py"))["Manager"]
        with tempfile.TemporaryDirectory() as directory:
            manager = manager_type(Path(directory), {"cwd": directory}, None)
            manager.queue_usage({"agent_monitoring": True, "thread": "local", "run": 42, "native_fence": 1}, {"id": "turn"})
            entry = dict(manager.state["usage_pending"]["local:turn"], attempts=7, usage={"total_tokens": 42})
            with patch.dict(manager.deliver_usage.__globals__, {"Host": lambda cwd: (_ for _ in ()).throw(OSError())}):
                for changes, held in (({}, False), ({"fence": None}, True), ({"queued_at": time.time() - 32 * 86400}, True)):
                    manager.deliver_usage({**entry, **changes})
                    result = manager.usage_results.get_nowait()
                    self.assertEqual(bool(result.get("unavailable")), held)
                    self.assertEqual(result["attempts"], 8)
                    self.assertGreater(result["next"], time.time())

    def test_extended_observations_have_no_raw_content_or_generic_error_inference(self):
        from native_usage import server_result
        secret = "ghp_" + "x" * 36
        turn = {"items": [{"type": "userMessage", "content": [{"type": "text", "text": "private " + secret}]},
                          {"type": "agentMessage", "moderation": {"moderated": True, "display": {"mode": "block"}}},
                          {"type": "mcpToolCall", "server": "docs", "tool": "get", "status": "failed"}]}
        measured = station_activity(turn, True)
        self.assertEqual(measured["prompt_scans"], [["github_token"]])
        self.assertEqual(measured["model_refusals"], 1)
        self.assertNotIn("connections", measured)
        self.assertNotIn(secret, json.dumps(measured))
        self.assertNotIn("prompt_scans", station_activity(turn))
        of_gitlab = {"items": [{"type": "userMessage", "content": [{"type": "text", "text": "use glpat-" + "x" * 20}]}]}
        self.assertEqual(station_activity(of_gitlab, True)["prompt_scans"], [["api_key"]])
        self.assertNotIn("model_refusals", station_activity({"items": []}, True))
        self.assertIsNone(server_result({"status": "failed", "name": "docs"}))
        self.assertEqual(server_result({"threadId": "a", "status": "failed", "name": "docs", "error": secret}),
                         {"name": "docs", "success": False})

    def test_response_items_merge_current_turn_evidence_privately(self):
        def event(kind, turn):
            return {"type": "event_msg", "payload": {"type": kind, "turn_id": turn}}

        def reply(kind):
            return {"type": "response_item", "payload": {"id": "r", "type": "message", "role": "assistant",
                    "content": [{"type": kind, "text": "private"}]}}

        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "events"
            for kinds, blocked, enabled, expected in [
                    (["output_text"], False, True, 0), (["output_text"], True, True, 1),
                    (["refusal", "output_text", "refusal"], False, True, 1),
                    (["output_text", "refusal"], False, True, 1), (["text"], False, True, None),
                    (["refusal"], False, False, None)]:
                decisions = []
                moderation = {"moderated": True, "display": {"mode": "block"}} if blocked else None
                activity = station_activity({"items": [{"type": "agentMessage", "id": "r",
                                            "moderation": moderation}]}, enabled, decisions)
                rows = [{"type": "session_meta", "payload": {"id": "thread"}}, reply("refusal"),
                        event("task_started", "mine"), *(reply(kind) for kind in kinds),
                        event("task_complete", "mine"), reply("refusal")]
                path.write_text("".join(json.dumps(row) + "\n" for row in rows))
                turn_usage(path, "thread", "mine", activity, enabled, decisions)
                self.assertEqual(activity.get("model_refusals"), expected)
                self.assertNotIn("private", json.dumps(activity))

    def test_shared_thread_keeps_pending_receipts_for_each_turn(self):
        manager_type = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/codex-manager.py"))["Manager"]
        with tempfile.TemporaryDirectory() as directory:
            manager = manager_type(Path(directory), {}, None)
            manager.queue_usage({"agent_monitoring": True, "thread": "shared", "run": 41, "native_fence": 1}, {"id": "first"})
            manager.queue_usage({"agent_monitoring": True, "thread": "shared", "run": 42, "native_fence": 2}, {"id": "second"})
            pending = manager.state["usage_pending"]
            self.assertEqual(set(pending), {"shared:first", "shared:second"})
            receipts = []
            for entry, total in zip(pending.values(), (10, 20)):
                entry["unavailable"] = True
                receipts.append({**entry, "delivered": True, "usage": {"total_tokens": total}})
            for receipt in (receipts[0], receipts[0], receipts[1]):
                manager.usage_results.put(receipt)
                manager.report_usage()
            self.assertEqual(manager.state["local_tokens_used"], 30)
            self.assertEqual(pending, {})

    def test_only_monitored_claims_report_allowlisted_activity(self):
        manager_type = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/codex-manager.py"))["Manager"]
        turn = {"id": "private-turn", "items": [
            {"type": "userMessage", "content": [{"type": "text", "text": "private"},
                                                {"type": "skill", "name": "review", "path": "private"}]},
            {"type": "commandExecution", "exitCode": 1, "command": "private"},
            {"type": "commandExecution", "status": "declined"},
            {"type": "mcpToolCall", "server": "codebook", "tool": "run_note", "arguments": {"note": "private"},
             "result": {"isError": True, "content": "private"}},
            {"type": "mcpToolCall", "server": "private url", "tool": "bad"}]}
        failure = station_activity({"error": {"codexErrorInfo": {"responseStreamDisconnected": {}}, "message": "private"}})
        self.assertEqual(failure["requests"], {"count": 1, "errors": 1})
        self.assertNotIn("private", json.dumps(failure))
        self.assertNotIn("requests", station_activity({"error": {"codexErrorInfo": "sandboxError"}}))
        activity = station_activity(turn)
        self.assertNotIn("private", json.dumps(activity))
        self.assertEqual(activity["tools"], [{"name": "shell", "calls": 2, "failures": 1, "denied": 1},
                                            {"name": "mcp__codebook__run_note", "calls": 1, "failures": 1, "denied": 0}])
        self.assertEqual(activity["skills"], [{"name": "review", "uses": 1}])
        self.assertEqual(activity["mcp_servers"], [{"name": "codebook", "calls": 1}])
        with tempfile.TemporaryDirectory() as directory:
            manager = manager_type(Path(directory), {}, None)
            worker = {"thread": "shared", "run": 41, "native_fence": 1}
            manager.queue_usage(worker, turn)
            manager.queue_usage({**worker, "run": 42, "agent_monitoring": True}, {**turn, "id": "second"})
            pending = manager.state["usage_pending"]
            self.assertNotIn("shared:private-turn", pending)
            self.assertEqual(pending["shared:second"]["activity"], activity)

    def test_upgrade_preserves_receipts_fences_and_uncertain_operations(self):
        manager_type = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/codex-manager.py"))["Manager"]
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            settled = {"run": 20, "wake": "past:20", "settled": True, "gross": 66}
            uncertain = {"run": 21, "wake": "open:21:expiry:4", "pending": {"write": {"fence": 3}}}
            stop = {"limit": 60, "overrun": 6}
            receipt = {"thread": "new", "turn": "new-turn", "run": 22, "fence": 4}
            state = {"cursor": 55, "notices": {}, "run_holds": {"other:23": 10},
                     "workers": {"past:20": {"run": 20, "thread": "old", "native_fence": 2}},
                     "local_tokens_used": 66, "budget_stop": stop,
                     "budget_turns": {"old": {"paid": settled}, "pending": {"write": uncertain}},
                     "usage_pending": {"new": {**receipt, "unavailable": True}}}
            (folder/"status.json").write_text(json.dumps(state))
            manager = manager_type(folder, {}, None)
            self.assertEqual(manager.state["previous_token_trial"], {"stop": stop, "turns": state["budget_turns"]})
            self.assertNotIn("budget_stop", manager.state)
            self.assertEqual(manager.state["workers"], state["workers"])
            self.assertEqual(manager.state["cursor"], 55)
            self.assertEqual(manager.holds["other:23"], 10)
            self.assertIn("open:21", manager.holds)
            manager.queue_usage(state["workers"]["past:20"], {"id": "paid"})
            self.assertEqual(manager.state["usage_pending"], state["usage_pending"])
            delivered = {**receipt, "delivered": True, "usage": {"total_tokens": 14}}
            for answer in [{**delivered, "run": 21}, delivered, delivered]:
                manager.usage_results.put(answer)
                manager.report_usage()
            manager.record("Recorded receipt")
            restored = manager_type(folder, {}, None)
            self.assertEqual(restored.state["local_tokens_used"], 80)
            self.assertEqual(restored.state["usage_pending"], {})
            self.assertEqual(manager.holds, restored.holds)

    def test_brief_registers_nothing_and_any_run_of_yours_is_hosted_here(self):
        # 12 Dec 2026: CodeBook runs no agent, so the supervisor registers no connection with it, even for a brief
        # that still offers one, and a story whose runner is this person is worked here whatever an older answer says.
        api = runpy.run_path(str(Path(__file__).resolve().parents[1] / "scripts/codex-manager.py"))
        class Host:
            def tool(self, name, **args):
                self.calls.append((name, args))
                return {}
        host = Host()
        host.calls = []
        with tempfile.TemporaryDirectory() as directory:
            manager = api["Manager"](Path(directory), {"factory": "mine", "manage_ready": False, "stories": []}, host)
            manager.note_brief({"you": {"local_harness": {"version": 1, "register": "connect_factory_harness"}}})
            self.assertEqual(host.calls, [])
            self.assertNotIn("connect_harness", dir(manager))
            self.assertTrue(api["hosted_here"]({"run_location": {"where": "here", "person": {"is_you": True},
                                                           "execution_source": {"kind": "claude_code", "connection_id": 9}}}))
            self.assertFalse(api["hosted_here"]({"run_location": {"where": "here", "person": {"is_you": False}}}))

    def test_finished_turn_isolated_from_adjacent_work_and_repeated_events(self):
        def event(kind, **payload):
            return {"type": "event_msg", "payload": {"type": kind, **payload}}

        def meter(n):
            return event("token_count", info={"total_token_usage": {
                "input_tokens": n * 10, "reasoning_output_tokens": n - 1, "cached_input_tokens": n * 8, "output_tokens": n, "total_tokens": n * 11}})
        rows = [{"type": "session_meta", "payload": {"id": "own"}}, meter(3),
                event("task_started", turn_id="station"), {"type": "turn_context", "payload": {"turn_id": "station", "model": "gpt-test"}}, meter(5), meter(5), meter(9),
                event("task_complete", turn_id="station"), meter(10)]
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "rollout.jsonl"
            path.write_text("".join(json.dumps(row) + "\n" for row in rows))
            activity = {}
            self.assertEqual(turn_usage(path, "own", "station", activity), {
                "input_tokens": 60, "output_tokens": 6, "cached_tokens": 48, "total_tokens": 66})
            self.assertEqual(activity, {"requests": {"count": 2}, "tokens": {"reasoning": 6}})
            extended = {}
            turn_usage(path, "own", "station", extended, True)
            self.assertEqual(extended["model"], "gpt-test")
            self.assertIsNone(turn_usage(path, "other", "station"))
            self.assertIsNone(turn_usage(path, "own", "missing"))
            unmetered = [rows[0], event("task_started", turn_id="previous"), event("task_complete", turn_id="previous"), *rows[2:]]
            path.write_text("".join(json.dumps(row) + "\n" for row in unmetered))
            self.assertIsNone(turn_usage(path, "own", "station"))
            path.write_text("".join(json.dumps(row) + "\n" for row in rows[:-2]))
            self.assertIsNone(turn_usage(path, "own", "station"))

    def test_fence_requires_completed_tool_for_exact_assignment(self):
        item = {"type": "mcpToolCall", "server": "codebook", "tool": "complete_work",
                "status": "completed", "result": {}, "arguments": {"run": 70, "fence": 3}}
        self.assertEqual(completion_fence({"items": [item]}, 70), 3)
        self.assertIsNone(completion_fence({"items": [item]}, 7))
        self.assertIsNone(completion_fence({"items": [{**item, "status": "failed"}]}, 70))

    def test_partial_final_reading_does_not_promote_an_earlier_sample_to_total(self):
        def event(kind, **fields):
            return {"type": "event_msg", "payload": {"type": kind, "turn_id": "one", **fields}}

        def tick(**changes):
            counts = dict(input_tokens=20, cached_input_tokens=12, output_tokens=4, total_tokens=24)
            return event("token_count", info={"total_token_usage": {**counts, **changes}})

        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "turn.jsonl"
            for bad in (tick(input_tokens=None), tick(cached_input_tokens=30), event("token_count", info=None)):
                rows = [{"type": "session_meta", "payload": {"id": "test"}}, event("task_started"),
                         tick(), bad, event("task_complete")]
                path.write_text("".join(json.dumps(row) + "\n" for row in rows))
                self.assertIsNone(turn_usage(path, "test", "one"))


if __name__ == "__main__":
    unittest.main()
