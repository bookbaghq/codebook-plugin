#!/usr/bin/env python3
"""Forward one fresh native Yes/No reply to the exact open CodeBook run."""
import argparse
import json
import os
from pathlib import Path
import re
import runpy
import secrets
import sys
import time

transport = runpy.run_path(str(Path(__file__).with_name("codex-tool.py")))
Host, Hold = transport["Host"], transport["Hold"]


def pending(host, factory, workflow, story, run):
    inbox = transport["manager"]["read_inbox"](host, factory=factory, workflow=workflow)
    rows = [r for r in inbox["items"] if r.get("kind") == "question"
            and r.get("run") == run and (r.get("story") or {}).get("story") == story]
    if len(rows) != 1:
        raise Hold("This run no longer has one open question for you.")
    row = rows[0]
    args = {"story": story, "question": run, "kind": "run"}
    prompt = row.get("prompt")
    if (inbox.get("view") != "person" or row.get("on_you") is not True
            or row.get("for") != "person" or row.get("delivery") != "chat"
            or row.get("answer_with") != ["answer_question"] or row.get("answer_args") != args
            or row.get("question_id") != run or row.get("decision_id") is not None
            or row.get("proposed_action") is not None or row.get("yes_no")
            or row["factory"]["factory"] != factory or row["workflow"]["workflow"] != workflow
            or not row.get("since") or row.get("choices") != ["Yes", "No"]
            or not isinstance(prompt, str) or not prompt.strip()
            or row.get("question") != prompt + "\n\nChoices:\n1. Yes\n2. No"):
        raise Hold("Only a plain Yes/No run question addressed to you can use this control.")
    return row


def native_reply(item, title):
    # Commands, tool output, model text and ordinary user prose never count as a click.
    if item.get("type") != "userMessage":
        return None
    content = item.get("content") or []
    if len(content) != 1 or content[0].get("type") != "text":
        return None
    envelope = re.fullmatch(r"<send_user_message_question_reply>\s*(.*?)\s*</send_user_message_question_reply>\s*",
                            content[0].get("text", ""), re.S)
    if not envelope:
        return None
    try:
        rows = json.loads(envelope[1], object_pairs_hook=transport["unique"])
        if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict):
            return None
        reply = rows[0]
        key = json.loads(reply["questionItemId"])
        if (isinstance(key, list) and len(key) == 3 and key[0] == "request_user_input_async"
                and re.fullmatch(r"call_[A-Za-z0-9_-]+", key[1]) and type(key[2]) is int and key[2] == 0
                and reply["question"] == title and reply["answer"] in ("Yes", "No")):
            return reply["answer"]
    except (ValueError, KeyError, TypeError):
        pass
    return None


def listen(host, thread, title, timeout=300):
    # Start after the newest item. Never search old messages or save a transcript.
    params = dict(threadId=thread, deferImages=True, deferOutput={"commandExecution": True, "mcpToolCall": True})
    latest = host.call("thread/items/list", dict(params, sortDirection="desc", limit=1))["data"]
    if not latest or not latest[0].get("turnId"):
        raise Hold("No active Codex turn to bind.")
    turn, anchor = latest[0]["turnId"], latest[0]["item"]["id"]
    end = time.monotonic() + timeout
    print(json.dumps({"status": "ready", "title": title, "options": ["Yes", "No"]}, ensure_ascii=False), flush=True)
    while time.monotonic() < end:
        time.sleep(2)
        page = host.call("thread/items/list", dict(params, sortDirection="asc", limit=32,
                         turnId=turn, cursor={"type": "item", "itemId": anchor}))
        for entry in page["data"]:
            if entry["turnId"] != turn or time.monotonic() >= end:
                raise Hold("The current request expired.")
            item = entry["item"]
            anchor = item["id"]
            if item.get("type") == "userMessage":
                value = native_reply(item, title)
                if value is None:
                    raise Hold("No matching button reply. Check the open question before continuing.")
                return value
    raise Hold("Question timed out. Nothing was sent.")


def forward(host, thread, factory, workflow, story, run):
    scope = (factory, workflow, story, run)
    first = pending(host, *scope)
    title = (f'{first["story"]["title"]} ({first["story"]["reference"]})\n\n{first["prompt"]}\n\n'
             'Choose Yes or No to send that answer to CodeBook and let the waiting worker continue. '
             'A written clarification leaves the question open.\n\n'
             f'{first["factory"]["name"]} · {first["workflow"]["name"]} · Run {run} · {secrets.token_hex(4)}')
    answer = listen(host, thread, title)
    current = pending(host, *scope)
    if current != first:
        raise Hold("The question or permissions changed. Nothing was sent.")
    # The server atomically consumes this question. An uncertain write must never be replayed.
    try:
        result = host.tool("answer_question", **current["answer_args"], answer=answer)
        if (result.get("kind") != "run" or result.get("answered") is not True or result.get("run") != run
                or result.get("question") != run or result.get("resumed") not in ("again", "runner")):
            raise Hold("Unexpected response.")
    except (Hold, OSError, ValueError, TypeError, KeyError) as exc:
        raise Hold("Check story_status and needs_you. Delivery uncertain. Do not retry the answer.") from exc
    return {"status": "answered", "story": story, "run": run, "resumed": result["resumed"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ("factory", "workflow", "story", "run"):
        parser.add_argument("--" + key, required=True, type=int if key == "run" else str)
    args = parser.parse_args()
    thread = os.environ.get("CODEX_THREAD_ID")
    if not thread or args.run < 1:
        parser.error("Run from this question's active Codex conversation with a positive run ID.")
    host = Host(os.getcwd())
    try:
        host.open(os.getcwd())
        transport["catalog"](host)
        print(json.dumps(forward(host, thread, **vars(args))))
    except Hold as error:
        print(str(error), file=sys.stderr)
        return 2
    except (ValueError, TypeError, KeyError, OSError, AttributeError, IndexError):
        print("Could not verify the reply path. Recheck the story before taking further action.", file=sys.stderr)
        return 2
    finally:
        host.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
