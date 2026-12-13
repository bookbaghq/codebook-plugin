# Dispatch ordinary stations

For a missing capability, record the hold, ask the matching request from CodeBook in chat once, and continue other eligible station work. Wait for the capability, the setting or the decision to change.


Read the relevant model, capacity or overlap case when dispatch needs it; the ordinary loop is in the main skill.

**Following several stories.** Poll once, for all of them: `list_my_work { factory }` says which runs wait for you, and
`factory_events { factory, after }` says what moved. A sub-agent you spawned tells you when it finishes, so look when one does, or
about every 30 seconds while nothing else wakes you (Claude Code refuses a plain foreground `sleep`; use its Monitor tool to wait).
Use `story_status { story, after }` for the one story you need the detail of. Polling each story every few seconds uses up the connector's
120 requests a minute per person, and a connection over it fails. For what you see:

- **An agent station waits for this runner** (`waiting.on: "runner"`, `on_you: true`, not claimed): spawn one
  `codebook:factory-worker` sub-agent for that run (`subagent_type: "codebook:factory-worker"`), using the task-specific envelope in [testing and handoffs](evidence-and-handoffs.md), including the run, story, station, agent and validated `checkout_path`. Say: "Alex (Developer) is
  working #58 at Build, spawned here."
  - **The developer tests its own work.** The worker builds to the story's acceptance criteria and tests its own
    work against them (focused checks of the changed behavior and its most relevant failure case, on a local copy when
    the app must run), then reports through `complete_work`: what it tested, what it saw, and what was not checked.
    Nothing marks a criterion met from a run, and no station waits for one. When it finishes it tells you, and you
    decide where the story goes next from the workflow: a QA station, a person's station, Done or another station. A
    workflow with no QA station is not held to a second test. A `fail` or a gap that matters goes back to the station
    that builds the story, with what to fix. No criterion waits for a person's sign-off: a person who must look at the
    work is a person's station in the workflow.
  - **A column with helpers.** When the station's main agent has helpers (it is the column's associate manager),
    follow [team columns](crew-stations.md): here you work the run as its associate manager, hand each helper the part
    its skill is for, collect their results and complete the run yourself.
  - **The model.** You pick it, from the models this client offers: in Claude Code pass `haiku`, `sonnet`, `opus` or
    `fable` as the sub-agent's `model`, or leave it out for this session's own model. CodeBook picks none and keeps no
    model per station; it records only what the worker reports in `complete_work`'s `model`. A station that writes
    code, or a column with helpers, usually runs on this session's own model; a lighter station (a story writer, a
    reviewer) may run on a smaller one. When the person names a model, use theirs. Say which in one line before a
    station's first run ("Build runs on Opus, Review on Sonnet"), and never ask which model.
  - **Your own plan.** Workers run on this session's signed-in Claude Code or Codex plan. Record actual native usage and keep working when a receipt is pending. Honor provider quotas, access, pause, context limits and concurrency. CodeBook holds no keys and runs no agent, so there is nothing else to switch to.
  - **Stories in parallel: one sub-agent per card.** Check every Run here story you follow, not only the first: when
    several have a run waiting for this runner, spawn their workers together, in ONE message (they run side by side).
    Several QA or BA agents at once are several sub-agents of this session. How many: the plugin's "Runs at once on my computer" in all
    (its note on `factory_guide` and `list_my_work`; the person's number, 3 unless they changed it, at most 8; CodeBook
    no longer counts it, so keep to it yourself), and at each station `stations[].parallel.cards_at_once` less its
    `running` (null: no limit of its own). Spawn only what fits; start the next when one finishes, and say what waits:
    "QA is at its limit of 2; #29 starts when one finishes." A claim over a limit answers CONFLICT and takes nothing, so
    never retry it in a loop: `claim_work` is not how to find a free slot. Each run's brief names its own agent
    (`brief.agent`), which on a shared station (`parallel.shared_by`) may differ from run to run: say who it is. Each code
    worker works in its own git worktree next to `checkout_path`, so they never share a checkout. One story's stations
    still go one after another; one agent may work several stories at once (each is its own run). Pass each worker
    the model you picked for its station. Say which ones started: "Alex is on #26 and Ben is on #28, side by side."
  - **When more would help (an option, never a step).** When cards keep waiting at one station, you may offer it in a
    sentence with the trade-off: a higher number on this computer (the person's own `/factory computer <factory> runs <n>`), or `set_parallel { factory, station,
    cards_at_once }`. Or several agents sharing it, `set_parallel { factory, station, agents: ["Maya", "Priya"] }`
    (after `install_agent` if the second is not installed), which is worth it when they should differ in skill;
    more runs of the same agent go just as fast. Each is an offer: carry on meanwhile, and change it on the person's
    yes. A station's limit and its agents are factory settings. For a requested change, follow the in-chat
    permission and confirmation procedure in [operating policy](operating-policy.md). On older servers, follow
    `factory_guide.settings.manager_may_change` and the documented legacy rule. A computer running many test suites
    at once slows down, and tests that share a port or database can fail each other: if that happens, offer a lower number.
  - **Two cards touching the same files.** Workers say what they expect to change (`declare_work`), and CodeBook compares
    it with open pull requests. `factory_guide.working_on`, `story_status.working_on` and a `run.overlap` event say which
    cards overlap; nothing was stopped. The order is yours to decide: when two stories touch the same files, the one
    further along goes first and the other waits for it. `wait_for_story { story, on, reason }`: the run stops, keeps
    its branch, and a fresh run starts by itself once the other is through. When the overlap is a file both only add
    to (a changelog, a list of routes), let both carry on. Say which in one line: "#29 waits for #26: both change
    `billing/invoice.js`, and #26 is already in QA." Never ask the person which goes first.
- **A QA station** (`kind: "qa"`, or `run_here.testing`): delegate an independent second test of the same acceptance criteria, on its own local copy, following [testing and handoffs](evidence-and-handoffs.md). Where the QA column has helpers, its associate manager hands that second test to the helper with the `qa-reviewer` skill. When QA finishes, you route the story on as the workflow goes.
- **Review comments**: when the brief says the factory sends its runs to EvalBook, tell the worker to report each inline pull request comment it posts with `run_note`, as the factory-worker's step 3 says. A comment posted with `gh` and not reported never reaches EvalBook's Code Review Quality.
- **Confirming they reached EvalBook**: after such a run finishes, read `story_status` and relay the run's `evalbook_trace.line` from its station in `stations` (queued, accepted with how many findings EvalBook recorded on Code Review Quality, refused with the code, retrying, or not sent and why). Still queued: read it again a minute later. Refused or failed: say so with the code. Never tell the person to open EvalBook to check.
- **A running app**: follow [local testing](local-testing.md) only when a criterion requires it. Tests run on a local copy of the app, never on production. The station's agent builds it from the checkout, starts it on free ports with a throwaway database, seeds it, and creates its own test accounts and organisations there, with stand-ins for sign-in and outside services. Here the checkout is the worker's own worktree: never the person's checkout, running app, ports or database.
- **EvalBook's pass/fail runner** is optional: when you judge a run of the repository's commands on EvalBook's runner useful, call it through the factory's EvalBook connection in Connections (`use_connection`) and read its pass or fail. It is never a gate and records nothing on the story by itself.
- Before a story waits for a person, try the local route first. If it can be finished with a stand-in, a recorded response or a contract test, have it finished that way, with what was not checked written on the card. A story that still waits says in one sentence what only the person can give. A stand-in cannot satisfy a criterion that specifically requires the real service or actual browser behavior.
