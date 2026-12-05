"""One disposable local host lifecycle. No network, account, model or actual factory."""
import json
import os
import runpy
import shutil
import threading
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch

NAME = "Codex local manager resumes one owned workflow from actionable CodeBook events without idle model calls"
SCRIPT = Path(__file__).resolve().parents[1] / "scripts/codex-manager.py"
SCOPE = {"factory": "factoryA", "workflow": "wf9"}


def write(path, obj):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(obj))
    temporary.replace(path)


def claim_receipt(run, story, station):
    return {"run": run, "story": story, "where": "here", "lease": {"fence": 1}, "brief": {"station": station}}


def fake_server():
    root = Path(os.environ["CODEBOOK_TEST_FIXTURE"])
    for raw in sys.stdin:
        msg = json.loads(raw)
        if "id" not in msg or "method" not in msg:
            continue
        method, params = msg["method"], msg["params"]
        cfg = json.loads((root/"factory.json").read_text())
        turns = json.loads((root/"turns.json").read_text())
        if cfg.get("questions_only"):
            assert method in ("initialize", "account/read", "thread/start", "mcpServer/tool/call")
            if method == "thread/start":
                assert params["ephemeral"] is True and params["sandbox"] == "read-only"
            if method == "mcpServer/tool/call":
                assert params["server"] == "codebook" and params["tool"] == "needs_you"
                assert params["arguments"] == {**SCOPE, "view": "person"}
                with (root/"question_reads").open("a") as log:
                    log.write("read\n")
        value = {}
        if method == "account/read":
            value = {"account": {"type": "chatgpt"}}
        elif method == "thread/start":
            count = len(turns) + 1
            value = {"thread": {"id": "observe" if params.get("ephemeral") else f"worker-{count}"}}
        elif method == "thread/read":
            value = {"thread": {"id": params["threadId"], "path": None}}
        elif method == "thread/resume":
            value = {"thread": {"id": params["threadId"]}}
        elif method == "mcpServer/tool/call":
            tool, args = params["tool"], params["arguments"]
            if tool == "claim_work":
                assert params["threadId"].startswith("worker-")
            else:
                assert params["threadId"] == "observe"
            if tool == "factory_events":
                data = {"last_event": cfg["cursor"], "events": cfg.get("events", [])}
            elif tool == "local_proofs":
                assert args == SCOPE
                data = {"proofs": []}
            elif tool == "manager_brief":
                rows = [{"ready": ready, "workflow": "Software", "story": story,
                         "start_with": f'confirm_stories {{ proposal: "wo2", stories: [{item}], decided_by: "manager" }}',
                         "proposal": {"proposal": "wo2", "item": item}} for story, item, ready in
                        (("uncertain", 8, cfg.get("ambiguous", False)), ("newStory", 9, cfg["ready"]))]
                page = {"stories": rows} if args.get("backlog_offset") else {"stories": [], "next_offset": 1}
                data = {"factory": {"factory": "factoryA"}, "workflow": {"workflow": "wf9", "name": "Software"},
                        "you": {"may_run_here": True}, "backlog": page}
            elif tool == "confirm_stories":
                assert args == {**{"factory": "factoryA", "proposal": "wo2", "stories": args["stories"]},
                                "decided_by": "manager", "run_location": "here", "start": True}
                item = args["stories"][0]
                story = "newStory" if item == 9 else "uncertain"
                state = json.loads((root/"state/codebook/codex-manager/factoryA/wf9/status.json").read_text())
                assert state["notices"][f"{story}:wo2:{item}"]["confirmation"] == "awaiting_receipt"
                assert (root/"factory.json").exists() and not cfg["paused"]
                if item == 9:
                    assert cfg["ready"]
                    cfg["ready"] = False
                    cfg["work"].append(["newStory", 22, False])
                    created = [{"item": 9, "story": "newStory", "run_location": "here", "from_backlog": True, "moved_by_hand": False}]
                else:
                    assert item == 8 and cfg["ambiguous"]
                    cfg["ambiguous"] = False
                    cfg["work"].append(["uncertain", 44, False])
                    created = []  # A race is not a creation receipt, and this station belongs to another person.
                (root/"confirmations.log").open("a").write(story + "\n")
                write(root/"factory.json", cfg)
                data = {"decided_by": "manager", "proposal": {"proposal": "wo2"}, "created": created}
            elif tool == "work_orders":
                data = {"order": args["order"], "work_order": {"status": "open"}, "milestones": []}
            elif tool == "needs_you":
                rows = cfg.get("questions", [])
                counts = {"for_person": len(rows), "for_manager": 0, "by_kind": {}}
                data = {"view": args.get("view", "manager"), "items": rows, "total": len(rows),
                        "on_you": sum(row.get("on_you") is True for row in rows), "counts": counts,
                        "digest": {}, "next": ""}
                if args.get("view") != "person":
                    data.update(for_person=rows, for_manager=[])
            elif tool == "factory_operations":
                data = {"snapshot": {"control": {"paused": cfg["paused"]}, "tiles": cfg.get("tiles", {}), "status": cfg.get("status", {}), "holds": []}}
            elif tool == "list_my_work":
                data = {"work": [{"story": story, "run": run, "claimed": claimed, "where": "here",
                                  "factory": {"factory": "factoryA"}, "workflow": {"workflow": "other" if story == "foreign" else "wf9"}}
                                 for story, run, claimed in cfg["work"]]}
            elif tool == "claim_work":
                story, run, claimed = next(row for row in cfg["work"] if row[1] == args["run"])
                assert not claimed
                data = claim_receipt(run, story, "QA")
            elif tool == "story_status":
                story = args["story"]
                current = next(((r, c) for s,r,c in cfg["work"] if s == story), None)
                data = {"story": {"story": story}, "factory": {"factory": "factoryA"}, "workflow": {"workflow": "wf9"},
                        "run_location": {"where": "here", "person": {"is_you": True}},
                        "in_backlog": (story == "newStory" and cfg["ready"]) or (story == "uncertain" and cfg.get("ambiguous")),
                        "station": {"name": "QA", "worker": {"type": "agent", "name": "Jade"}},
                        "run": None, "waiting": None}
                if story == "uncertain" and current:
                    data["run_location"] = {"where": "here", "person": {"is_you": False}}
                if story == "person":
                    data["station"]["worker"] = {"type": "person", "name": "Owner"}
                if story == "approval":
                    data["question"] = {"question": "Review this station"}
                if story == "noRoute":
                    data["station"]["name"] = "Development"
                if current:
                    run, claimed = current
                    data.update(run={"run": run, "status": "external"},
                                waiting={"run": run, "on": "runner", "on_you": True, "claimed": claimed,
                                         "lease": {"fence": 1, "expired": False} if claimed else None})
            else:
                raise AssertionError(tool)
            value = {"isError": False, "structuredContent": data, "content": []}
        elif method == "turn/start":
            assert params["threadId"].startswith("worker-")
            turn = {"id": "t"+str(len(turns)+1), "status": "inProgress", "workerThread": params["threadId"],
                    "items": [{"type": "userMessage", "content": params["input"]}]}
            turns.insert(0, turn)
            write(root/"turns.json", turns)
            value = {"turn": turn}
        elif method == "thread/turns/list":
            if cfg.get("approval_thread") == params["threadId"] and not (root/"approval").exists():
                (root/"approval").touch()
                print(json.dumps({"id": "request-approval", "method": "item/commandExecution/requestApproval",
                                  "params": {"threadId": params["threadId"]}}), flush=True)
            value = {"data": [t for t in turns if t["workerThread"] == params["threadId"]]}
        elif method == "turn/interrupt":
            if cfg.get("shutdown_approval_thread") == params["threadId"]:
                print(json.dumps({"id": "shutdown-approval", "method": "item/commandExecution/requestApproval",
                                  "params": {"threadId": params["threadId"]}}), flush=True)
        elif method != "initialize":
            raise AssertionError(method)
        print(json.dumps({"id": msg["id"], "result": value}), flush=True)


def until(fn):
    end = time.monotonic()+12
    while time.monotonic() < end:
        result = fn()
        if result:
            return result
        time.sleep(.05)
    raise AssertionError("Timed out waiting for fixture transition")


