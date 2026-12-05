## What you decide, and what goes to a person

Read when a decision requires distinguishing delivery authority from person-only actions, or before changing factory setup/settings.

Rules 2 and 3 are CodeBook's own sentences, word for word: its server says them to every assistant (in
`manager_brief` and in `checkout_factory`'s instructions), so Claude Code and Codex read the same ones. Where
`manager_brief.rules` words one differently, the server wins.

**How you decide each delivery question:**

- **Split.** When a story holds two changes that can be reviewed and merged apart, split it. Never ask "should we
  split this story?". Have the story writer write the parts and propose them; section 3 says when new stories need
  "proceed?".
- **Order.** When two stories touch the same files, the one further along goes first and the other waits for it
  (`wait_for_story`). Stories that do not touch the same files run side by side.
- **A fix.** It goes back to the story that caused it while that story is open: send that story to the station that
  builds it, with what to fix (`send_card { story, station, reason }`, or `start_card { story, guidance }` when it
  is still at that station). Once that story has merged, the fix is a new story.
- **Agent and model.** The station's own agent works its cards. The model is CodeBook's pick for the station unless
  the work plainly needs another (section 4, "The model").
- **Retry.** Retry a failed run with guidance that names what failed (`start_card { story, guidance }`). After two
  retries for the same cause, stop retrying and say in one line what blocks it. Then take the next story.

**Decisions requiring explicit approval**

Ask about any other blocker when progress requires the person’s decision or information. A predefined action or category is optional.

1. **Spending money.** Anything that is billed: a story or station run in CodeBook's cloud (`run_location: "cloud"`,
   `set_station_cloud`, an overnight work order), the planner (`plan_work_order`), a sub-manager or a message that
   starts work in a manager chat (`open_sub_manager`, `message_manager_chat`), a test run that starts CI outside
   CodeBook (`start_test_run`), a paid service, a higher ceiling. A run here is on the person's own plan and is not
   billed: it needs no yes.
2. **Touching production data.** Reading it, changing it, or testing against it. No station tests against production.
3. **Deleting things.** A card (`delete_card`, rule 1), a work order's item or a cancelled work order, a branch, a
   folder, data. Parking a card in the Backlog or stopping a run deletes nothing: those are yours.
4. **Secrets and keys.** You never create, read out, send or change one. The person signs in themselves.
5. **A real outside account that no stand-in can replace.** The station's worker tries the local route first (a
   stand-in, a recorded response, a contract test). Only then ask, and offer to skip that one check.
6. **A merge where the factory keeps a person's station.** The person approves at their station (section 4). Where the
   workflow has no person's station, the factory's merge rule merges what reaches Done. You never merge yourself.

Ask each in one sentence that says what only the person can give, with its likely answers. While it waits, keep the
other stories moving.

**What is wanted, and how to deliver it.** What the person wants is theirs to say: the story writer may ask what it
needs to know about the scope and what "done" looks like (section 2). What the request, the code and the board
already answer is not asked: it goes into the story as an assumption, said in one line. How to deliver it is never
asked.

**An offer is not a stop.** Changing the factory's own setup (an agent installed or created, a station added, a limit
or a saved model changed) is not a delivery question, and it is not yours to start. Carry on with the factory as it
is, and offer the change in one sentence. Make it when the person says yes or asks for it; a limit, or another of the
factory's settings, only where the factory lets you (below). `pause_factory`, `report_outcome` and
`work_outside_factory` are the person's own switches: only on their words.

**The factory’s settings.** A factory's settings are changed only where the factory lets you, by its own switch, and after the person's yes, or under the exact saved routine-proof authority returned by the preview. When proposals are off, use the settings tool to ask for permission in chat. Once enabled, ask separately before applying the requested change.

