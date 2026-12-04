import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const passingFile = /^ok \d+ - test\/rule-texts\.mjs$/m
const failedFile = /^not ok \d+ - test\/rule-texts\.mjs$/m
const helper = new URL('./support/passing-test-file.mjs', import.meta.url).href

function runTests(file, ...args) {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...args, file], {
    cwd: root,
    encoding: 'utf8',
    env,
  })
  assert.ifError(result.error)
  return { status: result.status, output: result.stdout + result.stderr }
}

test('plugin suite reports the exact accepted rule-text file after running its tests', () => {
  const { status, output } = runTests('test/rule-texts.mjs')
  assert.equal(status, 0, output)
  assert.match(output, passingFile)
  const fileResult = output.search(passingFile)
  for (const name of [
    'agent integrations use codebook knowledge and madebook policies consistently',
    'agent knowledge integration handles retrieval gaps without context inflation',
    'the release carries one version everywhere and a changelog entry',
  ]) {
    const caseResult = output.search(new RegExp(`^ +ok \\d+ - ${name}$`, 'm'))
    assert.ok(caseResult >= 0 && caseResult < fileResult, `${name} did not pass before the file result`)
  }
})

test('plugin suite does not report a passing rule-text file without passing cases', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'codebook-rule-text-proof-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const fixture = join(folder, 'fixture.mjs')
  const runFixture = (cases, ...args) => {
    writeFileSync(fixture, `import { passingTestFile } from ${JSON.stringify(helper)}\npassingTestFile('test/rule-texts.mjs', ${cases})\n`)
    const { status, output } = runTests(fixture, ...args)
    assert.equal(status, 1, output)
    assert.match(output, failedFile)
    assert.doesNotMatch(output, passingFile)
    return output
  }

  assert.match(runFixture('[]'), /has no test cases/)
  assert.match(runFixture(`[
    { name: 'passing fixture case', run() {} },
    { name: 'failing fixture case', run() { throw new Error('fixture failure') } },
  ]`), /not ok \d+ - failing fixture case/)
  assert.match(runFixture(`[
    { name: 'passing fixture case', run() {} },
    { name: 'filtered fixture case', run() {} },
  ]`, '--test-skip-pattern=filtered fixture case'), /must run and pass every test case/)
})
