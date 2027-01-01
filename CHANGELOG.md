# Changelog

What changed in the CodeBook plugin, newest first. A change listed under "Unreleased" is in this package's source and
not yet in a released version.

## 0.75.2 (2027-01-01)

- A pending retry request links to **Question for you** on the story. The manager checks for a replacement run and reports when work resumes. The background watcher only reads CodeBook. No hook changes.

## 0.75.1 (2027-01-01)

- When a station runs out of attempts, the manager explains the retry approval in chat and links to the affected story. Desktop alerts keep the story private.
- CodeBook Hooks 1.0.2 handles retry holds even before a yes/no question exists. Codex may ask you to review the updated hooks.

## 0.75.0 (2026-12-31)

For the CodeBook and the OpenAgent that know the name `openagent`. Release it together with them.

- **The product that runs agents is called OpenAgent only.** Its part of this plugin is in `.openagent-plugin/`, and its checks and usage are reported as `openagent`. CodeBook refuses checks that an older plugin reports as `agentsmith`.
- **CodeBook Hooks is 1.0.1**, because a sentence it gives to a worker names OpenAgent. Codex can ask for one review of the hooks.

## 0.74.0 (2026-12-30)

- Inspect both monitoring sources, flag missing or partial evidence, compare customer and release impact, prepare a scoped remediation proposal and check subsequent independent results. No changes to native hooks.

## 0.73.0 (2026-12-30)

- Read KPI coverage, failure investigations, replay candidates and segment trends through the connected TokenFox guide. The optional outcome helper sends only explicitly supplied evidence once. No hook or native meter changes.

## 0.72.3 (2026-12-28)

- A temporary Bookbag access check failure during a personal inbox read now follows the same recovery path as an HTTP 503. A permission refusal still stops the read. Answers are never retried. No hook changes.

## 0.72.2 (2026-12-28)

- OpenAgent uses its question card for personal Yes/No run questions when available. Older hosts and other decisions keep the chat flow. No changes to Codex hooks.

## 0.72.1 (2026-12-28)

- Codex keeps the last verified questions during an inbox outage, reports stale reads and rechecks at the next supervisor poll. The inbox command and native question helper retry interrupted reads once. Answer submissions still happen at most once per click.
- Codex and OpenAgent guidance now requires a fresh personal inbox after compaction and an explicit warning if the check fails. CodeBook Hooks stays at 1.0.0.

## 0.72.0 (2026-12-28)

- CodeBook Hooks 1.0.0 contains the five Codex hooks and their runtime dependencies. A one-time setup moves existing installations to this companion. Routine CodeBook upgrades now preserve hook approval. Changed hooks still require review in Codex.

## 0.71.5 (2026-12-28)

- A failed supervisor status read now pauses dispatch and keeps active station workers connected. The supervisor checks again on the next monitoring cycle. Write refusals still stop the operation.

## 0.71.4 (2026-12-28)

- The Codex supervisor checks the inbox when a station asks a person or gets an answer. An answered run can now resume on its original ID even when the supervisor already recorded its first claim. Repeated events and ordinary comments cannot dispatch another worker.

## 0.71.3 (2026-12-28)

- Codex can send a native Yes/No reply directly to a waiting worker. The plugin checks the active turn and original question again before submitting a single reply. Proposed actions and station approvals keep their existing confirmation flow.

## 0.71.2 (2026-12-27)

- When a personal decision is waiting, Codex now asks through the question control when available and falls back to chat. The agent identifies the factory and workflow before asking, so matching questions stay separate.

## 0.71.1 (2026-12-27)

- Ask Codex to set up CodeBook hooks. The agent previews the five official hooks, asks once in chat and verifies the approved set with a fresh Codex connection. Disabled, managed and unrelated hooks keep their settings.
- Full catalog checks recognize the optional ReviewBook tool and its station setting when available.

## 0.71.0 (2026-12-27)

- **GitLab's `glab` works in a station.** The repository guard reads `glab mr create`, `merge`, `approve`, `update` and `note`, and `glab api`, the way it reads `gh`: a worker opens a draft merge request in its own project, and does not merge, approve or make ready. A comment with a line `/merge` counts as a merge, and a title without `Draft:` as making ready.
- A station's worker no longer approves a pull request of its factory (`gh pr review --approve`, `glab mr approve`). An approval counts toward merging, which the factory does at Done.
- `gh pr merge <address of the pull request>` is read by that address, not by the folder it runs in.
- The Codex supervisor checks a checkout against the address in the factory's guide, so a repository at GitLab or on a GitHub Enterprise server can be routed. Pairing a clone with a device key stays GitHub's.
- A GitLab token in a prompt is counted as an exposed key, like one of GitHub.

## 0.70.3 (2026-12-27)

- The Codex supervisor now asks when CodeBook reserves an exhausted retry for you. It shows the story for review and leaves the run stopped until you decide.

## 0.70.2 (2026-12-27)

- A Claude Code worker can finish its station in auto mode. The plugin added its own measurements to `complete_work`, and Claude Code refuses a call that changed after auto mode looked at it and holds a field named `tokens`. Now `complete_work` goes out as Claude wrote it.
- What the plugin measured goes to CodeBook by itself: the last report of a claim, sent when its completion is recorded, has the request that made it, the cost, the request log, the tools, and what is counted once: turns, prompts, skills and MCP servers.
- The plugin measures only claims whose CodeBook takes these reports (`native_usage_version: 1`).

## 0.70.1 (2026-12-27)

- The repository guard reads every remote the rest of the plugin reads: GitHub over SSH on port 443, a GitHub Enterprise server, and GitLab with nested groups. Before, a worker there could not push at all.
- A repository is now its host and its name. A brief for `acme/shop` on another server no longer allows `acme/shop` on github.com, and `GH_HOST` and `--hostname` count.
- The guard no longer takes `https://other.example#@github.com/acme/shop.git` for GitHub, and it asks git where a remote goes also when the remote's name looks like a repository.
- A command that only writes files is no longer refused for the words in them. Text that goes to a file with `cat` or `tee` runs nothing, so the guard leaves it out; a script handed to `bash` or `python3` is refused only when something in it pushes, or opens or merges a pull request.
- A factory guide over 50,000 characters is remembered. The next story brings only what changed in the factory, not the whole guide again.

## 0.70.0 (2026-12-27)

