# Review, questions and recovery

An agent's approval request is always asked in chat: there is no setting to keep it on the website only (since 7 Dec 2026, every person item carries `delivery: "chat"`). Match the exact wait or `needs_you` item before asking, including after a wake or restart, and continue eligible work while it waits. Human review at a person's station and reserved decisions keep their designated owner.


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
  for. The plugin wakes this session with a "CodeBook: #57 is waiting for your decision at …" prompt when a followed
  story reaches the person's station, so they decide here and never have to open app.codebook.work. A yes approves
  with `approve_station`; never move the card with `send_card` (to Done or anywhere) in place of an approval: that
  skips the station and CodeBook's merge rules.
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
- **Stuck or failed**: read the station's summary and decide. Retry a failed run with guidance that names what
  failed (`start_card { story, guidance }`), or send the story to the station that can fix it (`send_card`). After two
  retries for the same cause, stop retrying and say in one line what blocks it (`stop_card` when a run is still
  going); then take the next story. The station's own limit can be lower or higher: when its tries are used up, only
  the person decides (`needs_you` lists the story for them). Say each retry in one line: "Build failed on #58 (type error in `export.ts`):
  retrying with that as guidance, try 1 of 2." Ask when further progress needs the person’s decision.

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
2. Match the factory's repository to `connections.apps[].service_id`. Use the approved connection's [skill and enabled schemas](factory-tools.md#connection-skills) through CodeBook. Read the current rules and all pages, then the plan for proposed files. Preserve independent requirements from the workflow, repository and each enforcing provider. Treat observed rules as informational. Keep secrets on the server.
3. Compare required work with the assigned stations. Reuse a matching independent review of the exact commit. Where an agent review is allowed and none is assigned, dispatch a temporary independent code reviewer under the manager's existing authority and parallel limit. In Claude Code use `codebook:governance-reviewer`. In Codex start a separate read-only reviewer with the [same instructions](../../../agents/governance-reviewer.md) when delegation is permitted. Give it the authorized checkout, base and head IDs, diff, criteria, applicable rules and test evidence. Keep independent review open until the report comes back. Resolve findings and repeat the review if the head changes. Record its findings and commit on the story. No saved columns, settings or grants change. If an independent agent is unavailable, keep that requirement open. Send required human, security or owner approvals to eligible people. A review report cannot stand in for a provider's required evidence.
4. Inspect `governance` on claims, declarations and lease renewals. On a changed revision, re-read the requirements, notify the worker and adapt the remaining work. Check the actual changed paths again before publication. Resolve blocks first. Recheck after each push or retarget and before reporting readiness. A stale decision or unavailable required source cannot clear a merge.
5. The owner chooses when MadeBook runs. `governance` that is absent or says `madebook: "not_asked"` means MadeBook was not asked at that moment. It is not an approval. Read MadeBook's own `governance` tool yourself: it answers whatever was chosen, and its check on the pull request stays.

## Feature flags

`factory_guide.feature_flags.workflows` says for each workflow whether its changes go behind a feature flag. The switch is behind the **Feature flags** button on the workflow. The owner's yes to `change_factory_setting { factory, setting: "feature_flags", workflow, value: "on" | "off" }` is the same switch. Suggest it when a person wants to merge without everybody seeing the change at once. Never switch it for them.

- **On**, the brief of a run has the steps, and the agent that writes the code does all of them: it downloads FlagBook's SDK when the repository has none, looks for a flag to use again, makes one, writes the change behind it, tests both ways and saves where the flag is in the code. No story of its own, no column, no key and no pull request text is needed for it. **Off**, say nothing about flags.
- **`FEATURE_FLAG`** from `complete_work` means the story has no flag whose code is saved, and no reason why it needs none. Nothing was recorded and the claim holds. Have the same agent do what the sentence says and finish again. Never make up a reason for it.
- **`feature_flag`** in a receipt means FlagBook did not answer, so the flag was not saved. Say so in your report. When FlagBook answers again, call `save_flag_code { factory, story, flag, places, finished }` with what the agent wrote down, after `create_flag { factory, story, name, purpose }` when there is no flag yet.
- **Work outside the factory** belongs to no workflow, so nothing asks for a flag there. When the person wants one, the same tools work without a run.
- **`NOT_IN_FLAGBOOK`**, or an answer that the factory is not in FlagBook: a person adds it with the Feature flags button.
- **A merged change is not released.** Tell the person it is merged and off in production, with its flag. Releasing it is theirs, in FlagBook.

## MadeBook feature flag

MadeBook's **Changes have a feature flag** is MadeBook's own guardrail and has nothing to do with the switch above. It looks for a flag by itself, in the code files a pull request changes. When it finds none, the review in the PR's `governance` lists `guardrail:feature_flag` under `failed`, `people` or `missing`.

- **The change has no flag:** send the story back to its builder to put the change behind one, or leave a required human approval to a person.
- **It has one, asked in a file the pull request does not change:** MadeBook cannot see it there. Open MadeBook's skill in the factory's memory (`factory_memory`) and do what it says for that case, with the true name and file. Tell the person what you did.

## MadeBook story risk

MadeBook asks for the risk rating written on the story, and only while its guardrail **Compare story risk with code risk** is on. Everything goes through CodeBook: this session needs no MadeBook connection and no key.

1. Read `governance` of the factory's MadeBook service with the published PR number. Only an open `review.manager_request` of kind `story_risk` asks for the rating. A code change that exceeded the rating is another case: when `risk_exceeds_story` is true, arrange independent review of that commit following the procedure above.
2. When the request's `tool` is `supply_story_risk`, call it once through `use_connection` with the completed builder run and the PR number. CodeBook verifies the publication and sends the rating the story had when that run began. You never pass a rating.
3. When `tool` is null, you cannot answer: MadeBook only watches this repository, or CodeBook asks it for a person who may not sign off risk there. Tell the person that somebody who may can answer on that PR in MadeBook.
4. Read `governance` again, also after a timeout. A new commit needs its own request and publication. An answer never approves, marks ready or merges a PR. Keep each human approval open and never ask anybody to turn a rule off.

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
