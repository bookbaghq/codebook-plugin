// Exercise the production claim, checkout, container transport and report path. The queue and report endpoint are local
// stand-ins. Contract cases also stand in for Docker Desktop; only the opt-in E1778 case runs an actual container.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { loadHook } from './support/native-hooks.mjs'

const execute = promisify(execFile)
const root = fileURLToPath(new URL('..', import.meta.url))
const repository = 'fixture/container'
const token = 'synthetic-host-report-token'
const pinned = 'fixture/installed@sha256:' + 'e'.repeat(64)
const imageId = 'sha256:' + '1'.repeat(64)
const containerId = '2'.repeat(64)
const proof = 123
const answer = (exitCode = 0, stdout = '', stderr = '') => ({
  exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false,
})

async function system(argv, options) {
  try {
    const { stdout, stderr } = await execute(argv[0], argv.slice(1), options)
    return answer(0, stdout, stderr)
  } catch (error) {
    if (!Number.isSafeInteger(error.code)) throw error
    return answer(error.code, error.stdout, error.stderr)
  }
}

// This script goes into the fixture's commit. It runs only in the selected real Linux image.
const chromiumCase = `
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { connect } from 'node:net'
import { networkInterfaces } from 'node:os'
import { test } from 'node:test'
import { promisify } from 'node:util'
const exec = promisify(execFile)
test('isolated Chromium renders the committed loopback page', async (t) => {
  assert.equal(process.platform, 'linux')
  assert.equal(existsSync('.git'), false)
  assert.equal(existsSync('operator.private'), false)
  assert.equal(existsSync('/var/run/docker.sock'), false)
  assert.equal(process.env.CODEBOOK_FIXTURE_CREDENTIAL, undefined)
  assert.equal(Object.values(process.env).includes('synthetic-host-report-token'), false)
  assert.deepEqual(Object.keys(networkInterfaces()).sort(), ['lo'])
  const outside = await new Promise((resolve, reject) => {
    const socket = connect({ host: '192.0.2.1', port: 80, timeout: 2000 })
    socket.once('connect', () => { socket.destroy(); reject(Error('Unexpected external connectivity')) })
    socket.once('timeout', () => { socket.destroy(); reject(Error('Expected the isolated network to refuse routing')) })
    socket.once('error', (error) => resolve(error.code))
  })
  assert.ok(['ENETUNREACH', 'EHOSTUNREACH'].includes(outside), outside)
  assert.match(process.env.CODEBOOK_PROOF_COMMIT, /^[a-f0-9]{40,64}$/)
  t.diagnostic('Executed commit ' + process.env.CODEBOOK_PROOF_COMMIT)

  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html')
    response.end('<output></output><script>document.querySelector("output").textContent = navigator.userAgent + " answer=" + (6 * 7)</script>')
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const browsers = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/opt/google/chrome/chrome']
  if (existsSync('/ms-playwright')) {
    for (const dir of readdirSync('/ms-playwright').filter(name => name.startsWith('chromium'))) {
      for (const path of ['chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-linux/headless_shell', 'chrome-headless-shell-linux64/chrome-headless-shell'])
        browsers.push('/ms-playwright/' + dir + '/' + path)
    }
  }
  const chromium = browsers.find(existsSync)
  assert.ok(chromium, 'The installed image must provide a Chromium executable')
  const { stdout } = await exec(chromium, ['--headless', '--no-sandbox', '--disable-dev-shm-usage', '--user-data-dir=/tmp/chromium-profile',
    '--dump-dom', 'http://127.0.0.1:' + server.address().port + '/'], { timeout: 30000, maxBuffer: 2 << 20 })
  assert.match(stdout, /<output>[^<]*(?:HeadlessChrome|Chrome|Chromium)\\/[0-9.]+[^<]* answer=42<\\/output>/)
})
`
const chromiumLine = 'node --test --test-reporter=tap chromium.mjs'

