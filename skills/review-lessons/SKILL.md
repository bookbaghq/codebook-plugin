---
name: review-lessons
description: "Review CodeBook learning, compare related suggestions and decide where a verified lesson belongs, with human review for changes."
license: MIT
compatibility: "A CodeBook-connected session with access to the relevant factory."
metadata:
  author: Bookbag
---

# Review lessons

Honor an explicit opt-out and leave the factory alone. For a new coding job follow the [factory manager](../factory-manager/SKILL.md) first. Reuse the person’s choice for this job. Respect tool restrictions, live permissions and read-only requests throughout.

1. Read `factory_guide`, the memory chapter with `codebook_skill` and `lessons`. Inspect the source story, correction history and current instructions. Compare any `related` IDs with the same factory’s pending list. Similar titles may describe opposite advice. Check the underlying behavior and distinguish a defect caught by QA from one QA caused.
2. Explain the failure, a narrowly targeted change and a comparable control. Check existing facts with `factory_memory`. Leave uncertain suggestions pending. A request for analysis alone changes nothing.
3. Only when authorized use `decide_lesson` separately for each reviewed ID. Use `code` for a preventive fix story, `skill` for one agent’s procedure, `every_agent` for a shared fact, `manager` for a management preference or `nowhere` with a reason. Manager memory stays out of worker briefs but people with factory access can read it. Never store secrets or raw conversations.
4. For a disputed rule, test a compliant case, an ambiguous case, a conflicting instruction and a benign exception against the same version. Keep expected outcomes separate from observations. Record passes, failures and missing trials separately. Use the factory’s trial tools only when available and authorized. Never turn a recurring suggestion into a blocking rule without approval and a regression check.
5. Verify the destination and any approval or Skillboard release state. A submitted skill change can still await review. Check a subsequent fresh brief after release. Active workers retain their original brief. Look for the same failure on comparable later work and report missing observations explicitly.
