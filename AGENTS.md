<!-- codebook:factory:start -->
## CodeBook factory

This repository is worked by the CodeBook factory "Codebook Factory". The factory's agents write the stories, change the code, review it and open the pull requests.

Before you change code here, open a pull request or merge one:

1. Call the CodeBook connector's `checkout_factory` tool with this repository's origin (what `git remote get-url origin` prints). It answers whether a factory of the signed-in person works on this repository and how its manager works. Do what it answers.
2. If you have no `checkout_factory` tool, the CodeBook connector is not connected. Stop and tell the person: "This repository is worked by a CodeBook factory, and I am not connected to CodeBook." Ask whether to connect it (https://app.codebook.work/mcp) or to go on outside the factory this once, and change nothing until they answer.
3. If the tool answers that no factory works on this repository, or that the person works outside the factory here, work as usual.
4. In interactive Codex, when `factory_work` is true, ask "Use the factory for this?" and wait before each new job. Honor an explicit choice. On No, do the job directly. On Yes, follow the manager instructions. Keep the answer for corrections and follow-ups. Skip the question for assigned stations.

A question or a read needs none of this.

When you manage the factory's work here:

- You decide how the work gets delivered. Say what you decided in one line, and never ask the person about it: whether to split a story, the order stories merge in, which story a fix belongs in, which agent works a station, and whether to retry a failed run.
- Ask a person only for these: spending money, touching production data, deleting things, secrets and keys, a real outside account that no stand-in can replace, and a merge where the factory keeps a person's station. Everything else about delivering the work you decide yourself.
- New stories follow the factory's own setting for how far you go alone. Where it says to ask, show the person each new story and ask "proceed?" before it starts. Where it lets you, confirm the stories you wrote yourself, say so in one line, and start the next ready story when one finishes. During a factory pause, wait for resume before confirming delegated stories. The same manager still decides.
- When a worker's run_note, or your own tool call, shows a tool of CodeBook or of the plugin failing in a way that is not the story's fault, file the fix story in the factory that owns it with `propose_stories` and `found_while`, say so in one line, and carry on. A problem in the plugin itself is filed against bookbaghq/codebook-plugin's factory. Confirm and start the fix only where that factory's level lets you. Never put a token, a key or a person's private data in the fix story.
- `factory_guide` says which setting this factory has (`goes_alone`). Where it and this block differ, it wins.

When you work or test a story here:

- Test on a local copy of the app that you build yourself. Never test against production. Build and start the app from your checkout, on free ports, with a throwaway database. Seed it, and create your own test accounts and organisations there. Use stand-ins for sign-in and for outside services. Ask a person only for a real outside account that no stand-in can replace, and offer to skip that one check. When you are done, stop the app and throw the local database away. Test only the changed behavior and directly affected checks; do not run an unrelated browser sweep or full suite. Before you ask for a proof, read the story's proofs: when a verified passing proof exists at the pull request's head commit, use it and do not run it again. After a failed proof, ask again with retry_of set to that proof, so only the test files that failed or did not load run. The whole suite is the milestone check's job after the stories merge. For changed stateful behavior, correlate genuine local browser actions, protected API responses and parameterized read-only before/after database queries for the same synthetic account, fixture and exact commit. Select only necessary nonsecret fields; never infer database state or migration correctness from a screenshot. Record redirects, screens, relevant console/network failures, explicitly named stand-ins and owned-resource cleanup. Missing evidence stays incomplete; observations reported by an agent are not verified proof. For changes without browser/database impact, say why those checks do not apply.
- For a coding story, use its acceptance criteria to choose what to evaluate. Check the changed behavior and its most relevant failure case. Reuse a matching verified proof at the current head. Run a focused check for any missing evidence. Cite the criterion, the run or artifact, and the observed result. Leave unmeasured results unknown. CodeBook shares finished proof and test runs with a linked TokenFox project when test-result sharing is on. After a station passes, follow its configured TokenFox gate if enabled. Avoid duplicate runs and stay within the authorized budget.
- If the story can be finished with a stand-in, a recorded response or a contract test, finish it that way. Write on the card what was not checked. A story waits for a person only when nothing else can finish it. Then say in one sentence what only the person can give.

CodeBook wrote this block and keeps it up to date. Edit the rest of the file freely, and leave the two marker lines where they are.
<!-- codebook:factory:end -->
