---
name: plan-story
description: "Plan a CodeBook story with the user, clarify intent, write observable acceptance criteria and stop for requested review before starting."
license: MIT
compatibility: "A CodeBook-connected session with access to the relevant factory."
metadata:
  author: Bookbag
---

# Plan story

Honor an explicit opt-out and leave the factory alone. For a new coding job follow the [factory manager](../factory-manager/SKILL.md) first. Reuse the person’s choice for this job. Respect tool restrictions, live permissions and read-only requests throughout.

1. Read the current `factory_guide` and the stories chapter with `codebook_skill`. Check standing decisions. Use `search_stories` for the request, including stopped and blocked work. Open relevant facts with `factory_memory`. Verify them against the checkout. Continue a matching story without duplicating it.
2. Identify who is affected, what fails today, one example and the result they should see. Resolve technical details from evidence. Ask only the first missing product decision, in the host question tool if available, otherwise in chat. Offer concrete choices and allow a different answer. Wait for it before asking another. For example, when a payer and account owner differ, who receives the refund receipt?
3. Before drafting a large plan, challenge assumptions. Identify the user and frequency, ask for an example of the cost today, agree on what success means and what is excluded. Ask the next question only if its answer changes scope or acceptance. Keep a compact requirements record with the request, decisions, open questions and evidence. When authorized, keep these on the CodeBook proposal and story descriptions. Separate independently verifiable work into ordered stories in one work order. Show the work order link, ask for feedback on individual criteria and read the current item before editing. Preserve unrelated changes. Repeat until the requested review is complete.
4. Describe the outcome, exclusions, affected repositories, dependencies and risks. For each criterion specify a setup, action, observable result and a failure case. Include a control that should stay unchanged. Identify who verifies it and what evidence is needed. Check the plugins chapter for required guardrails, flag coverage and reporting.
5. Show the plan. For a read-only plan stop here. When authorized to save, use the workflow’s planning instructions and `propose_stories` for new work. Return the reference and current state. Keep the proposal in the Backlog for requested review. Confirm or start only when authorized and eligible. After an uncertain response find the existing record before considering a retry.
