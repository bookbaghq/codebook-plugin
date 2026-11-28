# Changelog

What changed in the CodeBook plugin, newest first. A change listed under "Unreleased" is in this package's source and
not yet in a released version.

## Unreleased

### Delegated checks run tests that need installed dependencies (SD-297)

- A check the manager approved under the owner's delegation now runs in a repository whose tests need its installed
  dependencies. When the run's worktree has `node_modules` beside a committed `package-lock.json`, the plugin's fixed
  preparer accepts it only as the set npm recorded for exactly that lockfile (npm's install record must name every
  package of the lockfile with the same version, source and integrity and nothing else, and each package's manifest
  must carry that version). The check reads that folder in place, read-only. Entries in it that are not packages of
  the lockfile are hidden from the check. This shows which packages are installed; it does not hash their files
  against the registry.
- The tracked files the check runs are still exactly the pinned commit, copied out of Git into a scratch folder.
  Folders Git ignores, such as `log/` or a local database, no longer refuse a delegated check and cannot be read by it.
- A changed tracked file, or an untracked file Git does not ignore, now ends a prepared delegated check before it
  starts, and the proof says which file. Before, only the checked-out commit was compared on this path.
- Installed dependencies that are not the lockfile's, or cannot be shown to be, end the proof with an error that names
  the reason and the package, in place of "Delegated proof requires a supported native sandbox, clean exact checkout
  and bounded loopback check without setup or baseline." Nothing is left waiting in that case.
- Unchanged: with nothing installed in the worktree, packages are rebuilt from the local npm cache and a missing
  archive leaves the proof waiting; the box reads no home folder, no credentials and no `.git`, and reaches this
  computer only. The ordinary, person-approved proof box is not touched. No CodeBook server change is needed.

### Fixed

- The recipe's `test` step exited 1 on every story: `test/support/locked-proof-native.mjs` copied a fixed list of
  hooks that no longer covered what `hooks/proof.ts` imports (`browser-proof`, `native-locked-witness`,
  `locked-witness-fixture`), so it stopped with `ERR_MODULE_NOT_FOUND` after the other tests had passed. It now loads
  a hook with whatever it imports (`test/support/native-hooks.mjs`). Two expectations in that fixture had gone stale
  while it could not run and are corrected: the queue read carries the computer's capabilities, and a checkout with
  its own `node_modules` is now the installed-dependency path, covered by
  `test/support/delegated-installed-native.mjs`.
- With the imports mended the step still exited 1 inside a proof: macOS applies no second sandbox inside one that
  already limits files, and a proof runs the `test` step in the plugin's own box, so the fixtures that use the real
  sandbox could not start theirs. There they now run the plugin's own part for real (the clean-checkout test, the
  staged source, the dependency check) and read the profile the hook writes for the sandbox instead of applying it;
  a `NOTE` line in the output says which happened. Outside a box they apply the sandbox and observe what the operating
  system refuses, as before.