def rehearsal():
    with tempfile.TemporaryDirectory(prefix="codebook-codex-manager-") as scratch:
        root = Path(scratch)
        executable = root/"codex"
        executable.write_text("#!"+sys.executable+"\nimport runpy, sys\nsys.argv=['fixture', '--host-fixture']\nrunpy.run_path("+repr(str(Path(__file__).resolve()))+", run_name='__main__')\n")
        executable.chmod(0o700)
        env = {**os.environ, "PATH": str(root)+os.pathsep+os.environ["PATH"], "XDG_STATE_HOME": str(root/"state"),
               "CODEBOOK_TEST_FIXTURE": str(root)}
        args = ["--factory", "factoryA", "--workflow", "wf9"]
        def cli(action, *extra, check=True):
            call = subprocess.run([sys.executable, str(SCRIPT), action, *args, *extra], env=env,
                                  capture_output=True, text=True, timeout=8, check=check)
            return call
        state = root/"state/codebook/codex-manager/factoryA/wf9/status.json"
        def status():
            return json.loads(state.read_text()) if state.exists() else {}
        def turns():
            return json.loads((root/"turns.json").read_text())
        cfg = {"cursor": 7, "paused": False, "ready": True, "ambiguous": True, "work": [["foreign", 20, False], ["claimed", 21, True]]}
        write(root/"factory.json", cfg)
        write(root/"turns.json", [])
        def acknowledged():
            return status().get("last_read") and status().get("phase") == "observing"
        def stop():
            cli("stop")
            until(lambda: not json.loads(cli("status").stdout)["running"])
        try:
            cli("start", "--cwd", str(root))
            until(acknowledged)
            assert not turns() and status()["cursor"] == 7 and not (root/"confirmations.log").exists()
            assert cli("start", "--cwd", str(root), check=False).returncode
            stop()
            controls = state.with_name("control.json")
            write(controls, {**json.loads(controls.read_text()), "local_token_budget": 100})
            write(state, {**status(), "local_tokens_used": 120, "budget_stop": {"limit": 100, "overrun": 20},
                          "usage_pending": {"old": {"run": 18, "fence": 1, "turn": "past", "unavailable": True}}})
            cfg.update(status={"word": "on_hold_budget"}, tiles={"token_budget": 100, "tokens_today": 120})
            cfg["paused"] = True
            write(root/"factory.json", cfg)
            cli("start", "--cwd", str(root), "--manage-ready")
            until(lambda: "pause" in status().get("reason", ""))
            assert not turns()
            assert "local_token_budget" not in json.loads(controls.read_text())
            assert status()["previous_token_trial"]["stop"] == {"limit": 100, "overrun": 20}
            assert status()["usage_pending"]["old"]["unavailable"]
            cfg["paused"] = False
            write(root/"factory.json", cfg)
            cli("follow", "--story", "claimed")
            until(lambda: len(turns()) == 1)
            first = turns()[0]
            assert "[CodeBook local wake newStory:22]" in first["items"][0]["content"][0]["text"]
            assert json.loads(first["items"][0]["content"][1]["text"]) == claim_receipt(22, "newStory", "QA")
            assert status()["adopted"] == ["newStory"]
            assert (root/"confirmations.log").read_text().splitlines() == ["uncertain", "newStory"]
            assert not any("uncertain:44" in t["items"][0]["content"][0]["text"] for t in turns())
            stop()
            cli("start", "--cwd", str(root))
            until(lambda: status().get("phase") == "working")
            assert len(turns()) == 1
            cfg = json.loads((root/"factory.json").read_text())
            cfg.update(cursor=8, work=[["foreign", 20, False], ["newStory", 22, True], ["other", 23, False]])
            write(root/"factory.json", cfg)
            cli("follow", "--story", "other")
            until(lambda: len(turns()) == 2)
            assert "newStory:22" in status()["workers"] and turns()[1]["status"] == "inProgress"
            second, first = turns()
            assert second["workerThread"] != first["workerThread"]
            assert "[CodeBook local wake other:23]" in second["items"][0]["content"][0]["text"]
            second["status"] = "completed"  # transport success without actual station transition
            write(root/"turns.json", [second, first])
            cli("follow", "--story", "idle2")
            until(lambda: not status().get("active"))
            notice = status()["notices"]["other:23"]
            assert notice["attempts"] == 1 and not notice.get("done") and notice["next"] > time.time()
            assert len(turns()) == 2
            # A real expired lease reopens the same run. Duplicate feed delivery creates one fresh wake.
            cfg.update(cursor=10, work=[["newStory", 22, False], ["foreign", 24, False]],
                       events=[{"id": 10, "kind": "run.claim_expired", "card": {"key": "newStory"}, "run": 22}])
            write(root/"factory.json", cfg)
            cli("follow", "--story", "idle5")
            until(lambda: len(turns()) == 3)
            assert "[CodeBook local wake newStory:22:expiry:10]" in turns()[0]["items"][0]["content"][0]["text"]
            records = turns()
            records[0]["status"] = "completed"
            cfg["approval_thread"] = records[0]["workerThread"]
            write(root/"factory.json", cfg)
            write(root/"turns.json", records)
            cli("follow", "--story", "idle6")
            until(lambda: status().get("run_holds", {}).get("newStory:22"))
            assert len(turns()) == 3
            stop()
            cfg.update(cursor=11, events=[{"id": 11, "kind": "run.claim_expired", "card": {"key": "newStory"}, "run": 22}])
            write(root/"factory.json", cfg)
            cli("start", "--cwd", str(root))
            until(lambda: status().get("cursor") == 11 and "Operator decision pending" in status().get("reason", ""))
            assert len(turns()) == 3 and status()["run_holds"]["newStory:22"]
            cli("retry", "--story", "newStory")
            until(lambda: len(turns()) == 4)
            # The host can deliver a fresh approval during the final interrupt of a fenced worker.
            cfg.update(shutdown_approval_thread=turns()[0]["workerThread"], work=[["newStory", 22, True]])
            write(root/"factory.json", cfg)
            cli("follow", "--story", "idle7")
            until(lambda: status().get("workers", {}).get("newStory:22:expiry:11"))
            stop()
            assert status()["phase"] == "stopped" and status()["run_holds"].get("newStory:22")
            cfg.update(cursor=12, work=[["newStory", 22, False]],
                       events=[{"id": 12, "kind": "run.claim_expired", "card": {"key": "newStory"}, "run": 22}])
            write(root/"factory.json", cfg)
            cli("start", "--cwd", str(root))
            until(lambda: status().get("cursor") == 12 and "Operator decision pending" in status().get("reason", ""))
            assert len(turns()) == 4
            cli("retry", "--story", "newStory")
            until(lambda: len(turns()) == 5)
            stop()
            assert len(turns()) == 5 and not json.loads(cli("status").stdout)["enabled"]
            # Another client confirms the next story after the last followed station has finished.
            last = turns()
            last[0]["status"] = "completed"
            write(root/"turns.json", last)
            cfg.update(cursor=13, work=[["foreign",30,False],["person",31,False],["approval",32,False],
                                       ["alreadyClaimed",33,True],["noRoute",34,False],["externalStory",35,False]],
                       tiles={"working":1,"max_concurrent_runs":1}, events=[])
            write(root/"factory.json", cfg)
            cli("start", "--cwd", str(root))
            until(lambda: "concurrency limit" in status().get("reason",""))
            assert len(turns()) == 5
            stop()
            cfg.update(cursor=14, tiles={"working":0,"max_concurrent_runs":1})
            write(root/"factory.json", cfg)
            cli("start", "--cwd", str(root))  # persisted workflow opt-in, no story assignment
            until(lambda: len(turns()) == 6)
            assert "[CodeBook local wake externalStory:35]" in turns()[0]["items"][0]["content"][0]["text"]
            assert "noRoute:34" in status()["development_holds"]
            assert "externalStory" not in status()["adopted"] and "externalStory" not in json.loads(cli("status").stdout)["stories"]
            stop()
            cli("start", "--cwd", str(root))
            until(lambda: status().get("phase") == "working" and status().get("active", {}).get("key") == "externalStory:35")
            assert len(turns()) == 6 and status()["notices"]["externalStory:35"]["attempts"] == 1
            stop()
        finally:
            if json.loads(cli("status").stdout)["running"]:
                stop()


