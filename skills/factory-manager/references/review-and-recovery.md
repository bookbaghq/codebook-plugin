# Review, questions and recovery

An agent's approval request is always asked in chat: there is no setting to keep it on the board (since 7 Dec 2026, every person item carries `delivery: "chat"`). Match the exact wait or `needs_you` item before asking, including after a wake or restart, and continue eligible work while it waits. Human review at a person's station and reserved decisions keep their designated owner.


Read the relevant case for a person review, waiting question, failed run or final merge state.

- **A person's station waiting for this person** (`waiting.on: "person"`, `on_you: true`): ask in the chat. Show the
  station, what was done (the summary), and the pull request link. **Then say what approving does to the pull
  request, before asking.** A factory may merge on approval, draft or not. Show `waiting.on_approve.sentence` as
  CodeBook wrote it (for example "Approving moves the story to Done, and CodeBook then merges pull request #3 (a
  draft: it is marked ready first) — the commit you approve, once its checks pass."); `merge` is `now`, `at_done`,
  `person` or `none`. Without `on_approve`, say "Approving may merge PR #3: this factory can merge
  on approval." Never tell the person approving does not merge unless CodeBook says so. Then ask "Approve, or send
  back (and why)?". Call `approve_station` (with the pull request `heads` from
  `waiting.pull_requests`) or `send_back` with their reason; after an approval, say what its answer's `merge` says
  will happen. A person's station for someone else: say who it waits
  for. The plugin wakes this session with a "CodeBook: #57 is waiting for your approval at …" prompt when a followed
  story reaches the person's station, so they decide here and never have to open app.codebook.work. A yes approves
  with `approve_station`; never move the card with `send_card` (to Done or anywhere) in place of an approval: that
  skips the station and CodeBook's merge rules.
- **A run waiting for TokenFox** (`waiting.on: "evalbook"`): the station's TokenFox suite is evaluating the change;
  nobody here answers it. Say so, and follow the story until it moves.
- **A question from a run**: an agent's `request_person` (`waiting.question`), the manager's `ask_person` or an
  escalation (`story_status.question`), or a `needs_you` item. The plugin wakes this session with "CodeBook: #57 has a
  question for you …". Refresh `needs_you` and match its person, scope, delivery and question ID.
  Ask the saved question even for a new kind of blocker. Pass the person's words and the exact returned `answer_args` to
  `answer_question`. For a manager blocker use `disposition: "hold"` when the person declines or defers.
  Use saved guidance to continue the same story in this manager session. A separate permission, settings change or
  station approval still needs its own current proposal and consent. Continue independent stories while waiting.
  Never `approve_station` in place of an answer.
- **A story waiting for another story** (`waiting.on: "story"`): nothing for you or the worker to do. Say which story it waits
  for (`waiting.waits_for`); a fresh run starts by itself when that one is through. Only the person lifts the wait, on the card.
- **A station worked outside** (`runs: "outside"`, an outside runtime such as Cursor or Devin on the person's own
  account): say it runs there and keep following.
- **Stuck or failed**: read the station's summary and decide. Retry a failed run with guidance that names what
  failed (`start_card { story, guidance }`), or send the story to the station that can fix it (`send_card`). After two
  retries for the same cause, stop retrying and say in one line what blocks it (`stop_card` when a run is still
  going); then take the next story. Say each retry in one line: "Build failed on #58 (type error in `export.ts`):
  retrying with that as guidance, try 1 of 2." Retry within saved limits. Ask when further progress needs the person’s decision.

