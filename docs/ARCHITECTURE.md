# How the plugin is built

CodeBook keeps the factory. Claude Code, Codex or AgentSmith does the work. This plugin joins the two, and it is one package for all three.

It follows one idea: **the plugin holds no copy of the factory and no manual for CodeBook.** Both come from CodeBook, when they are needed. So nobody has to release the plugin when a factory or CodeBook changes.

| What | Where it comes from |
|---|---|
| What a factory is now: stations, agents and their skills, memory, lessons, settings, connections | `factory_guide`, and again with every story |
| How to use CodeBook: stories, claims, reviews, memory, events, apps, changing the factory | `codebook_skill`, one chapter at a time |
| Which tools there are | the connector's own list |
| What is different in one program, and what CodeBook cannot know about this computer | this package |

## The six phases

| | Phase | What happens | Claude Code | Codex | AgentSmith |
|---|---|---|---|---|---|
| 1 | **Set up** | Once per computer: sign in, find the factory, say where the code is. No program tells a plugin that it was installed, so the first session is the sign: nothing is stored yet. | a line on the screen, `hooks/phases/setup.ts` | a line to the model, `codex/hook.mjs` | the store page of the app |
| 2 | **Decide** | "Use the factory for this?", once per job. The plugin asks when the folder belongs to a factory. The model asks when it thinks the factory fits. | `decide.ts` | the note at the start | the agent has its factory |
| 3 | **Find** | Which factory works on this repository. Only the host and `owner/name` are sent. | `repository.ts` | the model calls `checkout_factory` | given by the app |
| 4 | **Choose** | "Which workflow is this for?", when there are several. The answer goes with every call after that. | `choose.ts`, `/factory use` | after the first read of a workflow | given by the app |
| 5 | **Load** | The whole guide once. Then, with every story, only what changed. | `load.ts` | `codex/hook.mjs` | `.agentsmith-plugin/before-call.mjs` |
| 6 | **Work** | Claim, do, complete. Leases, build folders, usage, and the guard on pushes. | `work.ts`, `guard/`, `usage/` | the skill, `scripts/` | `after-call.mjs`, `runs.mjs` |

Phase 1 has the skill `setup`. Phases 2 to 6 have `factory-manager`. Changing the factory itself is not a phase: it has its own skill, `change-factory`.

## Every story starts from the factory as it is now

CodeBook answers each guide with a `revision`: one mark for each part of the factory. The plugin remembers it for the conversation, and sends it as `since` with every call that begins a story:

    next_work { factory, workflow, since }
      -> { work, guide: { changed: ["agents", "memory"], agents, memory, changes, revision } }

- Nothing changed: the answer says so in a few words.
- Something changed: only those parts come, and they replace what the model had.
- The conversation was shortened, so the model no longer has what it read: the plugin forgets the revision, and the next call brings the whole guide.
- A helper that works one claimed run gets none of this. Its brief is frozen for that run.

`codex/shared/calls.mjs` decides what is added. It is one file for all three programs.

A model that writes `workflow` or `since` itself is never overruled.

## The folders

| Folder | What it has |
|---|---|
| `skills/` | `setup`, `factory-manager`, `change-factory`: when to do what. The how is in CodeBook's chapters. `factory-manager/references/` has only what is about this computer: the code, and testing on a copy. |
| `agents/` | `factory-worker` works one station. `governance-reviewer` only reads. |
| `hooks/shared/` | Plain JavaScript with no engine under it, for all three: what to add to a call, the questions word for word, the notes beside CodeBook's answers. |
| `hooks/` | Claude Code only. `register.tsx` connects events and has no logic of its own. `phases/` as above, `command.ts` is `/factory`, `pane/` the Factory pane, `guard/` the guard on pushes, `usage/` what a station used, `computer/` this computer's settings, `connector/` the calls to CodeBook. |
| `codex/`, `.codex-plugin/`, `.agents/plugins/` | Codex only: its hook, its manifest, its marketplace. |
| `.agentsmith-plugin/` | AgentSmith only: its hooks and what its agents are told. |
| `scripts/` | The local Codex manager, for work that goes on without a conversation. |

## What each program lets a plugin do

- **Claude Code** has the most: a pane, a command, questions, and changing any call before it goes.
- **Codex** starts a program for each event. A plugin may change a call only by also allowing it. So the hook changes the two reads, `factory_guide` and `next_work`, and never a call that writes: the model sends `workflow` and `since` there itself. Codex leaves a plugin's hooks out until the person has looked at them. Then the skill does the same by words.
  The manifest is `.codex-plugin/plugin.json`. Codex 0.150 also reads a `plugin.json` at the top of a package, takes it before this one, and leaves its hooks out without a word. So there is none.
- **AgentSmith** gives the plugin the factory and workflow of the agent, and says with `PostCompact` when a conversation was shortened. It loads a tool when the agent needs it, so the plugin lists none.

## Rules for a change here

1. Something every program needs goes into `codex/shared/`, with exports in `hooks/shared/`, or better: into CodeBook.
2. How to use CodeBook goes into a chapter in CodeBook, never into a skill here.
3. A hook adds, notes or asks. It never decides about a story.
4. What the plugin keeps on a computer has no conversation, no code and no key in it.
5. CodeBook first, then the plugin: a new argument must be known to the live CodeBook before a plugin sends it. AgentSmith reads this repository by itself, so a new version on `main` is a release there.


## Codex hook releases

Codex fingerprints the plugin containing each hook. The marketplace publishes CodeBook from the repository root and CodeBook Hooks from `codex/`. The main manifest points to an empty hook declaration so Codex does not discover the Claude hooks. Only the companion declares Codex hooks.

Keep the companion self-contained. Its startup process uses a read-only catalog client, and its shared JavaScript lives inside the package. Never load an executable from the separately updated main plugin in a hook. Keep tests, support scripts, changelogs and skill text outside the companion. For an ordinary release, bump the two main versions together and leave the companion untouched. When the hook runtime changes, also bump `codex/.codex-plugin/plugin.json`. Codex then asks for a fresh review. Setup verifies the installed files against the published hook tree and binds the decision to that tree and the pending Codex fingerprints.

Run `node --test test/codex.mjs` with Codex installed to test a main upgrade and a changed companion in a disposable profile.
