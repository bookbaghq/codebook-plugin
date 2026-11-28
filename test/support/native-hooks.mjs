// Loads a production hook for a plain Node test: the hook and every hook it imports, with their types stripped.
// The list is read from the imports themselves, so a hook that gains an import does not break the tests that load it.
import { readFile, writeFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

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
