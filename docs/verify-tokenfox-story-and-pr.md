# Check a story and its merged PR in TokenFox

The story and pull request can show the same tokens. The workspace counts them once.
Have the completed story’s ID, repository and merged PR number handy.

## Find the two charts

1. In the linked workspace, open **Costs** → **Cost and token reports**.
2. Choose **Tokens** and a time range covering the work, completion and merge.
3. Under **User stories**, search by story ID or title.
4. Select the matching row. Search alone totals all matches. The chart title should change to your item.
5. Under **Merged PRs**, search by PR number and select the row for the right repository.

For a positive count, switch from **Over time** to **By type** to see available
categories such as **Input**, **Read from cache**, **Written to cache**, **Output**
and **Reasoning**. Use the displayed total because raw counters can overlap.

## Check each agent

1. In either report, open **Filters** and set **Agent** to **Codex**.
2. Select the row again to see that agent’s count.
3. Switch to **Claude Code** and reselect the row. Changing filters clears the selection.
4. Repeat in the other report with the same time range.

Clear filters before checking **Usage coverage** → **Missing usage**. This shows
items with no linked reading. Return to **All items** to include measured work.

| What you see | Meaning | What happens next | What to do |
| --- | --- | --- | --- |
| A count after delivery | Linked usage | Later readings can update it | Compare charts |
| Host reports waiting | Reading queued | Automatic retry | Check again later |
| **Unlinked** or **No linked usage** | Unknown here | A linked reading can fill the gap | Check the link |
| `0` | Measured zero | Counts as measured | Keep the zero |
| Agent or item disappears | No matching session | Expected for an unused agent | Clear filters to confirm |
| No results | Work may be outside the range | Items appear as reported | Check dates, completion and merge |
| Earlier count after a stop | Possibly partial | Final total may stay unknown | Check the host |
| Delivery expired or refused | Reading failed | Retries stop | Tell the factory manager |

A delay means the host has a measurement to send. An unmeasured step stays unknown,
even if other steps show counts. Never enter or estimate missing tokens.

A merge alone doesn’t link a PR to a story. If several PRs share a story, each
needs its own session link. Check the story for the whole.

## After an interruption

With [0.49.0 recovery](../README.md#recovery-after-a-stop-or-restart) on a monitored
v2 claim with `native_usage_version: 1`, the host can deliver confirmed usage even
after the claim expires. It cannot finish the station on that expired claim.
An unfinished request stays out. Older clients may report only at completion.

**Example with invented counts.** Codex reports 10 tokens, then 20 before a stop.
Each attempt has a running total. The 20 replaces the 10. Replaying 20 adds
nothing. Claude Code finishes in a new attempt with 30. With one linked PR and
no other work in the period, the story shows **50**, the PR **50** and the
workspace **50**.

Check **Total tokens** under **Tokens and completed work** on the workspace’s
**Costs** page with the same range and filters cleared. Other work can raise
that total. Never add the story and PR figures together.

## When to stop waiting

Retries can back off to hourly within a 31-day delivery window. In Claude Code,
`/factory status` shows **Usage waiting to send** or **Usage measurements expired or refused**.
In Codex, check [supervisor status](codex-local-manager.md#station-usage)
under `usage_pending` or the interactive reporter’s `pending` count.
Tell the factory manager if a reading is marked `unavailable` or the window passes.

This check covers automatic factory reporting only. It excludes manual imports,
test traffic and work outside the factory.