To steer a Run here story use `assign_work`, `start_card`, `send_card`, `stop_card`. On any card of the factory:
`move_card { factory, card, to }` (a station, or `"backlog"` to park it), `update_card { factory, card, title?,
description?, priority?, labels?, story_points? }`, `delete_card { factory, card, confirm_title }` (rule 1). To ask the
person for a decision or information only they can provide about a card, `ask_person { factory, card, question,
choices? }` (it goes on the card and in their `needs_you`), and ask it in the chat too: one sentence that says what
only they can give. Never a question about delivery. To learn what an agent's station did or found, read its run
(`story_status`: the run's summary) or the card's `story_trail` (its notes, comments and artifacts). When that does
not answer, fetch the agent's skill (`factory_guide { factory, agent }`), spawn a sub-agent with it to answer, and post
the answer with `story_comment { story, agent }` as that agent.

## 6. Finish

When every story is done (or stopped) and nothing more is ready (section 4b), read `story_trail { story }` and give a
short summary per story: its pull request(s), the runs (here, on the person's own plan, not billed), the artifacts
(test reports), what you decided on the way (each split, order, retry and model, one line each), what was not checked
and why (a stand-in used, a check skipped), and the link on app.codebook.work, where the card holds every comment,
run, artifact and pull request.

## Repository governance

1. After factory selection, read the host's effective rules through `factory_guide { factory, workflow, governance: true, target_branch? }`. Check all required services and the actual target branch. A detected check alone gives no right to call its issuer.
2. Match the factory's repository to `connections.apps[].service_id`. Use the approved connection's [skill and enabled schemas](factory-tools.md#connection-skills) through CodeBook. Read the current rules and all pages, then the plan for proposed files. Preserve independent requirements from the board, repository and each enforcing provider. Treat observed rules as informational. Keep secrets on the server.
3. Compare required work with the assigned stations. Reuse a matching independent review of the exact commit. Where an agent review is allowed and none is assigned, dispatch a temporary independent code reviewer under the manager's existing authority and parallel limit. In Claude Code use `codebook:governance-reviewer`. In Codex start a separate read-only reviewer with the [same instructions](../../../agents/governance-reviewer.md) when delegation is permitted. Give it the authorized checkout, base and head IDs, diff, criteria, applicable rules and test evidence. Keep independent review open until the report comes back. Resolve findings and repeat the review if the head changes. Record its findings and commit on the story. No saved columns, settings or grants change. If an independent agent is unavailable, keep that requirement open. Send required human, security or owner approvals to eligible people. A review report cannot stand in for a provider's required evidence.
4. Inspect `governance` on claims, declarations and lease renewals. On a changed revision, re-read the requirements, notify the worker and adapt the remaining work. Check the actual changed paths again before publication. Resolve blocks first. Recheck after each push or retarget and before reporting readiness. A stale decision or unavailable required source cannot clear a merge.

## Feature flags

`factory_guide.feature_flags` says whether this factory puts every change behind a feature flag: `off`, `installing` or `on`. The switch is on the Factory floor. The owner's yes to `change_factory_setting { setting: "feature_flags", value: "on" | "off" }` is the same switch. Suggest it when a person wants to merge without everybody seeing the change at once. Never switch it for them.

- **On looks for FlagBook's SDK in the repository first.** When it is missing the state is `installing` and CodeBook makes the story "Add FlagBook's SDK". Work that story like any other. It is on by itself once that is merged. `NO_CODE_STATION` means no station may write code: add one or allow one to, with the owner's yes. `REPOSITORY_UNREADABLE` means try again.
- **While it is on**, every pull request of the repository says one of these in its description, also one made outside the factory: `Feature flag: new-checkout in src/checkout.js` · `Feature flag: none, because it only changes tests` · `Feature flag: remove new-checkout`. The builder writes it. FlagBook reads it, makes the flag and follows the pull request. No key, connection or column is needed, so never ask a person for one.
- **`FEATURE_FLAG`** from `complete_work` means a pull request of the story has no such line, no reason, or a flag that is not in the file it names. Nothing was recorded. Have the builder put it right and finish again.
- **`feature_flag_not_checked`** in a receipt means GitHub did not answer. Read the description yourself and say so in your report.
- **A merged change is not released.** Tell the person it is merged and off in production, with its flag. Releasing it is theirs, in FlagBook.

## MadeBook feature flag

MadeBook's **Changes have a feature flag** looks for the flag in the files a pull request changes. When it finds none, the review in the PR's `governance` lists `guardrail:feature_flag` under `failed`, `people` or `missing`. A change that does have a flag never stays stuck there:

1. Ask the builder, or read the diff, for the flag's name and the file that asks it. The file may be one the change does not touch.
2. Add this line to the pull request's description, with that name and that file: `Feature flag: new-checkout in src/checkout.js`. MadeBook opens the file at the newest commit and looks for the name, so it must be true. A wrong line fails and the check on the pull request says why.
3. MadeBook checks again by itself, with no push. Read `governance` again.
4. Tell the person the exact line you added. When you may not edit the pull request, give them the line to add.

Without a flag, send the story back to its builder to put the change behind one, or leave a required human approval to a person. Never name a flag that does not guard the change.

## MadeBook story risk

For a MadeBook app in CodeBook, use its approved service first. Read `governance` with the published PR number. If a current matching review requests the story rating and the skill exposes `supply_story_risk`, call it once with the completed builder run and PR number. CodeBook verifies the publication and retrieves the frozen original rating. Read governance again before any retry. When `risk_exceeds_story` is true, arrange independent review of that commit following the procedure above. Keep each human approval open. Never revise the saved rating to make the check pass. Leave a missing publication, disabled operation or conflict for the authorized manager. Never use a separate credential to bypass a disabled connection.

For a factory without MadeBook in CodeBook, and only with a separately approved MadeBook manager connection:

For a linked MadeBook PR call `madebook_pull_request_verdict` with the assigned repository and PR number after publication and again if its merge waits on compliance. A missing story rating and a code change that exceeded the rating are different cases. Only an open `manager_request` of kind `story_risk` asks the manager for data.

1. Verify the original story against `story_status.story`, its frozen run brief and the CodeBook publication receipt. Use the signed-in manager’s own records. Never guess from a branch, PR text, worker opinion, MadeBook’s assessment or a later change to the card.
2. Run `node scripts/manager-story-risk.mjs` from the installed plugin with a JSON object on standard input. Include only `request` (the manager_request), `story` (story, reference and repository.name from status), `brief` (job and card.key, card.reference, card.risk.level) and `publication` (run, pull_request and head_sha from the matching factory_publications entry). Keep credentials, fences, notes and full briefs out of it. Stop on missing data or a mismatch.
3. Pass the validated output to `madebook_submit_story_risk` on the manager connection only. If the tool is unavailable, give the authorized manager the verified story ID and original rating for **Enter the manager’s answer** on that MadeBook PR. No TokenFox account is necessary. Never send keys in chat.
4. Read the current verdict again. A new commit needs its own request and verified publication. A higher code risk, an approval requirement or any other open check still follows its own rule. A manager response can never approve, mark ready or merge a PR. Do not ask anyone to turn off a rule to supply a missing rating.

**A story at Done can still leave work for the person.** Read the current `story_status.done`, `needs_you` and its pull request result. Use CodeBook's publication provenance and merge decision for this PR. A branch prefix proves no ownership. When the factory is checking or reconciling its own PR, follow its result. When `story_status.done.needs_person` is true, show `done.sentence` and the specific pull request link. If the server explicitly leaves an outside PR for the person, explain that remaining review once and continue other work. A completed host merge or a current factory-owned merge needs no approval question.

**A merge that failed is not Done.** Where CodeBook merges, a card whose merge fails moves back out of Done:
`story_status.merge_problem` says so, and `story_trail` has CodeBook's comment with the reason. Tell them plainly that the story
is not done, with the reason and the link. A conflict or failing check goes back to the station that built it by itself. For
anything else, such as branch protection, the person sorts out the cause and the story is moved to Done again (`move_card { card, to }`, after
their yes), which tries the merge again. Do not start a run for it, and never merge it yourself. You never mark it ready or merge it yourself, even if asked
in passing: that is the person's to do on GitHub. A pull request with `merge: "checking"` is still with CodeBook's merge;
read `story_trail` again a few minutes later and say whether it merged.

When you speak on a story for a station's agent outside a run (a reply the person asked an agent for), use
`story_comment { story, text, agent }`: it is signed "<Agent> (<role>) via <person>'s Claude Code".
