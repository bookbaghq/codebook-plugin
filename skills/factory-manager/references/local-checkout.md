## Step 0: the code on this computer

Read once when establishing a repository checkout, or when its validation fails.

Before any research or station (once a session, and again when a check fails), the code must be on this computer and
git connected. This setup is not factory work: no story. Cloning and adding a remote need the person's yes; using the
folder this session is already in does not.

Where each repository is on this computer is the person's own and is kept by the CodeBook plugin on this computer only
(`~/.codebook/your-computer.json`), never by CodeBook: CodeBook's answers carry no folder. The plugin adds a note
"Build folders on this computer" to every `manager_brief` and `claim_work` answer, one line per repository of
`manager_brief.repositories` ("acme/payments: checkout_path "~/code/payments" (mode existing)"). Say one line each
("payments: ~/code/payments, connected."):
1. **No build folder, or one that moved** (the note says so and gives the exact question): ask the person with the
   AskUserQuestion tool, question "Build folder for <owner/name>?", header "Build folder", with the options the note
   lists (this session's folder when its `origin` is the repository, the saved folder, "Clone into ~/code", "Not now");
   they may type another folder under Other. The plugin saves the answer on this computer and tells you the line to
   confirm it with, for example "Thanks — the build folder for acme/payments is now ~/code/payments." Say that line.
   The person can also set it themselves: `/factory folder <owner/name> <path>` (`/factory folders` lists them).
   Never send a folder to CodeBook. Quote every path and address in a command (`"<checkout_path>"`, `"<clone_url>"`);
   `~` is the home folder and is not expanded inside quotes, so write a `~/…` path as `"$HOME/…"`.
2. **Check it**: the folder exists; `git -C "<checkout_path>" rev-parse --show-toplevel` works; `git -C
   "<checkout_path>" remote get-url origin` names that repository; `git -C "<checkout_path>" ls-remote origin HEAD`
   works (git is connected); then `git -C "<checkout_path>" fetch origin`.
3. **Missing** (or empty) → "Clone <clone_url> into <checkout_path>?"; on yes `git clone "<clone_url>" "<checkout_path>"`,
   and check again. **Not a git repository, or another `origin`** → say what is there and ask: another folder, or
   add the remote (`git -C "<checkout_path>" remote add origin "<clone_url>"`, only when it has no `origin`). **`ls-remote` refused** →
   say what git said; the person signs in to git or `gh` themselves. Never delete, move or overwrite a folder or
   remote.

"Not now" (or no plugin note at all, as in a host without the plugin): this session's folder is the checkout when its
`origin` is the repository, checked the same way; a station's run of a repository with no folder waits. From here on
**`checkout_path` is where the code is**, not wherever this session was opened: research, workers and worktrees use it
(`git -C "<checkout_path>"`, `cd "<checkout_path>"`), and worktrees go next to it, `"<checkout_path>-<n>"` (the story's
number).
