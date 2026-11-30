// Loads a production hook for a plain Node test: the hook and every hook it imports, with their types stripped.
// The list is read from the imports themselves, so a hook that gains an import does not break the tests that load it.
import { readFile, writeFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * The system sandbox as these tests can use it here. macOS applies no second sandbox inside one that already limits
 * files, and the recipe's `test` step itself runs inside the plugin's proof box. There the sandbox is a stand-in: the
 * command inside runs without it. Each profile the hook asks for is kept in `profiles`, with the command it was for,
 * for the test to read (always, also where the sandbox is applied). So
 * what the plugin's own code does (the clean-checkout test, the staged source, the dependency check, the profile it
 * writes) is exercised everywhere; what the operating system then enforces is only observed where `applies` is true.
 * `exec(argv, cwd, timeoutMs)` runs a real process and answers { exitCode, stdout, stderr }.
 */
export async function systemSandbox(exec) {
  const bin = '/usr/bin/sandbox-exec'
  const applies = process.platform !== 'darwin' || (await exec([bin, '-p', '(version 1)(allow default)', '/usr/bin/true'])).exitCode === 0
  const profiles = []
  console.error(applies
    ? 'NOTE the system sandbox is applied in these observations.'
    : 'NOTE no second system sandbox can be applied inside this one: its profiles are read, not enforced, in these observations.')
  return {
    applies,
    profiles,
    run: async (argv, cwd, timeoutMs) => {
      const boxed = argv[0] === bin && argv[1] === '-p'
      if (boxed) profiles.push({ profile: argv[2], argv: argv.slice(3) })
      if (!boxed || applies) return exec(argv, cwd, timeoutMs)
      // The hook's own question whether this computer has a sandbox: it has, one level up.
      if (argv.at(-1) === '/usr/bin/true') return { exitCode: 0, stdout: '', stderr: '' }
      return exec(argv.slice(3), cwd, timeoutMs)
    }
  }
}

/** The folders a Seatbelt profile lets a command read, as the hook wrote them. */
export function readableIn(profile) {
  const line = profile.split('\n').find((one) => one.startsWith('(allow file-read* ')) ?? ''
  return [...line.matchAll(/\(subpath "((?:[^"\\]|\\.)*)"\)/g)].map((found) => found[1].replace(/\\(.)/g, '$1'))
}

/** Writes `hooks/<name>.ts` and what it imports into `into` as .mjs files, and imports the first. */
export async function loadHook(root, into, name) {
  const done = new Set()
  const waiting = [name]
  while (waiting.length) {
    const next = waiting.pop()
    if (done.has(next)) continue
    done.add(next)
    const text = await readFile(join(root, 'hooks', next + '.ts'), 'utf8')
    const source = stripTypeScriptTypes(text, { mode: 'transform' }).replace(/from '(\.\/[^']+)'/g, "from '$1.mjs'")
    // Only what is still imported once the types are gone: a type-only import names no file to load.
    for (const found of source.matchAll(/^import\s[^'"]*from '\.\/([A-Za-z0-9_-]+)\.mjs'/gm)) waiting.push(found[1])
    await writeFile(join(into, next + '.mjs'), source)
  }
  return import(pathToFileURL(join(into, name + '.mjs')))
}