async function fixture(t, { image = pinned, docker, live = false } = {}) {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'codebook-container-test-')))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const repo = join(temp, 'repo')
  await mkdir(repo)
  const { runProof } = await loadHook(root, temp, 'proof')
  // Keep native proof caches and the synthetic repository in this fixture's HOME. Only the real-image
  // check receives the operator's Docker socket at the standard location in that HOME.
  if (live && process.env.HOME) {
    const socket = join(process.env.HOME, '.docker/run/docker.sock')
    if (existsSync(socket)) {
      await mkdir(join(temp, '.docker/run'), { recursive: true })
      await symlink(socket, join(temp, '.docker/run/docker.sock'))
    }
  }
  const env = { PATH: '/usr/bin:/bin', HOME: temp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    CODEBOOK_FIXTURE_CREDENTIAL: token }
  const options = { cwd: repo, env, timeout: 30000, maxBuffer: 2 << 20 }
  const git = async (...args) => {
    const { stdout } = await execute('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'core.hooksPath=/dev/null', ...args], options)
    return stdout.trim()
  }
  await git('init', '-b', 'main')
  await git('remote', 'add', 'origin', 'https://github.com/fixture/container.git')
  await writeFile(join(repo, 'chromium.mjs'), chromiumCase)
  await writeFile(join(repo, '.gitignore'), 'operator.private\n')
  await writeFile(join(repo, 'operator.private'), token)
  await git('add', '.')
  await git('commit', '-qm', 'synthetic browser case')
  const head = await git('rev-parse', 'HEAD')
  const reports = [], calls = []
  let expected = head, line = chromiumLine, timeout = 60
  const $ = {
    env: { get: async key => ({ HOME: temp, PATH: env.PATH })[key] },
    cwd: async () => repo,
    clock: { now: async () => Date.now() },
    ui: { status: async () => {} },
    mcp: {
      connect: async () => ({ isConnected: true, server: 'plugin:codebook:codebook' }),
      call: async (_server, name, args) => {
        assert.equal(name, 'claim_proof')
        const target = { proof, repository, commit: head, worktree: repo, commands: ['test'] }
        const work = { proof, repository: { id: 1, full_name: repository }, expected_commit: expected,
          token, report_url: 'http://fixture.invalid/report', recipe: { network: 'loopback' },
          steps: [{ run: 124, name: 'test', baseline: false, line, timeout_seconds: timeout }] }
        const value = args.peek ? { waiting: [target] } : work
        return { structuredContent: value, content: [{ type: 'text', text: JSON.stringify(value) }] }
      },
    },
    http: { fetch: async (url, request) => {
      assert.equal(url, 'http://fixture.invalid/report')
      assert.equal(request.headers.authorization, 'Bearer ' + token)
      const body = JSON.parse(request.body)
      reports.push(body)
      return { ok: true, text: JSON.stringify({ data: true, status: body.exit_code === 0 ? 'passed' : 'failed' }) }
    } },
    process: { run: async (argv, opts) => {
      // This is a synthetic repository. No remote Git or CodeBook address is contacted.
      if (argv[0] === 'git' && argv.includes('fetch')) return answer(1)
      if (!live && argv[0] === 'uname') return answer(0, 'Darwin\n')
      if (!live && argv[0] === '/usr/bin/sandbox-exec') {
        assert.equal(argv.at(-1), '/usr/bin/true', 'selected checks must never fall back to native execution')
        return answer()
      }
      if (!live && argv.some(arg => arg.endsWith('/docker.sock') || arg.endsWith('/bin/docker'))
          && argv.some(arg => ['-S', '-x'].includes(arg))) return answer()
      const dockerAt = argv.findIndex(arg => arg.endsWith('/bin/docker'))
      if (dockerAt !== -1 && argv.includes('--host')) {
        const command = argv.slice(dockerAt + 1).findIndex(arg => ['version', 'image', 'create', 'start', 'wait', 'logs', 'kill', 'rm'].includes(arg))
        assert.notEqual(command, -1, 'unexpected engine command: ' + argv)
        const args = argv.slice(dockerAt + 1 + command)
        calls.push({ args, argv, timeout: opts?.timeoutMs })
        if (!live) return docker(args, opts)
      }
      return system(argv, { ...options, cwd: opts?.cwd ?? repo, timeout: opts?.timeoutMs ?? 30000 })
    } },
  }
  async function run(command = chromiumLine, seconds = 60, requiredCommit = head) {
    line = command
    timeout = seconds
    expected = requiredCommit
    reports.length = calls.length = 0
    const result = await runProof($, { proof, known: [{ repository, checkoutPath: repo }], localContainer: { engine: 'docker', image } })
    assert.equal(reports.length, 1, result.text)
    const body = reports[0]
    assert.equal(body.run, 124)
    assert.equal(body.output_sha256, createHash('sha256').update(body.output).digest('hex'))
    return body
  }
  return { head, run, repo, calls, temp }
}

