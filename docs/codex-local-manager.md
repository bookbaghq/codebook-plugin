# Codex local factory manager

When an owned story or pull request finishes, tell the person which one and what passed as soon as the result is available. Identify any outstanding proof or review and continue other eligible work. Before starting dependent work, check its current prerequisites, approvals and ownership in CodeBook.

The **Agent approval requests in chat** setting in **Factory settings → Controls** applies to each factory. CodeBook returns `board_only` for optional capability requests that belong on the board. The local manager continues other eligible work and surfaces the details when asked. Choose **Keep these requests on the board** for that factory. The default is **Ask**. Unknown settings, required person approvals and reserved decisions retain their usual delivery.


On macOS or Linux, use Python 3 and the signed-in Codex CLI with a connected CodeBook OAuth server named `codebook`. The installed CLI must support `app-server`, `mcpServer/tool/call` and `thread/turns/list`. Commands run as your local user. The computer must stay awake and connected.

Start in your dedicated checkout. Substitute the factory and workflow IDs returned by CodeBook.

```sh
python3 scripts/codex-manager.py start --factory FACTORY_ID --workflow wf22 --cwd /absolute/path/to/manager-checkout
python3 scripts/codex-manager.py status --factory FACTORY_ID --workflow wf22
```

The active supervisor reads `local_proofs` for its signed-in person and workflow. It rechecks the local receipt, repository and container engine, then runs the EvalBook program the proof declares, after checking its SHA-256, with its device authorization. Signing and the final result belong to EvalBook. An approval in ChatGPT, Codex or the native board reaches this same queue. The host uses an available Podman or Docker engine. An approved local check can start the existing Podman VM selected by a loopback connection. If startup fails, the manager records one hold for that proof and offers a retry. Hosts without a configured EvalBook credential present a proof-specific device question in CodeBook. Your manager in Codex or ChatGPT shows the proof and device fingerprint. On approval the local host resumes the same proof with its saved key. Declining leaves that proof unclaimed.

An older running supervisor can keep supervising while the installed plugin watches for approved proofs. Run `proofs-start` once for that workflow. This companion uses the signed-in connector and EvalBook, starts zero model turns, and takes no station assignments. `proofs-stop` stops polling after the current proof. The questions-only watcher continues to read questions only.

```sh
python3 scripts/codex-manager.py proofs-start --factory FACTORY_ID --workflow wf22
python3 scripts/codex-manager.py status --factory FACTORY_ID --workflow wf22
```

For a one-time discovery and execution from the connected Codex manager chat, run `proofs --factory FACTORY_ID --workflow wf22`. Read `local_proofs` in the status for host prerequisites. Once a failed device or program issue is resolved, run `proofs --retry-held --factory FACTORY_ID --workflow wf22` to retry the existing authorized receipt. New signed work is created through CodeBook only.

Run here workers use the signed-in local subscription. CodeBook records actual native usage as receipts arrive. The `local_tokens_used` status field counts acknowledged gross tokens. Pending measurements can arrive while other workers are running. The provider's subscription limits, access permissions, factory pause and configured concurrency still apply.

To upgrade a supervisor that has a saved token ceiling, use its existing script to stop it and wait until `status` shows `running: false`. Install the updated plugin, then run its `start` command with the same factory, workflow and checkout. Remove `--local-token-budget` from any old launch command. The supervisor retires the old ceiling and preserves the event cursor, assigned work, fences, usage receipts and pending operator decisions. A previous trial checkpoint is retained under `previous_token_trial`.

When the factory advertises local harness connections, the signed-in Codex supervisor registers its station capability. A Claude Code session running `/factory manage` registers the same capability with its Claude subscription. Use `--manage-ready` on the Codex supervisor to take web-started station assignments. Select the connection in the factory settings. The local manager checks the selection before dispatch, and the server checks the selected connection again when the worker claims the station. Both clients support station work. A standalone manager-chat model request requires a connection that advertises that additional capability.

A first start with no assignments observes CodeBook events with zero model calls. To follow a single existing story in this mode, select its ID with the following command. Any active station lease stays with its current worker.

```sh
python3 scripts/codex-manager.py follow --factory FACTORY_ID --workflow wf22 --story '#123'
```

To manage the whole local workflow, add `--manage-ready` when starting the supervisor. It rechecks CodeBook’s current Run here assignments for this account and dispatches an unclaimed agent station even when another signed-in client confirmed the story. It also confirms manager-ready local backlog items after checking the approval and dependency rules. The confirmation journal records which stories this supervisor created. Each station worker still needs its own live claim. Human decisions, existing leases and repository capability holds stay visible in their normal locations. Subsequent starts preserve the saved workflow opt-in. With explicit story assignments alone, the supervisor limits dispatch to those stories and its previously adopted work.

