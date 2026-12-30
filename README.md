# CodeBook for Claude Code, Codex and OpenAgent

CodeBook is the factory's record and rulebook; this plugin is how Claude Code, Codex and OpenAgent work its stations.

CodeBook keeps the stories, the stations, the rules and what each run did. It runs no agent of its own (since
12 December 2026): every agent station is worked by your session, in your own checkout on your computer, on your own
Claude or ChatGPT plan, and your session picks the model each worker runs on. Start a story, watch its stations move in
a **Factory pane** beside the chat, and approve or send back the stations that wait for you. app.codebook.work shows
the same story moving, live.

<img src=".claude-plugin/icon.png" alt="CodeBook" width="160">

**[File checks in 0.70.0](docs/story-workflows.md#before-creating-a-file)** use a saved note from the active coding claim. Review the updated hooks after installing.

**[Try the four story workflows](docs/story-workflows.md)** in version 0.69.0. Plan a change, resume from the last verified result, check delivery and review what the factory learned. The guide includes copyable prompts and a refund receipt example.

For a dedicated Codex manager on your signed-in ChatGPT plan, see the [local Codex manager guide](docs/codex-local-manager.md).

How the package is put together, and what each program can do, is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

In a connected checkout, the first question for each new coding job is **Use the factory for this?**
Claude Code, Codex and OpenAgent wait for your answer before asking about scope, the workflow or a build folder.
Choose **No** to work directly. Choose **Yes** to start the factory workflow.
When the factory has several workflows, the next question is **Which workflow is this for?** Your answer holds for the session.
An explicit choice covers the job and its follow-ups. Reading code and working an already assigned station skip the question.

### Checking CodeBook and Skillboard in Codex

The trusted CodeBook SessionStart hook runs the bundled checker with `--ensure` at startup and resume, before the first model turn. It checks the official release and the signed-in CodeBook and Skillboard catalogs. The conversation receives the verified version and tool counts or a short description of what did not pass. No model call is needed to start the check. Once Codex loads the trusted hooks, an already-open chat that missed startup catches up on its next prompt. The plugin stores a per-session release marker without the prompt. It skips duplicate checks after success and waits at least a minute before retrying a failure on a later prompt.

For a deeper read-only check, run `python3 -B "PLUGIN_ROOT/scripts/check-codex-tools.py" --full-catalog` from an up-to-date installation. This compares the names of CodeBook tools and arguments, including which arguments are required. A difference may mean the service or the current host is ahead of the installed release. Check the live schema before using a changed tool. Only the core checks inspect selected field types. The comparison makes no factory changes.

The hook allows 50 seconds for the check and continues the session if the checker fails or times out. It requests discovery for the two named servers without starting an observer thread or calling a workflow tool. It skips subagents and nested checks. Only the optional manual folder comparison opens a read-only observer. Sign-in and hook trust stay under your control. Ask **Set up my CodeBook hooks** to review new or changed hooks in chat.

If the plugin is missing, use [the Codex install steps](#in-codex) or run the checker from a trusted checkout.

From your working folder, use the path to the installed plugin or checkout in place of PLUGIN_ROOT. Use `python` on Windows.

```sh
python3 -B "PLUGIN_ROOT/scripts/check-codex-tools.py"
python3 -B "PLUGIN_ROOT/scripts/check-codex-tools.py" --ensure
python3 -B "PLUGIN_ROOT/scripts/check-codex-tools.py" --factory FACTORY_ID --workflow WORKFLOW_ID
```

The first command reads the official Git marketplace release and the live OAuth catalogs. The second can install or upgrade only CodeBook from its official marketplace. It rechecks the installed version, keeps disabled or pinned installs as they are, and never downgrades. The third also compares connected workflow folder IDs across both services. No check moves a skill, writes a story, grants access or accepts a question. A failure to check the release leaves catalog verification available. Exit 1 indicates a release issue and exit 2 a connection, schema or folder issue.

The check covers `workflow_skills` with `include_folders`, `connect_workflow_skills` with `target_factory_id` and `disconnect`, `install_agent` with `another`, `suggest_memory`, `lessons`, `decide_lesson`, `agent_versions`, `edit_agent` and `factory_memory`. The check also verifies nested activity counters and timings in `report_native_usage`, `complete_work` and `report_agent_job`. Skillboard serves `list_skill_folders`, `move_skills` and `move_skill_file` through its own connection.

The check also verifies the tool definitions for creating an agent, approving a proposed edit and reading the released skill. It checks the Skillboard tools for finding, opening, creating and changing skills. A passing check confirms the connection and tool definitions. Write access still depends on the account and workflow.

### Connect Skillboard

Use the server name `skillboard` in each client. If it already connects at `https://app.skillboard.work/mcp` under that name, skip setup.

**Codex**

```sh
codex mcp add skillboard --url https://app.skillboard.work/mcp
```

Complete the browser sign-in. If authentication is still pending, run `codex mcp login skillboard`. Verify the connection with `codex mcp list`.

**Claude Code**

```sh
claude mcp add --scope user --transport http skillboard https://app.skillboard.work/mcp
claude mcp login skillboard
```

Run `claude mcp get skillboard` to check the connection. If your client used another name, verify the new connection before removing the duplicate. Start a fresh session to load the updated tools.

### Current tools in Codex

The checker reloads the temporary Codex connection once if an authenticated catalog lacks expected tools or arguments. It never retries a tool call. If your chat menu is behind the verified catalog, use the installed helper with the live definition. It also accepts `--server skillboard` before the subcommand, for example `python3 -B scripts/codex-tool.py --server skillboard schema move_skill_file`. Existing approval requirements still apply.


In ChatGPT, open CodeBook in app settings and choose **Refresh tools** if you have that option. The updated list can take a few minutes to appear. Refreshing keeps your account permissions.
For a missing tool in a local Codex chat, use the installed plugin directory containing this README. From that directory, run

```sh
python3 scripts/codex-tool.py list
python3 scripts/codex-tool.py schema needs_you
printf '%s' '{"factory":"YOUR_FACTORY_ID"}' | python3 scripts/codex-tool.py call needs_you
```

For a catalog comparison, run `python3 scripts/codex-tool.py schemas` once. This reads the full definitions in one session and avoids starting a new connection per tool.
If the service asks you to wait, respect the retry interval. A connection that is still starting is checked up to four times before any call.
Use the factory ID from `list_factories`. A call accepts one JSON object on standard input, including `{}` for a tool with no arguments.
The helper starts an ephemeral Codex observer without a model turn. It checks the live CodeBook OAuth endpoint, reads the available tools and sends the requested call once. It cannot change the chat menu, approve a request or grant access.
Treat results as private. A tool error exits with 1 and a setup or transport problem exits with 2.
If a write is interrupted, check the factory before retrying.

### TokenFox Agent Monitoring

Every factory with a workflow is connected to TokenFox by itself. The **TokenFox** button on the workflow in CodeBook switches it off. CodeBook sends nothing while nothing is chosen in TokenFox.
CodeBook marks the station claim with `agent_monitoring: true`. The plugin sends measurements
back to CodeBook under that claim. CodeBook reconciles cumulative readings for the same monitored attempt before sending usage to TokenFox.
No personal TokenFox key or global telemetry config is needed. Work outside the factory stays outside this feed.

Claude Code counts model responses, tokens, tools, failures, denials, skill and MCP use during a monitored claim.
For a monitored v2 station, a model step issuing just the matching claim counts once. Responses from
another agent or a refused claim are excluded. The Codex manager reports confirmed usage from
the supervised turn, including cached and available reasoning tokens, and observed tool activity.
**What installation sets up.** Claude loads this plugin’s hooks and the manager skill in a new session. Installing the plugin does not authorize a factory, grant repository access, install a background reporter or start a paid sandbox. CodeBook provides the project, planning, Git, verification, retest and improvement assignments. The manager asks for the current skill on demand. A claimed worker keeps its frozen version. The host runs the work and CodeBook sends measured reports to TokenFox only when sharing is enabled.

With 0.68.15, a monitored Codex claim can advertise `activity_measurements` version 1. The local reporter checks each switch separately. It includes up to the first 200 measured tool durations in order and counts observed context compactions for that claim. Only tool names and milliseconds accompany the timing samples. Tool arguments, results and summary text stay local. Interrupted attempts reuse the same receipt. Older claims keep their existing reports.

For interactive Codex sessions and desktop subagents, enable the [interactive usage reporter](docs/codex-local-manager.md#interactive-codex-usage)
once per computer. It measures requests from a monitored claim through its matching completion or interruption.
The reporter can read compressed Desktop archives and exclude copied parent history in spawned workers.
If a run has no tokens, check that the reporter covers the folder where the session began, including any separate worktree.
The first sync after upgrading rechecks large, clipped receipts within the existing reporting window. It keeps previously acknowledged readings.
Use CodeBook’s native tools directly or the supervised worker. On macOS, scripts that call
the installed CodeBook host can also provide verified command receipts after a reporter refresh.
Other shell commands have no verified boundaries. Check **Cost and token reports** in TokenFox for completed work with missing usage.
Counters vary by client. The session report excludes prompt text, commands, tool output and raw errors.
The reporting API accepts prompt counts and tool denials. It has no fields for individual prompt lengths
or a full approval history. Unmeasured costs stay unknown. If part of a Claude turn lacks usage,
the plugin sends no more reports for that claim: what CodeBook had until then stays. Measured zeros remain zero.

**Cost per claim.** On monitored v2 claims advertising `activity_cost_source: true`, the plugin sends
`activity.cost_usd` and `activity.cost_source` together. A provider charge is labeled `provider`, a cost
the host measured at a stated rate is `metered`, and a list-price calculation from the host is `estimated`.
Explicit request prices take precedence. A cumulative reading replaces the earlier one for that claim.
CodeBook credits only the increase.

**Request log and MCP servers.** With **0.54.0**, Claude Code also sends a log of the claim's model requests when the claim
answers `request_log: true`. Each entry has the time the request finished, its thread (`main` for the claimed worker, or the
id of its helper), model, token counts and price when known. TokenFox draws the prompt-cache timeline from it. The log
adds nothing to the totals. Entries stay in the plugin until CodeBook confirms them, also across a restart. The log is
complete or absent: a request without usage, or more than 500 entries waiting, stops it for that claim. The claim's last
report, sent when its completion is recorded, also names each MCP server connected to Claude Code and how many tools it offers. Neither holds a prompt, an argument,
an output, a path or a host name. Codex sends no request log.

#### Helper usage and subscription estimates

With **0.50.1**, start each authorized local helper from the worker holding a monitored v2 claim
with `native_usage_version: 1`. Wait for the helpers before completion. The station includes the lead’s
requests and confirmed requests from those helpers, including nested ones. A worker with an
independent claim reports under its own run. The publishing worker records its exact PR URL
as a pull_request artifact while holding the claim. CodeBook verifies the link for TokenFox.
An unrelated chat, a standalone Git action or a shared folder alone supplies no claim.

On subscriptions, the host can report tokens without a price. With `activity_cost_source: true`,
the plugin estimates each supported request at standard API rates. The station model names the lead.
Each helper uses its own rate. TokenFox shows these amounts as estimates and excludes them from billed spend.
The estimates use [OpenAI pricing](https://developers.openai.com/api/docs/pricing) and
[Anthropic pricing](https://platform.claude.com/docs/en/about-claude/pricing), checked December 16 and December 21, 2026.
See the exact [Codex models](scripts/native_usage.py) and [Claude models](hooks/usage/usage-prices.ts).
Claude distinguishes reported one-hour cache writes and assumes five minutes for unspecified writes.
An isolated Claude agent cost change can price a model outside that list.
Missing counters, incompatible sources or unsupported rates can leave the cost unknown.

#### Recovery after a stop or restart

With **0.49.0** and a monitored v2 claim carrying `native_usage_version: 1`, both hosts automatically
report cumulative usage through `report_native_usage` up to the last confirmed request, even after
an interruption or lease expiry. Only measurements travel on an expired lease.
The plugin never finishes a station for a stopped worker. A retry reuses the same measurement time and
counts. CodeBook credits only the increase for that attempt. A replacement gets a separate claim.
No counter needs to be submitted by hand.

From **0.68.11**, monitored Codex and Claude Code checkpoints also carry observed tool
names, calls, failures and denials. The local retry store keeps these bounded counters
without tool arguments, results or command text. Each claim covers up to 32 distinct
names. Only completed tool events that the host recorded can be recovered. Missing
counts do not establish that a worker ran no tools. For self-hosted installations, update
CodeBook to a version with cumulative tool support before installing this plugin.

If CodeBook sent a station report but TokenFox may be missing it, use
`tokenfox_reconciliation` to check the original receipts at the connected destination.
Only reports listed in the returned recovery preview are eligible. With the person's
approval, pass that exact receipt list and preview to `recover_tokenfox_reports`.
Check the receipts again to confirm delivery. This cannot reconstruct an unmeasured
request or tool call. Never submit a new session to replace an uncertain receipt.

After a merge, [check the story and its PR in TokenFox](docs/verify-tokenfox-story-and-pr.md) to compare agent usage and spot missing readings.

- **Claude Code** keeps the latest confirmed counters in the plugin store. A restarted host can
  deliver them on the first request, on its timer or when CodeBook reconnects. The private connector
  holds the sign-in. Retries back off to hourly and expire after 31 days. `/factory status` shows waiting
  or expired counts. Only the original session and agent can resume a live meter. A step still in
  flight stays out. Missing usage makes the final total unknown. An earlier delivered reading may remain.
- **Concurrent stations** need separate worker threads so each run has its own usage counters.
  With hooks enabled, Codex reserves the thread before a claim, and Claude Code checks the worker’s held leases.
  When a second claim is refused, finish the current station or start a separate worker. A pending
  Codex reservation without a reply expires after two minutes. A confirmed claim lasts through
  its lease or a successful completion. Scripted and batched tool calls can bypass host hooks.
  In those clients, start one worker per claim or work sequentially. Never split a shared total.
- **Codex** resumes through the existing local manager or your optional interactive reporter. On macOS
  [refresh the command host](docs/codex-local-manager.md#local-codex-commands-on-macos) after upgrading.
  This keeps your approved directories and schedule. No reporter is installed by the upgrade.
  The reporter recognizes compact and indented Desktop receipts when a long work brief
  is clipped. It requires an intact claim header and verified monitoring fields.
  A manual sync can run while the scheduled reporter scans session files. If the scans
  overlap, the journal keeps the latest reading and a completed scan cannot rewind the cursor.

In Claude Code, choose **plugin:codebook:codebook** in `/mcp` when another CodeBook connector is present.
A tool with the same name on another connector cannot authorize reporting. Keep claim and completion in
the same worker loop. The claim request counts only when that call was the step’s only tool.

Resuming a completed `codebook:factory-worker` print session with its original `--resume` ID can also
recover missing readings. The plugin checks only that worker’s own regular
transcript file (up to 4 MiB) on resume. It requires a single monitored plugin claim, matching successful
completion, and final counters for each unique response. It never searches other files or uploads the transcript. A copied,
incomplete or ambiguous session stays unknown.

On claims with `reporting_version: 2`, Claude Code and the supervised Codex manager scan monitored prompts locally and send only the
matched secret categories, including an empty set for a clean scan. They report explicit model blocks and
Codex MCP startup results where the host exposes them. Tool failures alone never imply either.
Send `verification` on `complete_work` for checks run against a known commit. Include the full
`commit_sha` and `checks` with a check type, status and numeric metrics. Check `verification_queued`
and the station’s delivery status before taking further action. CodeBook owns retries.
Only checks of type tests accept verification.checks[].suite. Omit it or use one of unit, integration, regression, snapshot, golden, model_based, differential.
If the claim supports cases, use `verification.cases[].suite` for a descriptive label such as
`ownership-preview`. For example, a unit check can have `suite: "unit"` while its cases share
the name of the feature.

On claims with `verification_contract.harness: true`, use `verification.harness` for the executor
of the checks, such as `agentsmith`. Keep `activity.agent` with the Claude Code or Codex session
that held the lease. Omit the separate harness field on other claims.

### Upload a recorded skill comparison

With the Codex manager signed in and the TokenFox connection enabled, run
`python3 scripts/skill_trial.py --factory FACTORY_PUBLIC_ID --connection NUMERIC_ID comparison.json`
from the plugin directory. Use this only for a comparison authorized for upload. Unlike session counters,
this file contains the case prompts and recorded outputs that TokenFox needs to score. Exclude sensitive data.

The JSON file has two fields. Put the `start_skill_trial` arguments, including a stable `id`, in `trial`.
Put one `submit_skill_trial_output` argument object per case, arm and zero-based repeat in `observations`,
omitting `trial_id`. Use fresh session IDs for every run. See `test/test_skill_trial.py` for a fixture.
The script validates the pairs, checks the enabled tools and verifies completeness before sealing.
Reuse the unchanged file to resume or retrieve the result. A state of `scoring` means the result is pending.

## Install

From a shell with Claude Code installed, add Bookbag’s public marketplace and install the plugin for your user profile:

```bash
claude plugin marketplace add bookbaghq/codebook-plugin
claude plugin install codebook@codebook --scope user
claude plugin list
```

Look for **codebook@codebook**, a version number, **user** scope and **enabled** status. To inspect its agents, skill and MCP server, run `claude plugin details codebook@codebook`. Start Claude Code, or enter `/reload-plugins` in an open session, then enter `/factory help` at the Claude Code prompt.

You can also install in one shell command with `claude plugin install codebook --marketplace bookbaghq/codebook-plugin`, or enter `/plugin install codebook --marketplace bookbaghq/codebook-plugin` at the Claude Code prompt. In the **Code** view of Claude Desktop, open **+ → Plugins → Add marketplace**, enter `bookbaghq/codebook-plugin`, then add **codebook**. User scope makes the plugin available across your projects.

### In OpenAgent

An owner or admin opens **Plugins** and installs **CodeBook**. Then connect your CodeBook account and switch the plugin on for an agent, on the agent's own **Plugins** tab. OpenAgent reads this repository itself and takes each new version by itself, so there is nothing to update by hand.

An agent there gets the skills, the factory worker and the governance reviewer as helper agents, all of CodeBook's tools, and the plugin's hooks. It has its factory and its workflow from OpenAgent. What is different is in [`.agentsmith-plugin/`](.agentsmith-plugin): a short note for the agent, and the hooks. The Factory pane, the `/factory` commands and saved build folders belong to Claude Code's own window and are not there.

See [OpenAgent and AgentSmith](docs/story-workflows.md#openagent-and-agentsmith) for live questions, helper handoffs and updates.

### In Codex

```bash
codex plugin marketplace add bookbaghq/codebook-plugin
```

```bash
codex plugin add codebook@codebook
codex plugin add codebook-hooks@codebook
```

```bash
codex mcp login codebook
```

### Set up hooks in chat

**Upgrading from 0.71.x or earlier?** Ask **“Set up my CodeBook hooks.”** after updating CodeBook. Setup installs the separate **CodeBook Hooks** package and shows its first review. This is a one-time migration on each computer.

Codex checks the contents of the package that owns a hook. CodeBook Hooks contains only the five hooks and their runtime files. Changes to the main plugin, including supervisor, skills and documentation releases, leave its approval intact. A changed hook package needs a new review. Codex may list all five together because they share one package. Removing the companion disables the automatic steps. To uninstall both, remove `codebook-hooks@codebook` and `codebook@codebook`.

Ask **“Set up my CodeBook hooks.”** The setup skill checks the installed release and shows which automatic actions need approval. One **yes** lets the agent save the reviewed hooks on this computer. **No** leaves the current settings alone. Already trusted hooks need no new approval. Setup checks the saved result through a fresh Codex connection.

| Hook | What runs automatically |
|---|---|
| SessionStart | Checks the official release, installs available updates and verifies CodeBook and Skillboard connections. Recognizes the repository. |
| UserPromptSubmit | Catches up if an open conversation missed the startup check. |
| PreToolUse | Checks edits and competing claims and supplies context for guide reads. |
| PostToolUse | Tracks CodeBook results and the latest workflow guidance locally. |
| PostCompact | Clears stale guidance after the conversation is shortened. |

Start or resume a Codex session to see the startup check. Approval is specific to the reviewed hooks. A change that Codex flags needs fresh consent. Story approvals and agent access are separate. For manual review, open **Settings → Hooks** or enter `/hooks` in interactive Codex. Custom installations, unsupported versions and managed hooks may require manual review.

For work that goes on without a conversation there is the [local Codex manager](docs/codex-local-manager.md).

### The first time

Ask for **CodeBook setup**, or type `/codebook:setup` in Claude Code. It signs you in, finds the factory for the folder you are in, asks where its code is, and shows what waits for you.

## Update

Refresh the marketplace, update the plugin in its installed scope, and check the version:

```bash
claude plugin marketplace update codebook
claude plugin update codebook@codebook --scope user
claude plugin list
```

An existing macOS Codex usage reporter can [follow user plugin upgrades](docs/codex-local-manager.md#following-plugin-updates-on-macos) with a one-time refresh. It keeps the same folders and receipt history.

Reload plugins in an open Claude Code session or start a new one. For Windows and WSL setup, sign-in troubleshooting, and removal, see the [CodeBook support guide](https://codebook.work/docs/claude-and-chatgpt/connect-claude).

## Sign in

The plugin adds the CodeBook connector, `https://app.codebook.work/mcp`. The first time you use it, Claude Code asks
you to sign in: run `/mcp`, pick **plugin:codebook:codebook**, choose **Authenticate**, and sign in with your Bookbag
account in the browser. In the desktop app the same sign-in starts from the connectors menu.

### Claude Code shows only the claude.ai connector

The Factory pane uses `plugin:codebook:codebook`. Claude Code can show just the claude.ai connection when both point to the same server. Check `/mcp` before signing in again. In a POSIX shell, start a single session with the cloud connectors hidden.

```bash
ENABLE_CLAUDEAI_MCP_SERVERS=false claude
```

In that session, check `/mcp` for `plugin:codebook:codebook` and ask CodeBook to list your factories. This setting hides **all** claude.ai connectors in that process. Launch Claude Code normally to restore them. Keep the setting out of shared shell profiles. [Claude Code connector settings](https://code.claude.com/docs/en/mcp)

### Renew the plugin sign-in

If you cannot reach `/mcp` (the desktop app has no terminal for it), or CodeBook keeps asking for a permission you
already allowed (changing a factory's agents and stations needs `codebook:manage`, and a sign-in from before it was asked
for does not have it), sign in again from a terminal. The second command opens the Bookbag sign-in in your browser:

```bash
claude mcp logout plugin:codebook:codebook
```

```bash
claude mcp login plugin:codebook:codebook
```

The plugin never sees or stores a password or a token: Claude Code keeps the sign-in, and the connector only lets you
do what you can do on app.codebook.work.

## Use it

| Type | What happens |
| --- | --- |
| `/factory` | Opens the Factory pane. Pick a factory and type what it should make. |
| `/factory report Payments WO-7` | Reopen the work order from any signed-in session. Read its milestones, deadline, any operation it held, open questions and the cost the working sessions reported. The command makes one read-only request. |
| `/factory run Payments "Let customers refund a payment"` | Starts a story in the Payments factory, makes you its runner and follows it in the pane. |
| `/factory manage Payments --workflow wf12` | Keep this local session watching the selected workflow after its current stories finish. Use `/factory status` to see the last poll, pending notices and retry status. When the watch cannot start, the answer names the one thing that is missing: the factory, its workflow, Run here (in CodeBook's own words) or an answer the plugin could not read. |
| `/factory status` | Where the story is, station by station, and where each repository's code is on this computer (checked as you ask). |
| `/factory list` | The factories you can see, each with its warehouse. |
| `/factory backlog Payments` | List up to 15 stories waiting to enter a station. Each row includes a follow command and any pending work-order item. Choose **View backlog** in the Factory pane and use **Next page** to browse there. Use the printed next-page command or add `--workflow "Release QA"` to select another workflow. |
| `/factory follow #57 Payments` | Follows a story in a workflow or in its backlog. Use the story ID from the backlog list to follow across workflows. |
| `/factory use wf12` / `/factory use Payments wf12` | Which workflow this session works in. The plugin sends it with every call after that. |
| `/factory stop` | Stops following; the story keeps moving on app.codebook.work. |
| `/factory outside` / `/factory inside` | In a factory's checkout: work outside the factory for this session (no story first, no question before a push), or through it again. Add `always` for every session on this computer. |
| `/factory folders`, `/factory folder <owner/repo> <path>`, `/factory computer` | Your build folders and other settings on this computer, kept here only (see "Code on your computer"). |

A work order's milestones are groups of stories. A milestone is done when the manager judges all its stories done: there is no milestone check, retry or waiver, in Claude or in Codex.

For a local manager that outlives the terminal, start a dedicated session with `claude --bg --name "Payments manager"`
and attach with `claude attach <id>`. Enter `/factory manage Payments --workflow wf12` there. Start new work in that
session or explicitly hand it a story with `/factory follow <story-id> Payments`. Keep one owner for each story. Detach
from the background session when you close the window. If its process exited, check `claude agents --json` and resume
the offline ID with `claude --bg --resume <id>`. Resuming a running ID can create a copy.

The workflow watch reads factory changes every 30 seconds while the host is running and reconciles readiness at least
every five minutes. It reads every readiness page. Unchanged and parked work requires no model turn. A rejected submission remains pending
for a later attempt. The status line reports the host submission, which is separate from a model quota or station outcome.
`/factory stop` clears the watch for this session.

Work goes on only while a session works it: close every session and the stories wait, with nothing lost, until a
session follows them again. For work that should carry on while you are away, keep a background session as above.

The pane shows the story's stations as cards. A station that waits for you shows **Approve** and **Send back**
(with the pull request to look at); both do exactly what the buttons on app.codebook.work do, once you send the
request they put in your prompt box. A question for you (from an agent or the manager) shows its text and **Answer**,
which puts "Answer #57: " in your prompt box for your words. When a request becomes several stories, the pane shows
the first and the plugin follows them all: whatever waits on you in any of them wakes the chat with the question or
the approval.

## In a factory's checkout

You do not have to say "factory". When a session starts in a folder whose git `origin` is a repository one of your
CodeBook factories works on, the plugin finds that out by itself and the session becomes that factory's manager:

1. At session start the plugin reads `git remote get-url origin` and asks CodeBook (`checkout_factory`) which of your
   factories work on that repository. It sends the host and `owner/name`, nothing else.
2. When one does, the plugin holds the manager instructions until you choose Yes. At the start of each new coding job (a request that changes code, opens a pull
   request or merges one, and is not a follow-up of the job at hand) Claude asks you "Use the factory for this?".
   **Yes**: the job becomes a story the factory's agents work (story writer, then the stations). **No**: Claude does
   that job as usual. The next new job is asked again. A question or a read is answered as usual, without asking, and
   "run this in the factory" or `/factory run` is a Yes. With nobody to ask (`claude -p`), the job goes through the
   factory.
3. Outside a station's run, a push, a new pull request and a merge (`git`, `gh`, `glab`) in that checkout are put to you
   before they run, unless you answered No for the job: "this repository is worked by the factory X". Allow it to do it yourself,
   this once; or refuse it and ask Claude to put the change through the factory.

In any other folder the plugin adds nothing and asks nothing. If you are signed out or offline it learns nothing, does
not hold up a prompt for more than two seconds (once), and tries again a few minutes later.

**What is enforced and what is not.** The question before a push, a pull request or a merge is the only thing a
program stops, and only for commands the plugin can read (`git push`, `gh pr create`, `gh pr merge`, GitLab's `glab mr create` and `glab mr merge`, and commands it
cannot read at all, which it asks about), and not while your latest answer to "Use the factory for this?" is No. In a
session with nobody to ask (`claude -p`), the command is refused. Everything else is instruction: Claude is told to ask
"Use the factory for this?" and, after a Yes, to work through the factory, and nothing forces it. Your answer is kept
on this computer for the session and repository (the latest replaces the earlier); nothing new is sent to CodeBook. CodeBook's own gates
(station contracts, the merge rule, your host's branch protection) are what hold when an instruction is ignored.

**Turning it off.**

| For | How |
| --- | --- |
| one push | Allow it when asked. |
| this job | Answer No to "Use the factory for this?" |
| this session | `/factory outside`: no question and no note (`/factory inside` turns the question back on and counts as Yes for the job at hand). `/factory status` says which applies. |
| always, in this repository, in every session on this computer | `/factory outside always` (`/factory inside always` undoes it). Kept on this computer only, never sent to CodeBook. |

**ChatGPT and Codex** can both present the Factory manager's owner questions through the CodeBook connector.
For a managed operation such as publishing a blocked draft PR or changing a Factory setting, the manager
shows the proposed change, asks for your decision, and uses your answer for that change.
Codex asks one question at a time using its question control when available. Otherwise it asks in chat.
The factory and workflow identify which decision you are answering, even when two questions have the same wording.

For a worker’s plain Yes/No question in a local Codex chat, the manager can start
[automatic replies](docs/codex-local-manager.md#native-replies) before showing the buttons.
A matching click goes directly to the waiting CodeBook run. Keep the turn open while answering.
The helper only watches the current turn for five minutes. It rechecks the inbox before sending.
A connected runner then resumes the work. Proposed actions and station approvals keep their separate controls.

The shell hook that intercepts a direct `git push`, `gh pr create` or `gh pr merge` runs in Claude Code.

Codex reads the manager's instructions from CodeBook through `checkout_factory` and `factory_guide`.
An owner or admin can also use `propose_agents_block` to prepare a draft pull request with the Factory's
instructions for the repository's `AGENTS.md`. Codex reads that file at the start of each run.

## Every story starts from the factory as it is now

A factory changes while people work: somebody edits a column, an agent gets a better skill, a decision is saved. So the session looks again with every story it begins. It sends CodeBook the mark of what it read last, and gets back only what changed: columns, agents, memory, lessons, settings, connections or tools. That replaces what it had. A story that is being worked keeps the brief it started with.

How to use CodeBook comes from CodeBook too, in short chapters the session opens when it needs them. So the plugin has no manual of its own that could grow old.

**Change the factory itself.** Say what should be different: "add a security review after Build", "QA should also test on a phone". The session reads the workflow, says what will change, asks for your yes, and changes it (skill `change-factory`).

## How a story flows

The whole factory runs in your Claude Code session, on your Claude plan. Claude becomes the factory's **manager** (the
`factory-manager` skill) and works by CodeBook's rules:

1. **No story, no work.** Your request becomes stories first, written by the factory's story writer (see below).
2. **The stories go in a column.** Claude shows the stories, with a link that opens them on app.codebook.work, and puts
   them in the first column. Tell it when you want to see each one first: CodeBook itself starts nothing.
3. **Every station runs here.** For each agent station Claude spawns a **factory-worker** sub-agent that becomes that
   station's agent (its own skill from CodeBook), claims the run, writes its notes and artifacts on the card, works in
   the factory's checkout on your computer (in its own worktree beside it), runs the tests, and opens a **draft** pull request with your `git` and `gh`. QA stations run the
   repository's tests here with CodeBook's "Test it here" skill. A station's helpers each get a sub-agent.
4. **Your stations and questions are asked in the chat**: approve or send back a review, answer a question from an
   agent or the manager. Claude checks what waits on you (`needs_you`) at the start of each turn, asks each question
   with its text, and posts your words with `answer_question`; it never approves in place of an answer.
5. **You see it move**: the chat says what moved, who is working, when an agent is spawned and when a pull request
   opens; the Factory pane shows the stations and what is on the card.
6. **Done** means the card holds every comment (signed "Agent (role) via your Claude Code"), every run (marked "own
   plan, not billed"), the pull requests and the artifacts.

Claude and its workers never merge, push to a default branch or force-push. **Approving a person's station can
merge**: a factory may merge the story's pull request when its station is approved, even a draft. Claude says so before
it asks you, and the pane says so under Approve. A person approves a merge only at a person's station in the workflow:
CodeBook keeps no factory-wide approval switch (approval rules live in MadeBook, and with MadeBook linked a merge waits
for its `madebook/compliance` check). When you may not run a factory's work, CodeBook says why and nothing starts.

**Only the factory's repository changes.** While a CodeBook run is held, the plugin refuses its worker (the agent
that claimed it) any `git push` or `gh pr create` that reaches a repository the run's brief does not list, and refuses
everyone else in the session a push or pull request to the repositories held runs work on: only a run's worker has its
lease (and CodeBook refuses to link a pull request from anywhere else). The rest of the session is not held back: a
push to a repository no held run works on goes through, as with no run held. The guard reads each command in its own folder (`git -C <folder>`, `cd <folder> &&`,
`gh … --repo`), so pushes from your checkout and its worktrees go through and anything else is refused. A repository is its host and
its name: GitHub over HTTPS, SSH or SSH on port 443, a GitHub Enterprise server, and GitLab with nested groups. The same
name on another host or port is another repository, and so is an address that only looks like it. A push it cannot
attribute with confidence (through a wrapper such as `timeout` or `xargs`, a subshell, a shell or script, git
configuration or a remote changed in the same command, or a `gh api` write to pull requests) is refused too, with the
plain `git -C <checkout> push <remote> <branch>` or `gh pr create --repo <owner/name>` to run instead.

Station workers leave pull requests as drafts. The guard refuses a worker's `gh pr merge`, `gh pr ready` and
`gh pr review --approve` as well as `gh api` writes that merge or enable auto-merge. CodeBook merges at Done according
to the factory's workflow.

**GitLab's `glab` is read like `gh`**: `glab mr create`, `merge`, `approve`, `update` and `note`, and `glab api`. Three
things are GitLab's own. A draft is a title that begins with `Draft:`, so a new title without it makes the merge request
ready. A line `/merge` in a comment merges, and is refused like the command. And a short `group/name` can be on several
servers, so a repository is named by its address: `glab mr create --draft --repo https://<host>/<group>/<name>`. With
one remote it can be left out.

Where a command does not say where it goes, the guard asks git and gh as they would decide: a plain `git push` goes to
the branch's push remote (`pushRemote`, `remote.pushDefault`, its tracking remote, then `origin`); an address is
rewritten by `pushInsteadOf` / `insteadOf` first; `gh pr create` without `--repo` goes to `GH_REPO`, the
`gh repo set-default` repository or the only remote (with several remotes and no default it is refused). A git or gh
alias that pushes (an alias of an alias too), a gh extension, and a script, `npm run` script (with its pre/post
scripts, and the lifecycle scripts of `npm version` and `npm install`) or Makefile (`make -C` / `-f` included) that
pushes are refused while a run is held. So are a repository hook that pushes (git runs it with any git command), a
push with `push.recurseSubmodules` on, your own shell alias or function that runs a push, and a push when your shell
sets `GIT_DIR`, `GIT_WORK_TREE` or `GIT_CONFIG_*`. The guard reads your shell once every ten minutes, for at most five
seconds; if it does not answer, a push is refused until it does. Pushing from an array (`list.push(`), `pushd` and
`docker push` are not git pushes and run.

### One session, many agents

**The session that starts a story owns it.** Only that session follows it, wakes itself when it needs you, and runs its
agents as its own sub-agents. A new session stays silent and never becomes the manager, in any folder, unless you start
a story there or run `/factory follow <story>` in it. A resumed session carries on with what it followed. (The first
session after the update to 0.51.0 forgets what earlier versions saved: those stories belong to the CodeBook before
warehouses and factories.)

**A column with helpers.** A column has one main agent. Add more agents to it and the main agent becomes the column's
associate manager, the others its helpers. The associate manager reads its helpers and their skills from its brief and
hands each the part its skill is for: a QA associate manager hands the second test to its helper with the `qa-reviewer`
skill, a `code-reviewer` helper reads the diff, a `test-writer` helper adds tests for the criteria. It collects their
results and completes the column's run itself; helpers work only what it hands them. Here, Claude works the run as the
associate manager and spawns each helper as a sub-agent.

**Several cards at once.** The manager spawns one sub-agent per card, in every column: several QA agents or several
business analysts side by side are several sub-agents of this one session. Two things are yours to change:

- **Runs at once on your computer** (`/factory computer <factory> runs <n>`): 3 unless you change it, up to 8. The plugin
  keeps it on this computer, and the manager keeps to it. CodeBook has no limit of its own.
- **Which agents share a station** (the station's Routing › Several agents, sharing): each new card goes to whichever has the fewest
  runs going. Worth it when they should differ in skill; more runs of one agent go just as fast.

Claude can change which agents share a station too, after your yes (`set_parallel`); your computer's number is yours
alone, with `/factory computer`. Many test suites at once slow a computer down, and tests that
share a port or database can fail each other: lower the number if that happens.

**Who is working on what.** Each code worker tells CodeBook its branch, worktree and the files it expects to change. Two
cards touching the same files say so on both cards and in the chat, before they meet at merge; neither is stopped, because
the list is an estimate. The manager decides whether one waits (the one further along goes first) and says so in one
line. If one waits, its run stops, keeps its branch, and starts afresh once
the other is merged: merge order is on the factory, not written in a story.

### Code on your computer

Run here works on your own copy of the factory's repository, wherever you keep it; the session can be opened
anywhere. The plugin keeps, on this computer only, each repository's **build folder**: the folder of your existing
checkout, or a folder to clone it into (for example `~/code`, the checkout then being `~/code/<name>`). It lives in
`~/.codebook/your-computer.json` with your other settings for CodeBook on this computer, and is never sent to CodeBook.
The Codex supervisor reads the same file.

Claude asks for a build folder in the chat, with the options to pick from (this folder when its `origin` is the
repository, a folder to clone into, Not now, or one you type): when you first start a factory in a checkout, when a
story or a Run here run first starts for a repository with no folder, when the factory has a new repository, and when
the location changed (the saved folder is gone or holds another repository, or Claude Code now runs in another checkout
of it). It then confirms in one line: "Thanks — the build folder for acme/payments is now ~/code/payments." You can set
or change it yourself:

| Command | What it does |
| --- | --- |
| `/factory folders` | Every saved build folder, checked now. |
| `/factory folder <owner/repo> <path> [--clone \| --existing]` | Sets one; `--forget` forgets it. A folder that holds the repository is used as it is, any other is cloned into. |
| `/factory computer` | Your other settings on this computer, per factory. |
| `/factory computer <factory> runs <1-8>` | Runs at once on this computer (3 by default). |

The plugin adds `run_location: "here"` to `start_story` and `confirm_stories` when a call leaves it out, so CodeBook
makes you the story's runner. A run with no runner named is open: `list_my_work` marks it `open: true`.

Before any research or station, the manager checks each repository (step 0 of the skill): the folder is there, it is a
git checkout whose `origin` is that repository, and git can reach it (`git ls-remote`), then fetches. If no folder is
set, it asks you for one as above (offering this session's folder when that is a checkout of the repository) and the
plugin saves your answer on this computer. A missing folder: it offers to `git clone` it there, and clones only on your yes. A folder that is not a git
checkout, or has another `origin`: it says so and asks what to do. It never deletes, moves or overwrites a folder.
Setting this up is not factory work, so it needs no story; cloning and adding a remote need your yes.

Each worker checks the same before it works and reports **blocked**, with what to fix, when the folder is missing or
wrong; it never falls back to the session's folder. Code stations work in a worktree next to the checkout,
`<checkout>-<story number>` (for example `~/code/payments-58`), which QA then tests. The plugin puts each repository's
build folder beside the run's `claim_work` answer, so a station's sub-agent knows where the code is.

Claude chat and ChatGPT on the web use the CodeBook connector to review work and answer Factory questions.
Stations that need a checkout are worked by a Claude Code or Codex session on your computer. Codex can work a station in a checkout too,
through its local supervisor. Claude Code supplies its own Factory pane, `/factory` commands and shell hook
for direct Git publication. See the [local Codex manager guide](docs/codex-local-manager.md).

### What the manager decides, and what it asks you

The manager decides how the work gets delivered. It says what it decided in one line, and never asks you about it:
whether to split a story, the order stories merge in, which story a fix belongs in, which agent works a station,
and whether to retry a failed run (two retries for the same cause, then it says what blocks the story and
takes the next one).

Two rules of a station are yours, and CodeBook holds every agent to them. **Work in parallel**: the manager starts one
worker for each check in the same turn, and the story goes on only when all have passed. **Visits before a person must
step in**: when a station has used its tries on a story, no agent starts it or moves it on until you say yes in the chat.

When the manager needs information or a decision from you, it asks in chat and uses your answer to continue, even when the blocker has no matching action. It needs your explicit approval for spending money, touching production data, deleting things, secrets and keys, a real
outside account that no stand-in can replace, and a merge where the factory keeps a person's station. What you want built is still yours to say: the story writer may ask
about the scope and what "done" looks like, and writes down what it assumed.

A change to the factory itself (an agent, a station, a limit) is offered in one sentence and made on your yes; the
work carries on meanwhile. These rules are CodeBook's own sentences, copied word for word from its server, and where
`factory_guide.rules` words one differently, the server wins.

**The factory's settings.** Every setting changes only after your yes, by one path: the manager calls the tool (`change_factory_setting`
and the others `factory_guide.settings` lists), CodeBook answers `OWNER_APPROVAL_REQUIRED` with the exact call, the
manager asks you with `ask_person` and passes your words to `answer_question`. Your yes runs that call; a no is not
retried. The kill switch and emergency revoke stay yours, under Factory settings.

A milestone is done when the manager judges all its stories done, and a pull request the workers did not open merges like any other
when a story links it: these are no longer settings. A person who must look at the work is a person's station in the
workflow; no acceptance criterion is a person's sign-off.

**New stories, and the next story.** A story waits in the Backlog until it is put in a column. From there a connected
session, like this one, reads it, works it and moves it on. CodeBook starts nothing by itself, and has no switch for it:
whether Claude shows you each story first is between you and Claude. While the factory is paused, no story goes into a
column.

It looks for the next ready story in the runs waiting here, the lines of open proposals and the workflow's Backlog. After
each finished story it looks at the Backlog too, puts the stories that are ready in their column, and
tells you which ones are parked and on what.

**Tests run on a local copy.** A worker that needs the running app tests on a local copy it builds itself, never
against production. It builds and starts the app from its own worktree, on free ports, with a throwaway database,
seeds it, and creates its own test accounts and test data there, with stand-ins for sign-in and for outside
services. Never your own running app, ports, database or checkout. A story that can be finished with a stand-in, a
recorded response or a contract test is finished that way, and the card says what was not checked. Only a real
outside account that no stand-in can replace is asked for, with the offer to skip that one check.

**The developer tests its own work.** A story's acceptance criteria are written in business terms before work starts.
The developer builds to them, tests its own work against each one and reports to the manager what it tested and what
it did not. The manager then routes the story as your workflow goes: a QA station (which tests the same criteria
again), a person's station, Done or another station. A workflow with no QA station is not held to a second test.
Nothing on this computer runs or reports "proofs" any more, and there are no recipes. TokenFox's pass/fail runner,
reached through the factory's TokenFox connection, is a tool the manager may use when it judges it
useful, never a gate.

### What the manager does with a new issue

1. **Rules first.** Before the story writer writes anything, Claude asks you what you want and the rules the work
   must keep (what is in and out of scope, constraints, anything you insist on), one question at a time, and puts your
   answers on the story. It never asks how the work gets delivered.
2. **The story writer researches.** Claude sends the factory's story writer (its business analyst) to look into the
   issue as a sub-agent, with that agent's own skill. It only reads. Its questions about what you want come back to
   Claude, which asks you in the chat with the likely answers; what the request, the code and the workflow already
   answer it does not ask, and writes into the story as an assumption. Then it writes the stories.
3. **No story writer?** Claude says so in one line, writes the stories itself this time, and offers to add one. On
   your yes it looks at the agents your factory already has, then Skillboard, then writes a new one; it
   says which it picked, installs it and adds its station first in the flow. The
   first change asks Bookbag for one more permission ("Change your factories' agents and stations").
4. **A story writer that cannot research**: this time a read-only sub-agent researches for it. Claude offers to add a
   Research agent; once there, its findings go on its card and the story writer reads them to write the stories.
5. **The stories go in their first column**, then the stations, as above.

In a workflow, Claude can also move and edit any card (`move_card`, `update_card`), ask you something on a card
(`ask_person`: a decision or information the manager needs from you). It deletes a card (`delete_card`)
only after your yes, and CodeBook refuses unless the card's exact title is given.

**The rest of the factory.** Claude can also read and use the factory's other screens: work orders (plan, replan,
edit), operations (pause and resume,
alerts), a story's outcome (report a production problem) and the dashboard. The order of a work order's items is the
manager's to decide. Anything that spends, deletes or changes the factory waits for your yes. What a change may do, and what agents are told, are guardrails in MadeBook. The owner controls the kill switch on the website.

**Models.** Your session picks the model each worker runs on, from the models your client has (this session's own
for a station that writes code, a smaller one where it is enough), and says which in one line. CodeBook picks none and
keeps no model per station; it records the model each run reports.

**The factory's memory.** What the factory has learned is kept in CodeBook, where everyone who can open the factory sees
it: **Factory memory** for every agent, **Manager memory** for the owner's decisions, and **Learning** for what an
agent learned or what keeps going wrong. The manager reads it first and saves a decision when you state one
(`factory_memory`, `save_memory`, `suggest_memory`). It puts each lesson in the one place where it helps: a story that fixes
the code, one agent's skill after your yes, Factory memory, Manager memory, or nowhere (`lessons`, `decide_lesson`).

**Teaching an agent.** Use `decide_lesson { factory, lesson, goes_to: "skill", agent }` with the owner's approval
to change how one agent works. The change applies to this workflow by default. Use `goes_to: "every_agent"` for
a fact that belongs in Factory memory. Check `skill_change.state` on a skill change. A `waiting` or `draft`
change is not live. After `released`, refresh `agent_versions { factory, agent }` to verify what new runs use.
Runs already underway keep their original instructions.

**Creating a workflow skill from Codex or Claude Code.** Confirm the destination with
`workflow_skills` and look for an existing skill first. With the owner's permission,
call `create_agent` with the factory, workflow, name, specialty and the instructions
in `skill`. This immediately adds an agent and saves its skill in the workflow's
default Skillboard folder. No station assignment is needed. For example, ask the client

> In my QA workflow, check for a release helper. If there is none, show me the
> destination folder and ask before creating an unassigned helper whose skill
> says “Return ALPHA when asked for the test marker.” Show me the Skillboard release.

**Editing a shared skill file.** Read the current text with `agent { factory, agent, file }`.
Use `edit_agent` with action `publish`, the assigned agent and skill IDs, numeric Skillboard
`skill_version`, the relative path and an exact `before` passage that occurs once.
Use `after` for the replacement. A claimed station includes its own run and fence.
When CodeBook asks for owner approval, show the owner the exact edit. If the
client shows only a question number, look it up in `needs_you` and verify
`proposed_action` against the requested file, version and text. Use the question
number and the owner's answer with `answer_question`. Approval executes the
saved action once. Do not repeat `edit_agent`. Check `action.ok` and
`action.result.skill_change.state`. Only `released` confirms publication.
Read `agent` again and use Skillboard's `open_skill` with the returned `skill_id`
and warehouse. Compare the version and edited passage. Skillboard's instructions
include the file header. CodeBook's editable text excludes it.

If the version changed, read the file again and get approval for any new proposal.
If a call loses its response, check the saved question and current release before
doing anything else. In Claude Code, [check which connector is visible](#claude-code-shows-only-the-claudeai-connector)
if the plugin tools are missing.

**Standalone workflow skills.** Use `workflow_skills` with the connected folder ID,
skill ID and file to read the current text and version. Use `write_skill` with the factory,
workflow and folder. The `create` action takes a title, description and instructions.
For `publish`, include the read skill ID and numeric version. A new file takes a path and
text. An existing file takes a path and a unique before passage with its replacement.
For an assigned agent, `edit_agent` can add a file using `add_file: true`, path and after.
Get approval for the exact change and check the release state before relying on it.
The installation check only inspects the available fields.

**Sharing workflow skills.** Call `workflow_skills { factory, workflow, include_folders: true }` to see
the current folders. With owner approval, use `connect_workflow_skills { factory, workflow, folder }` to link
an existing folder. For a folder in another writable Skillboard factory, pass its `target_factory_id` too.
Use `new_folder_name` to create a folder instead. The new link is the default for new skills. Existing files
and other workflows keep their links. To remove one link, confirm its ID and use
`connect_workflow_skills { factory, workflow, disconnect }` with that ID. Re-read the workflow to verify the change.
When installing an agent with a linked skill, `another: true` creates a second agent sharing the skill.

**Plugins.** MadeBook, Feature flags, TokenFox and the plugins you add each teach the agents how to use them. That text is in
the factory's memory. An agent sees one line for each and opens the one its work needs. It gives no permission. You add and
change plugins under Connections › Plugins, or ask the manager, who needs your yes (`factory_plugins`, `save_plugin`, `remove_plugin`).

## Connected apps and tools

The plugin talks to CodeBook and to nothing else: MadeBook, TokenFox, FlagBook and every connected app are reached through CodeBook, which holds the connections. Each of them can also be connected to a coding tool on its own, without this plugin.

After you choose factory work, the manager reaches apps, MCP servers and REST recipes through CodeBook. It reads the selected service’s instructions and enabled endpoints through CodeBook. A long list can be paged or searched by exact tool name. CodeBook keeps the credentials and checks each call. The manager skips events that CodeBook already sends, including monitored TokenFox sessions.

## Project knowledge, policy and measurement

Each product owns one thing, by the owner's decision of 25 Nov 2026:

- CodeBook owns development knowledge: the frozen brief, repository guidance, test procedures, verified lessons and execution evidence.
- MadeBook supplies only the policy and approval constraints configured for this factory. The **MadeBook** button on the workflow opens its one switch, **Use MadeBook for this factory**. While it is on, CodeBook asks MadeBook when an agent starts work, before a push and before a merge. While MadeBook's guardrail **Report unexpected risk** is on, MadeBook asks for the rating on the story, and the manager answers through CodeBook.
- TokenFox supplies measurement: whether agents and changes produce better results.

**Every change behind a feature flag.** Switch **Feature flags** on with its button on a workflow, or ask the manager to. From then on Codex, Claude Code or OpenAgent does this for each change there: it downloads [FlagBook's SDK](https://flagbook.work/sdk) when the repository has none, looks for a flag it can use again, makes one before it writes the code, tests with the flag on and off, and saves where the flag is in the code (`find_flags`, `create_flag`, `save_flag_code`, `retire_flag`). A station that writes code cannot pass without it, or without a reason why nobody can notice the change. The flag is on in testing and off in production, and you release it in FlagBook. There is no key to paste. Off, agents are told nothing about flags.

**Check the audience.** In a factory using FlagBook, read `factory_guide` with `connection: "flagbook"` first. When the built-in service lists `get_flag`, call it through `use_connection` with the exact factory and flag key. Check Testing and Production separately. The audience operations are `release`, `switch_off` and `roll_back`. Read the chosen tool's input schema before calling. Always name the environment. Supply the workflow in the tool arguments when choosing a destination. For a different factory, include its exact ID as `expected_factory` when changing an audience. Recheck the destination if it changes before approval. A change requires both CodeBook run and manage permissions, the factory manager role and the owner's decision for the exact request. FlagBook applies its own release rules too. Read the result with `get_flag` after a change or a lost response. Never blindly repeat a write.

A worker starts from its run's frozen brief and makes no knowledge call when the brief answers. For one missing fact it reads one named document, page by page. When the run taught it something the next agent should know, it suggests a memory. The package holds no project knowledge of its own, and Manager memory is never handed to a worker.

**Check what you have.** `claude plugin list` shows the installed version of **codebook@codebook**, and `claude plugin details codebook@codebook` its skills and agents. In a session, `/mcp` → **plugin:codebook:codebook** lists the tools the connector really offers you.

## Permissions

The plugin itself only **reads** CodeBook. The pane lists your factories and follows the
story you chose, and at session start the plugin asks which factory works on the folder's repository (In a factory's checkout). Every other change is yours to send. Start, Approve, Send back and moving a story to Claude or to CodeBook put the request,
in plain words, into your prompt box; you press Enter, and Claude makes the call under your usual permission
settings (in auto mode, the auto-mode check judges it like anything you type). The pane picks up the answer.

### Auto mode

In auto mode Claude Code checks each tool call against what you asked for. The pane's own refreshes come from the
plugin, not from a message of yours, so the check refuses them: the pane says "Not reached". Allow them in `~/.claude/settings.json`:

```json
{
  "permissions": {
    "allow": [
      "mcp__plugin_codebook_codebook__list_factories",
      "mcp__plugin_codebook_codebook__story_status",
      "mcp__plugin_codebook_codebook__story_trail",
      "mcp__plugin_codebook_codebook__checkout_factory"
    ]
  }
}
```

All four are reads (`checkout_factory` is the question "which factory works on this repository?"; without it the
session may learn it only when Claude asks, as the connector's instructions tell it to). Nothing else skips the check: starting a
story, approving, sending back and changing a factory still go through your prompt box and your permission mode.

A worker can finish its station in auto mode: `complete_work` goes out exactly as Claude wrote it, so the check has seen
the call that runs. Tokens, cost, tools and skills go to CodeBook on a call of the plugin's own, `report_native_usage`.
To `factory_guide`, `next_work`, `start_story` and `confirm_stories` the plugin still adds which factory, workflow and
revision the conversation holds, so a story brings only what changed. Claude Code then checks the changed call once more
before it runs, which takes a few seconds.

## What is sent where

- **To CodeBook (app.codebook.work)**, over the connector, signed in as you: the factory and story you pick, the story
  title you type, your Approve / Send back decisions and reasons, and, for a station worked here, the claim, the
  summary of what was done, the pull request link and the artifacts the station asks for. Never your conversation:
  saving conversations belongs to MadeBook.
  And, for the folder a session is in, when it is a git checkout: the repository's host and `owner/name`, to ask which
  of your factories work on it. Never the address as git holds it (it can carry a token), the folder's path or any file.
  And, when a station reads project guidance or reports a gap in it: the reference it asked for and the byte range,
  and for a gap the repository, the commit, a subject and a short observation, which you can read on the story.
  And, for a station worked here, the commands its worker reports having run, with their exit codes and last lines.
- **To your repository's git remote (for example GitHub)**: the branch and the draft pull request, with your own
  `git` and `gh` credentials.
- **Nothing else.** The plugin has no servers of its own, no analytics, and no keys in this repository. Your code
  stays in your checkout except what you push. Privacy: <https://codebook.work/privacy>.

## What is in this repository

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) has the six phases, the folders and what each program can do. In short:

| Path | What it is |
| --- | --- |
| `skills/`, `agents/` | What the model reads: `setup`, `factory-manager`, `change-factory`, the station worker and the reviewer. For all three programs. |
| `hooks/` | Claude Code: the Factory pane, `/factory`, the questions, what changed with every story, the guard on pushes. |
| `hooks/shared/` | Shared JavaScript exports and types for the runtime in `codex/shared/`. |
| `.codex-plugin/`, `codex/`, `.agents/plugins/` | Codex: the manifest, the hook, the marketplace. |
| `.agentsmith-plugin/` | OpenAgent: the hooks and a note for its agents. |
| `.claude-plugin/`, `types/` | Claude Code: the manifest, the marketplace, the icon and the pane's state. |
| `.mcp.json` | The CodeBook connector (`https://app.codebook.work/mcp`), with no credentials. |
| `scripts/` | The local Codex manager and its usage reporter. |
| `test/` | `*.test.tsx` run with `claude plugin test`, `*.mjs` with Node, `*.py` with Python. |

## Develop

```bash
claude plugin validate .
node scripts/test-factory.mjs --typecheck
node --test test/*.mjs
claude --plugin-dir .
```

The local test command type-checks the plugin before running its native tests. Run the type check on its own with
`node --test test/typecheck.mjs`, or put specific native test files after `--typecheck` to run those with it.
The check uses Claude Code declarations from its plugin-authoring skill or a `claude-code.d.ts` selected through
`CLAUDE_CODE_TYPES`. It reports which declarations it used, including when it falls back to the newest cached version,
or where it looked if none were found.

`test/codex.mjs` runs the installed Codex in a throwaway home, with a stand-in model and a stand-in CodeBook. `test/connector-tools.mjs` checks every CodeBook tool this package names against the connector's own list. Record that list from a local CodeBook's `tools/list` with `test/support/record-connector-tools.mjs`.

`scripts/art.sh <folder of PNGs>` rebuilds `hooks/pane/art.ts` from the illustrations.

## License

MIT

### Inspect TokenFox monitoring from Codex

Run `python3 scripts/tokenfox_monitor.py --factory FACTORY --connection CONNECTION --source sessions` in a connected checkout. This reads the current guide and seven days of measured KPIs. Use `--source traces` or select `--view investigate`, `--view scenarios` or `--view analytics`. The helper keeps no local history. Agent monitoring shares the configured native counters and station evidence. It cannot supply business outcomes or infer missing prices.

Only for a separately authorized observation, add `--send-outcome` and supply one JSON object on stdin with agent, session_id, stable report_id, and new boolean behavior or numeric impact fields. Example input is `{"agent":"codex","session_id":"example","report_id":"review-1","behavior":{"instructions_followed":false}}`. Use the exact original session. Never resend native checks or usage. Reconcile an uncertain write. The command consults current connection capabilities each time.

### Check monitoring health and prepare a fix

The read-only `--view health` checks both sources, including unpriced runs and review gaps. `--view diagnosis --question "Which releases cost more?" --days 7` groups measured results and lists incident keys. Use `--incident KEY` on the same source and window for a draft. Only with authority to propose a story, add `--workflow WORKFLOW --propose`. The helper checks current evidence for independent failures and submits once. It never starts, merges or deploys a story. Verify the exact change independently and inspect the next window before resolution. Native monitoring and review settings stay under the factory owner's control.