def obsolete_operator_holds():
    api = runpy.run_path(str(SCRIPT))
    ended = {"run": 7, "status": "completed", "state": "passed", "finished_at": "2026-11-25"}
    history = {"run": None, "waiting": None, "stations": [{"station": "qa", **ended}]}
    records = {
        "ambiguous": {"run": {"run": 7, "state": "with_outside_agent"}, "stations": [ended]},
        "done": {"finished": "done"},
        "dropped": {**history, "finished": "dropped"},
        "ended": {"run": {"run": 7, "state": "blocked", "finished_at": "2026-11-25"}},
        "foreign": {"workflow": {"workflow": "another"}, "finished": "done"},
        "history": history,
        "later": {"run": {"run": 8, "state": "queued"}},
        "live": {"run": {"run": 7, "state": "with_outside_agent"}},
        "missing_finish": {"run": {"run": 7, "state": "superseded"}},
        "older": {"run": {"run": 6, "state": "passed", "finished_at": "2026-11-25"}},
        "sent_back": {"run": {**ended, "status": "rejected", "state": "sent_back"}},
        "superseded": {"run": {**ended, "status": "superseded", "state": "superseded"}},
        "unrelated_history": {**history, "stations": [{**ended, "run": 6}]},
        "unknown": None,
        "waiting": {**history, "waiting": {"run": 7, "on": "runner"}},
        "wrong_story": {"story": {"story": "another"}, "finished": "done"},
    }
    calls = []

    class Observer:
        approval_threads = set()

        def __init__(self, work=None):
            self.turns = []
            self.work = work or {}

        def tool(self, name, **args):
            if name == "factory_events":
                return {"last_event": 99}
            if name == "manager_brief":
                return {"factory": {"factory": "factoryA"}, "workflow": {"workflow": "wf9", "name": "Software"},
                        "you": {"may_run_here": True}}
            if name == "factory_operations":
                return {"snapshot": {"control": {"paused": False}}}
            if name == "list_my_work":
                return {"work": [{"story": story, "run": run, "where": "here", "claimed": False,
                                  "factory": {"factory": "factoryA"}, "workflow": {"workflow": "wf9"}}
                                 for story, run in self.work.items()]}
            assert name == "story_status" and args["limit"] == 1
            story = args["story"]
            calls.append(story)
            if records[story] is None:
                raise api["Hold"]("Snapshot unavailable")
            return {"factory": {"factory": "factoryA"}, "workflow": {"workflow": "wf9"},
                    "story": {"story": story}, **records[story]}

        def tool_in(self, thread, name, *, run):
            assert thread == "ready-thread" and name == "claim_work" and run == self.work["ready"]
            return claim_receipt(run, "ready", "QA")

        def call(self, method, params):
            if method == "thread/start":
                return {"thread": {"id": "ready-thread"}}
            assert method == "turn/start"
            self.turns.append(params["input"][0]["text"])
            return {"turn": {"id": "ready-turn"}}

    cfg = {**SCOPE, "stories": [], "manage_ready": False, "running": True}
    with tempfile.TemporaryDirectory() as directory:
        folder = Path(directory)
        notices = {story + ":7": {"operator_hold": 123} for story in records}
        write(folder/"status.json", {"cursor": 99, "notices": notices})
        manager = api["Manager"](folder, cfg, Observer())
        manager.tick()
        assert len(calls) == 4 and manager.state["interaction_required"]
        manager.tick()
        assert len(calls) == 4  # no repeated reads while polling
        for _ in range(3):
            manager.next_hold_read = 0
            manager.tick()
        assert "wrong_story" in calls  # keep rotating past the refused story in the same batch
        expected = {key + ":7" for key in ("ambiguous", "foreign", "live", "missing_finish", "older",
                                          "unknown", "unrelated_history", "waiting", "wrong_story")}
        assert set(manager.holds) == expected
        assert manager.state["notices"] == notices
        manager = api["Manager"](folder, cfg, Observer())
        assert set(manager.holds) == expected
        records.update({key.split(":")[0]: {"finished": "done"} for key in expected})
        for _ in range(3):
            manager.next_hold_read = 0
            manager.tick()
        persisted = json.loads((folder/"status.json").read_text())
        assert persisted["run_holds"] == {} and not persisted["interaction_required"]

    with tempfile.TemporaryDirectory() as directory:
        folder = Path(directory)
        observer = Observer({"held": 7, "ready": 8})
        cfg = {**cfg, "cwd": directory, "stories": list(observer.work)}
        write(folder/"control.json", cfg)
        write(folder/"status.json", {"cursor": 99, "notices": {"held:7": {"operator_hold": 123}},
                                     "interaction_required": True})
        records.update(held=None, ready={
            "run": {"run": 8}, "waiting": {"run": 8, "on": "runner", "on_you": True, "claimed": False},
            "station": {"name": "QA", "worker": {"type": "agent", "name": "Jade"}},
            "run_location": {"where": "here", "person": {"is_you": True}},
        })
        calls.clear()
        manager = api["Manager"](folder, cfg, observer)
        with patch.object(time, "monotonic", return_value=100):
            manager.tick()
        persisted = json.loads((folder/"status.json").read_text())
        assert persisted["run_holds"] == {"held:7": 123} and persisted["interaction_required"]
        assert persisted["active"]["key"] == "ready:8"
        assert calls == ["held", "ready"]
        assert len(observer.turns) == 1 and observer.turns[0].startswith("[CodeBook local wake ready:8]")


def claim_before_model():
    api = runpy.run_path(str(SCRIPT))
    manager_type = api["Manager"]
    items = [dict(key=f"{story}:{run}", story=story, run=run, station="QA", agent="Jade")
             for run, story in enumerate(("contested", "lost", "mismatch", "winner"), 1)]
    claims, turns = [], []

    class Host:
        approval_threads = set()

        def tool_in(self, thread, name, *, run):
            assert name == "claim_work" and thread == f"worker-{run}"
            claims.append(run)
            if run == 1:
                raise api["Refused"]("Already claimed")
            if run == 2:
                raise api["Hold"]("Lost claim response")
            story = "another" if run == 3 else "winner"
            return claim_receipt(run, story, "QA")

        def call(self, method, params):
            if method == "thread/start":
                return {"thread": {"id": f"worker-{len(claims)+1}"}}
            assert method == "turn/start" and params["threadId"] == "worker-4" and claims == [1, 2, 3, 4]
            turns.append(json.loads(params["input"][1]["text"]))
            return {"turn": {"id": "one"}}

    with tempfile.TemporaryDirectory() as scratch:
        root = Path(scratch)
        cfg = {**SCOPE, "running": True, "cwd": scratch, "stories": [], "manage_ready": True}
        write(root/"control.json", cfg)
        manager = manager_type(root, cfg, Host())
        with patch.dict(manager.tick.__globals__, {
                "read_events": lambda *args: (1, []), "eligible": lambda *args, **kwargs: (items, "Ready.")}):
            manager.tick()
        assert turns == [claim_receipt(4, "winner", "QA")]
        assert manager.state["active"]["native_fence"] == 1 and not manager.state["interaction_required"]
        manager.state["active"]["dispatch"] = "claiming"
        assert not manager.reconcile() and "active" not in manager.state and len(turns) == 1


def refused_worker_creation():
    # Advance only the fixture clock. Each observer reconnects with the real durable checkpoint.
    api = runpy.run_path(str(SCRIPT))
    manager_class = api["Manager"]
    globals_for_tick = manager_class.tick.__globals__
    item = {"key": "startup:17", "story": "startup", "run": 17}
    attempts = []

    class DeniedHost:
        approval_threads = set()

        def call(self, method, params):
            assert method == "thread/start"
            attempts.append(method)
            raise api["Refused"]("Worker startup denied.")

    with tempfile.TemporaryDirectory(prefix="codebook-refused-worker-") as scratch:
        folder = Path(scratch)
        config = {**SCOPE, "running": True, "cwd": scratch, "stories": ["startup"], "manage_ready": False}
        write(folder/"control.json", config)
        with patch.dict(globals_for_tick, {
                "read_events": lambda host, scope, cursor: (cursor + 1, []),
                "eligible": lambda *args, **kwargs: ([item.copy()], "Eligible.")}):
            for i in range(5):
                manager = manager_class(folder, config, DeniedHost())
                with patch.object(time, "time", return_value=10000 + i*1000):
                    manager.tick()
            assert len(attempts) == 3
            checkpoint = json.loads((folder/"status.json").read_text())
            assert checkpoint["notices"]["startup:17"]["attempts"] == 3
            assert "retry limit reached" in checkpoint["reason"]