function engine({ code = 0, timedOut = false, unavailable, output = '' } = {}) {
  return (args) => {
    if (args[0] === unavailable) return answer(1, '', 'fixture engine unavailable')
    switch (args[0]) {
      case 'version': return answer(0, 'linux\n')
      case 'image':
        assert.equal(args.at(-1), pinned)
        return answer(0, imageId + ' linux none\n')
      case 'create': {
        const mounts = args.flatMap((arg, index) => arg === '--mount' ? [args[index + 1]] : [])
        assert.equal(mounts.length, 1)
        const source = /(?:^|,)(?:src|source)=([^,]+)/.exec(mounts[0])?.[1]
        assert.ok(source, 'expected the staged checkout bind mount')
        assert.deepEqual(readdirSync(source).sort(), ['.gitignore', 'chromium.mjs'])
        return answer(0, containerId + '\n')
      }
      case 'start': return answer(0, containerId + '\n')
      case 'wait':
        if (timedOut) throw new Error('process timed out')
        return answer(0, code + '\n')
      case 'logs': return answer(0, output)
      case 'kill': case 'rm': return answer(0, containerId + '\n')
      default: throw new Error('unrecognized fixture engine command: ' + args[0])
    }
  }
}

test('E1779 an unavailable selected engine or image ends before command execution', async t => {
  for (const unavailable of ['version', 'image']) {
    const f = await fixture(t, { docker: engine({ unavailable }) })
    const body = await f.run()
    assert.equal(body.exit_code, null, JSON.stringify(body))
    assert.match(body.error, /engine|docker|image/i)
    assert.doesNotMatch(body.output, /^(?:not )?ok \d/m)
    assert.ok(f.calls.some(({ args }) => args[0] === unavailable))
    assert.ok(!f.calls.some(({ args }) => args[0] === 'create'))
  }
})

test('E1779 dirty source and a mismatched saved commit cannot start the command', async t => {
  const f = await fixture(t, { docker: engine() })
  const mismatch = await f.run(chromiumLine, 60, 'b'.repeat(40))
  assert.equal(mismatch.exit_code, null, JSON.stringify(mismatch))
  assert.ok(!f.calls.some(({ args }) => args[0] === 'create'))
  await writeFile(join(f.repo, 'extraneous'), 'untracked fixture')
  const dirty = await f.run()
  assert.equal(dirty.exit_code, null, JSON.stringify(dirty))
  assert.ok(!f.calls.some(({ args }) => args[0] === 'create'))
})

