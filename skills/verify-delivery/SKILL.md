---
name: verify-delivery
description: "Check whether a CodeBook story is ready to ship or has shipped. Verify criteria, MadeBook guardrails, FlagBook exposure and TokenFox reporting."
license: MIT
compatibility: "A CodeBook-connected session with access to the relevant factory."
metadata:
  author: Bookbag
---

# Verify delivery

Honor an explicit opt-out and leave the factory alone. For a new coding job follow the [factory manager](../factory-manager/SKILL.md) first. Reuse the person’s choice for this job. Respect tool restrictions, live permissions and read-only requests throughout.

1. Read `factory_guide`, `story_status` and the review and plugins chapters with `codebook_skill`. Match the approved scope, paths and current head. Map each criterion to a result on that commit. Show missing evidence, failed checks and outstanding independent or human review separately. A task tick proves no criterion.
2. Check MadeBook rules and current verdict where configured. During station work recheck governance on claim, declaration, heartbeat and before publication. A missing required service, changed head or hold leaves publication blocked. Never substitute self-review for independent review.
3. Where FlagBook is enabled, verify the workflow, flag, registered locations and on, off and fallback behavior. Check the effective audience for the exact environment and target. A merge changes no audience by itself. Require authorization for an audience change and read it back afterward.
4. Check TokenFox settings, Watchlist and delivery receipts. Distinguish queued, accepted, refused, retrying and unknown. Report actual native usage by worker only. If offered, use `tokenfox_reconciliation` to inspect gaps. Never resubmit an uncertain completion or duplicate an automatic report. Leave recovery to an explicitly authorized operation.
5. Report criterion, check, evidence and gap. List station completion, merge SHA, deployment, audience and measurement separately with a source for each. Give the smallest next check. A verification request alone authorizes no write or release.