def development_routing():
    api = runpy.run_path(str(SCRIPT))
    manager_type = api["Manager"]
    declared = [{"name": repo, "url": "https://github.com/"+repo, "writable": True} for repo in ("acme/app", "acme/plugin")]
    states = {"private": (10, "Development", "acme/app"), "public": (11, "Development", "acme/plugin"),
              "review": (12, "QA", "acme/app")}
    claimed = set()
    calls = []
    probes = []
    cursor = 0

    class Observer:
        approval_threads = set()

        def tool(self, name, **args):
            nonlocal cursor
            if name == "factory_events":
                cursor += 1
                return {"last_event": cursor}
            if name == "manager_brief":
                return {"factory": {"factory": "factoryA"}, "workflow": {"workflow": "wf9", "name": "Software"},
                        "repositories": declared, "you": {"may_run_here": True, "on_my_computer": {"working_now": len(claimed), "limit": 2}}}
            if name == "factory_operations":
                return {"snapshot": {"control": {"paused": False}, "tiles": {"working": len(claimed), "max_concurrent_runs": 2}}}
            if name == "list_my_work":
                return {"work": [{"story": story, "where": "here", "run": run, "claimed": story in claimed,
                                  "factory": {"factory": "factoryA"}, "workflow": {"workflow": "wf9"}}
                                 for story, (run, _, _) in states.items()]}
            assert name == "story_status"
            story = args["story"]
            run, station, repo = states[story]
            return {"story": {"story": story, "repository": repo}, "run": {"run": run},
                    "factory": {"factory": "factoryA"}, "workflow": {"workflow": "wf9"},
                    "station": {"name": station, "worker": {"type": "agent", "name": "Alex" if station == "Development" else "Jade"}},
                    "run_location": {"where": "here", "person": {"is_you": True}},
                    "waiting": {"run": run, "on": "runner", "on_you": True, "claimed": story in claimed,
                                "lease": {"fence": 1, "expired": False} if story in claimed else None}}

        def tool_in(self, thread, name, *, run):
            assert thread == "qa-thread" and name == "claim_work" and run == 12
            return claim_receipt(run, "review", "QA")

        def call(self, method, params):
            calls.append(("ordinary", method, params))
            if method == "thread/start":
                return {"thread": {"id": "qa-thread"}}
            if method == "turn/start":
                return {"turn": {"id": "qa-turn"}}
            if method == "thread/turns/list":
                return {"data": [{"id": "qa-turn", "status": "inProgress", "items": []}]}
            raise AssertionError(method)

    with tempfile.TemporaryDirectory(prefix="codebook-dev-route-") as scratch:
        root = Path(scratch)
        git = shutil.which("git")
        routes = {}
        for repo in ("acme/app", "acme/plugin"):
            project = root/repo.split("/")[1]
            subprocess.run([git, "init", "-q", str(project)], check=True)
            subprocess.run([git, "-C", str(project), "remote", "add", "origin", f"https://github.com/{repo}.git"], check=True)
            routes[repo] = {"repository": repo, "checkout": str(project), "permissions": project.name+"-permissions",
                            "config_profile": "development-fixture", "revision": 1, "stories": []}
        # Replace only the HTTPS endpoint with a disposable local Git repository.
        upstream = root/"fixture-upstream"
        subprocess.run([git, "init", "-q", "-b", "main", str(upstream)], check=True)
        subprocess.run([git, "-C", str(upstream), "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test",
                        "-c", "commit.gpgsign=false", "commit", "-qm", "upstream", "--allow-empty"], check=True)
        upstream_head = subprocess.check_output([git, "-C", str(upstream), "rev-parse", "HEAD"], text=True).strip()
        standin = root/"bin"
        standin.mkdir()
        (standin/"git").write_text("#!"+sys.executable+"\nimport os,sys\nfrom pathlib import Path\n"
                "if sys.argv[1:2] == ['fetch']:\n"
                " if Path.cwd().name == 'app':\n  print('could not read Username: terminal prompts disabled',file=sys.stderr); sys.exit(128)\n"
                " sys.argv[1:1] = ['-c', "+repr("url."+str(upstream)+".insteadOf=https://github.com/acme/plugin.git")+"]\n"
                "os.execv("+repr(git)+", ['git', *sys.argv[1:]])\n")
        (standin/"git").chmod(0o700)
        env = {**os.environ, "PATH": str(standin)+os.pathsep+os.environ["PATH"]}

        class RoutedHost:
            def __init__(self, cwd, development):
                self.route = development
                assert cwd == development["checkout"] and development["config_profile"] == "development-fixture"
                self.approval_threads = set()

            def open(self, cwd, observe):
                assert cwd == self.route["checkout"] and not observe

            def tool_in(self, thread, name, *, run):
                assert thread == "development-thread" and name == "claim_work" and run == 11
                return claim_receipt(run, "public", "Development")

            def call(self, method, params):
                route = self.route
                calls.append((route["repository"], method, params))
                if method == "experimentalFeature/list":
                    return {"data": [{"name": "network_proxy", "enabled": True}]}
                if method == "permissionProfile/list":
                    return {"data": [{"id": route["permissions"], "allowed": True}]}
                if method == "command/exec":
                    assert params["cwd"] == route["checkout"] and params["permissionProfile"] == route["permissions"]
                    child = subprocess.run(params["command"], cwd=params["cwd"], env={**env, **params["env"]},
                                           capture_output=True, timeout=10)
                    probes.append((route["repository"], child.returncode))
                    return {"exitCode": child.returncode}
                if method == "thread/start":
                    assert params["permissions"] == route["permissions"] and params["runtimeWorkspaceRoots"] == [route["checkout"]]
                    assert params["cwd"] == route["checkout"] and "sandbox" not in params
                    return {"thread": {"id": "development-thread"}}
                if method == "turn/start":
                    return {"turn": {"id": "development-turn"}}
                if method == "thread/turns/list":
                    return {"data": [{"id": "development-turn", "status": "inProgress", "items": []}]}
                raise AssertionError(method)

        overlay = root/"development-fixture.config.toml"
        overlay.write_text('[permissions.plugin-permissions.filesystem]\n":minimal" = "read"\n'
                           '[permissions.plugin-permissions.network]\nenabled = true\n'
                           '[permissions.plugin-permissions.network.domains]\n"github.com" = "allow"\n'
                           '[permissions.unrelated]\ndescription = "other"\n')
        with patch.dict(os.environ, {"CODEX_HOME": scratch}), patch.object(subprocess, "Popen") as spawn, patch.object(threading.Thread, "start"):
            if sys.version_info >= (3, 11):
                api["Host"](routes["acme/plugin"]["checkout"], development=routes["acme/plugin"])
                argv = spawn.call_args.args[0]
                assert argv[:4] == ["codex", "-c", "features.network_proxy=true", "-c"]
                assert argv[5:] == ["-c", 'default_permissions="plugin-permissions"', "app-server", "--stdio"]
                assert argv[4].startswith("permissions.plugin-permissions=") and '"github.com" = "allow"' in argv[4] and "unrelated" not in argv[4]
            else:
                try:
                    api["Host"](routes["acme/plugin"]["checkout"], development=routes["acme/plugin"])
                except api["Hold"]:
                    assert not spawn.called
                else:
                    raise AssertionError("An unavailable overlay parser must hold before dispatch.")
        config = {**SCOPE, "running": True, "cwd": scratch, "stories": list(states), "manage_ready": False, "development_routes": routes}
        write(root/"control.json", config)
        manager = manager_type(root, config, Observer())
        with patch.dict(manager_type.tick.__globals__, {"Host": RoutedHost}):
            manager.tick()
            assert manager.state["active"]["key"] == "public:11"
            assert probes == [("acme/app", 5), ("acme/plugin", 0)]
            assert "authentication" in manager.state["development_holds"]["private:10"]["reason"]
            claimed.add("public")
            manager.tick()
            assert manager.state["active"]["key"] == "review:12" and len(probes) == 2
            turns = [(repo, method) for repo, method, _ in calls if method == "turn/start"]
            assert turns == [("acme/plugin", "turn/start"), ("ordinary", "turn/start")]
            qa_start = next(params for repo, method, params in calls if repo == "ordinary" and method == "thread/start")
            assert qa_start["sandbox"] == "workspace-write" and "permissions" not in qa_start and qa_start["cwd"] == scratch
            assert not any("proof" in method for _, method, _ in calls)
            project = Path(routes["acme/plugin"]["checkout"])
            subprocess.run([git, "-C", str(project), "cat-file", "-e", upstream_head+"^{commit}"], check=True)
            assert upstream_head in (project/".git"/"FETCH_HEAD").read_text()
            assert subprocess.check_output([git, "-C", str(project), "rev-parse", "refs/remotes/origin/main"], text=True).strip() == upstream_head
            list_refs = [git, "-C", str(project), "for-each-ref", "--format=%(refname)"]
            normal_refs = subprocess.check_output(list_refs, text=True).splitlines()
            assert set(normal_refs) in ({"refs/remotes/origin/main"}, {"refs/remotes/origin/HEAD", "refs/remotes/origin/main"})

            # Exercise the same cached clone with each denied Git metadata path and a writable control.
            repository = project/".git"
            for index, relative in enumerate(("objects", "refs/heads", "refs/remotes/origin", "FETCH_HEAD")):
                held_folder = root/("held-"+str(index))
                held_folder.mkdir()
                held_config = {**config, "stories": ["public", "review"]}
                write(held_folder/"control.json", held_config)
                manager = manager_type(held_folder, held_config, Observer())
                claimed.clear()
                target = repository/relative
                mode = target.stat().st_mode
                target.chmod(0o555 if target.is_dir() else 0o444)
                try:
                    manager.tick()
                    assert manager.state["active"]["key"] == "review:12" and probes[-1] == ("acme/plugin", 3), relative
                    assert "Git object store" in manager.state["development_holds"]["public:11"]["reason"]
                    claimed.add("review")
                    probe_count = len(probes)
                    manager.tick()
                    assert len(probes) == probe_count and "active" not in manager.state
                finally:
                    target.chmod(mode)
                manager.config = {**held_config, "retries": {"public": 1}}
                write(held_folder/"control.json", manager.config)
                manager.tick()
                assert probes[-1] == ("acme/plugin", 0) and manager.state["active"]["key"] == "public:11"
                assert subprocess.check_output(list_refs, text=True).splitlines() == normal_refs
                assert not list(project.glob(".codebook-preflight-*"))
                trees = subprocess.check_output([git, "-C", str(project), "worktree", "list", "--porcelain"], text=True)
                assert trees.count("worktree ") == 1 and upstream_head in (repository/"FETCH_HEAD").read_text()



