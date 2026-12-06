import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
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

const releases = new Map([
  [127, '12add45fe8f378b5d08b9fe426da3c626f32a4c3799aff23279654de8b596469'],
  [128, '9204055213017c858b961395d81d34429d5e7f432ecea441216882159f7d45c4'],
  [131, 'a94427005f093a482f3f9128896304311ecbf703d51900e53088f7c5a52e0b5c'],
])
const site = 'https://evalbook.example'
const repository = 'acme/payments'
const programUrl = site + '/api/v1/runner/program'
const pin = version => ({ url: programUrl, sha256: releases.get(version) })
async function runnerBytes(version) {
  const bytes = gunzipSync(await readFile(new URL('./fixtures/evalbook/' + version + '.mjs.gz', import.meta.url)))
  assert.equal(createHash('sha256').update(bytes).digest('hex'), releases.get(version))
  return bytes
}

async function isolatedLauncher(t) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'evalbook-pin-')))
  t.after(() => rm(home, {recursive: true, force: true}))
  const checkout = join(home, 'checkout')
  const bin = join(home, 'bin')
  const cache = join(home, '.evalbook-proof-programs')
  const globalRunner = join(bin, 'evalbook-runner.mjs')
  const preload = fileURLToPath(new URL('./fixtures/evalbook/local-host.cjs', import.meta.url))
  const env = { HOME: home, PATH: bin + ':/usr/bin:/bin', NODE_OPTIONS: '--require=' + JSON.stringify(preload),
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', OPENSSL_CONF: '/dev/null' }
  await Promise.all([mkdir(bin), mkdir(cache, {mode: 0o700}), writeFile(join(home, 'events'), '')])
  await writeFile(join(bin, 'podman'), "#!/bin/sh\ncase \"$1\" in version|info) echo linux;; *) exit 1;; esac\n", {mode: 0o700})
  execFileSync('git', ['init', '-q', checkout], {env})
  execFileSync('git', ['-C', checkout, 'remote', 'add', 'origin', 'https://github.com/' + repository + '.git'], {env})
  const { evalbookHandoff, startProofs } = await loadHook(fileURLToPath(new URL('../', import.meta.url)), home, 'evalbook')
  const globalPath = '/opt/homebrew/lib/node_modules/evalbook-runner/evalbook-runner.mjs'
  let launches = 0
  let discoveries = 0
  let hasGlobal = true
  const host = {
    env: {get: () => home},
    process: {run(argv) {
      // Map the hook's system executable locations into this private host.
      if (argv[0] === '/bin/test') return {exitCode: 0, stdout: ''}
      let [command, ...args] = argv
      if (command === '/usr/bin/env') {
        const nodeIndex = argv.findIndex(arg => arg.endsWith('/bin/node'))
        assert.ok(nodeIndex > 0, 'recognized host Node invocation')
        command = process.execPath
        args = argv.slice(nodeIndex + 1)
        if (args[0] === '-e' && args.includes(globalPath) && !args.includes(startProofs)) {
          discoveries++
          return {exitCode: 0, stdout: hasGlobal ? globalPath : ''}
        }
        if (args.includes(startProofs)) launches++
        args = args.map(arg => arg === globalPath ? globalRunner : arg)
      }
      const result = spawnSync(command, args, {env, cwd: '/', encoding: 'utf8', timeout: 10000})
      if (result.error) throw result.error
      return {exitCode: result.status, stdout: result.stdout, stderr: result.stderr}
    }},
  }
  const state = {origin: site, active: new Set(), attempted: new Set()}
  let sequence = 0
  const events = async () => (await readFile(join(home, 'events'), 'utf8')).split('\n').filter(Boolean).map(JSON.parse)
  return {
    launches: () => launches,
    discoveries: () => discoveries,
    useGlobal: async version => { hasGlobal = Boolean(version); if (hasGlobal) await writeFile(globalRunner, await runnerBytes(version)) },
    cache: async (version, bytes) => writeFile(join(cache, releases.get(version) + '.mjs'), bytes, {mode: 0o600}),
    serve: bytes => writeFile(join(home, 'served.mjs'), bytes),
    events,
    async start(...programs) {
      const actions = programs.map(program => ({
        kind: 'evalbook_local_command', proof_id: 'fp_' + String(++sequence).padStart(32, '0'), project_id: 5,
        repository, url: site, ...(program === undefined ? {} : {program}),
      }))
      const message = await evalbookHandoff(host, {executor: 'evalbook', where: 'here', repository, local_actions: actions},
        [{repository, checkoutPath: checkout}], state)
      return {message, ids: actions.map(action => action.proof_id)}
    },
    async claims(ids) {
      for (let i = 0; i < 250; i++) {
        const matches = (await events()).filter(event => event.kind === 'claim' && ids.includes(event.id))
        if (matches.length === ids.length) {
          assert.deepEqual(matches.map(event => event.id), ids)
          assert.ok(matches.every(event => event.repository === repository))
          return matches
        }
        await setTimeout(20)
      }
      assert.fail('Missing local device claim for ' + ids.join(', '))
    },
  }
}

