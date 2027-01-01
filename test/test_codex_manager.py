"""One disposable local host lifecycle. No network, account, model or actual factory."""
import json
import os
import re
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
            elif tool == "factory_guide":
                rows = [{"ready": ready, "workflow": "Software", "story": story,
                         "start_with": f'confirm_stories {{ proposal: "wo2", stories: [{item}] }}',
                         "proposal": {"proposal": "wo2", "item": item}} for story, item, ready in
                        (("uncertain", 8, cfg.get("ambiguous", False)), ("newStory", 9, cfg["ready"]))]
                page = {"stories": rows} if args.get("backlog_offset") else {"stories": [], "next_offset": 1}
                data = {"factory": {"factory": "factoryA"}, "workflow": {"workflow": "wf9", "name": "Software"},
                        "you": {"may_run_here": True}, "backlog": page}
            elif tool == "confirm_stories":
                assert args == {**{"factory": "factoryA", "proposal": "wo2", "stories": args["stories"]},
                                "run_location": "here", "start": True}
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
                data = {"proposal": {"proposal": "wo2"}, "created": created}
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
                       tiles={"working":1}, events=[])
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
            if name == "factory_guide":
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


    # A person answered a waiting worker. The server reoffers the SAME run.
    # A completed notice survives restart and must not suppress a new claim.
    with tempfile.TemporaryDirectory() as directory:
        folder = Path(directory)
        observer = Observer({"ready": 8})
        cfg = {**cfg, "cwd": directory, "stories": ["ready"]}
        write(folder/"control.json", cfg)
        write(folder/"status.json", {"cursor": 99, "notices": {"ready:8": {"attempts": 1, "done": True}}})
        answer = {"kind": "human.commented", "outcome": "answered_question", "card": {"key": "ready"}, "run": 8}
        page = [dict(answer, id=99), dict(answer, id=100, outcome="commented"),
                dict(answer, id=101, run=9), dict(answer, id=102, card={"key": "other"})]
        def tick():
            manager = api["Manager"](folder, cfg, observer)
            with patch.dict(manager.tick.__globals__, {"read_events": lambda *a: (page[-1]["id"], page)}):
                manager.tick()
            return manager
        assert not tick().state.get("active") and not observer.turns
        manager = api["Manager"](folder, cfg, observer)
        for event in [dict(answer, id=103, kind="run.needs_person", outcome="question"), dict(answer, id=104)]:
            manager.next_settings_read = float("inf")
            with patch.dict(manager.tick.__globals__, {"read_events": lambda *a: (event["id"], [event])}):
                manager.observe_events(SCOPE)
            assert manager.next_settings_read == 0
        page.extend([dict(answer, id=104), dict(answer, id=105, kind="run.external_sent", outcome="here")])
        records["ready"]["waiting"]["claimed"] = True
        assert not tick().state.get("active") and not observer.turns
        records["ready"]["waiting"]["claimed"] = False
        manager = tick()
        assert len(observer.turns) == 1, "answered run never reclaimed"
        key = manager.state.pop("active")["key"]
        assert key != "ready:8"
        manager.state["notices"][key]["done"] = True
        manager.record("Second claim confirmed")
        assert not tick().state.get("active") and len(observer.turns) == 1
        page.append(dict(answer, id=106))
        assert tick().state["active"]["key"] != key and len(observer.turns) == 2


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
    factory_repository = "acme/app"
    states = {"private": (10, "Development"), "public": (11, "Development"), "review": (12, "QA")}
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
            if name == "factory_guide":
                return {"factory": {"factory": "factoryA"}, "workflow": {"workflow": "wf9", "name": "Software"},
                        "repositories": [{"name": factory_repository, "url": servers[factory_repository]+factory_repository, "writable": True}],
                        "you": {"may_run_here": True}}
            if name == "factory_operations":
                return {"snapshot": {"control": {"paused": False}, "tiles": {"working": len(claimed)}}}
            if name == "list_my_work":
                return {"work": [{"story": story, "where": "here", "run": run, "claimed": story in claimed,
                                  "claimed_by_you": story in claimed,
                                  "factory": {"factory": "factoryA"}, "workflow": {"workflow": "wf9"}}
                                 for story, (run, _) in states.items()]}
            assert name == "story_status"
            story = args["story"]
            run, station = states[story]
            return {"story": {"story": story}, "run": {"run": run},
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
        # The second one is a project within a group of a group at GitLab.
        servers = {"acme/app": "https://github.com/", "acme/tools/plugin": "https://gitlab.example:8443/"}
        for repo in servers:
            project = root/repo.split("/")[-1]
            subprocess.run([git, "init", "-q", str(project)], check=True)
            subprocess.run([git, "-C", str(project), "remote", "add", "origin", f"{servers[repo]}{repo}.git"], check=True)
            routes[repo] = {"repository": repo, "checkout": str(project), "permissions": project.name+"-permissions",
                            "config_profile": "development-fixture", "revision": 1}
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
                " sys.argv[1:1] = ['-c', "+repr("url."+str(upstream)+".insteadOf=https://gitlab.example:8443/acme/tools/plugin.git")+"]\n"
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
                api["Host"](routes["acme/tools/plugin"]["checkout"], development=routes["acme/tools/plugin"])
                argv = spawn.call_args.args[0]
                assert argv[:4] == ["codex", "-c", "features.network_proxy=true", "-c"]
                assert argv[5:] == ["-c", 'default_permissions="plugin-permissions"', "app-server", "--stdio"]
                assert argv[4].startswith("permissions.plugin-permissions=") and '"github.com" = "allow"' in argv[4] and "unrelated" not in argv[4]
            else:
                try:
                    api["Host"](routes["acme/tools/plugin"]["checkout"], development=routes["acme/tools/plugin"])
                except api["Hold"]:
                    assert not spawn.called
                else:
                    raise AssertionError("An unavailable overlay parser must hold before dispatch.")
        config = {**SCOPE, "running": True, "cwd": scratch, "stories": ["public", "review"], "manage_ready": False, "development_routes": routes}
        private_folder = root/"private"
        private_folder.mkdir()
        private_config = {**config, "stories": ["private"]}
        write(private_folder/"control.json", private_config)
        private = manager_type(private_folder, private_config, Observer())
        write(root/"control.json", config)
        manager = manager_type(root, config, Observer())
        with patch.dict(manager_type.tick.__globals__, {"Host": RoutedHost}):
            private.tick()
            factory_repository = "acme/tools/plugin"
            # The same name on another server is another repository.
            servers[factory_repository] = "https://github.com/"
            other_folder = root/"other-server"
            other_folder.mkdir()
            write(other_folder/"control.json", config)
            other = manager_type(other_folder, config, Observer())
            other.tick()
            assert probes.pop() == ("acme/tools/plugin", 2)
            assert "does not match" in other.state["development_holds"]["public:11"]["reason"]
            calls.clear()
            servers[factory_repository] = "https://gitlab.example:8443/"
            manager.tick()
            assert manager.state["active"]["key"] == "public:11"
            assert probes == [("acme/app", 5), ("acme/tools/plugin", 0)]
            assert "authentication" in private.state["development_holds"]["private:10"]["reason"]
            claimed.add("public")
            manager.tick()
            assert manager.state["active"]["key"] == "review:12" and len(probes) == 2
            turns = [(repo, method) for repo, method, _ in calls if method == "turn/start"]
            assert turns == [("acme/tools/plugin", "turn/start"), ("ordinary", "turn/start")]
            qa_start = next(params for repo, method, params in calls if repo == "ordinary" and method == "thread/start")
            assert qa_start["sandbox"] == "workspace-write" and "permissions" not in qa_start and qa_start["cwd"] == scratch
            assert not any("proof" in method for _, method, _ in calls)
            project = Path(routes["acme/tools/plugin"]["checkout"])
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
                    assert manager.state["active"]["key"] == "review:12" and probes[-1] == ("acme/tools/plugin", 3), relative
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
                assert probes[-1] == ("acme/tools/plugin", 0) and manager.state["active"]["key"] == "public:11"
                assert subprocess.check_output(list_refs, text=True).splitlines() == normal_refs
                assert not list(project.glob(".codebook-preflight-*"))
                trees = subprocess.check_output([git, "-C", str(project), "worktree", "list", "--porcelain"], text=True)
                assert trees.count("worktree ") == 1 and upstream_head in (repository/"FETCH_HEAD").read_text()



def connector_hold():
    import queue
    api = runpy.run_path(str(SCRIPT))
    host = object.__new__(api["Host"])
    host.serial = 0
    host.answers = queue.Queue()
    sent = []
    host.send = sent.append
    host.answers.put({"id": 1, "error": {"code": -32603, "message": "private upstream information"}})
    try:
        host.call("mcpServer/tool/call", {"server": "codebook", "tool": "complete_work"})
        raise AssertionError("missing connector hold")
    except api["Refused"] as exc:
        assert "check-codex-tools.py" in str(exc) and "station receipt" in str(exc)
        assert "private" not in str(exc) and len(sent) == 1


def connector_timeout_recovery():
    import queue
    from unittest.mock import Mock
    api = runpy.run_path(str(SCRIPT))
    host = object.__new__(api["Host"])
    host.serial, host.approval_threads, host.answers = 0, set(), queue.Queue()
    sent = []
    host.send = sent.append
    params = {"server": "codebook", "tool": "complete_work"}
    # One late success from the same request after two full rate windows plus tool time.
    with patch.object(api["time"], "monotonic", side_effect=[100, 252, 252]), patch.object(
            host.answers, "get", return_value={"id": 1, "result": {"recorded": True}}) as read:
        assert host.call("mcpServer/tool/call", params) == {"recorded": True}
        read.assert_called_once_with(timeout=58)
    assert len(sent) == 1
    host.serial = 0
    sent.clear()

    def timeout(*, timeout):
        assert 209 < timeout <= 210
        raise queue.Empty
    with patch.object(host.answers, 'get', timeout):
        try:
            host.call("mcpServer/tool/call", params)
            raise AssertionError("timed-out write treated as confirmed")
        except api["ConnectorInterrupted"] as error:
            failed = error
    host.answers.put({"id": 1, "result": {"recorded": True}})
    host.answers.put({"id": 2, "result": {"status": "active"}})
    assert host.call("mcpServer/tool/call", {"server": "codebook", "tool": "story_status"}) == {"status": "active"}
    assert [m['params']['tool'] for m in sent] == ["complete_work", "story_status"]
    with tempfile.TemporaryDirectory() as scratch:
        host.close = Mock()
        isolated = Mock(approval_threads=set())
        manager = api["Manager"](Path(scratch), dict(SCOPE, running=True), host)
        manager.development_hosts["dev"] = isolated
        manager.state["active"] = {"thread": "station", "turn": "turn1", "key": "s:1"}
        assert manager.handle_failure(failed, 1) == 5
        manager.state["workers"]["s:1"] = manager.state.pop("active")
        assert manager.handle_failure(failed, 5) == 30
        # A refused monitoring read used to terminate the app server and
        # interrupt a healthy regression turn while its server lease stayed live.
        host.observer = "observer"
        for name in ("factory_operations", "factory_events", "factory_guide", "story_status", "list_my_work", "needs_you"):
            with patch.object(host, "call", return_value={"isError": True}) as rpc:
                try:
                    host.tool(name, factory="factoryA")
                    raise AssertionError("refusal not reported")
                except api["Hold"] as denied:
                    manager.handle_failure(denied, 1)
                rpc.assert_called_once()
            assert manager.host is host, "read error killed the live worker"
            assert manager.state["phase"] == "held" and manager.last_scan == 0
        with patch.object(host, "call", return_value={"isError": True}):
            try:
                host.tool("confirm_stories")
                raise AssertionError("write refusal not reported")
            except api["Hold"] as denied:
                assert type(denied) is api["Hold"]
        assert manager.host is host and manager.development_hosts["dev"] is isolated
        host.close.assert_not_called()
        isolated.close.assert_not_called()
        assert "s:1" in json.loads((Path(scratch)/"status.json").read_text())["workers"]
        order = []
        manager.service_git = lambda: order.append("git")
        manager.observe_workers = lambda: order.append("workers")
        manager.report_usage = lambda: order.append("usage")
        manager.observe = Mock(side_effect=failed)
        try:
            manager.tick()
            raise AssertionError("monitor failure ignored")
        except api["ConnectorInterrupted"]:
            assert order == ["git", "workers", "usage"]
        manager.state["workers"].clear()
        assert manager.handle_failure(failed, 1) == 60
        host.close.assert_called_once()
        isolated.close.assert_called_once()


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


def owner_question_handoff():
    """codex manager uses ask_person and answer_question for every owner question"""
    api = runpy.run_path(str(SCRIPT))
    scope = dict(SCOPE)
    config = dict(scope, stories=["#372"], manage_ready=False)
    grouped = dict(story="owned", reference="#372")
    primary = dict(story="primary", reference="#371")
    setting = {"tool": "change_factory_setting", "args": {"factory": scope["factory"], "setting": "feature_flags",
                                                          "value": True, "reason": "Ship changes behind a flag."}}
    calls = []

    class ReadHost:
        def tool(self, name, **args):
            calls.append(name)
            raise AssertionError(f"unexpected unattended action {name}")

    def question(**changes):
        return {**dict(factory={"factory": scope["factory"]}, workflow={"workflow": scope["workflow"]}, story=grouped,
                       kind="question", reserved="spending", answer_with=["answer_question"], question_id=51,
                       question="Raise the limit from 1 to 2 runs per story?", on_you=True, delivery="chat",
                       proposed_action=setting, yes_no=True), **changes}

    with tempfile.TemporaryDirectory() as scratch:
        manager = api["Manager"](Path(scratch), config, ReadHost())
        alerts = []
        manager.notify_question = lambda: alerts.append(True)
        story_question = question()
        manager.observe_settings_questions({"for_person": [story_question, story_question]})
        manager.observe_settings_questions({"for_person": [story_question]})
        assert alerts == [True] and manager.state["interaction_required"] is True
        assert manager.state["settings_questions"] == {"question:owned:51": {
            "story": "owned", "question_id": 51, "question": story_question["question"],
            "answer": {"tool": "answer_question", "arguments": {"story": "owned", "kind": "escalation", "question": 51}},
            "proposed_action": setting}}

        # A factory-wide question (a setting asked on the factory) reaches its owner whatever stories are assigned.
        manager.config = dict(scope, stories=[], manage_ready=False)
        factory_question = question(story=None, workflow=None, question_id=60, reserved="settings",
                                    question="Turn on Send to TokenFox for this factory?")
        manager.observe_settings_questions({"for_person": [factory_question]})
        assert manager.state["settings_questions"] == {f"question:{scope['factory']}:escalation:60": {
            "question_id": 60, "question": factory_question["question"],
            "answer": {"tool": "answer_question", "arguments": {"factory": scope["factory"], "kind": "escalation", "question": 60}},
            "proposed_action": setting}}
        # Live needs_you gives factory decisions an explicit binding, even without a card.
        args = {"factory": scope["factory"], "question": 60, "kind": "escalation"}
        live = {**factory_question, "for": "person", "answer_args": args,
                "workflow": {"workflow": scope["workflow"]}, "run": None}
        key = f"question:{scope['factory']}:escalation:60"
        manager.observe_settings_questions({"for_person": [live, live]})
        assert manager.state["settings_questions"][key]["answer"]["arguments"] == args
        assert manager.state["settings_questions"][key]["proposed_action"] == setting
        assert len(alerts) == 2
        manager.record("waiting")
        manager = api["Manager"](Path(scratch), manager.config, ReadHost(), lambda: alerts.append(True))
        manager.observe_settings_questions({"for_person": [live]})
        assert len(alerts) == 2 and manager.state["interaction_required"]
        status = api["health"](manager.state, api["plugin_version"]())
        assert status["version_match"] and status["pending_decisions"] == 1
        assert not api["health"](manager.state, "older")["version_match"]
        assert api["health"]({}, "unknown")["version_match"] is None
        meters = api["health"]({"usage_pending": {"a": {"unavailable": True}, "b": {}}}, "test")
        assert meters["usage_waiting"] == meters["usage_unavailable"] == 1
        # The watcher uses the same filter with a person-only snapshot.
        pick = lambda rows: api["Manager"].scoped_questions(ReadHost(), scope,
            api["personal_items"]({"view": "person", "items": rows}), set(), False)
        assert list(pick([dict(live, workflow=None)])) == [key]
        assert not pick([dict(live, **bad) for bad in (
            {"answer_args": dict(args, factory="elsewhere")}, {"answer_args": dict(args, question=61)},
            {"answer_args": dict(args, kind="run")}, {"answer_args": dict(args, kind="bogus")},
            {"answer_args": dict(args, story="bad")}, {"story": grouped}, {"run": 60},
            {"workflow": {"workflow": "other"}}, {"for": "manager"}, {"approved": False},
            {"on_you": False}, {"delivery": None}, {"status": "resolved"})])
        manager.observe_settings_questions({"for_person": []})
        assert not manager.state["settings_questions"] and not manager.state["interaction_required"]
        manager.config = config

        # The run and escalation bindings CodeBook returns are what answer_question receives, unchanged.
        binding = {"kind": "escalation", "story": "owned", "question": 52}
        unfamiliar = question(kind="new_blocker", reserved=None, answer_with=None, answer_args=binding, question_id=52,
                              situation="manager_blocker", question="Which launch window?", proposed_action=None,
                              **{"for": "person"})
        manager.observe_settings_questions({"for_person": [unfamiliar]})
        record = manager.state["settings_questions"]["question:owned:escalation:52"]
        assert record["answer"] == {"tool": "answer_question", "arguments": binding} and record["answer_args"] == binding
        assert record["situation"] == "manager_blocker" and "proposed_action" not in record

        # Out of scope, or already answered no: nothing to ask.
        excluded = [question(on_you=False), question(delivery=None), question(factory={"factory": "other"}),
                    question(story=primary), question(workflow={"workflow": "otherWorkflow"}), question(question_id=0),
                    question(answer_with=[]), question(reserved=None), question(question=" "),
                    question(status="declined"), question(approved=False),
                    question(story=None, workflow={"workflow": "otherWorkflow"}, question_id=61)]
        manager.observe_settings_questions({"for_person": excluded})
        assert manager.state["settings_questions"] == {} and not manager.state["interaction_required"]

        # The old per-kind review packets are not questions any more: CodeBook asks each of them with ask_person.
        base = dict(factory={"factory": scope["factory"]}, workflow={"workflow": scope["workflow"]}, story=grouped,
                    on_you=True, delivery="chat")
        retired = [
            dict(base, evalbook_consent=dict(status="pending", can_answer=True, question_id="q42", question="Allow?")),
            dict(base, draft_publication=dict(id=23, status="pending", can_answer=True, question="Publish?"),
                 review_args={"story": "owned", "decision": 23}),
            dict(base, kind="proof_host", proof_host=dict(decision=15, status="pending", can_answer=True, question="Allow?"),
                 review_args={**scope, "decision": 15}, answer_with=["review_proof_host"]),
            dict(base, story=None, workflow=None, kind="factory_change", decision="fe844cab-aaec-495a-9502-34f7f15b1c53",
                 status="pending", can_answer=True, reserved="person_approval", answer_with=["review_factory_change"],
                 question="Approve?", review_args={"factory": scope["factory"], "change": "fe844cab-aaec-495a-9502-34f7f15b1c53"}),
            dict(base, kind="command", command_run_id=7, answer_with=[]),
            dict(base, story=None, kind="milestone_check", answer_with=["review_milestone_retry"],
                 route=dict(factory=scope["factory"], order="wo73", check=97, owner="person", action="review"),
                 review_args=dict(scope, order="wo73", check=97), milestone_retry={"question": "Start attempt six?"}),
            dict(base, kind="blocked", run=4, reserved="person_approval", answer_with=["change_factory_setting"],
                 blocked_on={"missing": "evalbook_policy"}, question="Send to TokenFox?",
                 review_args={"factory": scope["factory"], "setting": "send_to_evalbook", "value": "on", "reason": "r"}),
        ]
        manager.config = dict(config, manage_ready=True)
        manager.observe_settings_questions({"for_person": retired})
        assert manager.state["settings_questions"] == {} and not calls


    source = SCRIPT.read_text()
    assert not re.search(r"\breview_[a-z_]+", source) and "evalbook_consent" not in source
    text = api["prompt"](dict(SCOPE), dict(key="story:1", story="story", run=1, station="Development", agent="Alex"))
    assert "OWNER_APPROVAL_REQUIRED" in text and "ask_person" in text and "answer_question" in text
    assert "Never answer for the owner" in text and "never repeat a declined call" in text


def owner_declined_not_retried():
    """codex manager does not retry an action the owner declined"""
    api = runpy.run_path(str(SCRIPT))
    # A guarded refusal becomes the owner's question, carrying CodeBook's question id and the exact call.
    action = {"tool": "change_factory_setting", "args": {"factory": SCOPE["factory"], "setting": "send_to_evalbook", "value": "off", "reason": "r"}}
    host = object.__new__(api["Host"])
    host.call = lambda method, params: {"isError": True, "structuredContent": {"error": {
        "code": "OWNER_APPROVAL_REQUIRED", "message": "Asked the owner.", "question": 61, "asked": True,
        "ask_person": {"proposed_action": action}}}}
    try:
        host.tool_in("thread", "change_factory_setting", **action["args"])
        raise AssertionError("an OWNER_APPROVAL_REQUIRED answer must stop the call")
    except api["OwnerQuestion"] as asked:
        assert asked.question == 61 and asked.proposed_action == action
        assert isinstance(asked, api["Hold"])
    # A question already answered no is not surfaced for another answer.
    rows = [{"factory": {"factory": SCOPE["factory"]}, "workflow": {"workflow": SCOPE["workflow"]},
             "story": {"story": "owned"}, "kind": "question", "reserved": "spending", "answer_with": ["answer_question"],
             "question_id": 9, "question": "Approve the quoted cost?", "on_you": True, "delivery": "chat", **changes}
            for changes in ({"status": "declined"}, {"approved": False}, {"status": "deferred"})]
    assert api["Manager"].scoped_questions(None, SCOPE, rows, {"owned"}, False) == {}


def station_question_handoff():
    api = runpy.run_path(str(SCRIPT))
    scope = dict(SCOPE)
    card = {"story": "owned", "reference": "#375"}
    base = dict(factory={"factory": scope["factory"]}, workflow={"workflow": scope["workflow"]},
                story=card, on_you=True, delivery="chat")
    station = dict(base, kind="person", run=5, station="QA", answer_with=["approve_station", "send_back"])
    blocked = dict(base, kind="blocked", run=6, reserved="spending", failure_code="crew_budget",
                   why="The local limit is reached.", answer_with=["start_card", "move_card"])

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
        receipts = api["Manager"].scoped_questions(host, scope, items, {"#375"}, manage_ready)
        return receipts, host.reads

    retry = dict(blocked, failure_code="retries_exhausted", run=11, reserved="person_approval",
                 why="Used all its tries", **{"for": "person"})
    for ready in (False, True):
        receipts, reads = collect([retry, retry], manage_ready=ready)
        assert not reads and receipts == {"blocked:owned:11": {
            "story": "owned", "run": 11, "retry": {"attempts": None, "story_url": None},
            "question": "The factory exhausted all permitted attempts and is waiting for your approval to retry. Review story #375 in CodeBook.",
            "review": {"tool": "story_status", "arguments": dict(scope, story="owned", limit=1)}}}
    invalid = [dict(retry, **patch) for patch in (
        {"for": "manager"}, {"reserved": "spending"}, {"delivery": "web"}, {"on_you": False},
        {"workflow": {"workflow": "other"}}, {"run": True}, {"answer_with": ["approve_station"]},
        {"answer_with": "start_card"}, {"status": "resolved"}, {"approved": False}, {"story": {"story": "unowned"}})]
    assert collect(invalid) == ({}, [])

    rows = [station, dict(station, run=9), blocked,
            dict(blocked, failure_code="governance_review", run=10, reserved="person_approval")]
    ignored = [dict(station, story={"story": "unowned"}), dict(station, delivery=None),
               dict(blocked, failure_code="timeout")]
    receipts, reads = collect(ignored)
    assert not receipts and not reads
    receipts, reads = collect(rows + rows)
    assert set(receipts) == {"station:owned:5", "station:owned:9", "blocked:owned:6", "blocked:owned:10"} and not reads
    assert receipts["station:owned:5"]["run"] == 5 and receipts["station:owned:5"]["review"] == {
        "tool": "story_status", "arguments": dict(scope, story="owned", limit=1)}
    receipts, reads = collect(rows, manage_ready=True)
    assert set(receipts) == {"station:owned:5", "station:owned:9", "blocked:owned:6", "blocked:owned:10"}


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
        factory_wide = {**row, "story": None, "workflow": None, "question_id": 12, "reserved": "settings",
                        "question": "Turn on Send to TokenFox for this factory?"}
        cfg = {"questions_only": True, "questions": [row, factory_wide, row, factory_wide,
                {**factory_wide, "delivery": None, "question_id": 13}, {**row, "on_you": False, "question_id": 8},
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
                questions = first["settings_questions"]
                assert set(questions) == {"question:adopted:7", "question:factoryA:escalation:12"}
                assert questions["question:adopted:7"]["answer"] == {"tool": "answer_question", "arguments": {
                    "story": "adopted", "kind": "escalation", "question": 7}}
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


def developer_testing_prompt():
    api = runpy.run_path(str(SCRIPT))
    item = dict(key="story:1", story="story", run=1, station="Development", agent="Alex")
    text = api["prompt"](dict(SCOPE), item)
    assert "acceptance criterion" in text and "never production" in text and "throwaway database" in text
    assert "complete_work what you tested" in text and "what remains unverified" in text
    assert "OWNER_APPROVAL_REQUIRED" in text
    # #421: the plan as tasks, after declare_work, never proof, and carried on without on an older CodeBook.
    assert "After declare_work, write your plan as tasks with run_tasks" in text
    assert "not acceptance criteria or proof" in text and "when run_tasks is absent carry on without it" in text
    assert text.index("run_tasks") < text.index("Use the assigned execution skill for each acceptance criterion")
    for part in ("describe [{task, description}]", "status [{task, status: 'inprogress'}]", "note [{task, text}]",
                 "only plan and done when these fields are unsupported", "never on a lease or permission refusal",
                 "Read back uncertain writes", "Leave other authors' tasks untouched", "Reuse unchanged titles"):
        assert part in text, part
    for gone in ("request_proof", "proof_result", "proof_checks", "executor", "verified result"):
        assert gone not in text, gone


def local_capacity():
    """Runs at once come from the plugin's file on this computer, not from CodeBook. A run waiting here is offered with
    its card's address, when that is the card on this factory's board and nothing else."""
    api = runpy.run_path(str(SCRIPT))
    with tempfile.TemporaryDirectory(prefix="codebook-computer-") as scratch:
        file = Path(scratch)/"your-computer.json"
        with patch.dict(os.environ, {"CODEBOOK_COMPUTER_FILE": str(file)}):
            assert api["local_runs_at_once"]("factoryA") == 3
            file.write_text(json.dumps({"version": 1, "repositories": {}, "factories": {
                "factoryA": {"name": "Shop", "runs_at_once": 2}}}))
            assert api["local_runs_at_once"]("factoryA") == 2 and api["local_runs_at_once"]("other", "shop") == 2
            assert api["local_runs_at_once"]("other") == 3
            called, status = [], {}

            class Host:
                def tool(self, name, **args):
                    called.append(name)
                    if name == "factory_guide":
                        return {"factory": {"factory": "factoryA", "name": "Shop"}, "workflow": {"workflow": "wf9", "name": "Software"},
                                "you": {"may_run_here": True}, "repositories": []}
                    if name == "factory_operations":
                        return {"snapshot": {"control": {"paused": False}, "tiles": {}}}
                    if name == "list_my_work":
                        return {"work": [dict(row, where="here", factory={"factory": "factoryA"}, workflow={"workflow": "wf9"},
                                              runtime="Codex") for row in held]}
                    if name == "story_status":
                        return status
                    raise AssertionError(name)

            config = {"factory": "factoryA", "workflow": "wf9", "stories": [], "manage_ready": True}
            held = [{"story": "s1", "run": 1, "claimed": True, "claimed_by_you": True},
                    {"story": "s2", "run": 2, "claimed": True, "claimed_by_you": True}]
            assert api["eligible"](Host(), config, set()) == ([], "The local worker capacity is full.")
            held = [{"story": "s1", "run": 1, "claimed": True, "claimed_by_you": True},
                    {"story": "s7", "run": 7, "claimed": False, "claimed_by_you": False, "station": {"station": "col2", "name": "Review"}}]
            called.clear()
            api["eligible"](Host(), config, set())
            assert "story_status" in called, called
            card = "https://app.codebook.work/factories/factoryA/board?card=s7&board=4"
            status.update(factory={"factory": "factoryA"}, workflow={"workflow": "wf9"}, story={"story": "s7"}, run={"run": 7},
                          run_location={"where": "here", "person": {"is_you": True}},
                          waiting={"on": "runner", "run": 7, "on_you": True, "claimed": False},
                          station={"name": "Review", "worker": {"type": "agent", "name": "Kim"}})
            for url, kept in ((card, card), (card.replace("factoryA", "factoryB"), None), (card.replace("https://app.codebook.work", "https://example.com"), None),
                              ("https://app.codebook.work/factories/factoryA?card=s7&board=4", None)):
                status["url"] = url
                items, _ = api["eligible"](Host(), config, set())
                assert [(item["run"], item["station"], item["agent"], item.get("url")) for item in items] == [(7, "Review", "Kim", kept)], (url, items)
            # A split story: only the story is followed, and both of its checks are taken up at once.
            named = {"story": "split", "reference": "#91"}
            held = [{"story": "s7", "run": 7, "claimed": False, "check_of": named}, {"story": "s8", "run": 8, "claimed": False, "check_of": named},
                    {"story": "s9", "run": 9, "claimed": False, "check_of": {"story": "other", "reference": "#92"}}]
            answer = Host.tool

            def per_check(self, name, **args):
                if name != "story_status":
                    return answer(self, name, **args)
                run = int(args["story"][1:])
                return {**status, "story": {"story": args["story"]}, "run": {"run": run}, "waiting": {**status["waiting"], "run": run}}
            Host.tool = per_check
            for name in ("split", "#91"):
                items, _ = api["eligible"](Host(), {**config, "stories": [name], "manage_ready": False}, set())
                assert [item["run"] for item in items] == [7, 8], (name, items)


if __name__ == "__main__":
    # Never the person's own settings on this computer: a file no test writes, unless a test names another.
    os.environ["CODEBOOK_COMPUTER_FILE"] = str(Path(tempfile.gettempdir())/("codebook-no-computer-%d.json" % os.getpid()))
    if sys.argv[1:] == ["--host-fixture"]:
        fake_server()
    else:
        rehearsal()
        refused_worker_creation()
        print("ok 1 - "+NAME)
        development_routing()
        print("ok 2 - Development dispatch respects repository capabilities")
        sys.dont_write_bytecode = True
        from paired_git_fixture import exercise
        exercise(runpy.run_path(str(SCRIPT)))
        print("ok 3 - Paired local Git operations bind the worker checkout and keep device signing outside the worker")
        obsolete_operator_holds()
        print("ok 4 - local manager reconciles obsolete operator holds while preserving live decisions")
        print("ok 5 - manage-ready continues eligible local station work after completion and restart")
        claim_before_model()
        print("ok 6 - Codex claims a station before spending a model turn")
        connector_hold()
        connector_timeout_recovery()
        signed_out_hold()
        print("ok 7 - codex manager holds as signed out and never starts a turn without a chatgpt account")
        developer_testing_prompt()
        print("ok 8 - a codex run tests its own work against the criteria and reports to the manager")
        owner_question_handoff()
        print("ok 9 - codex manager uses ask_person and answer_question for every owner question")
        interactive_question_entry()
        print("ok 10 - desktop notifications and stopped manager status point to the connected chat")
        question_watcher_lifecycle()
        print("ok 11 - question watcher coexists with a legacy supervisor and deduplicates across restarts without dispatch")
        station_question_handoff()
        print("ok 12 - scoped station and budget questions reach chat through read-only reviews")
        owner_declined_not_retried()
        print("ok 13 - codex manager does not retry an action the owner declined")
        local_capacity()
        print("ok 14 - runs at once come from the plugin's file on this computer; a waiting run carries its card's address")
        print("1..14")
