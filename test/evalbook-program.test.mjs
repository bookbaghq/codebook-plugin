import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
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
  const seen = []
  let reply = (_req, res) => res.end(program)
  const server = createServer((req, res) => {
    seen.push(req.url)
    assert.equal(req.headers.authorization, undefined)
    assert.equal(req.headers.cookie, undefined)
    reply(req, res)
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const site = 'http://127.0.0.1:' + server.address().port
  const digest = hash(program)
  const cache = join(home, '.evalbook-proof-programs')
  const file = join(cache, digest + '.mjs')
  const get = async (endpoint = site, repo = checkout) => (await exec(process.execPath,
    ['--require', preload, '-e', acquireProgram, endpoint, digest, repo], {cwd: '/', timeout: 12000})).stdout
  return {get, home, checkout, site, cache, file, seen, digest, preload, programSha256, runProofs, reply(fn) { reply = fn }}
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
  h.reply((_req, res) => res.writeHead(404).end())
  assert.equal(await h.get(), h.file)
  assert.equal(h.seen.length, count)
})

test('tampered served or cached bytes never run and a subsequent valid release repairs the cache', async t => {
  const h = await host(t, fixture)
  await h.get()
  const marker = join(h.checkout, 'executed')
  const changed = Buffer.from("require('node:fs').writeFileSync(" + JSON.stringify(marker) + ",'yes')")
  await writeFile(h.file, changed)
  h.reply((_req, res) => res.end(changed))
  await assert.rejects(h.get())
  await assert.rejects(exec(process.execPath, ['-e', h.runProofs, h.digest, h.file, h.checkout, h.site, 'fp_' + 'c'.repeat(32), '1']))
  await assert.rejects(lstat(marker), {code:'ENOENT'})
  h.reply((_req, res) => res.end(fixture))
  assert.equal(await h.get(), h.file)
  assert.deepEqual(await readFile(h.file), fixture)
})

test('redirects, oversized responses, unavailable releases, overlapping checkouts and unsafe caches are rejected', async t => {
  const h = await host(t, fixture)
  h.reply((_req, res) => res.writeHead(302, {location: '/other'}).end())
  await assert.rejects(h.get())
  assert.deepEqual(h.seen, ['/api/v1/runner/program'])
  h.reply((_req, res) => res.writeHead(200, {'content-length': 600000}).end())
  await assert.rejects(h.get())
  h.reply((_req, res) => { res.writeHead(200); res.write(Buffer.alloc(512 * 1024)); res.end(Buffer.alloc(1)) })
  await assert.rejects(h.get())
  h.reply((_req, res) => res.writeHead(404).end())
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
  const pinSource = await readFile(join(root, 'hooks', 'evalbook-program.ts'), 'utf8')
  await writeFile(join(h.checkout, 'hooks', 'evalbook-program.ts'), pinSource.replace(h.programSha256, h.digest))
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
