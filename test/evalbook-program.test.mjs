import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { serialize } from 'node:v8'
import { loadHook } from './support/native-hooks.mjs'

const exec = promisify(execFile)
const root = fileURLToPath(new URL('../', import.meta.url))
const hash = value => createHash('sha256').update(value).digest('hex')
const fixture = Buffer.from("console.log('local test runner supports --proof')")

async function host(t, program) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'evalbook-bootstrap-')))
  t.after(() => rm(dir, {recursive: true, force: true}))
  const home = join(dir, 'user')
  const checkout = join(dir, 'checkout')
  await Promise.all([mkdir(home, {mode: 0o700}), mkdir(checkout)])
  const {acquireProgram, programSha256} = await loadHook(root, dir, 'evalbook-program')
  const {runProofs} = await loadHook(root, dir, 'evalbook')
  // Substitute only the operating system's home lookup, so the production entry point uses a fresh, private host.
  const preload = join(dir, 'home.cjs')
  await writeFile(preload, "require('node:os').userInfo = () => ({homedir:" + JSON.stringify(home) + "})")
  const requested = join(dir, 'requests')
  const responseFile = join(dir, 'response')
  await writeFile(requested, '')
  let response
  const reply = (status, chunks = [], headers = {}) => {
    response = {status, chunks, headers}
    writeFileSync(responseFile, serialize(response))
  }
  reply(200, [program])
  const server = createServer((req, res) => {
    writeFileSync(requested, req.url + '\n', {flag: 'a'})
    assert.equal(req.headers.authorization, undefined)
    assert.equal(req.headers.cookie, undefined)
    res.writeHead(response.status, response.headers)
    for (const chunk of response.chunks) res.write(chunk)
    res.end()
  })
  let site
  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    t.after(() => new Promise(resolve => server.close(resolve)))
    site = 'http://127.0.0.1:' + server.address().port
  } catch (error) {
    if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error
    // Some proof sandboxes deny even loopback listeners. Replay the same response
    // status, headers and body chunks at fetch, retaining the launcher's URL checks.
    site = 'http://127.0.0.1'
    const stub = fileURLToPath(new URL('./fixtures/evalbook/cache-fetch.cjs', import.meta.url))
    await writeFile(preload, '\nrequire(' + JSON.stringify(stub) + ')('
      + [site, requested, responseFile].map(value => JSON.stringify(value)).join(',') + ')', {flag: 'a'})
  }
  const digest = hash(program)
  const cache = join(home, '.evalbook-proof-programs')
  const file = join(cache, digest + '.mjs')
  const get = async (endpoint = site, repo = checkout) => (await exec(process.execPath,
    ['--require', preload, '-e', acquireProgram, endpoint, digest, repo], {cwd: '/', timeout: 12000})).stdout
  return {get, home, checkout, site, cache, file, digest, preload, programSha256, runProofs, reply,
    get seen() { return readFileSync(requested, 'utf8').split('\n').filter(Boolean) }}
}

test('a fresh host provisions an exact runner atomically and reuses the verified private cache', async t => {
  const h = await host(t, fixture)
  assert.deepEqual(await Promise.all([h.get(), h.get()]), [h.file, h.file])
  assert.deepEqual(await readdir(h.cache), [h.digest + '.mjs'])
  assert.equal((await lstat(h.cache)).mode & 0o777, 0o700)
  assert.equal((await lstat(h.file)).mode & 0o777, 0o600)
  assert.deepEqual(await readFile(h.file), fixture)
  assert.match((await exec(process.execPath, [h.file, '--help'])).stdout, /--proof/)
  assert.ok(h.seen.every(url => url === '/api/v1/runner/program'))
  const count = h.seen.length
  h.reply(404)
  assert.equal(await h.get(), h.file)
  assert.equal(h.seen.length, count)
})

test('tampered served or cached bytes never run and a subsequent valid release repairs the cache', async t => {
  const h = await host(t, fixture)
  await h.get()
  const marker = join(h.checkout, 'executed')
  const changed = Buffer.from("require('node:fs').writeFileSync(" + JSON.stringify(marker) + ",'yes')")
  await writeFile(h.file, changed)
  h.reply(200, [changed])
  await assert.rejects(h.get())
  await assert.rejects(exec(process.execPath, ['-e', h.runProofs, h.digest, h.file, h.checkout, h.site, 'fp_' + 'c'.repeat(32), '1']))
  await assert.rejects(lstat(marker), {code:'ENOENT'})
  h.reply(200, [fixture])
  assert.equal(await h.get(), h.file)
  assert.deepEqual(await readFile(h.file), fixture)
})

