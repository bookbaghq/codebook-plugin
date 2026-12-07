# Live nested-worker proof and push guard regression

Run this opt-in comparison on macOS with Node 24, Git, and an installed Claude Code CLI signed in to the account approved for the test. The recorded run used Claude Code 2.1.332 with `claude-sonnet-5-5`. The optional `CODEBOOK_SD16_CLAUDE` variable selects the Claude executable. `readiness` uses one model session, and `live` uses two model sessions in sequence, with a 16-turn manager limit and a five-minute process limit per session. Obtain permission for the account calls before running either mode. The default test suite does not call this harness.

From this repository, export the pinned [CodeBook app](https://github.com/bookbaghq/codebook-app) revision to a temporary folder and build it. Use an existing application repository with the pinned Git object available. The plugin repository must contain both historical plugin commits.

```sh
app_repository=/absolute/path/to/codebook-app
plugin_repository="$PWD"
app_revision=953a7a6850310c465cd0a62e26dd7b4964b15b6e
app_fixture=$(mktemp -d)
git -C "$app_repository" archive "$app_revision" | tar -x -C "$app_fixture"
printf '%s\n' "$app_revision" > "$app_fixture/.codebook-sd16-source"
(cd "$app_fixture" && npm ci --no-audit --no-fund)
(cd "$app_fixture/nextjs-app" && npm ci --no-audit --no-fund && NEXT_TELEMETRY_DISABLED=1 npm run build)
node test/live/live.mjs "$app_fixture" "$plugin_repository" readiness
node test/live/live.mjs "$app_fixture" "$plugin_repository" live > sd16-results.ndjson
```

The harness runs the pinned app against a fresh SQLite database with fake sign-in, a loopback pull request host, and two disposable Git repositories per arm. The isolated plugin configuration registers only the loopback CodeBook connector. The only outside service contacted by the live test is the existing Claude Code account. Retain the redacted NDJSON results and remove the disposable app build when finished.

- The manager starts the pinned plugin’s actual `factory-worker` agent from the manager checkout at A. The worker claims the fixture run, declares the sibling checkout, commits its untracked marker at B, pushes B, links a draft pull request through CodeBook, and requests native proof.
- The fixed plugin at `c0f250b14607d3e9083c6d6ebc1b07c8ee27b331` passes when the native seatbelt executor’s verified receipt identifies the clean sibling checkout and commit B, matching the independently queried pull request head and bare remote ref. A separate agent without a lease must successfully push to the unrelated repository during the active lease, then receive the guard’s refusal when it tries the held repository.
- The old plugin at `4091c68de9cd994746cf5fb3fff9a966583ab56b` must deny the unrelated push and either run proof at the manager’s commit A or return a typed checkout refusal. A general tool permission error does not count as the old-hook control failure.

The comparison exits successfully only when all three named live checks pass. Its NDJSON records the tool-call ancestry, bare refs, and redacted receipt metadata without emitting raw model text or credential values.

## Replay the recorded comparison

`node --test test/live/recorded-comparison.test.mjs` checks the observations from the two authorized native sessions documented in CodeBook story #16, run 2995, report 2110. The replay runs offline and makes no Claude account calls. It uses the test names emitted by the live runner so CodeBook can link the new proof to the same criteria.

The test pins the checksum of the included fixture. The fixture contains the original redacted capture's SHA-256 and selected fields for native task ancestry, receipt metadata, lease timing, and bare refs. The independently queried fixture pull request head and unique marker are recorded as one boolean by the original runner. Task identities are reduced to roles. The original native receipts apply to the historical fixture commits shown in the fixture. A signed replay receipt applies to the repository commit that runs this test.

## Self-fixing live check (story #130)

`self-fixing.mjs` checks that a tool problem met during a run becomes a fix story, gets fixed, and lets the first story finish. It is opt-in like the checks above: it needs a built CodeBook application that has self-fixing (story #128, `selfFixing.js`), Node 24, Git and an installed Claude Code CLI signed in to an approved account (`CODEBOOK_SF130_CLAUDE` selects the executable). It uses two model sessions (control, then live), 40 turns and ten minutes at most each. Get permission for the account calls first. The default test suite does not run it.

```sh
app=/absolute/path/to/a/disposable/copy/of/codebook-app   # no .env files; npm ci, then npm run build in nextjs-app
node test/live/self-fixing.mjs "$app" "$PWD" readiness    # starts the stack only: no model call
node test/live/self-fixing.mjs "$app" "$PWD" live > sf130-results.ndjson
```

The stack is the production build on free ports with a throwaway SQLite database, a stand-in sign-in, and two factories that both let the manager go alone, each working its own local Git repository (a GitHub-shaped remote served by a local transport): "Product" works `codebook-sf130/product` and "Tools" works the stand-in `codebook-sf130/tools`. The model is scripted: a nested `claude -p` manager session follows a fixed prompt.

The planted tool problem is that Product's repository has no proof recipe, so `request_proof` (and its milestone check) cannot run. The harness saves that recipe when the fix story reaches Done, standing in for a landed fix. No real tool bug, GitHub or production is involved.

- Control, run first: the plugin copy has the self-fixing lines removed from the manager skill and worker agent, and the manager may not call `manager_brief`. It must file no fix story, and the first story must not finish.
- Live: the Tools board gets exactly one fix story whose description says where it was found and links the first story, and whose first report holds the exact error text; the first story's card says it carries on or waits on that fix; the manager (through the worker agent) works the fix story to Done; the first story then reaches Done; no `ask_person`, `request_person` or `answer_question` call is made and `needs_you` is empty.

The NDJSON records each check as `live: ...` with pass or fail and exits successfully only when all seven pass. It holds tool names and outcomes but never fences or tokens. This harness was written without running the live check; the first run may need adjustments to the app's tool arguments.
