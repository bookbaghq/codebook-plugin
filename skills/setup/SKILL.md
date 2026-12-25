---
name: setup
description: "Set up CodeBook on this computer: sign in, find the factory for this folder, say where its code is, and choose its workflow. Use after the CodeBook plugin is installed, when a CodeBook call is refused for sign-in, when a factory's folder is missing or moved, or when somebody asks how to begin with CodeBook."
---

# Set up CodeBook

Setup is not factory work: it needs no story, and it changes nothing in a factory. Do the steps in order. Skip each one that is done already, and say in one line what you found.

1. **Sign in.** Call `list_factories`. When the tools are missing or the call is refused, the connector is not signed in, and only the person can do that:
   - Claude Code: `/mcp`, choose **codebook**, then **Authenticate**.
   - Codex: `codex mcp login codebook` in a terminal, or **Authenticate** beside the plugin in the app. Then a new conversation.
   - AgentSmith: the CodeBook app of the agent's factory, under **Apps**.
   `setup_guide` has the steps for other programs. Never ask for a password, a key or a cookie.
2. **Find the factory.** In a git checkout, send what `git remote get-url origin` prints to `checkout_factory`, once. When it names a factory, that is the one. When it names none, show the names from `list_factories` and ask which one, or whether this folder has none. With no factory at all, `setup_guide` says how a person makes one.
3. **Say where the code is.** Each repository needs a folder on this computer. Follow [the code on this computer](../factory-manager/references/local-checkout.md). In Claude Code, `/factory folders` lists them and `/factory folder <owner/name> <path>` sets one.
4. **Choose the workflow** when the factory has several. Ask which one the person uses most. In Claude Code, `/factory use <workflow>` keeps it for this session. Otherwise keep it in this conversation.
5. **Codex only: let the plugin's hooks run.** They say when a folder belongs to a factory, and bring what changed with every story. Codex leaves them out until the person has read them: `/hooks` in the terminal, **Settings › Hooks** in the app. Without them everything works, and you send `workflow` and `since` yourself.
6. **Show what waits.** Call `needs_you { factory }` and tell the person in two or three lines what is there. Say what they can do next: ask for something to be built, or ask for a change to the factory itself.