The supervisor lists pending station decisions, focused checks, command reviews, budget and governance holds, EvalBook permission, proof device approvals, draft publication, milestone retry, criterion sign-off and personal story questions for followed stories or the managed workflow under `settings_questions` in `status`. It refreshes these from CodeBook, even while a station is waiting for an execution connection. On a macOS or Linux desktop with notifications enabled, the notification tells you that a decision is waiting. The question itself appears in your chat. Continue your CodeBook-connected Factory manager chat in Codex or ChatGPT as usual. On its next Factory turn the manager reads addressed questions, shows what each one would authorize and asks for your answer. An idle chat stays idle until its next turn. The `questions_in_chat` field in `status` gives the exact connector call for this workflow and works with the supervisor stopped.

To receive notifications alongside an older supervisor, run these commands from the updated plugin package. The watcher uses the saved manager checkout and follows its current story and workflow ownership. It reads the signed-in person’s questions every three minutes. Starting and stopping the watcher leaves station controls and workers alone.

```sh
python3 scripts/codex-manager.py questions-start --factory FACTORY_ID --workflow wf22
python3 scripts/codex-manager.py status --factory FACTORY_ID --workflow wf22
python3 scripts/codex-manager.py questions-stop --factory FACTORY_ID --workflow wf22
```

The `question_watcher` status shows its process, last successful read and pending questions. On a headless desktop, use status or ask the connected chat to show the decisions.


In chat, the manager reads the current question. When signed checks need an EvalBook project, the manager shows each available project by name and explains what choosing it does. For a first connection, you can choose an existing EvalBook project or create one when CodeBook offers that option. The manager asks you to approve your selection in chat. For EvalBook permission, it opens `review_evalbook_permission`. One answer covers the stories sharing that permission. For a local proof device, it opens the exact decision with `review_proof_host`. This approves the displayed key for that proof only. For each draft it opens `review_draft_publication` with the decision and story from CodeBook. Approval applies to the displayed repository and commit. For a retry, it opens the exact work order and attempt with `review_milestone_retry`. For a sign-off, it shows the exact criterion with `preview_criterion_signoff` and asks for your attestation. For a station decision, the manager shows the run and what approving it would do. For a missing focused check, it shows you a preview of the definition and asks before saving it. When a story reaches its run limit, CodeBook can propose a higher limit. The manager shows the old and new values, explains that all stories in that factory share the new limit, and asks for approval. For other budget or governance holds, it asks which permitted action you authorize. For a pending command request, the manager shows the exact execution details and asks you to allow or refuse that request. For other personal questions it matches the story and question ID and uses the action CodeBook supplied for that question. If you request a factory settings change while manager permission is off, CodeBook asks for that permission first, then asks about your original change separately once permission is active. If factory policy requires independent review, CodeBook brings the change to an eligible second reviewer in their own connected chat. After they approve a permission increase, you can return to your chat and answer the original setting question.

For an order this supervisor confirmed, `status` lists current operator questions under `milestone_orders`. It asks once per check when CodeBook routes the decision to you. Pending proof, held checks and existing repairs let independent work continue. An authorized manager retry is journaled before dispatch. After a disconnect, the supervisor reconciles the original attempt against its recorded history. It never waives a check on your behalf.

With the **manager_recovery** factory setting, a matching work-order route and attention entry name the member story, repository, exact commit and its queued proof or repair. The supervisor dispatches eligible local repair stations through their ordinary claim. Its status records the exact proof ID and executor. A registered runner consumes its own queue. A proof assigned to Claude’s local executor requires the signed-in Claude plugin and its `/factory prove <id>` command. The supervisor reconciles the verified own-test receipt at the original commit and keeps other work moving while a prerequisite is outstanding.

For Development, select an existing isolated HTTPS clone for each approved GitHub repository and a named Codex permissions profile. If you keep that profile in a separate Codex config overlay, also supply its name. This option requires Python 3.11+ and reads only the selected filesystem and domain permission table. A direct story-to-repository assignment is optional when CodeBook already reports an unambiguous repository. Passing `--story` here selects its repository and does not transfer ownership.

```sh
python3 scripts/codex-manager.py route --factory FACTORY_ID --workflow wf22 --repo OWNER/NAME --checkout /absolute/path/to/isolated-clone --permissions PROFILE_ID --config-profile CONFIG_OVERLAY
```

