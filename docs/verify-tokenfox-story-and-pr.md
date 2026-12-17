# Check a story and its merged PR in TokenFox

Your story and its pull request can show the same tokens. The workspace counts them once.
Have the completed story’s ID, repository and merged PR number handy.

## Find the two charts

1. In the linked workspace, open **Costs** → **Cost and token reports**.
2. Choose **Tokens** and a time range covering the work, completion and merge.
3. Under **User stories**, search by story ID or title.
4. Select the matching row. Search alone totals all matches. Check that the chart title names your story.
5. Under **Merged PRs**, search by PR number and select the row for the right repository.

For a positive count, switch from **Over time** to **By type** to see available
categories such as **Input**, **Read from cache**, **Written to cache**, **Output**
and **Reasoning**. Use the displayed total because raw counters can overlap.

## Check more than one PR on a story

After all merges arrive, search by repository and select each PR separately. Compare the chart
with the runs that recorded that PR. Work with no single verified PR, such as planning or an
interrupted attempt before publication, can remain on the story alone. When a second PR merges,
refresh the first chart. Its earlier single-PR match can narrow to the runs explicitly linked
to it. Count the story once when comparing overall usage.

## Check each agent

1. In either report, open **Filters** and set **Agent** to **Codex**.
2. Select the row again to see that agent’s count.
3. Switch to **Claude Code** and reselect the row. Changing filters clears the selection.
4. Repeat in the other report with the same time range.

## Check for gaps

If filters are active, choose **Clear** in **Filters**. Set **Usage coverage** to
**Missing usage** to find items with no linked reading. Return to **All items**
to see measured work, including partial counts.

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

Check the host to confirm a delay. The chart alone cannot tell you whether a
reading is waiting to send. An unmeasured step stays unknown. Only a measured
zero means no tokens were used. Never enter or estimate missing tokens.

A merged PR can be missing its story link. If several PRs share a story, each
needs its own session link. Use the story to check the full count.

## Check helper costs

With plugin 0.50.1, start the helpers in the monitored lead’s loop and let them finish
before the lead completes. Have the publishing worker record the exact PR URL as a
pull_request artifact. After delivery, select **Cost** and filter by estimated prices.
Search for the completed story and then the merged PR. The lead’s session includes its helpers.
The session model identifies the lead. Each supported model contributes its own request prices.
See [pricing and coverage](../README.md#helper-usage-and-subscription-estimates).

## After an interruption

With [0.49.0 recovery](../README.md#recovery-after-a-stop-or-restart) on a monitored
v2 claim with `native_usage_version: 1`, the host can deliver confirmed usage even
after the claim expires. It cannot finish the station on that expired claim.
A request still in flight is excluded. A replacement worker starts a separate attempt.
Older clients may report only at completion, leaving interrupted work unknown.

**Example with invented counts.** Codex reports 10 tokens, then 20 before a stop.
Each attempt has a running total. The second reading replaces the first. Replaying
20 adds nothing. Claude Code finishes in a new attempt with 30. With one linked PR and
no other work in the period, the story shows **50**, the PR **50** and the
workspace **50**.

In the workspace, open **Costs** → **Spend and forecast**. Check **Total tokens**
under **Tokens and completed work** with the same range and filters cleared.
Other work can raise that total. Never add the story and PR figures together.

## When to stop waiting

Retries can back off to hourly within a 31-day delivery window. In Claude Code,
`/factory status` shows **Usage waiting to send** or **Usage measurements expired or refused**.
In Codex, check [supervisor status](codex-local-manager.md#station-usage)
under `usage_pending` or look for `pending` in the sync output of the
[interactive reporter](codex-local-manager.md#interactive-codex-usage).
Tell the factory manager if a reading is marked `unavailable` or the window passes.

This check covers automatic factory reporting only. It excludes manual imports,
test traffic and work outside the factory.
