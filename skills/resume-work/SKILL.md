---
name: resume-work
description: "Resume or hand off CodeBook work across sessions. Reconcile questions, failed attempts, evidence and claim ownership before continuing."
license: MIT
compatibility: "A CodeBook-connected session with access to the relevant factory."
metadata:
  author: Bookbag
---

# Resume work

Honor an explicit opt-out and leave the factory alone. For a new coding job follow the [factory manager](../factory-manager/SKILL.md) first. Reuse the person’s choice for this job. Respect tool restrictions, live permissions and read-only requests throughout.

After compaction or a reconnect, read `needs_you` with the original factory and workflow IDs and `view: "person"` even if a guide read failed. A failed, incomplete or wrong-scope read leaves the inbox unverified. Retry a temporary read failure once with identical arguments. Stop on an access refusal. If still unverified, tell the person and keep pending questions unresolved. Never infer an empty inbox, present cached choices as current or replay an answer. In local Codex when shell reads are allowed, use `python3 -IB PLUGIN_ROOT/scripts/codex-tool.py inbox --factory FACTORY_ID --workflow WORKFLOW_ID` for that read. It includes the retry. Keep a requested connector or tool restriction.

When a current personal chat item marked `on_you` reports `retries_exhausted`, say which story and station stopped, how many attempts it used if `why` gives a count, and that another attempt requires approval. Include a clickable Markdown link to the supplied `story.url` in the same chat message. Only link to the matching factory, board and card at https://app.codebook.work. Omit an unverified link or count. Opening the story does not authorize a retry. Follow [retry approval](../../docs/codex-local-manager.md#retry-approval) and confirm the new run from fresh evidence.

1. Resolve the factory, workflow and story. Load `factory_guide` in full after losing context. Use `since` only with a matching guide still held on this connection. Read the events and work chapters with `codebook_skill`. Use `factory_events` from a known cursor, then `story_status`. Treat `resume.next_read` as a hint. On older servers inspect the station, wait, tasks, trail and criteria directly.
2. Summarize the last verified result, failed attempt, outstanding criterion, current owner and next safe action. Check `needs_you` for active decisions. Preserve the exact factory or story, kind and question ID from `answer_args`. Ask only a decision addressed to the person, once, in chat. For Codex Yes/No run questions, use [automatic replies](../../docs/codex-local-manager.md#native-replies) before asking. Use the original proposed action and their exact answer with `answer_question`. Recheck after a timeout or an answer from elsewhere. Never infer approval from a notification.
3. A worker’s confirmed `request_person` wait ends that claim even when the manager decides. Stop that run. Recheck dependencies, pauses, limits, current guide and `next_work`. Resume an eligible station on a fresh claim with its new brief and fence. Never use a saved note as a lease. Keep independent eligible work moving within the authorized concurrency.
4. For active work, declare scope before edits and heartbeat as directed. Use `run_tasks` for progress and `run_note` at meaningful boundaries. Save the commit, result, failure and next check without secrets. Stop on lost ownership or no progress. Retry only within limits when something changed. For a read-only handoff leave all records alone.