def signed_out_hold():
    api = runpy.run_path(str(SCRIPT))
    for account in (None, {"type": "apiKey"}):
        calls = []

        def call(method, params, account=account, calls=calls):
            calls.append(method)
            return {"account": account} if method == "account/read" else {}

        host = api["Host"].__new__(api["Host"])
        host.call, host.send = call, lambda message: None
        try:
            host.open("/tmp")
            raise AssertionError("a Codex without a ChatGPT account must hold")
        except api["Hold"] as hold:
            assert "Sign in to Codex using ChatGPT" in str(hold)
        assert "thread/start" not in calls and "turn/start" not in calls


def settings_question_handoff():
    api = runpy.run_path(str(SCRIPT))
    scope = dict(SCOPE)
    config = dict(scope, stories=["#372"], manage_ready=False)
    receipt = dict(status="pending", can_answer=True, question_id="q42", question="Allow this project to run signed checks?")
    primary = dict(story="primary", reference="#371")
    grouped = dict(story="owned", reference="#372")
    request = dict(factory={"factory": scope["factory"]}, workflow={"workflow": "otherWorkflow"}, story=primary,
                   affected_stories=[primary, grouped], on_you=True, delivery="chat", evalbook_consent=receipt)
    calls = []

    class ReadHost:
        attention = []

        def tool(self, name, **args):
            calls.append(name)
            if name == "needs_you":
                assert args == {"factory": scope["factory"]}
                if self.attention is None:
                    raise api["Hold"]("temporarily unavailable")
                return {"for_person": self.attention}
            if name == "story_status":
                assert args == dict(scope, story="owned", limit=1)
                return {**{k: {k: v} for k, v in scope.items()}, "story": {"story": "owned"}}
            raise AssertionError(f"unexpected unattended action {name}")

    with tempfile.TemporaryDirectory() as scratch:
        folder = Path(scratch)
        host = ReadHost()
        manager = api["Manager"](folder, config, host)
        hidden = [dict(request, on_you=False), dict(request, factory={"factory": "otherFactory"}),
                          dict(request, delivery="board_only"), dict(request, evalbook_consent=dict(receipt, status="declined")),
                          dict(request, evalbook_consent=dict(receipt, can_answer=False)), dict(request, affected_stories=[primary])]
        for index, item in enumerate(hidden):
            item["evalbook_consent"] = dict(item["evalbook_consent"], question_id=f"hidden{index}")
        host.attention = hidden + [request, request]
        manager.observe_settings_questions()
        assert calls == ["needs_you", "story_status"]
        assert manager.state["settings_questions"] == {"q42": {"story": "owned", "question": receipt["question"],
            "review": {"tool": "review_evalbook_permission", "arguments": {"factory": scope["factory"], "story": "owned"}}}}
        assert manager.state["interaction_required"] is True
        manager.observe_settings_questions({"view": "person", "items": [request]})
        assert manager.state["settings_questions"]["q42"]["story"] == "owned"
        manager.observe_settings_questions({"view": "manager", "items": []})
        assert manager.state["settings_questions"]["q42"]["story"] == "owned"
        manager.observe_settings_questions()
        assert calls == ["needs_you", "story_status", "story_status"]
        manager.record("pending")
        manager = api["Manager"](folder, config, host)
        host.attention = None
        manager.observe_settings_questions()
        assert manager.state["interaction_required"] is True and "q42" in manager.state["settings_questions"]
        manager.observe_settings_questions({"for_person": []})
        assert manager.state["settings_questions"] == {} and manager.state["interaction_required"] is False
        draft = dict(id=23, status="pending", can_answer=True, question="Publish the draft for this commit?")
        target = dict(story="owned", decision=23)
        publication = dict(factory=request["factory"], workflow={"workflow": scope["workflow"]}, story=grouped,
                           on_you=True, delivery="chat", draft_publication=draft, review_args=target)
        host_decision = dict(decision=15, status="pending", can_answer=True, question="Allow this device for the displayed proof?")
        host_target = {**scope, "decision": 15}
        device = dict(factory=request["factory"], workflow=publication["workflow"], story=grouped,
                      on_you=True, delivery="chat", kind="proof_host", proof_host=host_decision,
                      review_args=host_target, answer_with=["review_proof_host"])
        hidden_devices = [dict(device, on_you=False), dict(device, delivery="board_only"), dict(device, story=primary),
                          dict(device, workflow={"workflow":"elsewhere"}), dict(device, review_args={**host_target, "decision":16}),
                          dict(device, proof_host={**host_decision, "status":"approved"}), dict(device, answer_with=[])]
        manager.observe_settings_questions({"view":"person", "items":hidden_devices + [device,device]})
        assert manager.state["settings_questions"] == {"proof-host:15": {"story":"owned", "question":host_decision["question"],
            "review":{"tool":"review_proof_host","arguments":host_target}}}
        hidden_drafts = [dict(publication, on_you=False), dict(publication, delivery="board_only"),
                         dict(publication, workflow={"workflow": "otherWorkflow"}), dict(publication, story=primary),
                         dict(publication, review_args=dict(target, decision=24)), dict(publication, review_args={}),
                         dict(publication, draft_publication=dict(draft, status="declined")),
                         dict(publication, draft_publication=dict(draft, can_answer=False))]
        alerts = []
        manager.notify_question = lambda: alerts.append(True)
        manager.observe_settings_questions({"for_person": hidden_drafts})
        assert not manager.state["interaction_required"]
        assert not alerts
        manager.observe_settings_questions({"for_person": [request, publication, publication]})
        assert alerts == [True]
        manager = api["Manager"](folder, config, host, notify_question=lambda: alerts.append(True))
        manager.observe_settings_questions({"for_person": [request, publication]})
        assert alerts == [True]
        questions = manager.state["settings_questions"]
        assert set(questions) == {"q42", "draft:23"} and manager.state["interaction_required"]
        assert questions["draft:23"] == {"story": "owned", "question": draft["question"], "review": {
            "tool": "review_draft_publication", "arguments": {"factory": scope["factory"], **target}}}
        manager.observe_settings_questions({"for_person": [request]})
        assert set(manager.state["settings_questions"]) == {"q42"}
        manager.config = dict(scope, stories=[], manage_ready=True)
        manager.observe_settings_questions({"for_person": [dict(request, affected_stories=[primary])]})
        assert not manager.state["settings_questions"]
        manager.observe_settings_questions({"for_person": [request]})
        assert manager.state["settings_questions"]["q42"]["story"] == "owned"
        manager.observe_settings_questions({"for_person": [dict(request, workflow={"workflow": scope["workflow"]})]})
        assert manager.state["settings_questions"]["q42"]["story"] == "primary"
        manager.config = config
        ordinary = dict(factory=request["factory"], workflow=publication["workflow"], story=grouped,
                        kind="question", reserved="spending", answer_with=["answer_question"], question_id=51,
                        question="Approve the quoted cost?", on_you=True, delivery="chat")
        excluded = [dict(ordinary, reserved=None), dict(ordinary, answer_with=[]), dict(ordinary, on_you=False),
                    dict(ordinary, delivery="board_only"), dict(ordinary, story=primary), dict(ordinary, question_id=0),
                    dict(ordinary, workflow=request["workflow"])]
        manager.observe_settings_questions({"for_person": excluded})
        assert not manager.state["interaction_required"]
        before = len(alerts)
        manager.observe_settings_questions({"for_person": [ordinary, ordinary]})
        manager.observe_settings_questions({"for_person": [ordinary]})
        assert len(alerts) == before + 1
        assert manager.state["settings_questions"] == {"question:owned:51": {
            "story": "owned", "question_id": 51, "question": ordinary["question"],
            "review": {"tool": "needs_you", "arguments": {"factory": scope["factory"]}}}}
        manager.observe_settings_questions({"for_person": []})
        assert not manager.state["interaction_required"]


        binding = {"kind": "escalation", "story": "owned", "question": 51}
        unfamiliar = dict(ordinary, kind="new_blocker", reserved=None, answer_with=None, answer_args=binding,
                          situation="manager_blocker", question="Which launch window?", **{"for": "person"})
        for invalid in [dict(unfamiliar, on_you=False), dict(unfamiliar, delivery="board_only"),
                        dict(unfamiliar, question_id=52), dict(unfamiliar, story=primary),
                        dict(unfamiliar, run=51), dict(unfamiliar, **{"for": "manager"})]:
            manager.observe_settings_questions({"for_person": [invalid]})
            assert not manager.state["interaction_required"]
        before = len(alerts)
        manager.observe_settings_questions({"for_person": [unfamiliar, unfamiliar]})
        manager.observe_settings_questions({"for_person": [unfamiliar]})
        assert len(alerts) == before + 1
        assert manager.state["settings_questions"]["question:owned:escalation:51"]["answer_args"] == binding
        manager.observe_settings_questions({"for_person": []})
        assert not manager.state["interaction_required"]

        criterion = dict(criterion=81, text="Confirm the agreed purchase was completed.")
        signoff = dict(ordinary, kind="sign_off", answer_with=["preview_criterion_signoff"], sign_off=[criterion])
        route = dict(factory=scope["factory"], order="wo73", check=97, owner="person", action="review")
        target = dict(scope, order="wo73", check=97)
        retry = dict(publication, story=None, kind="milestone_check", route=route, review_args=target,
                     answer_with=["review_milestone_retry"], milestone_retry={"question": "Start attempt six?"})
        retry.pop("draft_publication")
        invalid = [dict(signoff, on_you=False), dict(signoff, delivery="board_only"), dict(signoff, story=primary),
                   dict(signoff, sign_off=[dict(criterion, criterion=0)]), dict(retry, review_args=dict(target, check=98)),
                   dict(retry, workflow={"workflow": "otherWorkflow"}), dict(retry, delivery="board_only")]
        manager.observe_settings_questions({"for_person": invalid + [retry]})
        assert not manager.state["interaction_required"]
        manager.config = dict(config, manage_ready=True)
        before = len(alerts)
        manager.observe_settings_questions({"for_person": [retry, signoff, retry, signoff]})
        manager.observe_settings_questions({"for_person": [retry, signoff]})
        assert len(alerts) == before + 1
        assert manager.state["settings_questions"] == {
            "retry:wo73:97": {"order": "wo73", "question": "Start attempt six?", "review": {
                "tool": "review_milestone_retry", "arguments": target}},
            "signoff:owned:81": {"story": "owned", "question": criterion["text"], "review": {
                "tool": "preview_criterion_signoff", "arguments": {
                    "factory": scope["factory"], "story": "owned", "criterion": 81}}}}
        manager.observe_settings_questions({"for_person": []})
        assert not manager.state["interaction_required"]


