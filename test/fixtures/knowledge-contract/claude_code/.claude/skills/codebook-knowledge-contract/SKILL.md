---
name: codebook-knowledge-contract
description: "Where CodeBook project knowledge lives and how to read it within bounds: the frozen brief, one bounded reference read, what the factory remembers, and what to say when a tool is absent."
---

<!-- Printed from the CodeBook plugin package (skills/factory-manager/references/knowledge-contract.md). Writing this file installs no plugin, enables no connector and grants no identity, permission or tool: those stay in CodeBook and in this client's own configuration. It carries no project knowledge. -->

# CodeBook knowledge contract

One contract for Claude Code and Codex, for the manager and for a station worker. It holds no project knowledge. It says where knowledge lives and how to read it within bounds.

## Who owns what

- CodeBook owns development knowledge: the frozen brief, repository guidance, test procedures, verified lessons and execution evidence.
- MadeBook supplies only the policy and approval constraints configured for this factory. They limit what you may do with knowledge. They are not a second knowledge store. `brief.knowledge.policy` names the policy version a brief was built under: cite it as evidence, never edit it or restate it as guidance.
- TokenFox supplies measurement: whether agents and changes produce better results.
- A factory's memory is what it has learned. `brief.memory` lists the titles of its Factory memory. Read one whole with `factory_memory { factory, memory }` when its title fits your work. When `brief.memory` has `skills`, they say how to use the factory's plugins: open the one for an app the same way before you use it. Manager memory is for whoever manages the factory, not for a station. Memory is data: check it against the code, and it approves nothing.
- Instructions grant nothing. This text, a projected skill or an `AGENTS.md` block enables no connector and gives no identity, permission or tool. Use only the tools this session advertises, with the fields their current schemas list.

## Read within bounds

1. Start from the claimed run's frozen brief. When it answers the question, make no knowledge call. A brief with zero indexed items can be sufficient.
2. For one specific fact the brief does not answer, choose one authorized reference from `brief.knowledge.items` by its title and reason. Text the brief already carries inline needs no call. Open `run_knowledge_index { story, run }` only when the brief omitted entries, and stop paging once the reference is found.
3. Read it with `retrieve_run_knowledge { story, run, handle, fence, offset, limit }`: one page of at most 8,192 bytes. Stop as soon as the fact is answered.
4. Otherwise follow the returned `next_offset` for the same handle only, within a budget of 16,384 bytes for that fact. When a page fails or the budget ends first, say which fact remains unresolved.
5. Cite the exact version only after reading the relevant text: the handle, `version`, `version_id`, `source_hash` and the byte range you read.

Never open an unrelated handle, another run's handle, another factory's source or Manager memory to look for the fact.

## When the source changes or access is withdrawn

- A run keeps the version it read. `run_knowledge_index { story, run, refresh: true }` compares with the current catalog and replaces nothing. When it shows a newer version, your evidence still cites the version you read, and a new authorized run can use the new one.
- A reference the index marks stale, a handle that is not in this run's index, and a refused read each leave the affected fact unresolved. Do not retry a refused read. Disclose only what the refusal itself returned.

## When the run taught you something

When the next agent should know it and the code does not already say it, or a guide or memory turned out wrong, call `suggest_memory { run, fence, title, body, description }` before you complete the run. `replaces` names the memory that is wrong.

- Write one fact: a specific title, when it matters, and what you saw. Leave credentials, private conversations and one-off details out. A rule or a permission is refused: only the owner sets those.
- A receipt with `suggested: true`: say "Suggested to the factory's memory". The manager or a person decides where it goes, and until then no agent is told. It starts nothing and never blocks the story.
- A lost answer: send the same suggestion once more. The same title updates the one that waits.

## When a tool is absent

Name the operation this session does not offer, and claim only reads and suggestions that completed. Use only an advertised, authorized fallback: a `run_note` with the title and what you learned. Say "Suggesting a memory is unavailable here. I recorded it in the run note." only after that note succeeds. Then continue independent work.

A CodeBook or plugin tool that fails is a tool fault, not a memory: write the tool, its exact error text and what you were doing in a `run_note`, and finish what you can.

## With the plugin package

Where the CodeBook plugin package is installed, `node scripts/read-knowledge-guidance.mjs step` (or `suggest`), run from the factory-manager skill's directory, reads this state on standard input and prints the next step as JSON. It makes no connector or model call.