The supervisor verifies the approved workflow repository, selects that profile on a separate Development host, and runs `git fetch --no-tags --no-recurse-submodules origin` in the same sandbox before a model turn. The isolated clone retains the fetched objects, origin-tracking refs and FETCH_HEAD for its worker. A temporary branch and worktree verify that Git can prepare the assignment. Development uses a per-run worktree within that clone. Missing, mismatched or inaccessible routes appear under `development_holds` in status. Update the route or explicitly retry the held story after resolving access. An unchanged hold spends no model turns. Repository routes do not change the QA sandbox, native proof definitions, network grants or Codex defaults.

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

Enrollment creates one Ed25519 device identity for the factory, workflow, repository and canonical clone in the operator’s local login Keychain. Repeating the command displays the same public information. In **Your computer**, select that repository, enter the printed clone path and public key, compare its SHA-256 fingerprint, and save. The signed-in status command reports whether the local identity matches the saved pairing. Each repository needs its own enrollment. Removing the pairing in **Your computer** withdraws access for that clone. A changed clone requires an explicit enrollment and pairing.

The protected signer requires macOS, an available Swift toolchain and an unlocked login Keychain. Its operations are noninteractive. The supervisor holds paired work when the store, restricted worker profile, paired service or enrollment is unavailable. Resolve the reported cause before using `retry` for the held story. After the supervisor collects its claim in the paired worker thread, the worker creates and declares its per-run worktree and branch, then uses `factory_git_fetch` and `factory_git_push`. These Git tools return transfer receipts. The native operator handles Git packs, TLS and device signatures outside the model. The server approves each short-lived operation against the current fence and branch. A lost push confirmation requires checking the branch before explicitly retrying. The `last_git_receipt` in manager status records the most recent verified operation.

## Project knowledge, policy and measurement

A Codex station worker follows the same [knowledge contract](../skills/factory-manager/references/knowledge-contract.md) as Claude Code. The supervisor's station prompt carries it in short form.

- CodeBook owns development knowledge: the frozen brief, repository guidance, test procedures, verified lessons and execution evidence.
- MadeBook supplies only the policy and approval constraints configured for this factory.
- EvalBook supplies measurement: whether agents and changes produce better results.

The worker starts from its run's frozen brief and makes no knowledge call when the brief answers. For one missing fact it calls `retrieve_run_knowledge` for one authorized reference in pages of at most 8,192 bytes. It reports missing or stale guidance with `report_knowledge_gap`. When the connection does not offer one of them, it names the missing operation, records the gap with `run_note` and continues. The supervisor's own notes and your private manager memory are never handed to a worker.

**Check what you have.** Record what you observe, not what a guide says:

```sh
codex --version
codex mcp list
python3 scripts/codex-manager.py status --factory FACTORY_ID --workflow wf22
```

`codex mcp list` must show the signed-in `codebook` server. In a Codex session, `/mcp` lists the tools that connection really offers: look for `run_knowledge_index`, `retrieve_run_knowledge` and `report_knowledge_gap`. `status` reports the running supervisor, whose version is the `version` in the `.claude-plugin/plugin.json` of the package it was started from. A change in this package's source is not a release, and a release is not an update of your installed copy: each needs its own evidence. The contract and the station prompt above are in package source from 0.34.0. A running supervisor uses them only after you stop it and start it again from that package.

**The contract as a Codex skill.** From the package, `node skills/factory-manager/scripts/read-knowledge-guidance.mjs project codex` prints the file for `.agents/skills/codebook-knowledge-contract/SKILL.md`. You place the file yourself, never over one you already have. The file enables no connector and gives no identity, permission or tool. The connected manager in Codex or ChatGPT presents pending owner questions and applies your answer to the change you reviewed. Claude Code provides the Factory pane, `/factory` commands and a shell hook for direct Git publication.

## Station usage

The supervisor reads the final native counters for its assigned turn and sends one fenced receipt through CodeBook. It exports counts only to EvalBook projects whose trace sharing was on when the run finished. An unmeasured run stays unknown. Delivery retries and idle observation run in the supervisor process. The private supervisor status shows outstanding receipts under `usage_pending`. Interactive chats outside an assigned station have separate usage.

Each new station starts a fresh thread with a 64,000-token automatic compaction threshold. This applies only to supervisor-created threads. Store the task checkpoint, repository revision and evidence on the story so the next station can retrieve what it needs.

A personal question carries the affected story and an exact question ID. The supervisor delivers it to the owning chat even when its blocker has no matching action. The interactive manager records the person’s words and follows their guidance there. A refusal or deferral keeps the story on hold.
