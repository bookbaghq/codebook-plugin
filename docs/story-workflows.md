# From a request to a verified change

The CodeBook plugin ships four focused skills alongside setup, factory management and factory changes. Choose one by describing your goal in chat. The examples use a refund receipt and a test repository. You can try all four without starting work or granting a release.

## Connect and check the session

1. Follow the [installation instructions](../README.md) for your client. Sign in with the account that can see the factory. In Codex, review the hooks after an update and open a new session.
2. Ask “Which factory works on this checkout? Show the available workflows and current tools. Read only.” Verify the repository and account before proceeding. Check the [current tool list](../README.md#current-tools-in-codex) if a capability is missing.
3. For a new coding job, answer **Use the factory for this?** once. No keeps the job and follow-ups outside CodeBook. With Yes, choose the workflow if necessary. A read or a station that is already assigned needs no new choice.

Claude Code has the Factory pane. Codex can run a separate [local manager](codex-local-manager.md) for ongoing work. OpenAgent uses the configured agent and workflow. A chat connected only by MCP can read and update authorized records when you ask it. It cannot run this package’s local hooks. An idle chat shows new questions on its next active turn.

## Plan the smallest testable story

> Use CodeBook to plan refund receipts when somebody pays for another account. Find existing work first. Ask one question at a time. Show me the plan before saving or starting anything.

[Plan story](../skills/plan-story/SKILL.md) checks existing stories and relevant memory. Suppose it asks “Who gets the receipt?” Choose the payer, the account owner, both, or give a different answer. In a story, selecting a choice fills an editable draft. **Answer** submits it. A guarded action shows what the owner would authorize. Inspect that exact action before deciding.

For “payer only”, use different test addresses. Require one receipt at the payer and none at the other address. Include a control where one person owns the account and pays. Keep an unsaved plan in chat. When you want a durable draft, ask to save the proposal in the Backlog and wait for review. Starting work is a separate step.

## Before creating a file

In 0.70.0, a worker with a live CodeBook coding claim checks for an existing place to make the change. If it needs a file, it sends a `run_note` on its run and fence, waits for the stored comment ID and retries the edit. For example, a note can contain these lines.

```text
New file: tests/refund-receipt.test.ts | The existing invoice cases always use one email address.
New file: src/refund-recipient.ts | Both refund entry points need the same recipient rule.
```

Use the exact path sent to the editor. A note can cover multiple paths. The local record keeps up to 256 paths for that claim. A new claim requires a fresh explanation. The explanation is visible on the story. Keep secrets out of it.

This check applies to new paths in Codex `apply_patch`, Claude Code `Write` for an absent file, and OpenAgent `computer_write` and `write_file` for whole files. OpenAgent’s hook cannot see whether a file exists, so it also covers replacements. It requires a claim received by that host, enabled hooks and a code-writing brief. Shell redirects, external editors, generated files and claims acquired in another process can bypass editor events. Existing repository permissions and human approval rules still apply.

Start each task with an observable failure. Rerun the same check after the change, include a control, and attach the result to the same run. For an interactive change, verify the relevant controls on a desktop and phone. For explicitly requested deep review, the verification skill calls for two independent reviewers per round, with a limit of three rounds. Availability, permissions and budget govern whether these checks can run.

## Resume in another session

> Read the refund story in CodeBook. Show the current station, last verified result, unanswered question and first missing check. Leave the story unchanged.

[Resume work](../skills/resume-work/SKILL.md) reads current status and the event trail. The optional `resume` field gives the next read, a reason, station, run, event cursor, active task IDs and evidence gaps. Use the full status when that field is absent. A new session reloads the guide. A session that still holds it can ask for changes since that revision.

Workers save tasks, results and next steps against a run. When a question pauses a run, the worker stops. A manager can decide delivery details. Only the addressed person can supply their decision. A factory settings question carries a factory ID even if it has no story. The manager checks the open question before recording your words. If somebody answered elsewhere, refresh the record. Once eligible, a new claim carries the answer. Other independent work can continue within the configured limits.

## Verify before release

> Check the refund story against the current commit. Show the evidence for each criterion, guardrails, rollout and measured usage. List gaps and leave all settings alone.

[Verify delivery](../skills/verify-delivery/SKILL.md) checks current evidence and required reviews. A green test does not establish a deployment. Ask for the merged commit, deployed version, environment and audience independently.

| Connection when enabled | What to inspect |
|---|---|
| MadeBook | The rules for the affected paths, current commit verdict and outstanding reviews. A required check that cannot run stays open. |
| FlagBook | The flag’s recorded uses, on, off and fallback results and the actual audience for that environment. Changing exposure needs separate authorization. |
| TokenFox | Watchlist, delivery receipt and measured usage per worker. Queued or unavailable measurements stay distinct from accepted reports and zero usage. |
| Skillboard | The assigned skill and released version. A pending edit has no effect on a worker’s existing brief. |

## Learn from the result

> In Learning, compare suggestions about testing the payer and account owner. Show what each one would change. Keep them pending.

[Review lessons](../skills/review-lessons/SKILL.md) checks evidence before recommending a destination. Open **Memory → Learning → Compare related suggestions** when similar titles appear. Up to three matches come from the latest 200 suggestions in the factory. Each decision affects one lesson. Review the underlying stories before generalizing.

Use a regression test for a recurring defect, an agent skill for a repeatable technique, factory memory for a shared fact or manager memory for a management preference. Drop advice that is wrong with a reason. People with factory access can read manager memory even though workers do not receive it in their briefs. Keep credentials and private conversation out of memory. Verify the next brief or test and check later comparable work for recurrence.

## OpenAgent and AgentSmith

The official CodeBook plugin uses the same repository as Codex and Claude Code. The AgentSmith integration lives in the `.agentsmith-plugin` directory. It loads the factory manager automatically and offers four additional skills on demand. For example, ask “Use codebook:resume-work to read the refund story and tell me which decision is still open.” The other names are `codebook:plan-story`, `codebook:verify-delivery` and `codebook:review-lessons`.

1. On **Plugins**, check the official CodeBook installation and connected account. On the agent’s **Plugins** tab, verify that CodeBook is on for the intended factory and workflow. The agent can use only its enabled tools and permissions.
2. Open the plugin or start a new run to check for updates. The host normally checks at most once an hour. An existing run retains its loaded version. Check the installed version for 0.69.2 or later before testing a handoff.
3. Ask for open personal decisions in chat. The agent presents one at a time. Check the factory, any workflow, and the proposed action before replying. A helper returns the question to its manager. Either kind of confirmed wait ends that claim. A new eligible claim reads the answer.
4. Each helper holds one station at a time. Use separate helpers for independent work. The host counts activity for the matching claim and avoids duplicating usage when it owns the TokenFox report. Verify delivery through the story and its receipts.

### Answer a question in OpenAgent

Ask the agent to check your personal inbox for a factory and workflow. With the official plugin, personal inbox reads and changes enabled for your own account, supported chats can show **Yes**, **No** and **Leave open** for a simple run question. Check the story, workflow and run before choosing. Yes and No each send one answer. Leave open dismisses the card and keeps the CodeBook question pending. Other decisions stay in chat.

When chat context is shortened, the host can refresh the last personal inbox. An interrupted or incomplete read gets one retry. An unavailable inbox means the answer is unknown. After a click the host checks access and the exact question again. A changed question needs a fresh card. If the receipt is uncertain, check the story history before doing anything else. A running supervisor picks up eligible work. Look for another claim on the same run to confirm that it actually resumed.

## Troubleshooting

- **A question looks stale.** Refresh the inbox for the same factory, workflow and identity. Check the question kind and ID. A notification can outlive an answer. Never post a second approval to recover a lost response.
- **Work stopped.** Check the manager version, event read time, dependency, pause, lease, budget and guardrails. An expired lease requires a fresh claim. Repeated empty attempts require investigation before retrying.
- **Reports are missing.** Check which client owns reporting and inspect the receipt. Use reconciliation only where offered. Keep missing counts unknown. Avoid replaying completion.
- **A lesson had no effect.** Check its destination and release status, then inspect a new brief. Compare future results with a control before judging its impact.