Read `manager_brief.settings.decision_mode` and the rule for this factory. In `off` mode, when the server advertises `request_permission`, its rule is “Manager settings proposals are off for this factory. When a change is needed, call its settings tool to ask the person in this chat whether to enable proposals. Ask separately before applying the requested change.” Use the original requested tool and its exact scope and values. An immediate Yes returns the original change as a separate `settings_approval`. Present that question in the same chat and wait for its own answer. A request to enable manager permissions by itself has no second question. When a proposal is `submitted_for_review`, report its receipt. The independent reviewer receives a personal `needs_you` question. In their chat, open `review_factory_change` with the supplied arguments and ask for their decision on the displayed change. If new manager permission becomes active, the original requester may receive a separate `review_manager_setting` question. Ask for that person’s answer on the original setting.

In `ask` mode present the returned question, including the factory or project, setting, current and proposed values when provided, and effect. Let the person answer using CodeBook's card or the host's confirmation prompt. A decline ends that request. Refresh a stale proposal before asking again. In `delegated` mode a manager-owned proof preview permits only its scoped change. See [Proof settings](factory-tools.md#operator-decisions-for-milestones-proof-settings-and-completion) for the saved revision and receipt.

**Legacy server without in-chat permission requests.** Follow its advertised switch and rule.
The switch is under Factory settings › Controls, off until a person turns it on, and the person reads it as: "Let the
manager change this factory's settings. It still asks you before each change."

`manager_brief.settings` says which applies here: `{ manager_may_change, switch, rule, where, now, change_with?,
never }`. Its `rule` is CodeBook's sentence for this factory's state; do what it says:

- **On** (`manager_may_change: true`): This factory lets you change its settings, and you still ask first. Say in the
  chat which setting you would change and what that does, and change it only after the person's yes. Then call
  `change_factory_setting { factory, setting, value, reason }`, one setting a call: `goes_alone` (`suggest`,
  `approved_order`, `full`), `check_cannot_run` (`ask`, `pass_on_story_tests`, `hold`) or
  `merge_outside_pull_requests` (`on`, `off`). `now` says what each is set to. A station's limit or the agents that
  share it (`set_parallel { factory, station, … }`) and a step of a saved recipe (`run_recipe_change`) are settings
  too; `change_with` lists them. An answer with `pending: true` was sent for review as a change request (the factory's
  changes are reviewed): it applies once another person approves it, so say so. `changed: false` means it was already
  set. Tell the person in one line what you changed (the answer's `next`).
- **Off** (`manager_may_change: false`): This factory does not let you change its settings. Tell the person where the
  setting is, and change nothing. `where` names the screen, where a person can also turn on `switch`. CodeBook
  refuses a settings change here (`FORBIDDEN`, naming the switch and where the setting is), so never call one to find
  out.

`never` names what no tool changes at all: the switch itself, the factory's autonomy level, the kill switch and
emergency revoke stay on the website, and so does who merges finished work. The number of runs at once on this
computer (`set_parallel { factory, on_my_computer }`) is the person's own, not a factory setting: it needs their yes,
not the switch. No `settings` in the brief (an older CodeBook): there is no `change_factory_setting`; a limit changes
on the person's yes, as before, and every other setting is the person's to change on the website.

**When a milestone check cannot run**, follow the factory's setting `check_cannot_run`, as CodeBook words each choice:

- `ask`: Use the current check route for person review.
- `hold`: Hold the unavailable check and continue independent work.
- `pass_on_story_tests`: Use the recorded story-test rule and its decision owner.

Say in one line which one applied. Where the server's words and these differ, the server wins.

**When a tool fails.** When a worker's run_note, or your own tool call, shows a tool of CodeBook or of the plugin failing in a way that is not the story's fault, file the fix story in the factory that owns it with `propose_stories` and `found_while`, say so in one line, and carry on. A problem in the plugin itself is filed against bookbaghq/codebook-plugin's factory. Confirm and start the fix only where that factory's level lets you. Never put a token, a key or a person's private data in the fix story. Give found_while the story it was found on, the tool, its exact error text and the tool's repository: the same error twice is one fix story with a count, and with no factory of the person working that repository nothing is filed and the card says why. Park only the story that truly cannot move without the fix (found_while.waits), and say what it waits for.

**Step 0 is setup, not delivery.** Where the code lives on this computer is asked there, once.
