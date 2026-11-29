// The CLI accepts a plugin directory, not a test-file filter, so the files to run are staged in a folder of their own.
// With no arguments every test/*.test.tsx runs; with file arguments (`node scripts/test-factory.mjs test/guard.test.tsx`)
// only those do. Pass --typecheck first to run the local TypeScript check before the native tests.
// All connector/clock/store interactions in them use the native plugin test kit's mocks.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { nativeResultsToTap } from './native-test-output.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const asked = process.argv.slice(2)
const typecheck = asked[0] === '--typecheck'
if (typecheck) asked.shift()
const files = asked.length > 0
  ? asked.map(file => resolve(process.cwd(), file))
  : readdirSync(join(root, 'test')).filter(name => name.endsWith('.test.tsx')).sort().map(name => join(root, 'test', name))
const missing = files.filter(file => !existsSync(file) || !file.endsWith('.test.tsx'))
if (missing.length > 0) {
  console.error(`No such test file (test/<name>.test.tsx): ${missing.join(', ')}`)
  process.exit(2)
}
if (typecheck) {
  const result = spawnSync(process.execPath, ['--test', '--test-reporter=spec', join(root, 'test', 'typecheck.mjs')], { stdio: 'inherit' })
  if (result.error) console.error(result.error.message)
  if (result.status !== 0) process.exit(result.status ?? 1)
}
const stage = mkdtempSync(join(tmpdir(), 'codebook-factory-tests-'))
try {
  for (const name of ['hooks', 'types', '.claude-plugin']) cpSync(join(root, name), join(stage, name), { recursive: true })
  const skillScripts = 'skills/factory-manager/scripts'
  cpSync(join(root, skillScripts), join(stage, skillScripts), { recursive: true })
  mkdirSync(join(stage, 'test'))
  cpSync(join(root, 'test/fixtures'), join(stage, 'test/fixtures'), { recursive: true })
  for (const file of files) cpSync(file, join(stage, 'test', basename(file)))
  console.error(`Running ${files.map(file => `test/${basename(file)}`).join(', ')}`)
  const result = spawnSync('claude', ['plugin', 'test', stage], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  // Preserve the native diagnostics. CodeBook does not yet read its Bun-style result marks,
  // so transcribe only results the real runner printed; never infer a test pass from exit 0.
  process.stdout.write(result.stdout ?? '')
  process.stderr.write(result.stderr ?? '')
  const browser = files.some(file => basename(file) === 'proof.test.tsx')
    ? spawnSync(process.execPath, [join(root, 'scripts/test-story-browser.mjs')], { encoding: 'utf8', timeout: 80000 })
    : null
  if (browser) {
    process.stderr.write(browser.stderr ?? '')
    process.stdout.write(browser.stdout ?? '')
  }
  const report = nativeResultsToTap(`${result.stdout ?? ''}\n${result.stderr ?? ''}`)
  if (report.error) console.error(report.error)
  if (result.error) console.error(result.error.message)
  process.exitCode = result.status !== 0 ? result.status ?? 1 : (result.error || report.error || report.failed ? 1 : 0)
  const observed = []
  if (browser && browser.status === 0) {
    const passed = /^\(pass\) ([^\r\n]+)$/m.exec(browser.stdout ?? '')
    if (passed) observed.push(passed[1])
    else {
      console.error('The browser witness returned no executed assertion name.')
      process.exitCode = 1
    }
  }
  if (!process.exitCode && files.includes(join(root, 'test', 'proof.test.tsx'))) {
    // The SDK mocks exercise orchestration. These fixtures forward process calls to the real OS sandbox: one with the
    // packages rebuilt from the npm cache, one with the checkout's own installed node_modules. Each names what it saw.
    for (const [file, expected] of [['locked-proof-native.mjs', 2], ['delegated-installed-native.mjs', 5]]) {
      const native = spawnSync(process.execPath, [join(root, 'test/support', file)], {
        cwd: root, encoding: 'utf8', timeout: 120000, maxBuffer: 2 * 1024 * 1024,
      })
      process.stderr.write(native.stderr || '')
      const seen = (native.stdout || '').split(/\r?\n/).filter(line => line.startsWith('PASS ')).map(line => line.slice(5))
      observed.push(...seen)
      if (native.error || native.status !== 0 || seen.length !== expected) {
        process.stderr.write(native.stdout || '')
        if (native.error) console.error(native.error.message)
        console.error(`test/support/${file}: ${seen.length} of ${expected} native observations`)
        process.exitCode = native.status || 1
      }
    }
  }
  if (browser && (browser.error || browser.status !== 0)) {
    if (browser.error) console.error(browser.error.message)
    process.exitCode = browser.status || 1
  }
  if (report.tap) {
    const tap = report.tap.replace(/1\.\.(\d+)\n$/, (_, total) => {
      const count = Number(total)
      const extra = observed.map((name, index) => 'ok ' + (count + index + 1) + ' - ' + name)
      return [...extra, '1..' + (count + extra.length), ''].join('\n')
    })
    process.stdout.write(tap)
  }
} finally {
  rmSync(stage, { recursive: true, force: true })
}
