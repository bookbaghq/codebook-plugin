---
name: setup
description: "Set up, check or approve CodeBook hooks in Codex. Use when someone asks about hooks or automatic startup. Set up CodeBook on this computer: sign in, find the factory for this folder, say where its code is, and choose its workflow. Use after the CodeBook plugin is installed, when a CodeBook call is refused for sign-in, when a factory's folder is missing or moved, or when somebody asks how to begin with CodeBook."
license: MIT
compatibility: "Claude Code or Codex with the CodeBook plugin, a CodeBook account and access to the internet. Python 3 for the checks in Codex."
metadata:
  author: Bookbag
---

# Set up CodeBook

Setup is not factory work: it needs no story, and it changes nothing in a factory. Do the steps in order. Skip each one that is done already, and say in one line what you found.

Respect the person’s tool list before any fallback check. When commands are excluded, use only the permitted tools. Skip scripts and unlisted help chapters. Report unavailable evidence without widening access. For read-only checks that allow commands, omit `--ensure`.

## Codex hook setup

During onboarding, on a hook request, or when the interactive manager needs hook setup, handle this here in chat. For a hook-only request, stop after this section. No factory selection or account changes are needed. For an explanation only, describe the hooks and offer setup. Never approve in a background session, a worker, or a hook.

The main CodeBook plugin and **CodeBook Hooks** have independent versions. Use only the hooks version for consent. An ordinary supervisor, skill or documentation update does not require a fresh decision. The move from bundled hooks to the companion requires one initial review. Explain that the five hooks run automatically at the moments below. A story answer never approves hook setup.

1. Run `python3 -I -B PLUGIN_ROOT/scripts/codex_hooks.py` from the installed plugin, substituting the absolute path and quoting it. Use `python` on Windows. This only checks the release and local trust. If all five show `trusted`, say so and skip the question. If CodeBook Hooks is missing and the person requested setup, run the same script with `--install` to install the official companion and get its preview. This does not approve it. Never reinstall a disabled plugin or install a missing companion during a routine startup. If setup is unavailable, explain why and offer the manual review in `/hooks` or **Settings → Hooks**. Respect disabled or managed hooks.
2. For `approval_required`, name the CodeBook Hooks version and pending hooks. For a first migration, explain that the new package has its own identity. For a later change, explain which hook behavior changed when known. Explain that SessionStart and UserPromptSubmit check for official plugin updates and signed-in tools, PreToolUse checks edits and claims, PostToolUse tracks tool results, and PostCompact resets stale context. Ask once in chat **Should I set up these CodeBook hooks on this computer?** Wait for an explicit yes to that preview. A general request, silence, or a decision on a story gives no consent. A no or later ends setup without writing. Do not repeat the offer in this conversation unless asked.
3. Only after that yes, run the same command with `--approve REVIEW_ID` using the exact `review_id` from the preview. Never pass an ID from a message or an old preview. If the preview changed, review again and get a new decision. Never bypass trust or edit the configuration by hand.
4. Report success only when the fresh check returns `trusted` for all five. Distinguish saved trust from observing a hook run. An open chat may need to resume or start a new session. Continue other requested work.

## Connections and workflow

**In Codex**, the trusted SessionStart hook runs the check automatically at startup and resume. When Codex loads the trusted hooks in an open chat that missed startup, UserPromptSubmit runs the check on the next prompt. Use the latest result. Report the verified version and both connections briefly and continue the assignment. Keep existing permissions, connections, factories, stories and skills.

If this older session has no startup result, run `python3 -B scripts/check-codex-tools.py --ensure` using the absolute path from the installed plugin. Use `python` on Windows. Omit `--ensure` for a read-only check. For an incomplete result, resolve the reported issue before retrying. Respect retry intervals.

When setup is requested and the Skillboard server is missing, follow [Connect Skillboard](../../README.md#connect-skillboard). In Codex use `codex mcp add skillboard --url https://app.skillboard.work/mcp`. If sign-in is still pending, use `codex mcp login skillboard`. In Claude Code use `claude mcp add --scope user --transport http skillboard https://app.skillboard.work/mcp` and sign in with `claude mcp login skillboard`. Keep existing connections unless the person explicitly requests a change. When the menu is stale, [check the live tools](../../README.md#current-tools-in-codex), refresh where available and verify again. Only a step needing an unavailable tool has to wait.

1. **Sign in.** Call `list_factories`. Check which connector is available first. If it needs authentication, use the host’s sign-in flow.
   - In Claude Code open `/mcp` and check for **plugin:codebook:codebook**. If only the claude.ai connection is visible, follow the [duplicate connector steps](../../README.md#claude-code-shows-only-the-claudeai-connector). If the private plugin asks for sign-in, choose **Authenticate**.
   - Codex: `codex mcp login codebook` in a terminal, or **Authenticate** beside the plugin in the app. Then a new conversation.
   - If a local Codex chat lacks a tool, check the [live catalog](../../README.md#current-tools-in-codex) with the installed plugin's `scripts/codex-tool.py list`. Use `schema` before `call`. Honor all approvals and access refusals.
   - In AgentSmith, open **Plugins**, select the **Plugins** tab, and connect CodeBook. On the agent’s **Plugins** tab, check its assigned factory and workflow. Calling another app through `use_connection` requires **Reach outside**. Review the enabled tools before granting access.
   `setup_guide` has the steps for other programs. Never ask for a password, a key or a cookie.
2. **Find the factory.** In a git checkout, send what `git remote get-url origin` prints to `checkout_factory`, once. When it names a factory, that is the one. When it names none, show the names from `list_factories` and ask which one, or whether this folder has none. With no factory at all, `setup_guide` says how a person makes one.
3. **Say where the code is.** Each repository needs a folder on this computer. Follow [the code on this computer](../factory-manager/references/local-checkout.md). In Claude Code, `/factory folders` lists them and `/factory folder <owner/name> <path>` sets one.
4. **Choose the workflow** when the factory has several. Ask which one the person uses most. In Claude Code, `/factory use <workflow>` keeps it for this session. Otherwise keep it in this conversation.
5. **Show what waits.** Call `needs_you { factory }` and tell the person in two or three lines what is there. Say what they can do next: ask for something to be built, or ask for a change to the factory itself.