def station_question_handoff():
    api = runpy.run_path(str(SCRIPT))
    scope = dict(SCOPE)
    card = {"story": "owned", "reference": "#375"}
    base = dict(factory={"factory": scope["factory"]}, workflow={"workflow": scope["workflow"]},
                story=card, on_you=True, delivery="chat")
    station = dict(base, kind="approval", run=5, station="QA", answer_with=["approve_station", "send_back"])
    blocked = dict(base, kind="blocked", run=6, reserved="spending", failure_code="crew_budget",
                   why="The local limit is reached.", answer_with=["start_card", "move_card"])
    single = dict(base, kind="focused_check", focused_check={"criterion": 8, "name": "smoke", "evidence": "command"})
    group = dict(id="focused-" + "a" * 64, repository="o/r", command="npm test", members=[
        {"story": {"story": "done"}, "approved": {"id": 1}}, {"story": {"story": "continuing"}, "continuation": {"action": "wait"}},
        {"story": {"story": "elsewhere"}}, {"story": card}])
    grouped = dict(base, kind="focused_check", workflow=None, story=None, focused_check=group)
    command = dict(base, kind="command", command_run_id=7, answer_with=[])

    class ReadHost:
        def __init__(self):
            self.reads = []

        def tool(self, name, **args):
            assert name == "story_status" and args == dict(scope, story=args["story"], limit=1)
            self.reads.append(args["story"])
            workflow = "different" if args["story"] == "elsewhere" else scope["workflow"]
            return {"story": {"story": args["story"]}, "factory": base["factory"], "workflow": {"workflow": workflow}}

    def collect(rows, manage_ready=False):
        host = ReadHost()
        items = api["personal_items"]({"view": "person", "items": rows})
        receipts = api["Manager"].scoped_questions(host, scope, items, {"#375"}, manage_ready, {})
        return receipts, host.reads

    rows = [station, dict(station, kind="person", run=9), single, grouped, command,
            dict(command, story=None, command_run_id=11), blocked, dict(blocked, failure_code="governance_review", run=10,
                                                                       reserved="person_approval")]
    ignored = [dict(command, command_run_id=None), dict(command, workflow=None), dict(command, on_you=False),
               dict(station, story={"story": "unowned"}), dict(station, delivery="board_only"),
               dict(blocked, failure_code="timeout"), dict(single, focused_check={"criterion": 8, "name": "x"}),
               dict(grouped, focused_check=dict(group, members=group["members"][:3]))]
    receipts, reads = collect(ignored)
    assert not receipts and not reads
    receipts, reads = collect(rows + rows)
    assert set(receipts) == {"station:owned:5", "station:owned:9", "focused:owned:8", group["id"], "command:7",
                             "blocked:owned:6", "blocked:owned:10"} and reads == ["owned"]
    assert receipts["station:owned:5"]["run"] == 5 and receipts["station:owned:5"]["review"] == {
        "tool": "story_status", "arguments": dict(scope, story="owned", limit=1)}
    assert receipts["focused:owned:8"]["review"]["arguments"] == {"factory": scope["factory"], "story": "owned"}
    assert receipts[group["id"]]["review"] == {"tool": "proof_checks", "arguments": {
        "factory": scope["factory"], "repository": "o/r", "story": "owned"}}
    assert receipts["command:7"]["review"] == {"tool": "review_command_request", "arguments": dict(scope, request=7)}
    receipts, reads = collect(rows, manage_ready=True)
    assert "command:11" in receipts and reads == ["elsewhere", "owned"]
    receipts, _ = collect([dict(command, story=None, workflow=None)], manage_ready=True)
    assert not receipts


def external_runtime_policy_handoff():
    api = runpy.run_path(str(SCRIPT))
    args = {"factory": SCOPE["factory"], "setting": "allow_external_runtimes", "value": "on",
            "reason": "Allow this factory to send its approved checks to the linked EvalBook project."}
    row = {"kind": "blocked", "factory": {"factory": SCOPE["factory"]}, "workflow": {"workflow": SCOPE["workflow"]},
           "story": {"story": "owned"}, "run": 4, "reserved": "person_approval", "on_you": True, "delivery": "chat",
           "blocked_on": {"missing": "evalbook_policy"}, "answer_with": ["change_factory_setting"],
           "question": "Allow external runtimes for this factory?", "review_args": args}
    def collect(rows):
        # A detached manager can form this receipt from a needs_you read alone.
        return api["Manager"].scoped_questions(None, SCOPE, rows, {"owned", "second"}, False, {})
    receipts = collect([row, dict(row, story={"story": "second"}, run=5), row])
    assert list(receipts.values()) == [{"story": "owned", "question": row["question"],
                                       "review": {"tool": "change_factory_setting", "arguments": args}}]
    variants = [{"factory": {"factory": "elsewhere"}}, {"workflow": {"workflow": "elsewhere"}},
                {"story": {"story": "elsewhere"}}, {"delivery": "board_only"}, {"on_you": False},
                {"reserved": "spending"}, {"question": " "}, {"answer_with": []},
                {"answer_with": "change_factory_setting"}, {"blocked_on": {"missing": "other"}}]
    variants += [{"review_args": dict(args, **changes)} for changes in (
        {"factory": "elsewhere"}, {"setting": "other"}, {"value": "off"}, {"reason": " "}, {"extra": 1})]
    assert not collect([dict(row, **changes) for changes in variants])


