import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { loadHook } from './support/native-hooks.mjs'

test('the detached supervisor finishes the ordered EvalBook checks after the hook launcher exits', async t => {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const dir = await mkdtemp(join(tmpdir(), 'evalbook-plugin-handoff-'))
  t.after(() => rm(dir, {recursive: true, force: true}))
  const {startProofs, runProofs} = await loadHook(root, dir, 'evalbook')
  const runner = join(dir, 'test runner.mjs')
  const journal = join(dir, 'journal')
  await writeFile(runner, `import { appendFile } from 'node:fs/promises';
const journal = new URL('./journal', import.meta.url);
for (const event of ['start', 'end']) {
  if (event === 'end') await new Promise(resolve => setTimeout(resolve, 50));
  await appendFile(journal, JSON.stringify([event, ...process.argv.slice(2)]) + '\\n');
}`)
  const checkout = join(dir, 'project with $(literal) spaces')
  const site = 'https://evalbook.example'
  const ids = ['fp_' + 'a'.repeat(32), 'fp_' + 'b'.repeat(32)]
  const result = execFileSync(process.execPath, ['-e', startProofs, runProofs, '-', runner, checkout, site, ids[0], '5', ids[1], 'project_key'], {cwd: '/', encoding: 'utf8', timeout: 10000})
  assert.equal(result, 'started')
  const expected = ids.flatMap((id, index) => ['start', 'end'].map(event => [
    event, '--proof', id, '--checkout', checkout, '--project', ['5', 'project_key'][index], '--url', site,
  ]))
  let records = []
  for (let n = 0; n < 150 && records.length < expected.length; n++) {
    await setTimeout(30)
    const lines = await readFile(journal, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error })
    records = lines.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  }
  assert.deepEqual(records, expected)
})