test('E1779 the adapter preserves the command exit, staged source, network and cleanup scope', async t => {
  const output = 'TAP version 13\nnot ok 1 - synthetic control failure\n1..1\n'
  const command = 'node test/check.mjs --original-argument'
  const f = await fixture(t, { docker: engine({ code: 19, output }) })
  const body = await f.run(command, 19)
  assert.equal(body.exit_code, 19, JSON.stringify(body))
  assert.equal(body.commit, f.head)
  assert.equal(body.dirty, false)
  assert.equal(body.sandbox, 'container')
  assert.match(body.output, /not ok 1 - synthetic control failure/)
  const create = f.calls.find(({ args }) => args[0] === 'create').args
  assert.equal(create[create.indexOf('--network') + 1], 'none')
  assert.equal(create[create.indexOf('--pull') + 1], 'never')
  assert.ok(create.includes(imageId))
  assert.ok(create.includes(command))
  const mounts = create.flatMap((arg, i) => arg === '--mount' ? [create[i + 1]] : [])
  assert.equal(mounts.length, 1)
  assert.match(mounts[0], /(?:^|,)(?:readonly|ro)(?:,|$)/)
  const source = /(?:^|,)(?:src|source)=([^,]+)/.exec(mounts[0])[1]
  assert.notEqual(source, f.repo)
  assert.equal(existsSync(source), false, 'owned stage must be removed')
  for (const { args, argv } of f.calls) {
    assert.ok(argv.includes('-i'))
    assert.match(argv[argv.indexOf('--host') + 1], /^unix:\/\//)
    assert.ok(!argv.includes(token))
    if (['start', 'wait', 'logs', 'rm'].includes(args[0])) assert.equal(args.at(-1), containerId)
  }
  assert.equal(f.calls.at(-1).args[0], 'rm')
})

test('E1779 a saved timeout stops the owned container and reports only partial output', async t => {
  const f = await fixture(t, { docker: engine({ timedOut: true, output: 'started fixture\n' }) })
  const body = await f.run('sleep 99', 12)
  assert.equal(body.timed_out, true, JSON.stringify(body))
  assert.equal(body.exit_code, null)
  assert.match(body.output, /started fixture/)
  const wait = f.calls.find(({ args }) => args[0] === 'wait')
  assert.ok(wait.timeout > 0 && wait.timeout <= 12000, 'wait must respect the saved timeout')
  assert.deepEqual(f.calls.filter(({ args }) => ['kill', 'logs', 'rm'].includes(args[0])).map(({ args }) => [args[0], args.at(-1)]),
    [['kill', containerId], ['logs', containerId], ['rm', containerId]])
})

test('E1779 a saved timeout beyond the host call limit waits again for the same container', async t => {
  const respond = engine()
  let waits = 0
  const f = await fixture(t, { docker: args => {
    if (args[0] === 'wait' && ++waits === 1) throw new Error('process timed out')
    return respond(args)
  } })
  const body = await f.run('true', 900)
  assert.equal(body.exit_code, 0)
  assert.equal(body.timed_out, false)
  assert.equal(waits, 2)
  assert.equal(f.calls.find(({args}) => args[0] === 'wait').timeout, 600000)
  assert.ok(!f.calls.some(({args}) => args[0] === 'kill'))
})

const liveEngine = process.env.CODEBOOK_PROOF_CONTAINER_ENGINE
const liveImage = process.env.CODEBOOK_PROOF_CONTAINER_IMAGE
const unavailable = process.platform !== 'darwin' ? 'requires the macOS plugin host'
  : !liveEngine && !liveImage ? 'no operator-selected local engine and installed pinned Chromium image' : false

test('E1778 actual Linux Chromium renders on loopback through the Mac plugin', { skip: unavailable }, async t => {
  assert.equal(liveEngine, 'docker', 'set CODEBOOK_PROOF_CONTAINER_ENGINE=docker for this check')
  assert.match(liveImage || '', /@sha256:[0-9a-f]{64}$/, 'set CODEBOOK_PROOF_CONTAINER_IMAGE to the installed pinned image')
  const f = await fixture(t, { image: liveImage, live: true })
  const body = await f.run()
  assert.equal(body.exit_code, 0, JSON.stringify(body))
  assert.equal(body.commit, f.head)
  assert.equal(body.dirty, false)
  assert.equal(body.sandbox, 'container')
  assert.equal(body.timed_out, false)
  assert.match(body.output, /^ok 1 - isolated Chromium renders the committed loopback page/m)
  assert.ok(body.output.includes('Executed commit ' + f.head))
  const removal = f.calls.find(({ args }) => args[0] === 'rm')
  const id = removal.args.at(-1)
  assert.match(id, /^[a-f0-9]{64}$/)
  // Query exactly the owned ID using the same explicit local socket and a fresh, empty client config.
  const query = removal.argv.slice(0, removal.argv.indexOf('rm'))
  query[query.indexOf('--config') + 1] = f.temp
  const absent = await system([...query, 'container', 'inspect', id], { cwd: f.temp, timeout: 10000 })
  assert.notEqual(absent.exitCode, 0)
  assert.match(absent.stderr, /no such (?:object|container)/i)
  t.diagnostic('Chromium case passed at fixture commit ' + f.head + ' in ' + liveImage)
})