def story_run_limit_handoff():
    api = runpy.run_path(str(SCRIPT))
    factory = SCOPE["factory"]
    args = {"factory": factory, "setting": "max_runs_per_card", "value": "2", "reason":
            "The story has used 1 runs. Raise the per-story limit to 2 so eligible waiting work can resume."}
    question = ("Raise the limit from 1 to 2 runs per story in Bookbag? This applies to every story in the factory. "
                "Eligible waiting runs will resume.")
    def row(arguments):
        return {"kind": "blocked", "reserved": "spending", "factory": {"factory": factory},
                "workflow": {"workflow": SCOPE["workflow"]}, "story": {"story": "owned"}, "run": 4,
                "label": "Story run limit", "on_you": True, "delivery": "chat", "question": question,
                "answer_with": ["change_factory_setting"], "review_args": arguments,
                "blocked_on": {"kind": "policy", "missing": "max_runs_per_card",
                               "detail": "This story has used 1 runs. The factory allows 1 per story.",
                               "propose_with": {"tool": "change_factory_setting", "arguments": arguments}}}
    def collect(rows):
        return api["Manager"].scoped_questions(None, SCOPE, rows, {"owned", "second"}, False, {})
    first = row(args)
    later = row(dict(args, value="10000"))
    later["question"] = "Raise the limit to 10000 runs per story in Bookbag?"
    receipts = collect([first, dict(first, story={"story": "second"}), later, first])
    assert list(receipts.values()) == [{"story": "owned", "question": item["question"],
                                        "review": item["blocked_on"]["propose_with"]} for item in (first, later)]
    assert list(receipts) == [f"factory-setting:{factory}:max_runs_per_card:{n}" for n in (2, 10000)]
    variants = [{"workflow": None}, {"factory": {"factory": "elsewhere"}}, {"story": {"story": "elsewhere"}},
                {"delivery": "board_only"}, {"on_you": False}, {"answer_with": []}, {"reserved": "person_approval"},
                {"review_args": dict(args, value="3")}, {"blocked_on": {"missing": "max_runs_per_card"}},
                {"blocked_on": dict(first["blocked_on"], propose_with={"tool": "start_card", "arguments": args})},
                {"blocked_on": dict(first["blocked_on"], missing="milestone_attempts")}]
    assert not collect([dict(first, **changes) for changes in variants])
    assert not collect([row(dict(args, **changes)) for changes in (
        {"setting": "max_spend"}, {"factory": "elsewhere"}, {"extra": "unscoped"}, {"reason": ""},
        {"value": 2}, {"value": "0"}, {"value": "-1"}, {"value": "1.5"}, {"value": "10001"})])
    other = row(dict(args, setting="manager_recovery", value="on", reason="Enable manager recovery."))
    other["blocked_on"]["missing"] = "manager_recovery"
    other.update(reserved="person_approval", question="Enable manager recovery for Bookbag?")
    assert list(collect([other]).values()) == [{"story": "owned", "question": other["question"],
                                                "review": other["blocked_on"]["propose_with"]}]


def project_choice_row(story="adopted"):
    factory = SCOPE["factory"]
    choices = [{"project": name, "effect": effect, "tool": tool, "link_id": link,
                "arguments": {"factory": factory, "link_id": link, "revision": "snapshot1"}}
               for name, effect, tool, link in (("Bookbag", "Use this project", "select_evalbook_proof_project", 3),
                    ("Archive", "Reconnect first", "reconnect_evalbook_proof_project", 4))]
    return {"factory": {"factory": factory}, "workflow": {"workflow": SCOPE["workflow"]}, "story": {"story": story},
            "kind": "blocked", "on_you": True, "delivery": "chat", "answer_with": ["list_evalbook_proof_projects"],
            "proof_project_choice": {"factory": factory, "revision": "snapshot1", "question": "Choose a proof project.", "choices": choices}}


def first_project_choice_row(story="adopted"):
    row = project_choice_row(story)
    packet = row["proof_project_choice"]
    packet.update(revision="first-snapshot", question="Which EvalBook project should this factory use?", choices=[])
    for tool, field, value, name, effect in (
        ("link_evalbook_proof_project", "project_id", "customer-project", "Customer checks", "Link the existing project."),
        ("create_evalbook_proof_project", "project_name", "Bookbag checks", "Bookbag checks", "Create and link a new project."),
    ):
        packet["choices"].append({"tool": tool, field: value, "project": name, "effect": effect,
                                  "arguments": {"factory": packet["factory"], "revision": packet["revision"], field: value}})
    return row


def project_selection_handoff():
    api = runpy.run_path(str(SCRIPT))
    status_calls = []
    class Reader:
        def tool(self, tool, **args):
            status_calls.append((tool, args))
            return {field: {field: args[field]} for field in ("factory", "workflow", "story")}
    def collect(rows):
        return api["Manager"].scoped_questions(Reader(), SCOPE, rows, {"owned"}, False, {})
    row = project_choice_row("owned")
    packet = row["proof_project_choice"]
    first = packet["choices"][0]
    key = "proof-project:factoryA:snapshot1"
    expected = {"story": "owned", "question": packet["question"], "review": {
        "tool": "list_evalbook_proof_projects", "arguments": {"factory": SCOPE["factory"]}}}
    assert collect([row, row]) == {key: expected} and not status_calls
    grouped = dict(project_choice_row("outside"), workflow={"workflow": "other"},
                   affected_stories=[{"story": "outside"}, {"story": "owned"}])
    assert collect([grouped, grouped]) == {key: expected}
    assert status_calls == [("story_status", {**SCOPE, "story": "owned", "limit": 1})]
    assert not collect([dict(row, **change) for change in ({"on_you": False}, {"delivery": "board_only"},
        {"answer_with": []}, {"factory": {"factory": "other"}}, {"workflow": {"workflow": "other"}})])
    assert not collect([dict(row, proof_project_choice=dict(packet, **change)) for change in (
        {"factory": "other"}, {"choices": []}, {"choices": [first, first]}, {"choices": [dict(first, tool="set_workspace_flow")]},
        {"choices": [dict(first, arguments=dict(first["arguments"], revision="old"))]},
        {"choices": [dict(first, arguments=dict(first["arguments"], factory="other"))]},
        {"choices": [dict(first, link_id=True, arguments=dict(first["arguments"], link_id=True))]})])

    new_row = first_project_choice_row("owned")
    new_packet = new_row["proof_project_choice"]
    new_key = "proof-project:factoryA:first-snapshot"
    expected_first_review = {**expected, "question": new_packet["question"]}
    def collect_options(options):
        return collect([dict(new_row, proof_project_choice=dict(new_packet, choices=options))])
    assert collect([new_row, new_row]) == {new_key: expected_first_review}
    for option in new_packet["choices"]:
        assert collect_options([option]) == {new_key: expected_first_review}
        field = "project_id" if option["tool"] == "link_evalbook_proof_project" else "project_name"
        args = option["arguments"]
        assert not collect_options([option, option])
        for change in ({"tool": "set_workspace_flow"}, {"tool": []}, {"project": ""}, {"effect": " "},
                       {"arguments": dict(args, revision="older")}, {"arguments": dict(args, factory="other")},
                       {"arguments": dict(args, link_id=77)}, {"arguments": dict(args, **{field: "different"})}):
            assert not collect_options([dict(option, **change)])
        for value in (" ", 1, True, None, []):
            assert not collect_options([dict(option, **{field: value}, arguments=dict(args, **{field: value}))])
    assert not collect([dict(new_row, delivery="board_only"), dict(new_row, on_you=False)])


def independent_settings_row(kind):
    reviewer = kind == "factory_change"
    decision = ("fe844cab-aaec-495a-9502-34f7f15b1c53" if reviewer else "194652f2-f713-4bfa-8fa7-d586abb933f7")
    return {"factory": {"factory": SCOPE["factory"], "name": "Bookbag"}, "workflow": None, "story": None,
            "kind": kind, "decision": decision, "status": "pending", "can_answer": True, "on_you": True, "delivery": "chat",
            "reserved": "person_approval", "answer_with": ["review_" + kind],
            "question": "Approve the proposed change?" if reviewer else "Apply the reviewed change?",
            "review_args": {"factory": SCOPE["factory"], "change" if reviewer else "decision": decision},
            **({"change_id": 19, "revision": 3, "digest": "e" * 64} if reviewer else {})}


