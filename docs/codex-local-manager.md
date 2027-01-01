# Codex local factory manager

This is the supervisor for work that goes on without a conversation. For Codex in a conversation install the plugin itself: see [In Codex](../README.md#in-codex).

When an owned story or pull request finishes, tell the person which one and what passed as soon as the result is available. Identify any outstanding review and continue other eligible work. Before starting dependent work, check its current prerequisites, approvals and ownership in CodeBook.

An agent's approval request is always asked in chat (since 7 Dec 2026 there is no setting to keep it on the website only). The local manager continues other eligible work while it waits and surfaces the details when asked.


On macOS or Linux, use Python 3 and the signed-in Codex CLI with a connected CodeBook OAuth server named `codebook`. The installed CLI must support `app-server`, `mcpServer/tool/call` and `thread/turns/list`. Commands run as your local user. The computer must stay awake and connected.

Start in your dedicated checkout. Substitute the factory and workflow IDs returned by CodeBook.

```sh
python3 scripts/codex-manager.py start --factory FACTORY_ID --workflow wf22 --cwd /absolute/path/to/manager-checkout
python3 scripts/codex-manager.py status --factory FACTORY_ID --workflow wf22
```

From 0.69.0, run the status command from the updated package. Check `running` first. In `health`, `manager_version` is the version recorded at the last manager start. `installed_version` identifies the package running status. A null `version_match` means the comparison is unavailable, often because an older supervisor did not record a version. Compare `observation` and `last_read` with the current time before relying on `pending_decisions`. The separate watcher may have a newer snapshot. `usage_waiting` counts outstanding reports and `usage_unavailable` counts missing measurements.

To upgrade, let active runs reach a safe stopping point. Record the factory, workflow, checkout and manager options. Stop the previous supervisor and any separate question watcher using their own scripts. Confirm each stopped, update the plugin, review the hooks, and start the same configuration with the new scripts. Verify the version, event read time and questions against the live inbox. A new interactive session alone leaves older background processes running.

Run here workers use the signed-in local subscription. CodeBook records actual native usage as receipts arrive. The `local_tokens_used` status field counts acknowledged gross tokens. Pending measurements can arrive while other workers are running. The provider's subscription limits, access permissions, factory pause and configured concurrency still apply.

To upgrade a supervisor started with `--local-token-budget`, use its existing script to stop it and wait until `status` shows `running: false`. Install the updated plugin, then run its `start` command with the same factory, workflow and checkout, without `--local-token-budget`. The supervisor drops the old budget and preserves the event cursor, assigned work, fences, usage receipts and pending operator decisions. A previous trial checkpoint is retained under `previous_token_trial`.

CodeBook runs no agent itself (since 12 December 2026): every agent station is worked by a connected session, so there is no connection to register or select. Use `--manage-ready` on the Codex supervisor to take web-started station assignments that wait for you; the server checks the claim when the worker claims the station. A Claude Code session running `/factory manage` watches a workflow the same way. Both clients support station work.

CodeBook now has warehouses and factories, with new factory and workflow IDs. When you update to plugin 0.51.0, stop each supervisor and question watcher with its old IDs, then start it with the IDs `/factory list` or `list_factories` shows. A paired git connection belongs to its old factory: pair each repository again. Earlier state stays on disk under the old IDs and is not used.

A first start with no assignments observes CodeBook events with zero model calls. To follow a single existing story in this mode, select its ID with the following command. Any active station lease stays with its current worker.

```sh
python3 scripts/codex-manager.py follow --factory FACTORY_ID --workflow wf22 --story '#123'
```

To manage the whole local workflow, add `--manage-ready` when starting the supervisor. It rechecks CodeBook’s current Run here assignments for this account and dispatches an unclaimed agent station even when another signed-in client confirmed the story. It also confirms manager-ready local backlog items after checking the approval and dependency rules. The confirmation journal records which stories this supervisor created. Each station worker still needs its own live claim. Human decisions, existing leases and repository capability holds stay visible in their normal locations. Subsequent starts preserve the saved workflow opt-in. With explicit story assignments alone, the supervisor limits dispatch to those stories and its previously adopted work.

The supervisor lists pending station decisions, budget and governance holds, draft publication and personal story questions for followed stories or the managed workflow under `settings_questions` in `status`. It refreshes these from CodeBook. On a macOS or Linux desktop with notifications enabled, the notification tells you that a decision is waiting. When a station runs out of attempts, the desktop alert directs you to chat. Chat shows the station, the reported attempt count when available, and a link to the exact CodeBook story when verified. Opening the link leaves the decision pending. The supervisor also saves this message under `settings_questions` with `retry.attempts` and `retry.story_url`. Continue your CodeBook-connected Factory manager chat in Codex or ChatGPT as usual. On its next Factory turn the manager reads addressed questions, shows what each one would authorize and asks for your answer. An idle chat stays idle until its next turn. The `questions_in_chat` field in `status` gives the exact connector call for this workflow and works with the supervisor stopped.

### Inbox recovery

After a reconnect or compaction, check the personal inbox independently of the guide. Use the same factory and workflow for the read. In a local Codex session that permits shell reads, run this from the installed CodeBook plugin.

```sh
python3 -IB scripts/codex-tool.py inbox --factory FACTORY_ID --workflow WORKFLOW_ID
```

The command and the native reply helper check the view and counts. Each retries an interrupted or incomplete read once. If verification fails, the question remains unresolved. Never resubmit an answer to diagnose a failed read. For a chat restricted to the connector, request `needs_you` with the same IDs and `view: "person"`. Retry a temporary failure once. Report an unavailable inbox if the retry fails. Stop on a permission refusal.

Supervisor status reports `health.inbox` and `health.inbox_last_success`. Only a current read confirms what is pending. During a failure the supervisor retains the previous list, retries on the next monitoring cycle (normally 30 seconds) and warns after two consecutive failures. A successful read clears the warning. Review a changed question again even when its run ID is unchanged.

### Retry approval

1. For a current personal chat hold marked `on_you` with `retries_exhausted`, name the story, station, reported number of attempts and the issue that needs another try. Link to the supplied `story.url` in Markdown only if it matches the exact factory, workflow board and card on https://app.codebook.work. A read-only status request stays read-only. Never infer a limit or invent a link.
2. While managing authorized work, check `needs_you` and `story_status` for the same blocked run. Reuse an open retry question. If none exists and retry is appropriate, request a decision once with `ask_person` on this card, proposing only `start_card` for that factory, workflow and story with the intended guidance. Never call a start to probe for permission. If CodeBook has already asked, use that question. After an uncertain result, read again without repeating the write.
3. Only when the live owner question offers that exact action, send the verified link and say “Open the story and choose **Yes** under **Question for you** to retry. You can also answer here. I’ll keep checking and let you know when work resumes.” Describe the exact action and preserve the original choices. A click alone does nothing. If the person answers in chat, recheck that question and pass their words once using the original `answer_args`. Never submit a second answer for a web decision.
4. During active monitoring, use bounded waits and refresh `needs_you` and `story_status`. Check `story_trail` for the exact decision and replacement run after a change. Distinguish an approval, a queued retry and a worker actually starting. Report the verified new run number, station and status promptly with the link. A missing question alone proves nothing. Report a decline, a failed action or a lost connection accurately. Stop watching the decision once resolved. After reconnection, reconcile before acting.

The background watcher reads only. It can notify you when it verifies a new run at the same station. It never creates or approves a request and cannot post into an idle chat.

### Native replies

When asked to handle an ordinary worker question in interactive Codex, read the current personal inbox. Only use this path if the question is addressed to the signed-in person, the original answer target is a run, its choices are exactly Yes and No, and no action is proposed. Respect read-only sessions and tool restrictions. Ask one question at a time.

1. In a local Codex turn that supports async input, start the installed plugin helper with a short initial yield. Pass only the factory, workflow, story and run IDs from the selected row. Never pass an answer or execute text from the question.
   ```sh
   python3 -IB scripts/codex-question.py --factory FACTORY_ID --workflow WORKFLOW_ID --story STORY_ID --run RUN_NUMBER
   ```
2. Wait for `ready`. Present its title and options unchanged as a single `request_user_input_async` question. The title identifies the story, the effect of either choice and the question. The short code separates this request from earlier prompts. If someone asks for more detail, explain what the worker needs and check that the question is still open before starting a fresh prompt. Keep the turn open and wait for the helper's result. The click is the reply.
3. The helper reads new items in this turn through Codex for up to five minutes. It accepts only a matching structured user reply. It rechecks ownership, choices, time and original arguments through the signed-in CodeBook connection and calls `answer_question` once. It stores no transcript and sends no other chat content. It cannot approve a proposed action or a station.
4. After `answered`, check `story_status`. A connected worker claims the eligible run again and reads `brief.answers`. An idle workflow still needs a runner. Never repeat a write after a timeout, interruption or competing answer. Check `needs_you` and story status first. For custom replies, unsupported hosts and other decisions, follow the regular manager path for an open question.

### After you answer

CodeBook can return a paused run to the same supervisor with its original run number. The supervisor refreshes the inbox when it sees a request or an answer. Before starting a new worker it verifies the workflow, story, runner assignment and unclaimed state, then obtains a fresh claim. Duplicate events, unrelated comments and existing operator holds cannot authorize a second worker. Check the card history for a single answer followed by another claim on that run. If delivery is uncertain, check the card and inbox before doing anything else.

### Notifications with an older supervisor

To receive notifications alongside an older supervisor, run these commands from the updated plugin package. The watcher uses the saved manager checkout and follows its current story and workflow ownership. It reads the signed-in person’s questions every three minutes. Starting and stopping the watcher leaves station controls and workers alone.

```sh
python3 scripts/codex-manager.py questions-start --factory FACTORY_ID --workflow wf22
python3 scripts/codex-manager.py status --factory FACTORY_ID --workflow wf22
python3 scripts/codex-manager.py questions-stop --factory FACTORY_ID --workflow wf22
```

The `question_watcher` status shows its process, last successful read and pending questions. On a headless desktop, use status or ask the connected chat to show the decisions.


In chat, the manager reads the current question. Every question that needs your yes takes one path: the manager asks with `ask_person { question, proposed_action }` and says the question in the chat (a guarded call that answers `OWNER_APPROVAL_REQUIRED` supplies the proposed action and may already have written the question). It passes your exact words to `answer_question { approve }`. On a yes CodeBook runs that exact action as you and the manager continues from the result; on a no nothing changes, and the manager reads your answer and decides without retrying that action. This covers a factory setting and a draft publication alike. For a station decision, the manager shows the run and what approving it would do. The manager never answers for you.

Each station worker tests its own work against the story's acceptance criteria on a local copy of the app it builds from its worktree: free ports, a throwaway database, its own test accounts and stand-ins for sign-in and outside services, never production. It reports through `complete_work` what it tested and what it did not check. The manager then decides where the story goes next from the workflow: a QA station, a person's station, Done or another station. A milestone is done when the manager judges all its stories done; there is no milestone check.

For Development, select an existing isolated HTTPS clone of the factory's GitHub repository and a named Codex permissions profile. If you keep that profile in a separate Codex config overlay, also supply its name. This option requires Python 3.11+ and reads only the selected filesystem and domain permission table.

```sh
python3 scripts/codex-manager.py route --factory FACTORY_ID --workflow wf22 --repo OWNER/NAME --checkout /absolute/path/to/isolated-clone --permissions PROFILE_ID --config-profile CONFIG_OVERLAY
```

The supervisor verifies the approved workflow repository, selects that profile on a separate Development host, and runs `git fetch --no-tags --no-recurse-submodules origin` in the same sandbox before a model turn. The isolated clone retains the fetched objects, origin-tracking refs and FETCH_HEAD for its worker. A temporary branch and worktree verify that Git can prepare the assignment. Development uses a per-run worktree within that clone. Missing, mismatched or inaccessible routes appear under `development_holds` in status. Update the route or explicitly retry the held story after resolving access. An unchanged hold spends no model turns. Repository routes do not change the QA sandbox, network grants or Codex defaults.

The detached process holds one lock per factory/workflow. It reads the event cursor every 30 seconds and reconciles current readiness at least every three minutes. The local app server opens a fresh station thread and claims the exact run from that thread before starting a model turn. If another worker wins or CodeBook cannot confirm the claim, the supervisor moves on without using model tokens for that station. The winning worker receives its frozen brief and lease fence in its first turn. Once the run has a live fence, the supervisor can dispatch other eligible work while the worker finishes. A rejected or unproductive wake receives at most three attempts per identity. Status includes the last successful event read (Unix time), cursor, dedicated thread, active work and reason for waiting.

Interactive approvals park that wake. Even after restart, the supervisor checks pending decisions against the current run and station history in CodeBook. It clears the active hold once CodeBook confirms that the run ended or was superseded, and updates `interaction_required` without a model turn. If the story's status is unavailable, its request stays pending and other eligible stories can proceed. Inspect the recorded worker thread, resolve the decision and use `retry --factory FACTORY_ID --workflow wf22 --story OPAQUE_STORY_ID` to retry that held station explicitly.

```sh
python3 scripts/codex-manager.py stop --factory FACTORY_ID --workflow wf22
python3 scripts/codex-manager.py status --factory FACTORY_ID --workflow wf22
```

After stop records the fence, the supervisor closes its own host. Run start again with the same checkout after a restart or reboot. It restores the cursor, thread, owned stories and previous readiness opt-in. The state file `status.json`, controls and `manager.log` live under `$XDG_STATE_HOME/codebook/codex-manager/FACTORY_ID/wf22/`, defaulting to `~/.local/state/codebook/codex-manager/FACTORY_ID/wf22/`. The local account owns these private files. A disconnected network or unavailable sign-in backs off to a five-minute interval.

For paired private Git on macOS, version 0.32.0 includes the Development routing change and a native Swift device signer. Refresh the installed marketplace and plugin before switching the supervisor to this version.

```sh
claude plugin marketplace update codebook
claude plugin update codebook@codebook --scope user
claude plugin details codebook@codebook
```

Run the updated script from the installed plugin, with its package and state outside the worker workspace and writable clones. Keep the existing factory, workflow and manager checkout when stopping and starting an upgraded supervisor. After configuring the repository with `route`, run the following commands from the updated package.

```sh
python3 scripts/codex-manager.py git-enroll --factory FACTORY_ID --workflow wf22 --repo OWNER/NAME
python3 scripts/codex-manager.py git-status --factory FACTORY_ID --workflow wf22 --repo OWNER/NAME
```

Enrollment creates one Ed25519 device identity for the factory, workflow, repository and canonical clone in the operator’s local login Keychain. Repeating the command displays the same public information. Pair it with the connector's `pair_run_here_git` tool (from your Codex or Claude Code session): the factory, the printed clone path and public key; compare its SHA-256 fingerprint. The supervisor reads the pairing back from `factory_guide.you.git_pairings`. The signed-in status command reports whether the local identity matches the saved pairing. Each repository needs its own enrollment. Removing the pairing with `unpair_run_here_git { factory }` withdraws access for that clone. A changed clone requires an explicit enrollment and pairing.

Runs at once on this computer is not CodeBook's: the supervisor reads it from the CodeBook plugin's file on this computer, `~/.codebook/your-computer.json` (`CODEBOOK_COMPUTER_FILE` names another), which `/factory computer` in Claude Code writes. Without it, at most 3 runs work at once.

The protected signer requires macOS, an available Swift toolchain and an unlocked login Keychain. Its operations are noninteractive. The supervisor holds paired work when the store, restricted worker profile, paired service or enrollment is unavailable. Resolve the reported cause before using `retry` for the held story. After the supervisor collects its claim in the paired worker thread, the worker creates and declares its per-run worktree and branch, then uses `factory_git_fetch` and `factory_git_push`. These Git tools return transfer receipts. The native operator handles Git packs, TLS and device signatures outside the model. The server approves each short-lived operation against the current fence and branch. A lost push confirmation requires checking the branch before explicitly retrying. The `last_git_receipt` in manager status records the most recent verified operation.

## Repository governance

Read `codebook_skill { chapter: "plugins" }` after the factory choice. Compare the host and connected app requirements before assigning work. Recheck on changed lease responses and before publication. Workers hand the original receipt to the manager. For a required independent agent review with no matching station, use a separate read-only reviewer following [the reviewer instructions](../agents/governance-reviewer.md) when permitted. If the manager cannot delegate, keep the requirement open. The supervisor never supplies a human approval.

## Project knowledge, policy and measurement

A Codex station worker reads as much as a Claude Code one. The supervisor's station prompt says it in short form.

- CodeBook owns development knowledge: the frozen brief, repository guidance, test procedures, verified lessons and execution evidence.
- MadeBook supplies only the policy and approval constraints configured for this factory.
- TokenFox supplies measurement: whether agents and changes produce better results.

The worker starts from its run's frozen brief and makes no knowledge call when the brief answers. For one missing fact it calls `retrieve_run_knowledge` for one authorized reference in pages of at most 8,192 bytes. It reads the factory's memory with `factory_memory` when a title in its brief fits, opens a plugin's skill there before it uses that app, and suggests what the run taught it with `suggest_memory`. When the connection does not offer one of them, it names the missing operation, records what it learned with `run_note` and continues. The supervisor's own notes and Manager memory are never handed to a worker.

**Check what you have.** Record what you observe, not what a guide says:

```sh
codex --version
codex mcp list
python3 scripts/codex-manager.py status --factory FACTORY_ID --workflow wf22
```

`codex mcp list` must show the signed-in `codebook` server. In a Codex session, `/mcp` lists the tools that connection really offers: look for `run_knowledge_index`, `retrieve_run_knowledge`, `factory_memory` and `suggest_memory`. `status` reports the running supervisor, whose version is the `version` in the `.claude-plugin/plugin.json` of the package it was started from. A change in this package's source is not a release, and a release is not an update of your installed copy: each needs its own evidence. A running supervisor uses a new package only after you stop it and start it again from there.

The connected manager in Codex or ChatGPT presents pending owner questions and applies your answer to the change you reviewed. Claude Code adds the Factory pane, `/factory` commands and a guard on direct Git publication.

## Station usage

The supervisor reads the final native counters for its assigned turn and sends one fenced receipt through CodeBook. It exports counts only to TokenFox projects whose trace sharing was on when the run finished. An unmeasured run stays unknown. Delivery retries and idle observation run in the supervisor process. The private supervisor status shows outstanding receipts under `usage_pending`. Interactive chats outside an assigned station have separate usage.

Each new station starts a fresh thread with a 64,000-token automatic compaction threshold. This applies only to supervisor-created threads. Store the task checkpoint, repository revision and evidence on the story so the next station can retrieve what it needs.

A personal question carries the affected story and an exact question ID. The supervisor delivers it to the owning chat even when its blocker has no matching action. The interactive manager records the person’s words and follows their guidance there. A refusal or deferral keeps the story on hold.

## Interactive Codex usage

When Codex Desktop or a CLI worker claims a station directly, the manager does not own its thread.
The optional reporter checks the original working directory (`cwd`) in Codex’s thread index and
the `cwd` in the matching session’s metadata. Both must fall within the approved `--root` folders.
Running a station command in a different checkout leaves the thread’s working directory unchanged.

For example, suppose Codex started in the approved workspace `/projects/shop` and ran the station
command in `/worktrees/shop-123`. Use `--root /projects/shop`. Selecting only the worktree misses
the attempt, even if the worker was interrupted there. Choose the narrowest approved project folder.
If only the worktree is approved, start future threads there. Keep the existing permissions in place.

Use Python 3.9 or newer and the signed-in Codex CLI with your trusted CodeBook OAuth server named `codebook`.
Run the following from the installed plugin directory on macOS.

```sh
python3 scripts/codex_usage_macos.py install --root /projects/shop
launchctl print "gui/$(id -u)/work.codebook.codex-usage"
python3 scripts/codex_usage_macos.py status
python3 scripts/codex_usage_macos.py refresh
python3 scripts/codex_usage_macos.py remove
```

The first command starts reporting from installation time. Repeat `--root` for each approved workspace
when installing for multiple projects. The second checks the timer. The last stops
it and removes its private program copy. Linked installs follow upgrades automatically. Keeping the same
roots preserves the start time. The timer runs every 90 seconds while signed in and catches up after sleep.

On macOS or Linux, use `preview` to check a run locally without sending anything. Replace the example
folder and run ID. Set `--since` to the approved start time in Unix seconds, before the last confirmed
reading for an interrupted attempt. Only reports from the last 31 days are eligible.

```sh
python3 scripts/codex_usage.py preview --root /projects/shop --since 1797000000 --run 123
python3 scripts/codex_usage.py sync --root /projects/shop --since 1797000000 --run 123
```

Keep preview output private. If it is empty, check where the thread started and the time window.
The timer retries automatically. For a manual sync, use the same selection as the preview.
To automate on Linux, schedule the sync command with a fixed start time and omit `--run`.

Each monitored claim needs a successful CodeBook receipt. Older v2 claims also need a matching
completion in the same turn. On a claim with `native_usage_version: 1`, the reporter counts the request
that issued the claim and each confirmed request through completion or interruption. It stops at the
last lease expiry it saw. Codex can shorten the middle of a large claim reply. The reporter accepts it
only with one clip marker, an intact claim header and the exact monitoring fields. Without server
metadata, the reporter requires a successful direct `codebook` claim with a native lease and no
connector ID. A hosted connector reply must carry CodeBook's server identity. After an interrupted
turn, a later turn must present a matching successful
fenced operation before counting resumes. An intervening conversation stays out.

Starting in 0.68.19, three consecutive monitored Codex station turns with no output put
that run on hold. Lease expiry and manager restarts preserve this count. A completed
worker action resets it. Check the local host and use the existing story retry after
resolving the issue. This does not retry other stories or fill in missing measurements.

Starting in 0.68.31, the manager waits up to 210 seconds for the original CodeBook MCP reply.
A call can wait for the connector quota, then for a manager write slot. Each queue serves requests
in arrival order. Leave the call open while it reports progress. The manager sends one request.
If CodeBook has already recorded an approval, check the action result before doing anything else.
If a monitoring call times out while station workers are running, the manager keeps
their connections open and resumes monitoring after a short delay. The timed-out
request may already have succeeded. Check the story or station receipt before
retrying a change. The transport ignores late replies to earlier requests.

Starting in 0.68.18, Codex workers reconcile a repeated token snapshot against the matching
local compaction response. The response ID, thread, turn, window and exact token increase must
agree. The reporter sends cumulative counts only. It leaves unverified cost unknown. Supervised
workers also keep claim settings for compaction events, active seconds and tool durations.

Starting in 0.68.17, claims that request active seconds get the combined time of completed
tools with a recorded duration and matching start and end times inside the lease. Overlapping
intervals count once. This is a lower bound on agent work. Gaps, model time and missing
measurements stay out. The compaction switch covers both completed compaction items and
desktop window changes. When both formats occur, the larger count avoids counting the
same event twice and can miss a change if each format is incomplete. No summary is sent.

For monitored Codex claims, each reading includes counts of completed tool calls, failures
and denials observed within the lease. An interrupted run can report a tool result even if
no new model request followed it. Recovery requires at least one confirmed token reading
and a saved tool result. Counts on a stopped attempt describe only what the host recorded
before it stopped. A resumed worker must prove the same claim before adding to it.

CodeBook credits only new observations for each tool and claim. Deploy the CodeBook server
with cumulative tool support before enabling this release on a self-hosted installation.
The reporter retains up to 32 distinct tool names per claim and excludes arguments,
commands, outputs and secret-like names. If a session has no tool counts, check
**Watchlist → Tools and integrations** in TokenFox. Changes apply to incoming reports.

The reporter retries from its existing private journal after an outage. A newer cumulative reading
replaces the previous reading for the same run and fence. CodeBook credits the difference even if a
network timeout hid its first acknowledgement. The local supervisor can also replay a confirmed
partial turn after restart from its saved station thread, including when no terminal event survived.
Restart the same supervisor with its existing settings. Its status lists `usage_pending`.
Keep `activity.agent` as `codex` when submitting OpenAgent results on a Codex claim. Include
`verification.harness` set to `openagent` only when `verification_contract.harness` is true.
The reporter accepts the original v2 verification contract and its harness and evidence extensions.
When you request a compact completion, the reporter matches its story, run, lease fence, outcome
and completion detail to the monitored claim and tool call. These checks keep the story and detail local.
It excludes setup, follow-up conversation and other stations in the turn. It skips copied parent history, general chat forks,
overlapping claims, changed models and inconsistent usage. It sends the model, measured input, cached,
output and reasoning tokens and observed request count to `report_native_usage`.
No chat text, commands, results or credentials enter the report. A missing provider charge stays unknown.

On a monitored v2 claim advertising `activity_cost_source: true`, both Codex paths accept explicit
USD amounts inside a native `token_count` event's `info.total_token_usage` or `info.last_token_usage`.
The optional fields are `cost_usd` with `cost_source` (`provider`, `metered` or `estimated`), or
`billed_cost_usd` for a direct provider charge. Ordinary Codex usage records contain only tokens.
The reporter subtracts a verified starting counter or sums matching individual requests. Repeated
snapshots count once. Conflicting prices, a missing interval, a source change or a counter reset leave
the amount unknown. Receipts retain the same amount and source across retries.

In 0.50.0, a confirmed request without a native price can carry an `estimated` USD comparison.
The reporter matches exact model IDs and prices fresh input, cache reads and output once per request.
It applies the long-context tier above 272,000 input tokens. See the [model schedule](../scripts/native_usage.py).
For a station with helpers the session identifies the lead and the estimate uses each worker’s own model.

The lead must spawn each helper during its monitored v2 claim with native usage v1. Both hosts
check the parent and child relationship and count only confirmed requests through the station boundary.
Keep interactive helpers within approved roots. Supervisor helpers use the lead’s working directory.
Wait for helpers before completing. Use a new worker to claim another station.
The interactive journal retains a request-count watermark so a delayed helper can extend the same
reading without resending it on every scan.

The supervisor and interactive reporter both read compressed Codex rollouts. They check the entire
compressed file before accepting a receipt. The supervisor keeps new measured receipts with a valid
claim fence in its private queue for retries for up to 31 days, backing off to hourly retries while
running. Missing measurements or claim receipts remain flagged after eight attempts.

Desktop can compress either an active or archived rollout. The reporter checks the indexed file and its
compressed sibling when the index still names the original. Reading Zstandard requires Python 3.14 or
a zstd executable in /usr/bin, /opt/homebrew/bin or /usr/local/bin. A spawned worker must have a
matching parent ID and a new turn with its own claim and consistent counters. The reporter
never tries to infer claims from shell commands, helper scripts or chat text. Use the native CodeBook
tools for interactive work or the supervisor for assigned turns. Run preview to check a known run.
A missing reading is unknown. Use TokenFox’s missing-usage report to find gaps.

### Local Codex commands on macOS

Run `python3 scripts/codex_usage_macos.py refresh` from the updated plugin directory
if you already have a macOS reporter. Then run `python3 scripts/codex_usage_macos.py status` to check the linked release. This updates the local host copy used by scripts and preserves
the approved folders, start time and delivery queue. Direct MCP calls continue to work as before.

A script using the installed local host’s CodeBook observer can now retain a claim or completion even
if it prints only part of the reply. The host checks the successful server response and the indexed
working directory. The private command journal stores hashed thread, command and story IDs, the
operation, run, fence, cost capability, time and supported lease expiry. Entries age out of matching after 31 days and are pruned on later
writes. No shell arguments, output or chat content enter this journal.

Keep each boundary and heartbeat in its own successful command. The reporter needs the original
command ID in the native rollout, monitoring enabled on the claim, a matching lease and consistent
native counters. A stopped worker with a confirmed claim can report even without a completion command.
Pre-upgrade command markers still need the original completion. Separate scripts that bypass this host, interrupted commands, concurrent leases and
runs without original measurements can still be missing. Refresh cannot recover earlier shell calls.

The private journal in `~/.local/state/codebook/codex-usage` holds pending measurements and receipt IDs.
Acknowledgement clears the pending measurements. A failed sync backs off up to one hour between attempts.
The server checks the signed-in person, run and claim fence and deduplicates retries. No model turn is started.

### Following plugin updates on macOS

Installing from the enabled user plugin in the default Claude cache links
the timer to that installation. A first installation still needs the folders
you approve. For an existing timer, run `python3 scripts/codex_usage_macos.py refresh`
once after updating the user plugin. The launch schedule, folders and receipt
history stay unchanged. Future ticks use the current enabled release. A disabled,
missing or inconsistent plugin pauses reporting. Run `status` to check the link.
Refresh never creates a timer. A checkout or custom Claude directory can still
use a standalone copy with `install`. Use `remove` to stop and remove the timer.
