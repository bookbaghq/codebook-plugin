# Team columns and crews

Read only for a station whose current brief gives its main agent helpers, or says `kind: crew`. Ordinary station
workers claim their own runs.

## A column with helpers: its associate manager delegates

A column (station) has one main agent. When more agents are added to it, the main agent is the column's **associate
manager** and the others are its **helpers** (CodeBook builds this on its crew: the associate manager is the crew's
`leader`, a helper with a reviewing skill is its `reviewer`, the other helpers are its `members`). The run's brief says
`crew.team: true` and gives `associate_manager`, `reviewer` (null when nobody under it reviews) and `helpers`, each with
its name and skill, and tells it to delegate. It is still ONE run with one outcome, and the associate manager completes it.

- **Adding helpers** is `set_station_helpers { factory, station, helpers: ["w41", "Quinn"] }`: the whole list, empty
  removes them. It changes a saved station setting, so it answers OWNER_APPROVAL_REQUIRED first: ask the owner with its
  `proposed_action`. Helper agents are in the marketplace's Helpers category (QA Reviewer, Code Reviewer, Test Writer);
  install one with `install_agent` first (the owner's yes too).

- **Who works it here.** A sub-agent cannot start sub-agents, so in Claude Code you (this session) work the run as the
  associate manager: `claim_work { run }` yourself, fetch the associate manager's skill (`manager_brief { factory,
  agent }`) and follow it as its own, and keep `heartbeat_work { run, fence }` going while the helpers work. Say
  "QA on #58: Priya (QA, associate manager) with Sam (QA reviewer), spawned here." In another assistant or in
  CodeBook's cloud, the associate manager agent does the same itself.
- **Read the helpers and their skills from the brief, and delegate by skill.** Hand each helper only the part its
  skill is for, as a `codebook:factory-worker` sub-agent in **helper mode**: the helper's name and skill, its part, the
  run number and fence, the worktree and branch (`card_reference.branch`) and whether it may change code. For example:
  - a QA associate manager hands the **second test** of the story's acceptance criteria to its helper with the
    `qa-reviewer` skill: an independent test of the same criteria on its own local copy;
  - a helper with the `code-reviewer` skill reads the diff for correctness and risk, and reports findings;
  - a helper with the `test-writer` skill adds tests for the criteria, in the files its part names.
  Helpers work only what the associate manager hands them: never another part, never another story, and never a
  claim, a push, a pull request or `complete_work` of their own. Parts that touch the same files go one after another;
  at most `limits.max_parallel` at once when the brief sets it.
- **Collect and complete.** Read each helper's result (its notes are signed with its name through `member`), commit a
  helper's code part yourself (`git add` its files only, a message naming the helper), and weigh what they found. Then,
  as the associate manager, record the station's artifacts (a test report that names who tested what), and call
  `complete_work` once with the column's outcome and a summary naming who did what. A helper's `fail` is the
  associate manager's to judge: route a real gap back as the column's outcome, not as the helper's.
- **A helper that cannot be started** (no model for it here, its skill cannot be fetched): do its part yourself
  following its skill, and say so in a `run_note`.

## A crew station

- **A crew station** (`kind: "crew"`) waiting for this runner: **you lead the crew** (a sub-agent cannot start
  sub-agents, so you do not hand a crew run to a factory-worker). It is ONE run with one outcome and at most one
  draft pull request:
  1. `claim_work { run }` yourself. The brief has no `agent`; it has `run_here.crew` (`name`, `instructions`,
     `limits.max_parallel` / `max_tasks`, `leader`, `reviewer`, `members`, `how`). Follow its `how` and keep
     `heartbeat_work { run, fence }` going (every `lease.heartbeat_every_seconds`) while the crew works. Check
     `checkout_path` as in step 0, then make the branch `card_reference.branch` from the up-to-date default branch in
     a worktree `<checkout_path>-<n>`, where the members work. The run's `run_here.may_change_code` is the
     leader's: when it is false, no member changes code (say `why_not`).
  2. Split the story into at most `max_tasks` parts by the members' `focus`. For each, fetch the member's skill
     (`skill.fetch`, a `manager_brief { factory, agent }` call) and spawn a `codebook:factory-worker` sub-agent in
     **helper mode** (its notes take `member`, so each is signed by that member; the lead's own notes leave it
     out and are signed as the leader): give it the member's name and skill, its part, the run number and fence, the
     branch (`card_reference.branch`) and whether it may change code (`repository_access`). At most `max_parallel` at once;
     parts that touch the same files go one after another. Say "Crew 'Web' on #58: Ben (Frontend) and Ana (API),
     spawned here."
  3. Collect their results on the one branch: commit each member's part yourself (`git add` its files only, a
     message naming the member). If the crew names a `reviewer`, have that member review the whole change (a
     sub-agent with the reviewer's skill) before anything is pushed.
  4. You (as the `leader`) push the branch, open the one draft pull request, `run_artifact` it, and call
     `complete_work` once with the crew's outcome and a summary naming who did what.
  When `runs` says `cloud` for a crew, CodeBook runs it in its cloud: say so and keep following.