def independent_settings_handoff():
    api = runpy.run_path(str(SCRIPT))
    def collect(rows):
        # An authenticated person can have a factory-level review with no assigned stories.
        return api["Manager"].scoped_questions(None, SCOPE, rows, set(), False, {})
    for kind, field in (("factory_change", "change"), ("manager_setting", "decision")):
        row = independent_settings_row(kind)
        args = row["review_args"]
        expected = {"question": row["question"], "review": {"tool": "review_" + kind, "arguments": args}}
        assert collect([row, row]) == {f"{kind}:{args[field]}": expected}
        variants = [{"on_you": False}, {"can_answer": False}, {"delivery": "board_only"}, {"status": "approved"},
                    {"reserved": "spending"}, {"factory": {"factory": "wrong"}}, {"story": {"story": "owned"}},
                    {"workflow": {"workflow": SCOPE["workflow"]}}, {"question": " "}, {"answer_with": ["answer_" + kind]},
                    {"answer_with": "review_" + kind}, {"review_args": dict(args, factory="wrong")},
                    {"review_args": dict(args, revision=4)}, {"review_args": dict(args, **{field: 19})},
                    {"review_args": {"factory": SCOPE["factory"]}}, {"review_args": None},
                    {"decision": None}, {"decision": "df7c9db2-3af8-4113-bd66-91f4274db300"}]
        if field == "change":
            variants += [{"change_id": False}, {"change_id": -1}]
        assert not collect([dict(row, **variant) for variant in variants])


def interactive_question_entry():
    api = runpy.run_path(str(SCRIPT))
    for platform, executable in [("darwin", "osascript"), ("linux", "notify-send")]:
        with patch.object(sys, "platform", platform), patch.object(subprocess, "run") as notify:
            api["notify_manager_question"]()
            notify.assert_called_once()
            command = notify.call_args.args[0]
            assert command[0] == executable
            assert "Your Factory manager has a question for you. Continue your connected Codex or ChatGPT manager chat to see it." in command[-1]
    with tempfile.TemporaryDirectory() as folder:
        result = subprocess.run([sys.executable, str(SCRIPT), "status", "--factory", SCOPE["factory"],
                                 "--workflow", SCOPE["workflow"]], capture_output=True, text=True, check=True,
                                env={**os.environ, "XDG_STATE_HOME": folder, "PATH": ""})
        status = json.loads(result.stdout)
        assert not status["running"] and not status["enabled"]
        assert status["questions_in_chat"] == {"tool": "needs_you", "arguments": {**SCOPE, "view": "person"}}


def question_watcher_lifecycle():
    import fcntl
    with tempfile.TemporaryDirectory() as scratch:
        root = Path(scratch)
        folder = root / "state/codebook/codex-manager/factoryA/wf9"
        folder.mkdir(parents=True)
        codex = root / "codex"
        codex.write_text("#!" + sys.executable + "\nimport runpy, sys\nsys.argv=['fixture','--host-fixture']\nrunpy.run_path("
                         + repr(str(Path(__file__).resolve())) + ", run_name='__main__')\n")
        codex.chmod(0o700)
        for binary in ("osascript", "notify-send"):
            executable = root / binary
            executable.write_text("#!/bin/sh\necho notice >> \"$CODEBOOK_TEST_FIXTURE/notices\"\n")
            executable.chmod(0o700)
        env = {**os.environ, "PATH": str(root), "CODEBOOK_TEST_FIXTURE": scratch, "XDG_STATE_HOME": str(root / "state")}
        def cli(action, check=True):
            return subprocess.run([sys.executable, str(SCRIPT), action, "--factory", SCOPE["factory"],
                                   "--workflow", SCOPE["workflow"]], capture_output=True, text=True,
                                  check=check, timeout=8, env=env)
        def status():
            return json.loads(cli("status").stdout)["question_watcher"]
        def stop():
            cli("questions-stop")
            until(lambda: not status()["running"])
        row = {"kind": "question", "factory": {"factory": "factoryA"}, "workflow": {"workflow": "wf9"},
               "story": {"story": "adopted"}, "on_you": True, "delivery": "chat", "reserved": True,
               "answer_with": ["answer_question"], "question_id": 7, "question": "Approve the purchase?"}
        reviewer = independent_settings_row("factory_change")
        first_project = first_project_choice_row()
        cfg = {"questions_only": True, "questions": [row, reviewer, project_choice_row(), project_choice_row(),
                first_project, first_project,
                dict(independent_settings_row("manager_setting"), delivery="board_only"), {**row, "on_you": False, "question_id": 8},
                {**row, "workflow": {"workflow": "wf2"}, "question_id": 9},
                {**row, "story": {"story": "unowned"}, "question_id": 10}]}
        write(root / "factory.json", cfg)
        write(root / "turns.json", [])
        # An already running legacy manager holds its own lock. Its controls and journal stay byte-for-byte intact.
        with (folder / "owner.lock").open("a+") as station:
            fcntl.flock(station, fcntl.LOCK_EX)
            assert cli("questions-start", check=False).returncode
            write(folder / "control.json", {**SCOPE, "running": True, "cwd": scratch, "stories": ["assigned"]})
            write(folder / "status.json", {"adopted": ["adopted"], "cursor": 35})
            saved = {p: p.read_bytes() for p in (folder / "control.json", folder / "status.json")}
            try:
                cli("questions-start")
                until(lambda: (root / "notices").exists())
                first = status()
                assert first["running"] and first["phase"] == "watching" and first["last_read"] > 0
                first_project_key = "proof-project:factoryA:first-snapshot"
                questions = first["settings_questions"]
                assert set(questions) == {"question:adopted:7", "proof-project:factoryA:snapshot1", first_project_key,
                                          "factory_change:" + reviewer["review_args"]["change"]}
                assert questions[first_project_key] == {
                    "story": "adopted", "question": first_project["proof_project_choice"]["question"],
                    "review": {"tool": "list_evalbook_proof_projects", "arguments": {"factory": SCOPE["factory"]}}}
                assert cli("questions-start", check=False).returncode
                stop()
                cli("questions-start")
                until(lambda: status().get("phase") == "watching")
                assert status()["settings_questions"] == questions
                assert (root / "notices").read_text().splitlines() == ["notice"]
                assert (root / "question_reads").read_text().splitlines() == ["read", "read"]
                assert all(p.read_bytes() == content for p, content in saved.items())
                assert json.loads((root / "turns.json").read_text()) == []
            finally:
                stop()
            assert status()["phase"] == "stopped"
            assert json.loads(cli("status").stdout)["running"]


def runner_proof_prompt():
    api = runpy.run_path(str(SCRIPT))
    item = dict(key="story:1", story="story", run=1, station="Development", agent="Alex")
    text = api["prompt"](dict(SCOPE), item)
    assert "request_proof" in text and 'executor "runner"' in text
    assert "pending evalbook_consent" in text and "saved EvalBook placement" in text
    assert "you never report a verified result yourself" in text and "proof_result" in text


if __name__ == "__main__":
    if sys.argv[1:] == ["--host-fixture"]:
        fake_server()
    else:
        rehearsal()
        refused_worker_creation()
        print("ok 1 - "+NAME)
        development_routing()
        print("ok 2 - Development dispatch respects repository capabilities and leaves proof permissions intact")
        sys.dont_write_bytecode = True
        from paired_git_fixture import exercise
        exercise(runpy.run_path(str(SCRIPT)))
        print("ok 3 - Paired local Git operations bind the worker checkout and keep device signing outside the worker")
        obsolete_operator_holds()
        print("ok 4 - local manager reconciles obsolete operator holds while preserving live decisions")
        print("ok 5 - manage-ready continues eligible local station work after completion and restart")
        from milestone_manager import exercise as milestone_wakes
        milestone_wakes()
        print("ok 6 - Codex wakes follow the exact milestone route")
        from milestone_manager import manager_recovery
        manager_recovery()
        print("ok 7 - Codex follows typed recovery targets, verifies receipts and preserves the old policies")
        from milestone_manager import held_observation
        held_observation()
        print("ok 8 - held and pending supervisors observe existing receipts without starting work")
        claim_before_model()
        print("ok 9 - Codex claims a station before spending a model turn")
        signed_out_hold()
        print("ok 10 - codex manager holds as signed out and never starts a turn without a chatgpt account")
        runner_proof_prompt()
        print("ok 11 - codex run requests runner proof for a delegated check")
        settings_question_handoff()
        print("ok 12 - detached manager hands scoped settings questions to chat using read-only receipts")
        interactive_question_entry()
        print("ok 13 - desktop notifications and stopped manager status point to the connected chat")
        question_watcher_lifecycle()
        print("ok 14 - question watcher coexists with a legacy supervisor and deduplicates across restarts without dispatch")
        station_question_handoff()
        print("ok 15 - scoped station, check, budget and command questions reach chat through read-only reviews")
        external_runtime_policy_handoff()
        print("ok 16 - external runtime policy holds surface the exact scoped settings review once")
        story_run_limit_handoff()
        print("ok 17 - a factory setting proposal surfaces its exact target once for its authorized owner")
        independent_settings_handoff()
        print("ok 18 - independent reviewer and requester receive the exact personal factory setting reviews")
        project_selection_handoff()
        print("ok 19 - proof project choices are scoped and deduplicated for the connected person")
        print("1..19")