test('redirects, oversized responses, unavailable releases, overlapping checkouts and unsafe caches are rejected', async t => {
  const h = await host(t, fixture)
  h.reply(302, [], {location: '/other'})
  await assert.rejects(h.get())
  assert.deepEqual(h.seen, ['/api/v1/runner/program'])
  h.reply(200, [], {'content-length': 600000})
  await assert.rejects(h.get())
  h.reply(200, [Buffer.alloc(512 * 1024), Buffer.alloc(1)])
  await assert.rejects(h.get())
  h.reply(404)
  await assert.rejects(h.get())
  const count = h.seen.length
  await assert.rejects(h.get(h.site + '/arbitrary'))
  await assert.rejects(h.get('http://invalid.example'))
  await assert.rejects(h.get(h.site, h.home))
  await symlink(join(h.checkout, 'story.mjs'), h.file)
  await assert.rejects(h.get())
  await rm(h.file)
  await chmod(h.cache, 0o755)
  await assert.rejects(h.get())
  assert.equal(h.seen.length, count)
})

test('the Codex host requests a scoped public challenge and resumes the same proof noninteractively', async t => {
  const proof = 'fp_' + 'a'.repeat(32)
  const key = 'MCowBQYDK2VwAyEA' + 'A'.repeat(43)
  const program = Buffer.from(`
    import { writeFileSync } from 'node:fs'
    import { join } from 'node:path'
    const args = process.argv.slice(2)
    const get = flag => args[args.indexOf(flag) + 1]
    if (args.includes('--device-challenge')) {
      if (args.includes('--checkout') || args.includes('--driver')) process.exit(3)
      console.log(JSON.stringify({project_id: get('--project'), proof_id: get('--proof'), public_key: '${key}'}))
    } else {
      if (!args.includes('--no-browser') || get('--driver') !== 'container') process.exit(4)
      writeFileSync(join(get('--checkout'), 'submitted'), JSON.stringify([get('--proof'), get('--project')]))
    }
  `)
  const h = await host(t, program)
  const launcher = join(h.checkout, 'scripts', 'codex-evalbook-program.mjs')
  await Promise.all(['hooks', 'scripts'].map(dir => mkdir(join(h.checkout, dir))))
  // The plugin's own source, unchanged: the runner the receipt declares is not the plugin's fallback release.
  await writeFile(join(h.checkout, 'hooks', 'evalbook-program.ts'), await readFile(join(root, 'hooks', 'evalbook-program.ts')))
  assert.notEqual(h.digest, h.programSha256)
  await writeFile(launcher, await readFile(join(root, 'scripts', 'codex-evalbook-program.mjs')))
  const launch = mode => exec(process.execPath, [launcher, h.site, proof, '12', h.checkout, h.digest, mode], {
    env: {...process.env, NODE_OPTIONS: '--require ' + JSON.stringify(h.preload)}, timeout: 10000
  })
  const submission = join(h.checkout, 'submitted')
  assert.equal((await launch('challenge')).stdout, key)
  await assert.rejects(lstat(submission), {code: 'ENOENT'})
  assert.equal((await launch('device')).stdout, '')
  assert.deepEqual(JSON.parse(await readFile(submission, 'utf8')), [proof, '12'])
  assert.deepEqual(h.seen, ['/api/v1/runner/program'])
})

const canonicalFile = process.env.EVALBOOK_TEST_RUNNER_PROGRAM
test('a fresh host runs the canonical EvalBook release with no global installation', {skip: !canonicalFile}, async t => {
  const program = await readFile(canonicalFile)
  const h = await host(t, program)
  assert.equal(h.digest, h.programSha256)
  const cached = await h.get()
  assert.equal(cached, h.file)
  assert.deepEqual(await readFile(cached), program)
  const result = await exec(process.execPath, [cached, '--help'], {cwd: '/', timeout: 10000})
  assert.match(result.stdout, /--proof/)
  assert.match(result.stdout, /--checkout/)
  assert.deepEqual(h.seen, ['/api/v1/runner/program'])
})