test('Local EvalBook runner selection across supported releases and stale installations', async t => {
  const h = await isolatedLauncher(t)
  const versions = [...releases.keys()]
  for (const [index, version] of versions.entries()) {
    const stale = versions[(index + 1) % versions.length]
    await h.useGlobal(stale)
    await h.cache(version, await runnerBytes(stale))
    await h.serve(await runnerBytes(version))
    const {message, ids} = await h.start(pin(version))
    assert.match(message, /Started the EvalBook runner/)
    assert.equal((await h.claims(ids))[0].digest, releases.get(version))
  }
  const downloads = () => h.events().then(events => events.filter(event => event.kind === 'download').length)
  assert.equal(await downloads(), 3)
  // Warm caches must also work when the pins change within one ordered batch.
  await h.serve(Buffer.from('unavailable'))
  const mixed = await h.start(...versions.map(pin))
  assert.deepEqual((await h.claims(mixed.ids)).map(claim => claim.digest), versions.map(version => releases.get(version)))
  assert.equal(await downloads(), 3)
  assert.equal(h.discoveries(), 0)
  // Both paths for the original action remain available.
  await h.useGlobal(127)
  const installed = await h.start(undefined)
  assert.equal((await h.claims(installed.ids))[0].digest, releases.get(127))
  // With no installation, an action that declares no program downloads only the plugin's fallback release.
  await h.useGlobal(null)
  const before = await downloads()
  const launched = h.launches()
  await h.serve(await runnerBytes(128))
  assert.equal((await h.start(undefined)).message, null)
  assert.equal(await downloads(), before + 1)
  assert.equal(h.launches(), launched)
})

test('Pinned local action refuses malformed declarations and validates the cancellation-capable release', async t => {
  const h = await isolatedLauncher(t)
  await h.useGlobal(128)
  const current = pin(131)
  for (const invalid of [null, {}, {url: current.url}, {sha256: current.sha256}]) {
    assert.match((await h.start(invalid)).message, /declaration requires a URL and SHA-256/)
  }
  for (const sha256 of ['', current.sha256.toUpperCase(), current.sha256.slice(1), current.sha256 + '0', 'g'.repeat(64)]) {
    assert.match((await h.start({...current, sha256})).message, /not a lowercase 64-character hex digest/)
  }
  for (const url of ['https://unexpected.example/api/v1/runner/program', current.url + '?alternate=1']) {
    assert.match((await h.start({...current, url})).message, /unexpected download location/)
  }
  assert.equal(h.launches(), 0)
  assert.deepEqual(await h.events(), [])

  // A reviewed file served in place of a different reviewed pin must also be refused.
  const mismatched = await runnerBytes(127)
  await h.cache(131, mismatched)
  await h.serve(mismatched)
  assert.match((await h.start(current)).message, /downloaded EvalBook runner failed its SHA-256 check/)
  assert.equal(h.launches(), 0)
  assert.deepEqual((await h.events()).map(event => event.kind), ['download'])
  assert.equal(h.discoveries(), 0)

  await h.serve(await runnerBytes(131))
  const started = await h.start(current)
  const [claim] = await h.claims(started.ids)
  assert.equal(claim.digest, current.sha256)
  assert.equal(claim.leaseStatus, true, 'the cancellation-capable release advertises lease status')
})

test('A runner release the plugin has never seen runs when its bytes match the SHA-256 the proof declares', async t => {
  const h = await isolatedLauncher(t)
  await h.useGlobal(128)
  // A new EvalBook release: its digest appears nowhere in the plugin.
  const release = Buffer.from(`const args = process.argv.slice(2)
const get = flag => args[args.indexOf(flag) + 1]
await fetch(get('--url') + '/project/api/proofHosts/claim', {method: 'POST', redirect: 'error', headers: {},
  body: JSON.stringify({payload: {id: get('--proof'), repository: ${JSON.stringify(repository)}}, signature: 'release'})})
`)
  const sha256 = createHash('sha256').update(release).digest('hex')
  assert.ok(![...releases.values()].includes(sha256))
  const declared = {url: programUrl, sha256}

  // Different bytes served for the declared digest are refused before anything runs.
  await h.serve(await runnerBytes(131))
  assert.match((await h.start(declared)).message, /downloaded EvalBook runner failed its SHA-256 check/)
  assert.equal(h.launches(), 0)

  await h.serve(release)
  const started = await h.start(declared)
  assert.match(started.message, /Started the EvalBook runner/)
  assert.equal((await h.claims(started.ids))[0].digest, sha256)
  assert.equal(h.discoveries(), 0, 'a declared program never falls back to a global installation')
})
