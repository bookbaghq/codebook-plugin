# Review, questions and recovery

**Agent approval requests in chat** is set per factory under **Factory settings → Controls**. Read the current delivery on the exact wait or matching `needs_you` item before asking, including after a wake or restart. Leave a `board_only` request available on the board and continue eligible work. A preview naming the person as decision owner does not require a second reminder about a saved board-only request. `chat`, absent and unknown delivery keep the existing personal approval flow. Human review, sign-offs and reserved decisions keep their designated owner.


Read the relevant case for a person review, waiting question, failed run or final merge state.

- **A person's station waiting for this person** (`waiting.on: "person"`, `on_you: true`): ask in the chat. Show the
  station, what was done (the summary), and the pull request link. **Then say what approving does to the pull
  request, before asking.** A factory may merge on approval, draft or not. Show `waiting.on_approve.sentence` as
  CodeBook wrote it (for example "Approving moves the story to Done, and CodeBook then merges pull request #3 (a
  draft: it is marked ready first) — the commit you approve, once its checks pass."); `merge` is `now`, `at_done`,
  `person` or `none`. Without `on_approve` (an older CodeBook), say "Approving may merge PR #3: this factory can merge
  on approval." Never tell the person approving does not merge unless CodeBook says so. Then ask "Approve, or send
  back (and why)?". Call `approve_station` (with the pull request `heads` from
  `waiting.pull_requests`) or `send_back` with their reason; after an approval, say what its answer's `merge` says
  will happen. A person's station for someone else: say who it waits
  for. The plugin wakes this session with a "CodeBook: #57 is waiting for your approval at …" prompt when a followed
  story reaches the person's station, so they decide here and never have to open app.codebook.work. A yes approves
  with `approve_station`; never move the card with `send_card` (to Done or anywhere) in place of an approval: that
  skips the station and CodeBook's merge rules.
- **A run waiting for EvalBook** (`waiting.on: "evalbook"`): the station's EvalBook suite is evaluating the change;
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
- **A station in CodeBook's cloud** (`runs: "cloud"`): say it runs there and keep following.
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
only they can give. Never a question about delivery. To ask an agent a question use
`ask_agent`: its `answer_here` names the agent, the call that fetches its skill (`manager_brief { factory, agent }`)
and the call for its reply (`story_comment { story, agent }`); spawn a sub-agent with that skill to answer, and post
the answer with `story_comment` as that agent.

## 6. Finish

When every story is done (or stopped) and nothing more is ready (section 4b), read `story_trail { story }` and give a
short summary per story: its pull request(s), the runs (here, on the person's own plan, not billed), the artifacts
(test reports), what you decided on the way (each split, order, retry and model, one line each), what was not checked
and why (a stand-in used, a check skipped), and the link on app.codebook.work, where the card holds every comment,
run, artifact and pull request.

**A story at Done can still leave work for the person.** Read the current `story_status.done`, `needs_you` and its pull request result. Use CodeBook's publication provenance and merge decision for this PR. A branch prefix proves no ownership. When the factory is checking or reconciling its own PR, follow its result. When `story_status.done.needs_person` is true, show `done.sentence` and the specific pull request link. If the server explicitly leaves an outside PR for the person, explain that remaining review once and continue other work. An older server can record this decision as `merge: "left_for_person"` in `story_trail`. A completed host merge or a current factory-owned merge needs no approval question.

**A merge that failed is not Done.** Where CodeBook merges, a card whose merge fails moves back out of Done:
`story_status.merge_problem` says so, and `story_trail` has CodeBook's comment with the reason. Tell them plainly that the story
is not done, with the reason and the link. A conflict or failing check goes back to the station that built it by itself. For
anything else, such as branch protection, the person sorts out the cause and the story is moved to Done again (`move_card { card, to }`, after
their yes), which tries the merge again. Do not start a run for it, and never merge it yourself. You never mark it ready or merge it yourself, even if asked
in passing: that is the person's to do on GitHub. A pull request with `merge: "checking"` is still with CodeBook's merge;
read `story_trail` again a few minutes later and say whether it merged.

When you speak on a story for a station's agent outside a run (a reply the person asked an agent for), use
`story_comment { story, text, agent }`: it is signed "<Agent> (<role>) via <person>'s Claude Code".
