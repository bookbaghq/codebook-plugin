---
name: change-factory
description: "Change how a CodeBook factory works: its workflows, columns, stations, agents and their skills, instructions, what a station must produce, where a story goes next, handoffs, plugins and settings. Use when somebody asks to add, change, move or switch something in the factory itself, not when they ask for something to be built."
license: MIT
compatibility: "Claude Code, Codex or OpenAgent with the CodeBook plugin, a CodeBook account and access to the internet."
metadata:
  author: Bookbag
---

# Change the factory

Respect the person’s tool list before any fallback check. When commands are excluded, use only the permitted tools. Skip scripts and unlisted help chapters. Report unavailable evidence without widening access. For read-only checks that allow commands, omit `--ensure`.

In local Codex, use the automatic CodeBook and Skillboard startup result. Follow the [setup instructions](../setup/SKILL.md) if the result is missing or incomplete. Continue the assignment with the available tools.

How to change a factory comes from CodeBook, so it is always as new as the factory.

1. Know which factory and which workflow. With several workflows ask **"Which workflow is this for?"**, unless the person said it.
2. Call `codebook_skill { chapter: "change" }` and follow it. It has the order, the tool for each thing, how to change a station or add one with its agent, and what only a person can do on the website.
3. Read the workflow as it is now: `factory_guide { factory, workflow }`, and `factory_guide { factory, workflow, station }` for each station you will touch.
4. Say in one or two sentences what will be different. Then make the call. It asks for the owner's yes: ask in this chat, pass their exact words to `answer_question`, and go on from its result.
5. Read it again. `changed` and `changes` say what is different now. Tell the person, and from when it counts: a run that was claimed already keeps its brief.

"Use the factory for this?" is not asked here: this is about the factory itself, and it needs no story. A change to the code of a product is another thing: use the factory-manager skill for that.

Settings of this computer are not in CodeBook, and no tool changes them. Offer the command: `/factory computer` for how many runs go at once here, `/factory folder` for where a repository's code is.