- Check for a saved file rationale before supported new-file operations during an active CodeBook coding claim. See [scope and limits](docs/story-workflows.md#before-creating-a-file).
- Release Claude worker claims on confirmed questions. Verify compact completion references in Codex and OpenAgent.
- Expand requirements discovery, targeted test-first work, click-path checks, optional independent review rounds and lesson trials.

## 0.69.2 (2026-12-27)

- In OpenAgent, a confirmed personal or manager question releases the helper’s claim. Ending that helper no longer asks it to complete a paused station.
- Prevent overlapping claims in one agent or helper. Protect a fresh claim from stale replies and keep station usage with the helper that claimed it.
- Add [OpenAgent instructions](docs/story-workflows.md#openagent) for the four skills, settings questions and plugin updates.

## 0.69.0 (2026-12-27)

- Add planning, resume, verification and lesson review skills with a [worked example](docs/story-workflows.md).
- Include addressed factory settings questions with structured answer targets in supervisor and watcher snapshots. Keep decisions across restarts and report version and measurement gaps in manager status.
- Recognize Codex desktop connector calls and isolate guide revisions per connection. Clear revisions after compaction. A confirmed question hands the run back so a quick answer can be followed by a fresh claim.
- Review the changed Codex hooks after upgrading and restart older supervisors when their workers are safe to stop.

## 0.68.31 (2026-12-27)

- The Codex helper allows 210 seconds for a single CodeBook reply. A request can wait for both the connector quota and the manager quota, then finish the approved action without resubmission.

## 0.68.30 (2026-12-27)

- The Codex helper waits up to two minutes for the original CodeBook reply. This leaves time for a full minute of rate limiting and the approved action. Timed-out writes are never sent again automatically.

## 0.68.29 (2026-12-27)

- Verify the current shared skill read and publication tools, including additions to an existing agent skill. Preflight only reads tool definitions.

## 0.68.28 (2026-12-27)

- Codex now reports missing or incompatible tools for creating skills, approving edits and reading the released version. The check inspects tool definitions without submitting changes.
- Document how to create a skill through CodeBook and verify publication from Codex or Claude Code.

## 0.68.27 (2026-12-27)

- Check the shared skill file arguments and publish action against the live CodeBook catalog.
- Explain valid test categories and descriptive case labels before the worker submits verification.

## 0.68.26 (2026-12-27)

- Keep active workers running when monitoring fails to receive a CodeBook MCP reply. Allow 65 seconds for the original call, prioritize native work and usage receipts, and reconcile state on the next poll. Timed-out writes are never resent by the transport.

## 0.68.25 (2026-12-27)

- Use the macOS system certificate bundle for paired Git only when Python has no configured trust store or CA roots. Keep operator-selected stores and report certificate failures separately from interrupted transfers.

## 0.68.24 (2026-12-27)

- Keep the claim hook’s exact tool name when Claude Code checks its type.
- Explain case labels, allowed results and timing units before workers submit verification. Keep long test names in reports with short, distinct case IDs.
- Give local supervisors a connection check and receipt recovery step when Codex refuses a CodeBook MCP call. Keep upstream details private.

## 0.68.23 (2026-12-27)

- Reserve each worker’s usage counters for one active station. Codex and Claude Code can still run separate workers in parallel. A second claim in the same worker gets guidance before it can displace a live meter.

## 0.68.22 (2026-12-27)

- Register the shared skills server as `skillboard` in Codex and Claude Code. If your server has another name, follow [Connect Skillboard](README.md#connect-skillboard) to sign in under the current name.
- The startup check and tool helper verify the Skillboard server identity. Folder guidance now reads `in_skillboard` from CodeBook.

## 0.68.21 (2026-12-27)

- The three skills say their licence, what they need and who made them, in the fields of the open Agent Skills format. Programs that show these can say it before a skill is used.

## 0.68.20 (2026-12-27)

- Use the Skillboard MCP endpoint for shared skills. Reconnect the Skillboard server at https://app.skillboard.work/mcp if it still uses the former address.

## 0.68.19 (2026-12-27)

- Hold a monitored station after three consecutive turns end with no worker output, even when a fresh lease is issued each time. Other runs can continue.

## 0.68.18 (2026-12-27)

- Count a missing Codex compaction request when the local response, rollover and native token totals agree. Ignore duplicate markers and leave already counted requests alone.
- Carry requested compaction and tool timing measurements into supervised station reports. Existing claims without measurement settings keep their original scope.

## 0.68.17 (2026-12-27)

- Count desktop context rollovers inside monitored Codex claims, including the last one before an interruption. Ignore duplicate windows and keep conversation content local.
- Report active tool time when the claim requests it. Overlapping calls count once. The measured time excludes gaps, model time and calls without reliable timestamps.

## 0.68.16 (2026-12-27)

- Check the nested activity fields for monitored usage, completion and standalone job reports. Refresh stale discovery once without replaying writes.
- Support shared Skillboard folders and agents using the same skill. Remove the retired workflow move argument from the checks and guidance.

## 0.68.15 (2026-12-26)

- Codex can report measured tool durations and context compactions for monitored station claims that enable each measurement. A compaction arriving after the final token reading survives an interruption and retry.

## 0.68.14 (2026-12-25)

- The Codex reporter now recognizes compact Desktop claim receipts when a long work brief is clipped. It still checks the lease, monitoring fields and CodeBook server identity before counting activity.

## 0.68.13 (2026-12-25)

- Codex usage reporting now scans session files outside the receipt database write lock. Overlapping scans keep the newest counters and scan position. An interrupted scan leaves the previous position intact.

## 0.68.12 (2026-12-25)

- Updated the connector catalog and guidance for checking TokenFox receipts and recovering verified missing reports with approval.

## 0.68.11 (2026-12-25)

- Codex and Claude Code now include observed tool counts in monitored checkpoints. Codex supervisor recovery also reads saved tool results when the live turn is unavailable. A tool result after the last model request can be retried without changing token totals. Use with a CodeBook server that reconciles cumulative tools.

## 0.68.10 (2026-12-25)

- Completed monitored Codex claims now include observed tool totals in the final measured request. Partial readings stay free of tool counts. The reporter excludes calls from unrelated turns and omits tool arguments and results.

## 0.68.9 (2026-12-25)

- Open Codex chats that missed startup check the installed release and both signed-in tool catalogs on their next prompt once Codex loads the trusted hooks. A successful check skips repeat work for that release in that chat. A real session start or resume always checks again.

## 0.68.8 (2026-12-25)

- The optional `--full-catalog` read checks every CodeBook tool name, argument name and required field against this release. Startup still checks the core tools only.
- Flag lookup includes the story and run selectors. Plugin configuration no longer advertises the retired scheduling argument.

## 0.68.7 (2026-12-25)

- Read-only requests now get guidance to respect the requested tools and leave pending lessons alone. The lesson guide covers preventive code changes, manager preferences, individual skills and shared factory facts.

- The built-in FlagBook connection explains how to inspect an audience, select an environment and verify the owner's exact request. The connector fixture includes the optional owner approval on `use_connection`.

## 0.68.6 (2026-12-25)

- The Codex SessionStart hook runs the release and OAuth checks directly on startup and resume. It reports the installed version and both tool counts before the first model turn.
- Discovery queries just CodeBook and Skillboard without opening another Codex thread. A timeout or an incomplete check leaves the session available and reports what could not be verified.
- The automatic check preserves existing connections and permissions. It never moves a skill, updates a story or replays a write.

## 0.68.5 (2026-12-25)

- Codex startup and resume instructions now ask the main session to check the official CodeBook release, update it when needed, and verify the CodeBook and Skillboard connections before work.
- The bundled checker verifies live tool definitions, refreshes stale discovery once, and can compare connected workflow folders using reads. The local tool helper also supports Skillboard.
- The checker preserves disabled plugins, custom marketplaces and existing OAuth permissions. It never submits an approval or changes a factory, story or skill.

## 0.68.4 (2026-12-25)

Release after Skillboard supports workflow moves and CodeBook offers `include_folders` on `workflow_skills` and `move_from` on `connect_workflow_skills`.

- Codex, Claude Code and OpenAgent explain how to choose a Skillboard folder and move a connected workflow's skills with owner approval. The skills keep their history and the old folder disconnects.
- The plugin distinguishes an agent's skill from Factory memory. It flags drafts and changes awaiting approval, then points to `agent_versions` to verify what new runs use after release.

## 0.68.3 (2026-12-25)

- The local Codex helper waits briefly for a starting connection, distinguishes discovery failures from sign-in issues and never replays a tool call. Use `schemas` to fetch every definition in one session.
- Arguments such as `name` are passed intact by the manager's Python client. Only the local supervisor needs POSIX file locks.

## 0.68.2 (2026-12-25)

- The interactive Codex reporter recognizes large, clipped claim receipts that include `request_log`. It rechecks retained sessions once within the folders and dates already selected. Previously acknowledged readings stay acknowledged.
- Local Codex chats can [discover the live CodeBook tools](README.md#current-tools-in-codex) when their menu has fallen behind. The helper uses the signed-in Codex connection and leaves decisions for the operator.

## 0.68.1 (2026-12-25)

- The Factory pane now explains how to check for a duplicate claude.ai connector when Claude Code hides the plugin. Calls still require the private plugin connection.
- Setup distinguishes missing tools from a sign-in prompt and shows where to check OpenAgent’s factory and external access.

## 0.68.0 (2026-12-25)

For the CodeBook with the tool `codebook_skill` and with `since` on `factory_guide`, `next_work`, `start_story` and `confirm_stories`. Release it after that CodeBook and the OpenAgent that loads tools on demand are live.

- **Every story starts from the factory as it is now.** The session sends the mark of the guide it read last, and gets only what changed: stations, agents and their skills, memory, lessons, settings, connections, tools. After a conversation was shortened it gets the whole guide again.
- **You choose the workflow.** With several workflows the session asks "Which workflow is this for?" and sends your answer with every call. `/factory use <workflow>` chooses it too.
- **How to use CodeBook comes from CodeBook**, in chapters the session opens when it needs them (`codebook_skill`). The plugin's own copy is gone, so it cannot grow old. The `factory-manager` skill is half as long.
- **Two new skills.** `setup` signs in, finds the factory for the folder and asks where its code is: the first session after an installation offers it. `change-factory` changes stations, agents, instructions, contracts, handoffs, workflows and settings, with your yes.
- **A package for Codex** with the same skills, the connector and a hook: `codex plugin marketplace add bookbaghq/codebook-plugin`.
- **An OpenAgent agent has every tool of CodeBook**, with its factory and workflow filled in. The list of tools it starts with is gone.
- **Clear parts.** [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) has the six phases, the folders and what each program can do.
- **Approve in the pane names the run you looked at** (`expected_run`), no longer the pull request's commit, which CodeBook does not take any more.
- **Gone:** `/factory here`, `/factory cloud` and `/factory overnight`, which only said that there is nothing to choose, and the command that printed the knowledge contract as a skill file.

## 0.67.0 (2026-12-25)

For the CodeBook with the tools `find_flags`, `create_flag`, `save_flag_code` and `retire_flag`. Release it after that CodeBook is live. With an older one those four are not offered, and its briefs still ask for the line in the pull request: agents follow the steps of the brief they get.

- **The agent makes the feature flag first, then writes the code.** While a workflow uses feature flags, the agent that writes code downloads FlagBook's SDK when it is missing (never one it wrote itself), looks for a flag to use again, makes one with a name and a purpose, writes the change behind it, tests both ways and saves every place in the code that asks it. `complete_work` takes `no_flag_because` for a change nobody can notice.
- **Nobody writes `Feature flag:` in a pull request any more.** FlagBook does not read pull requests. MadeBook's guardrail "Changes have a feature flag" looks for the flag in the changed files by itself.
- **Work outside the factory is told nothing about flags.** It belongs to no workflow, so the note in a factory's checkout has no line about them any more.
- **The switch is one for each workflow.** `change_factory_setting` with `feature_flags` names the `workflow`, and `factory_guide.feature_flags.workflows` says which have it on. The story that added the SDK, the state `installing` and `feature_flag_not_checked` are gone.
- **An OpenAgent agent starts with the four new tools.**

## 0.66.0 (2026-12-24)

For the CodeBook with plugins, which has the tool `factory_plugins`. Release it after that CodeBook is live. With an older one nothing breaks: its briefs name no `skills`, the three new tools are not offered, and while its switch for risk ratings is off, somebody answers MadeBook on the pull request.

- **Agents learn how to use the factory's plugins.** When a brief or `factory_guide.memory` has `skills`, each line is how to use MadeBook, Feature flags, TokenFox or a plugin a person added. Agents open the one their work needs with `factory_memory` before they use that app. It gives no permission.
- **`factory_plugins`, `save_plugin` and `remove_plugin`** read, add, change and remove a plugin, the last two after the owner's yes. `save_memory` and `delete_memory` refuse a plugin's file. An OpenAgent agent starts with the three and with `use_connection`.
- **MadeBook's story rating has no switch any more.** MadeBook asks for the rating on the story while its guardrail "Compare story risk with code risk" is on, and the manager answers with `supply_story_risk`.
- **The owner chooses when MadeBook and Feature flags run.** `governance` that is absent or says `not_asked` is no approval, and a brief can lack `feature_flags` while the switch is on.

## 0.65.1 (2026-12-23)

Works with every CodeBook.

- **The regular look for ready work asks only for events CodeBook sends.** It also named four kinds that are gone, and for a short time on 23 December CodeBook refused the whole request, so a manager was not told of new work by itself. CodeBook skips such names again, so earlier versions work too.

## 0.65.0 (2026-12-23)

For the CodeBook with MadeBook and TokenFox on the workflow. Release it after that CodeBook is live. With an older one the manager is told of a `madebook` setting that CodeBook does not have yet, and CodeBook says so.

- **Everything goes through CodeBook.** The way to answer MadeBook on a connection of its own is gone, with `scripts/manager-story-risk.mjs`: CodeBook asks MadeBook and sends it the story's original rating (`supply_story_risk`). The plugin needs no key and no connection of MadeBook, TokenFox or FlagBook.
- **`change_factory_setting` takes `madebook`** beside `feature_flags` and `send_to_evalbook`, each after the owner's yes.

## 0.64.1 (2026-12-23)

For the CodeBook without outside runtimes, which is live. With an older one a station worked by an outside runtime shows as an ordinary agent station.

- **Outside runtimes are gone.** CodeBook no longer has them, so the Factory pane, `/factory status` and the manager's guidance no longer speak of an outside agent. Every agent station is worked by a connected session.
- The manager and the documents say "a station with helpers" where they said "crew".

## 0.64.0 (2026-12-23)

For the CodeBook that starts nothing by itself. Release it after that CodeBook is live. With an older one the supervisor's own confirmation of a ready story is refused, and the manager is still told how that factory's switch stands.

- **A story is put in a column, and a connected session works it.** The switch "New stories start without asking" is gone from CodeBook, and with it `goes_alone` and `decided_by`. The notes this plugin added to `propose_stories` and `confirm_stories` answers about who may say yes are gone too.
- **The station "An agent, after approval" is gone.** `add_station` and `assign_station_worker` take no `approval`, and the pane has no state for a run that waits for one. A person's station still asks you.
- While the factory is paused, CodeBook refuses `confirm_stories` with `factory_paused`. The supervisor waits for resume, as before.

## 0.63.1 (2026-12-23)

For the CodeBook without change requests. Release it after that CodeBook is live. With an older one nothing breaks: a factory whose changes are reviewed there still answers `pending`.

- **A setting applies when the owner says yes.** Change requests are gone from CodeBook, so the manager no longer explains that a change waits for a second person, and `assign_station_worker` takes no `review_reason`.

## 0.63.0 (2026-12-23)

For the CodeBook with one place for lessons. Release it after that CodeBook is live. With an older one the manager finds no `lessons` tool, and what agents suggest waits on the website.

- **One place for what a factory learns.** `lessons` reads what an agent learned and what keeps going wrong, and `decide_lesson` puts each in the one place where it helps: a story that fixes the code, one agent's skill (after your yes), Factory memory, Manager memory, or nowhere. They replace `decide_memory` and `propose_fix_story`.
- The manager is told how many lessons wait when it reads the factory guide.

## 0.62.3 (2026-12-23)

For the CodeBook without rules. Release it after that CodeBook is live. With an older one nothing breaks: its rules still hold there, and the manager no longer offers to change them.

- **Rules are guardrails in MadeBook.** The tools `read_agent_rules` and `set_agent_rules` are gone from CodeBook, and `change_factory_setting` takes `goes_alone`, `feature_flags` and `send_to_evalbook`. The manager says where a rule is switched on instead of setting one.

## 0.62.2 (2026-12-23)

For the CodeBook without a feature map. Release it after that CodeBook is live. With an older one nothing changes, except that an OpenAgent agent no longer starts with `feature_map`.

- **The feature map is gone** from CodeBook, and with it the tools `feature_map` and `set_feature_map`. In OpenAgent an agent no longer starts with `feature_map`.

## 0.62.1 (2026-12-23)

Works with every CodeBook that 0.62.0 works with.

- **The word is workflow.** The commands, the manager's skill and the README said "board" where CodeBook's screens say workflow. Tool names such as `factory_board` are the same.

## 0.62.0 (2026-12-23)

For the CodeBook without limits on how many cards run at once. Release it after that CodeBook is live. With an older one, a station's or a factory's number still holds there, and the plugin no longer explains it.

- **Only your own number is left**: how many runs your session works at once on this computer (`/factory computer <factory> runs <n>`), 3 unless you change it, up to 8. A station's "Cards at once" and the factory's "At most N agents work at the same time" are gone from CodeBook.
- **`set_parallel` says which agents share a station**, and nothing else.
- Codex no longer looks for a factory limit before it starts a run.

## 0.61.0 (2026-12-23)

For the CodeBook in which an agent can hand a story to another workflow. Release it after that CodeBook is live. With an older one nothing changes: its briefs have no `handoffs`, and it does not list `add_workflow` and `hand_off_story`.

- **The factory worker hands a story to another workflow.** When the brief has `handoffs` and the work turned up something one of them names, the worker chooses it in `complete_work { handoff }` with the goal and what it saw. When the story comes back, the worker reads what the other workflow did (`handed_over`).
- **The manager knows that a factory can have several workflows**: how to add one (`add_workflow`), say when a station hands over (`edit_station { handoffs }`), send one story (`hand_off_story`), and why a story that waits for another workflow is not stuck.
- **In OpenAgent** an agent starts with these three tools.

## 0.60.0 (2026-12-23)

For the CodeBook that holds every agent to a station's **Work in parallel** and **Visits before a person must step in**. With an older one the manager follows both, and nothing stops one that does not.

- **Parallel checks are really checked together.** The manager starts one worker for each check in the same turn, and never moves the story past the gate. In OpenAgent it starts their helpers in one turn, and OpenAgent now runs those side by side.
- **A followed story's checks are found.** Codex starts them all, also when it follows only that story; before, it passed them by. Claude Code says once which checks wait, together, and its Factory pane shows how each one stands.
- **When a station has used its tries, only a person decides.** `start_card`, `move_card` and `send_card` answer with the question for them. The manager asks it in the chat and does not go round it.
- A station no longer has a risk mark: every station works every story that reaches it.

## 0.59.0 (2026-12-23)

For the CodeBook that tells a run which skills every agent gets. With an older one nothing changes.

- **The factory worker opens the company's skills.** What Skillboard gives to every agent is in the brief (`skills_for_every_agent`); the worker opens one with `get_instructions` and `skill` when its work touches it, and says so when Skillboard did not answer.
- **In OpenAgent a station's report keeps which skill and which version was used**, also when a helper agent worked on it.

## 0.58.0 (2026-12-23)

For the CodeBook that takes its skills from Skillboard. Release it after that CodeBook is live: with an older one, `edit_agent` does not know `for`.

- **Agents get their skills from Skillboard.** `browse_marketplace` and `install_agent` keep their names and read Skillboard; `install_agent` takes `skill`, not `template`.
- **An improved text is saved for everyone or only here.** The manager tests it, asks the person, and saves it with `edit_agent` and `for`. CodeBook refuses a new text for an agent with a skill from Skillboard when `for` is missing, before it asks the owner. Proposals for an agent's text are gone from CodeBook, and so is `publish_agent`.

## 0.57.0 (2026-12-22)

For OpenAgent. In Claude Code and Codex only one sentence of the guide changes.

- **The whole plugin runs in OpenAgent**: the manager skill with its files, the factory worker and the governance reviewer as helper agents, CodeBook's tools, and hooks. OpenAgent reads this repository itself and takes each new version, so an agent there never works from an old copy.
- `.openagent-plugin/` says what is different there: which tools an agent starts with, a short note for the agent, and the hooks.
- **The hooks do there what they do in Claude Code**: a story starts here with its person as the runner, a station that is monitored reports what it used, CodeBook's decisions bring their guidance, a claim that runs out soon is said, a station that is still held is finished before the last word, and a station pushes only to the repositories its brief lists, never by force and never to the default branch.
- A hook in OpenAgent cannot ask git where a remote goes, so there a push names the repository's address. It cannot look inside a script either.
- Claude Code's own window stays Claude Code's: the Factory pane, the `/factory` commands and the saved build folders.
- The guide no longer explains a run that waits for a TokenFox suite: CodeBook runs no tests, and no run waits for one.

## 0.56.0 (2026-12-22)

For the CodeBook with the **Feature flags** switch on the Factory floor. With an older CodeBook nothing changes.

- **A factory can put every change behind a feature flag.** The factory worker follows the brief's `feature_flags`: it uses FlagBook's SDK that is in the repository, wraps the change, tests it with the flag on and off, and says the flag in the pull request. FlagBook makes the flag from that line. Nobody makes one by hand or pastes a key.
- **The rule reaches every session in the checkout**, also after No to "Use the factory for this?", because it holds for every pull request of the repository.
- **The manager knows the switch**: `factory_guide.feature_flags`, `change_factory_setting` with `feature_flags`, the story that adds the SDK, and what to do when a pass is refused with `FEATURE_FLAG`.

## 0.55.0 (2026-12-22)

- When a change is behind a feature flag, the factory worker adds one line to the pull request's description, `Feature flag: new-checkout in src/checkout.js` with its own flag and file, and says which line it added. MadeBook's **Changes have a feature flag** opens that file and looks for the flag.
- The manager knows what to do when that check does not pass: add the line, read the decision again and tell the person. It never names a flag that does not guard the change.

## 0.54.0 (2026-12-21)

For the CodeBook whose claims answer `request_log: true`. With an older CodeBook the new fields are not sent and everything else works as before.

- A monitored station in Claude Code sends **one entry for each model request**: when it finished, the main agent or the helper that made it, the model, its token counts and its price when known. TokenFox draws the prompt-cache timeline from it. No prompt, argument, output, path or host name is in it.
- The log is complete or absent. Entries wait in the plugin until CodeBook confirms them, also across a restart. A request without usage, or more than 500 waiting entries, stops the log for that claim, and the totals go on.
- The report that completes a station names the **MCP servers** connected to Claude Code and how many tools each one offers.
- Cost estimates know **Claude Opus 5.6 and Claude Sonnet 5.6**.

## 0.53.1 (2026-12-20)

- The guidance no longer mentions GitLab: a factory's repository is on GitHub, through Bookbag. `factory_guide { governance: true }` no longer takes `pull_request`, which only served GitLab approvals.

## 0.53.0 (2026-12-20)

For the CodeBook where a factory has exactly one repository. It needs that CodeBook.

- A factory has **one repository**, chosen at Bookbag when the factory is made. Nothing in the plugin connects or chooses one: `connect_repository` is gone, and `create_factory` takes the `repository`.
- The tools that took a repository no longer do: `update_card`, `save_memory`, `suggest_memory`, `feature_map`, `set_feature_map`, `propose_agents_block`, `read_agent_rules`, `change_factory_setting`, `pair_run_here_git` and `unpair_run_here_git`.
- The host's rules are read with `factory_guide { governance: true }` instead of `governance_repository`.
- The Codex supervisor works on the factory's repository. `route` no longer takes `--story`.

## 0.52.0 (2026-12-20)

For the CodeBook with the factory's memory. It needs that CodeBook.

- Factory notes are now the **factory's memory**, and everyone who can open the factory sees all of it. The manager reads Manager memory first, saves your decisions there, and keeps or drops what agents suggest.
- A station's agent reads what the factory has learned (`factory_memory`) and suggests what its run taught it (`suggest_memory`). This replaces knowledge-gap reports.
- The guidance no longer names `factory_notes`, `save_factory_note`, `set_factory_notes`, `delete_factory_note`, `report_knowledge_gap` or `list_knowledge_gaps`: CodeBook removed them.

## 0.51.1 (2026-12-20)

- Swimlanes are gone from CodeBook, so the manager's guidance no longer names `board_swimlanes`, `set_board_swimlanes` or a story's `lane`. They only drew the board. Use `work_orders` to see how far a feature has got.

## 0.51.0 (2026-12-19)

For the CodeBook with warehouses and factories. It needs that CodeBook and does not work with the one before it.

- What was an organization is a **warehouse**, the workspace level is gone, and everything sits in a **factory**. `/factory list` and the Factory pane show each factory's warehouse, and `/factory backlog` reads the stories not yet placed at a station.
- CodeBook started with an empty database, so factories, stories and runs have new IDs. On the first session start after the update, the plugin forgets the stories, runs and unsent usage it had saved. Your build folders and runs at once on this computer stay (`~/.codebook/your-computer.json`).
- The Codex supervisor recognizes the new card addresses. Stop it with its old factory and workflow IDs and start it with the new ones. Pair private git repositories again.
- The manager's guidance names the factory's tools and settings as CodeBook has them now: `factory_guide`, `factory_notes`, `save_factory_note`, `set_factory_notes`, `delete_factory_note` and the `goes_alone` setting for new stories.
- Removed what CodeBook no longer sends: an agent's allow / ask / deny rules on Claude Code's own tools, the count of standing decisions, "outside the factory" as a CodeBook setting, and the branches for older servers. `git push`, `gh pr create` and `gh pr merge` outside a station's run are always put to you first in a factory's checkout, unless you answered No.
- A recorded list of the connector's tools checks every tool name and argument the plugin uses.

## 0.50.1 (2026-12-16)

- Scheduled Codex reporting recognizes a shortened claim from the direct CodeBook server when its run, lease and native monitoring fields are intact. The Desktop connector still requires its server identity. The estimate includes confirmed requests from local helpers under the same claim.
- On the first sync after upgrading, the reporter checks for skipped sessions within the previously approved folders, start time and 31-day window. It keeps acknowledged receipts and uses the existing delivery queue.

## 0.50.0 (2026-12-16)

- Claude Code and Codex include the confirmed requests of local helpers and nested helpers under the station that spawned them. A helper claiming its own run reports separately. Copied Codex history is excluded even when Desktop rewrites its timestamps.
- On monitored claims that accept a price source, supported subscription models now include an estimated USD amount based on each request’s token categories and model. Explicit host prices retain their source.
- Update the plugin and reload Claude Code. For an existing Mac reporter, run `python3 scripts/codex_usage_macos.py refresh` from the installed package. Restart an active supervisor from the new release after its workers finish.

## 0.49.1 (2026-12-16)

- Claude Code and Codex workers can describe task cards, mark the current step in progress and record findings. Older connectors still receive plans and completion updates.
- Managers can review and edit tasks, check the workflow’s card template and preview board swimlanes. Removing a task requires its exact title and the owner’s approval. Grouping leaves stations and runs unchanged.

## 0.49.0 (2026-12-16)

- Codex and Claude Code now deliver confirmed usage for interrupted monitored attempts to compatible CodeBook servers. A restart, a later completion and an earlier receipt all reconcile against the original claim. A replacement worker keeps its own usage.
- Claude Code handles tools dispatched before their final model readings and can recover a completed print worker on an exact resume. Use the private plugin connector when multiple CodeBook connectors appear.
- On macOS, run `python3 scripts/codex_usage_macos.py refresh` in the updated user plugin to refresh an existing local command host. The timer, approved folders, start time and receipts stay in place.

## 0.48.7 (2026-12-16)

- Monitored Claude Code and Codex claims report a cost and its source together when the host supplies a complete USD measurement. Claude subagent ledger changes are labeled estimates. Missing or ambiguous prices stay unknown.
- The macOS reporter status flags a stale local command host. Run `python3 scripts/codex_usage_macos.py refresh` from the installed release to update a previous timer while preserving its folders, start time and receipts.

## 0.48.6 (2026-12-16)

- The macOS Codex reporter can match successful claims and completions made through the installed local CodeBook host to the exact Codex command IDs. Run `python3 scripts/codex_usage_macos.py refresh` once for an existing timer to update the local host copy. Existing folders and the original start time stay unchanged.

## 0.48.5 (2026-12-16)

- Claude Code saves live claim counters across hook reloads. A complete measurement now accompanies the CodeBook completion as well as the TokenFox session. Interrupted steps and overlapping claims leave totals unknown.
- The supervised Codex worker reads compressed rollouts, rejects incomplete archives and retries delivery of verified receipts during extended outages.

## 0.48.4 (2026-12-16)

Codex recognizes monitored claims with the evidence verification contract and matches compact completion receipts by story, run, lease and outcome. The story and station detail stay local.

## 0.48.3 (2026-12-16)

The Codex reporter reads compressed Desktop rollouts and measures a spawned worker’s own monitored claims while excluding copied history. Claude Code includes the model request that issued a single matching monitored v2 claim. Monitoring settings, watched folders and prior receipts stay in place.

## 0.48.2 (2026-12-16)

Claude Code and Codex can report OpenAgent checks under the correct test harness while keeping session usage with the agent that held the claim. Claude omits incomplete token totals and preserves measured zeros. Codex recognizes both verification contracts in clipped claims, finds large completion receipts and rejects incomplete readings.

## 0.48.1 (2026-12-15)

Codex now recognizes clipped monitored claims with the current verification contract. The factory manager skill covers the TokenFox story and PR reports. Claude Code tests verify that the completion hook sends input, output and both cache counts once.

## 0.48.0 (2026-12-15)

The macOS Codex reporter can follow the enabled Claude user plugin after one opt-in. Refresh preserves the original folders, timestamp and pending receipts. Disabling the linked plugin pauses the reporter. Standalone installations include the station adapter.

## 0.47.0 (2026-12-15)

The manager requests CodeBook agent skills for planning, Git, verification, retests and improvement. The harness executes the frozen station brief. Connected factories can report measured cases with checks and track delivery separately.

## 0.46.0 (2026-12-15)

- Report native model, token, request and tool usage for monitored interactive Codex claims, including desktop subagents. Add a scoped preview, retry queue and optional macOS timer.

## 0.45.2 (2026-12-15)

- Resume skill comparison uploads after a structured numeric 429 using the existing rate-limit retry policy.

## 0.45.1 (2026-12-15)

- Preserve structured provider refusal evidence when usage or moderation is missing. Resume paired skill trials from acknowledged observations and pace connection calls.

## 0.45.0 (2026-12-15)

- Forward observed station security signals and the Codex model under the monitored claim. Report measured checks at completion and support paired skill trial uploads.

## 0.44.1 (2026-12-15)

- Check repository rules and approved connection skills before planning and publication. Respond to changed rules during active work and route missing story ratings through CodeBook.

## 0.44.0 (2026-12-15)

- Read each approved connection’s skill and enabled endpoint schemas through `factory_guide`. The manager can find tools beyond the preview and checks which events CodeBook already sends before reporting.

## 0.43.1 (2026-12-15)

- Ask “Use the factory for this?” on its own before setup or scope questions. Only a Yes brings the manager instructions and any missing build folder into the checkout prompt. An explicit choice covers the whole job.

## 0.43.0 (2026-12-15)

- A manager can answer MadeBook’s request for the original story risk on a verified PR head without a TokenFox connection. Workers have no new permissions.

- Interactive Codex asks “Use the factory for this?” in chat for new coding jobs in connected checkouts, including when Claude's question tool is unavailable.
- The Claude Code plugin and local Codex manager can report measured station activity to TokenFox through CodeBook. This requires a CodeBook server that advertises agent monitoring and a connected factory.

## 0.42.0 (2026-12-12)

Bring your own agent: every station is worked by your session; no cloud mode, no model picks, no manager chats or sub-managers.

- CodeBook runs no agent of its own any more. Every agent station is worked by the Claude Code or Codex session that follows the story, as this session's sub-agents, on your own plan. The manager skill still delegates each station to `codebook:factory-worker`.
- `/factory here`, `/factory cloud` and `/factory overnight`, and `/factory run --cloud`, answer in one line that every station is worked by your session now, and change nothing. `/factory computer <factory> here …` and `… cloud <station> …` answer the same way. The pane's choice between "Run here" and "Run in CodeBook" is gone; a story you run is always worked here.
- `start_story` and `confirm_stories` always get `run_location: "here"` when a call leaves it out, so CodeBook makes you the runner. Your old "run here by default" and "stations kept in the cloud" settings in `~/.codebook/your-computer.json` are ignored and dropped at the next write; "runs at once" stays.
- Your session picks each worker's model from what the client offers and says which in one line. The skill no longer reads a model per station or calls `set_station_model`, and the worker no longer compares its model with the station's.
- `/factory report` shows a work order's milestones, deadline, any operation it held, open questions and the cost the working sessions reported. It no longer shows a dollar limit, a remaining balance, a sandbox or production decisions.
- The manager no longer reads or messages manager chats, opens sub-managers, raises ceilings, asks an agent through CodeBook or plans with CodeBook's planner. To learn what a station found it reads the run or `story_trail`. The manager's memory is called "factory notes" in what you read.
- The Codex supervisor and a `/factory manage` watch register nothing with CodeBook (no harness connection) and treat any run waiting for you as one to work here; the supervisor no longer moves runs to the cloud.
- The plugin calls the renamed tools `factory_guide` (was `manager_brief`), `factory_notes`, `save_factory_note`, `delete_factory_note` and `set_factory_notes` (were the `manager_memory` tools). It needs a CodeBook server that has them; the server keeps the old names for one release.
- The manager's rule about what it decides names the agent for a station, not a model.
- Removed: the overnight hook, the cloud work-order reference, the cloud picture, and the committed Python bytecode; `__pycache__/` is now ignored.

## 0.41.0 (9 December 2026)

- The factory worker plans with tasks and ticks them as it works (#421). On a code station, right after `declare_work`, it writes its plan as three to eight short steps with `run_tasks { run, fence, plan }`, ticks them in batches with `run_tasks { run, fence, done }`, and on a retry or send-back sends the new full plan with the same titles, so ticked steps stay and no second list appears. Tasks are its own working plan, never the acceptance criteria or proof: pass, fail or blocked still rests on testing against the criteria. `run_tasks` joins the worker's connector tools, its fence list and the calls that renew the lease, and the guard's `RENEWS`; the Codex worker instructions say the same in one sentence. Needs CodeBook with `run_tasks` (bookbaghq/codebook-app#696); against an older one the worker goes on without it.

## 0.40.0 (7 December 2026)

- Your computer lives in the plugin. CodeBook removed Factory settings › Your computer, its tables, `set_local_checkout` and `work_outside_factory` (bookbaghq/codebook-app); everything they held is yours, per computer, so the plugin now keeps it on this computer only, in `~/.codebook/your-computer.json`, and never sends it to CodeBook. The Codex supervisor reads the same file.
  - **Build folders.** Each repository's folder (`existing`, or `clone_into` with the checkout at `<folder>/<name>`) and the factory it was set for. Claude asks for it in the chat with AskUserQuestion ("Build folder for acme/payments?", offering this folder when its origin matches, a clone folder, Not now, or one you type), beside "Use the factory for this?" when you first start a factory in a checkout, when a story or Run here run first starts for a repository with none, when `manager_brief` lists a repository with none, and when the location changed (the folder is gone, holds another repository, or Claude Code runs in another checkout of it). It confirms in one line: "Thanks — the build folder for acme/payments is now ~/code/payments." `/factory folders` lists them, checked now; `/factory folder <owner/repo> <path> [--clone | --existing | --forget]` sets one. Proof runs, the EvalBook hand-off and `/factory status` read them here.
  - **The manager and its workers are told.** A note rides with every `manager_brief` (your settings for the factory and each repository's `checkout_path`) and `claim_work` answer (the build folders a station's sub-agent works in; with none it reports blocked and the manager asks), since CodeBook's briefs no longer carry `you.local_code` or `run_here…local`.
  - **Run my stories here by default**, per factory (`/factory computer <factory> here on|off`): `start_story` and `confirm_stories` without `run_location` now run in CodeBook's cloud (or the proposal's own location), so the manager passes `run_location: "here"`, and the plugin adds it when a call leaves it out.
  - **Runs at once on my computer**, per factory, 1–8, 3 by default (`/factory computer <factory> runs <n>`): CodeBook no longer counts them (`set_parallel` has no `on_my_computer`), so the manager keeps to it, and a note on `list_my_work` says how many more fit. The Codex supervisor holds at the same number.
  - **Stations kept in CodeBook's cloud**, per factory (`/factory computer <factory> cloud <station> on|off`): `set_station_cloud { factory, station }` is now stateless, so when a run of such a station waits for you here, the `list_my_work` note names the exact call and the manager (or the Codex supervisor) moves it.
  - **"I always work outside the factory here"** is `/factory outside always` (and `/factory inside always`), per repository, on this computer.
  - Native Git pairing stays on CodeBook: the Codex supervisor reads it from `manager_brief.you.git_pairings`, and its messages name `pair_run_here_git` and `unpair_run_here_git` instead of Your computer.
  - The manager skill, its references, the factory worker, the README and the Codex guide no longer name `set_local_checkout`, `work_outside_factory`, `on_my_computer`, `always_cloud` or `you.local_code`. Needs CodeBook without Your computer.

- The settings file works on an older Claude Code that has no conditional write (the last writer wins there), and finds the home folder from `USERPROFILE` on Windows when `HOME` is not set.

## 0.39.0 (7 December 2026)

- Proofs are out, as in CodeBook. The plugin no longer runs or reports proof runs: `/factory prove`, the boxed proof executor (Seatbelt, bubblewrap, the Docker and Podman containers, the delegated dependency preparer and the macOS locked witness), the allowed-hosts proxy, the local EvalBook proof launcher, the milestone browser and story browser captures, and the milestone-check routing in the session's watch are gone, with their tests and the opt-in live harnesses built on them. The plugin settings `proof_hosts`, `proof_container_engine`, `proof_container_image`, `proof_container_machine` and `evalbook_url` are removed, and auto mode needs no `claim_proof` rule. The Codex manager drops its local EvalBook proof watcher (`proofs`, `proofs-start`, `proofs-stop`), its milestone routing and its proof-project questions. Nothing the plugin ships names `request_proof`, `proof_result`, `proof_checks`, `local_proofs`, `claim_proof`, `approve_proof_definition(s)`, `preview_proof_definition`, `authorize_proof_host`, `request_proof_device_approval`, `run_recipe_change`, `withdraw_recipe_change`, `set_station_proof_required`, `request_hosted_http_criterion`, `request_milestone_browser_proof`, `link_milestone_browser_receipt` or `decide_milestone_check`.
- The developer tests its own work. A story's acceptance criteria are business terms (`[{ text }]`); the worker builds to them, tests its own work against each one and reports to the manager through `complete_work`, and the manager routes the story as the workflow goes: a QA station, a person's station, Done or another station. A milestone is done when the manager judges all its stories done; `/factory report` shows each milestone's state, and the watch says "milestone N is done". EvalBook's pass/fail runner is optional, reached through the factory's EvalBook connection in Connections, never a gate.
- Rules first. Before the story writer writes a story, the manager asks the person what they want and the rules the work must keep, one question at a time, and puts the answers on the story. The skill carries CodeBook's RULES_FIRST and DONE_AGREED sentences word for word; NO_RECIPE, PROOF_REUSE and SETTINGS_TOGGLE are gone, and SETTINGS_RULE no longer names a routine-proof authority.
- Team columns: `set_station_helpers` puts helper agents under a station's agent (the owner's yes first). A column whose main agent has helpers is worked by that agent as the column's associate manager: it reads its helpers and their skills from its brief, hands each the part its skill is for (a `qa-reviewer` takes the second test, a `code-reviewer` reads the diff, a `test-writer` adds tests), collects their results and completes the run itself. The factory worker's crew member mode is now helper mode. Needs CodeBook with proofs out and team columns.
- The manager skill no longer names `test_runs`, `start_test_run` or `test_run_action`: CodeBook removed the factory's Test runs tab, its pipelines and those tools (bookbaghq/codebook-app#680).

## 0.38.16 (7 December 2026)

- The Codex supervisor keeps every pending native usage receipt when a thread is reused. A second turn on the same thread can finish while the first turn's receipt is still being delivered; each receipt is now kept by its run and turn, and an acknowledgment clears only the one it names (older saved entries included). Pairs with CodeBook sending the native receipt as a run's total to EvalBook.
- Factory Controls are now Pause plus the manager agent's rules, as in CodeBook (bookbaghq/codebook-app#669). The manager skill, its references, the factory worker, the README and the Codex manager no longer name sign-off criteria, `preview_criterion_signoff`, `approve_criterion_signoff`, `settle_criterion_signoff`, the `criterion` input, the autonomy ladder or the settings `check_cannot_run`, `milestone_reruns`, `agent_approval_delivery` and `merge_outside_pull_requests`. Going alone is the manager agent's rule `allow confirm_stories(decided_by=manager)`, and the proof delegations are the owner's `allow approve_proof_definition(…)` rules, proposed with `set_agent_rules` on the owner's yes. A person who must look at the work is a person's station. The milestone hooks follow the check's route alone: a check that cannot run is the manager's, and `decide_milestone_check` is sent without `expected_policy`. Every approval request is asked in chat, so the `board_only` handling is gone. The skill carries CodeBook's ASK_ONLY sentence word for word. Needs CodeBook with #669.

- An agent's allow / ask / deny rules hold in this session. When this session holds a run, `claim_work` returns the agent's rules, and the plugin checks every tool call the run's loop makes outside CodeBook's own tools against them: a deny refuses the call with the rule named, an ask asks you before it runs, and deny wins over ask over allow. CodeBook enforces the same rules on its own tools. Rules are set per agent on CodeBook's agent page (Rules), shipped with catalog agents, and changed by the manager only after your yes. Needs CodeBook with agent rules.
- The factory confirms review findings reached EvalBook itself. After a run whose worker reported review comments finishes, the factory worker (and the Codex worker) reads `story_status` and reports the run's `evalbook_trace` line: queued, accepted with how many findings EvalBook recorded on Code Review Quality, refused with the code, retrying, or not sent and why. The manager's dispatch guide relays the same line. Nobody is asked to open EvalBook to check. Needs CodeBook with `evalbook_trace` on `story_status`.
- Approving this computer for a local EvalBook check is asked, not granted. The manager skill and the factory worker pass what `evalbook-runner --device-challenge` printed to CodeBook's new `request_proof_device_approval`, which approves nothing: CodeBook writes your yes/no question, Claude asks it in the chat, and your yes (passed with `answer_question`) approves the computer, or your yes of the last 30 days in that factory already covers it. They no longer call `authorize_proof_host` themselves, which Claude Code's auto mode refused as "Undermining Oversight" and which made you add a permission rule by hand. No allow rule is needed. Needs CodeBook with `request_proof_device_approval`.
- While a run is worked here, the repository guard lets its worker post review comments on the run's own repository's pull requests: `gh api repos/<owner>/<name>/pulls/<n>/comments`, `…/pulls/<n>/reviews`, `…/issues/<n>/comments` and `…/pulls/comments/<id>/replies`, with `-f`/`-F` fields, `-X POST` or `--input <file>`. It refused all of them before, as a push it could not attribute. A comment on any other repository is refused with that repository named, a loop that holds no run may not comment on a held run's repository, and a review that approves (or whose event the guard cannot read) is refused, since an approval counts toward merging. `gh pr merge`, pushes, pull requests and every other write through `gh api` are judged as before.
- Review comments reach EvalBook. When a run's brief says the factory sends its runs to EvalBook, the factory worker (and the Codex worker) reports each inline pull request comment it posts with `run_note`, the finding as text plus the comment's pull request, link, file and line; the manager's dispatch guide says to ask for it. CodeBook sends these with the run's trace to EvalBook's Code Review Quality. Needs CodeBook with `run_note`'s review comment report.
- In a factory's checkout, Claude asks "Use the factory for this?" (Yes/No) at the start of every new coding job instead of putting every code change through the factory. Yes runs that job through the factory, as before; No works as usual for that job, with no question before its push, pull request or merge. The next new job is asked again. Your latest answer is kept for the session and repository, and `/factory status` shows it. `/factory outside` still turns the factory off for the session, and `/factory inside` turns the question back on and counts as Yes. Your saved "I work outside the factory here" is unchanged.
- One question path for everything that needs your yes. The manager skill, its references and the Codex manager ask with `ask_person` (a guarded call's `OWNER_APPROVAL_REQUIRED` supplies the exact action), pass your exact words to `answer_question`, and let CodeBook run the action on your yes. A no is read and never retried. The retired `review_*` tools, approval cards and decision modes are gone from the guidance, and the Codex manager's local proof host allows this computer's device through `authorize_proof_host` once per key.

## 0.38.15 (6 December 2026)

- Local EvalBook checks run the runner each proof declares (its URL and SHA-256), in Claude Code and in Codex, instead of the one release built into the plugin. The downloaded runner must match that SHA-256 before it runs, so a new EvalBook runner no longer needs a plugin update. A proof that declares no runner uses EvalBook runner 1.4.0.

## 0.38.14 (6 December 2026)

- When CodeBook refuses a call because an object or boolean arrived as a string, the plugin tells the manager that the session's tool list is older than the server's and to repeat the step from a fork of its conversation, never asking you to click or reconnect.

## 0.38.13 (5 December 2026)

- The manager can ask for your decision in chat when it encounters an unfamiliar blocker, then continue with your answer or keep the story on hold.

## 0.38.12 (5 December 2026)

- When a factory first needs a proof project, the Codex manager can ask you to link an available EvalBook project or create one in chat.

## 0.38.11 (5 December 2026)

- The Codex manager brings available EvalBook proof projects to the person when a signed check needs a project selection or reconnection.

## 0.38.10 (5 December 2026)

- When a factory requires independent review of a settings change, its manager can bring the proposal to an eligible reviewer in chat.

## 0.38.9 (5 December 2026)

- When a story reaches its run limit, the Codex manager can show the owner CodeBook's proposed factory-wide limit in chat. Stories waiting on the same change share one question.

## 0.38.8 (5 December 2026)

- The Codex manager asks in chat before enrolling this computer for a specific local EvalBook proof. Approval resumes the same proof and key. A decline leaves the check unclaimed.

## 0.38.7 (4 December 2026)

- Codex now discovers approved local checks for its signed-in person and runs the pinned EvalBook container client, including when the owner answered in ChatGPT. A proof-only watcher adds this behavior alongside an older supervisor.

## 0.38.6 (4 December 2026)

- The Codex manager and questions-only watcher now surface station decisions, missing focused checks, budget and governance holds, and pending command reviews addressed to the signed-in person.

## 0.38.5 (4 December 2026)

- An existing Codex manager can now receive desktop notifications for its workflow’s pending decisions through a separate questions-only watcher. The watcher uses the signed-in CodeBook connection without starting workers or model turns.

## 0.38.4 (4 December 2026)

- Codex notifies the owner about milestone retries and individual criteria waiting for their sign-off. Opening a notification uses the workflow’s connector review.

## 0.38.3 (4 December 2026)

- Desktop notifications tell you how to review a waiting decision in Codex or ChatGPT. Manager status includes the CodeBook connector call for your workflow, including when the supervisor is stopped.

## 0.38.2 (4 December 2026)

- Codex also notifies the owner when a followed story asks a personal question such as a spending decision. The manager checks that the question is still open before asking for the answer in chat.

## 0.38.1 (4 December 2026)

- The Codex supervisor now hands blocked draft publications to the interactive manager. The owner can review each draft in chat, alongside any pending EvalBook permission.

## 0.38.0 (4 December 2026)

- The interactive manager presents CodeBook’s settings questions in chat, including a separate first-use grant. The Codex supervisor records pending EvalBook permission questions for followed stories without starting a model turn.
- Local checks assigned to EvalBook use its verified runner. The plugin also supports approved Chromium checks in a local Linux container on macOS and story browser checks against a pinned loopback fixture.
- Background native proof checks load in the plugin and recover when their process group is confirmed stopped.

## 0.37.0 (29 November 2026)

- The manager skill and the worker agent carry the server's three proof-reuse sentences: reuse a verified proof at the pull request's head, after a failure ask again with `retry_of` so only what failed runs, and leave the whole suite to the milestone check (codebook-app #300).
- The manager skill carries the server's park sentence after the self-fixing one: what `found_while` names, one fix story for a repeated error, and parking only the story that truly waits for the fix (codebook-app #128).
- The repository guard reads a `gh api` call with no `-X`/`--method` other than GET and no `-f`/`-F`/`--field`/`--raw-field`/`--input` as a read, in a script, a loop or a substitution too, so a script that only reads `gh api repos/<o>/<r>/commits/main --jq .sha` or `gh pr list --json` is no longer refused; API writes (including `-iX POST`), `gh pr merge/ready/create` and `git push` are still refused.

## 0.36.0 (29 November 2026)

- The manager skill carries the server's three sentences for the "check cannot run" setting: ask, hold and pass on the story's tests (PR 86, SD-3).
- A manager session's pull request merge is no longer put to the person when every factory working the repository merges at Done and keeps no person's station; otherwise the question stays and names who merges. This reads the optional `factories[].merge` from `checkout_factory`, and the plugin keeps asking until CodeBook sends it (PR 87, SD-4).
- The manager skill and the worker agent say that a tool problem is written on the run, filed as a fix story by the manager, and the work goes on another way (PR 88, SD-129).
- The manager skill, the worker agent and the session hook carry the factory's standing decisions, with one standing-decisions line in a factory checkout's context (PR 89, SD-292).
- The Codex manager proves through the registered runner and never reports a verified result itself, and a Codex session that is signed out is held instead of started (PR 90, SD-291).
- The repository guard drops a held run once CodeBook reports it finished, applies a station's rules only to the repositories of the held run, and no longer reads a `curl` of an `/api/` address beside a read-only pull request view as `gh api` (PR 91, SD-327).
- The classic hook event fields are read as before (SD-293, merged in the 0.35.0 cycle and missing from its section).

## 0.35.0 (28 November 2026)

### A failed check is compared with the default branch on the same dependencies, or says why not (SD-302)

- When a check fails, the plugin runs it again on the default branch in a copy of its own. That copy now gets every
  dependency folder the story folder has beside a committed lock file, not only the one at the repository's root: a web
  app's `nextjs-app/node_modules` beside `nextjs-app/package-lock.json` is linked in the same way, when both commits
  have the same lock file there. Before, a test that needed the web app's packages failed on the default branch for a
  different reason than in the story folder. The summary names the folders that were linked, and says when a folder
  with a lock file has no installed packages in the story folder either.
- Where the default branch has a different lock file, the recipe's install line runs in the copy first, as before. If
  `node_modules` is still missing beside that lock file afterwards (the install line does not install it, or the recipe
  has none), the check is no longer run there without its packages. It is reported as not compared.
- A comparison that cannot be made now reaches CodeBook with its reason. The default-branch step is reported with one
  sentence in its `error` field, starting "Not compared with the default branch:": the default branch could not be
  checked out, its dependencies could not be installed or are pinned differently and in which lock files, the check
  timed out or could not be started there, or CodeBook named no commit. CodeBook keeps the sentence as that step's
  output. The plugin's own summary gives the same reason on the failed check's line.
- The head's result names the commit the default-branch step ran as the commit to compare at.
- Not in this change: CodeBook does not show the reason to the manager yet, and the default branch still runs the whole
  check, not only the files that failed.

### Delegated checks run tests that need installed dependencies (SD-297)

- A check the manager approved under the owner's delegation now runs in a repository whose tests need its installed
  dependencies. When the run's worktree has `node_modules` beside a committed `package-lock.json`, the plugin's fixed
  preparer accepts it only as the set npm recorded for exactly that lockfile (npm's install record must name every
  package of the lockfile with the same version, source and integrity and nothing else, and each package's manifest
  must carry that version). The check reads that folder in place, read-only. Entries in it that are not packages of
  the lockfile are hidden from the check. This shows which packages are installed; it does not hash their files
  against the registry.
- The tracked files the check runs are still exactly the pinned commit, copied out of Git into a scratch folder.
  Folders Git ignores, such as `log/` or a local database, no longer refuse a delegated check and cannot be read by it.
- A changed tracked file, or an untracked file Git does not ignore, now ends a prepared delegated check before it
  starts, and the proof says which file. Before, only the checked-out commit was compared on this path.
- Installed dependencies that are not the lockfile's, or cannot be shown to be, end the proof with an error that names
  the reason and the package, in place of "Delegated proof requires a supported native sandbox, clean exact checkout
  and bounded loopback check without setup or baseline." Nothing is left waiting in that case.
- Unchanged: with nothing installed in the worktree, packages are rebuilt from the local npm cache and a missing
  archive leaves the proof waiting; the box reads no home folder, no credentials and no `.git`, and reaches this
  computer only. The ordinary, person-approved proof box is not touched. No CodeBook server change is needed.

### Fixed

- The recipe's `test` step exited 1 on every story: `test/support/locked-proof-native.mjs` copied a fixed list of
  hooks that no longer covered what `hooks/proof.ts` imports (`browser-proof`, `native-locked-witness`,
  `locked-witness-fixture`), so it stopped with `ERR_MODULE_NOT_FOUND` after the other tests had passed. It now loads
  a hook with whatever it imports (`test/support/native-hooks.mjs`). Two expectations in that fixture had gone stale
  while it could not run and are corrected: the queue read carries the computer's capabilities, and a checkout with
  its own `node_modules` is now the installed-dependency path, covered by
  `test/support/delegated-installed-native.mjs`.
- With the imports mended the step still exited 1 inside a proof: macOS applies no second sandbox inside one that
  already limits files, and a proof runs the `test` step in the plugin's own box, so the fixtures that use the real
  sandbox could not start theirs. There they now run the plugin's own part for real (the clean-checkout test, the
  staged source, the dependency check) and read the profile the hook writes for the sandbox instead of applying it;
  a `NOTE` line in the output says which happened. Outside a box they apply the sandbox and observe what the operating
  system refuses, as before.
