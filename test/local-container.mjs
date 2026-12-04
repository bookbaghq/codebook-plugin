// Exercise the production claim, checkout, container transport and report path. The queue and report endpoint are local
// stand-ins. Contract cases emulate the selected engine; the opt-in E1778 case runs an actual container.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { suite, test } from 'node:test'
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
const machineName = 'codebook-verification'
const machineTemp = '/var/folders/xx/' + 'a'.repeat(31) + '/T/'
const machineSocket = machineTemp + 'podman/' + machineName + '-api.sock'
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
  assert.equal(existsSync('/run/podman/podman.sock'), false)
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
  const browsers = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/opt/google/chrome/chrome', '/usr/lib/chromium/chromium']
  if (existsSync('/ms-playwright')) {
    for (const dir of readdirSync('/ms-playwright').filter(name => name.startsWith('chromium'))) {
      for (const path of ['chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-linux/headless_shell', 'chrome-headless-shell-linux64/chrome-headless-shell'])
        browsers.push('/ms-playwright/' + dir + '/' + path)
    }
  }
  const chromium = browsers.find(existsSync)
  assert.ok(chromium, 'The installed image must provide a Chromium executable')
  const { stdout } = await exec(chromium, ['--headless', '--disable-dev-shm-usage', '--user-data-dir=/tmp/chromium-profile',
    '--dump-dom', 'http://127.0.0.1:' + server.address().port + '/'], { timeout: 30000, maxBuffer: 2 << 20 })
  assert.match(stdout, /<output>[^<]*(?:HeadlessChrome|Chrome|Chromium)\\/[0-9.]+[^<]* answer=42<\\/output>/)
})
`
const chromiumLine = 'node --test --test-reporter=tap chromium.mjs'

async function fixture(t, { engineName = 'docker', image = pinned, machine, emulator, podmanSocket = machineSocket, socketAvailable = true, live = false } = {}) {
  const temp = await realpath(await mkdtemp(join(tmpdir(), 'codebook-container-test-')))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const repo = join(temp, 'repo')
  await mkdir(repo)
  const { runProof } = await loadHook(root, temp, 'proof')
  // Podman machine discovery needs the real operator home. Ordinary proof caches and the synthetic
  // checkout remain private to the fixture. Docker needs only its explicit local socket.
  const operatorHome = live && engineName === 'podman' ? process.env.HOME : temp
  if (live && engineName === 'docker' && process.env.HOME) {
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
    env: { get: async key => ({ HOME: operatorHome, PATH: env.PATH, TMPDIR: live ? tmpdir() : machineTemp })[key] },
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
      if (live && operatorHome !== temp && argv[0] === 'mkdir' && argv.slice(2).every(path => path.startsWith(operatorHome + '/.codebook/proof/'))) {
        return system(['mkdir', '-p', join(temp, '.codebook/proof/npm'), join(temp, '.codebook/proof/baseline')], options)
      }
      if (!live && argv[0] === '/bin/test' && argv[1] === '-x' && ['/bin/docker', '/bin/podman'].some(suffix => argv[2].endsWith(suffix))) {
        return answer(argv[2].endsWith('/bin/' + engineName) ? 0 : 1)
      }
      if (!live && argv[0] === '/bin/test' && argv[1] === '-S') {
        const expectedSocket = engineName === 'docker' ? join(temp, '.docker/run/docker.sock') : podmanSocket
        return answer(socketAvailable && argv[2] === expectedSocket ? 0 : 1)
      }
      const engineAt = argv.findIndex(arg => arg.endsWith('/bin/docker') || arg.endsWith('/bin/podman'))
      if (engineAt !== -1 && argv[0] !== '/bin/test') {
        assert.ok(argv[engineAt].endsWith('/bin/' + engineName), 'must use only the selected engine')
        const command = argv.slice(engineAt + 1).findIndex(arg => ['machine', 'info', 'version', 'image', 'create', 'start', 'wait', 'logs', 'kill', 'rm', 'container'].includes(arg))
        assert.notEqual(command, -1, 'unexpected engine command: ' + argv)
        const args = argv.slice(engineAt + 1 + command)
        calls.push({ args, argv, timeout: opts?.timeoutMs })
        if (!live) return emulator(args, opts)
      }
      return system(argv, { ...options, cwd: opts?.cwd ?? repo, timeout: opts?.timeoutMs ?? 30000 })
    } },
  }
  async function run(command = chromiumLine, seconds = 60, requiredCommit = head) {
    line = command
    timeout = seconds
    expected = requiredCommit
    reports.length = calls.length = 0
    const result = await runProof($, { proof, known: [{ repository, checkoutPath: repo }], localContainer: { engine: engineName, image, machine } })
    assert.equal(reports.length, 1, result.text)
    const body = reports[0]
    assert.equal(body.run, 124)
    assert.equal(body.output_sha256, createHash('sha256').update(body.output).digest('hex'))
    return body
  }
  return { head, run, repo, calls, temp }
}

function engine({ code = 0, timedOut = false, unavailable, image = pinned, output = '',
  machineReport = [machineName, 'running', 'false', machineSocket].join('\n'), info = 'linux true' } = {}) {
  return (args) => {
    if (args[0] === unavailable) return answer(1, '', 'fixture engine unavailable')
    switch (args[0]) {
      case 'version': return answer(0, 'linux\n')
      case 'machine':
        assert.equal(args[1], 'inspect')
        assert.equal(args.at(-1), machineName)
        return answer(0, machineReport + '\n')
      case 'info': return answer(0, info + '\n')
      case 'image':
        assert.equal(args.at(-1), image)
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

suite('Run targeted plugin integration cases for loopback, exact source, unavailable runtime, failure propagation, and cleanup.', () => {
  test('E1779 an unavailable selected engine or image ends before command execution', async t => {
    for (const unavailable of ['version', 'image']) {
      const f = await fixture(t, { emulator: engine({ unavailable }) })
      const body = await f.run()
      assert.equal(body.exit_code, null, JSON.stringify(body))
      assert.match(body.error, /engine|docker|image/i)
      assert.doesNotMatch(body.output, /^(?:not )?ok \d/m)
      assert.ok(f.calls.some(({ args }) => args[0] === unavailable))
      assert.ok(!f.calls.some(({ args }) => args[0] === 'create'))
    }
  })

  test('E1779 dirty source and a mismatched saved commit cannot start the command', async t => {
    const f = await fixture(t, { emulator: engine() })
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
    const f = await fixture(t, { emulator: engine({ code: 19, output }) })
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
    const f = await fixture(t, { emulator: engine({ timedOut: true, output: 'started fixture\n' }) })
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
    const f = await fixture(t, { emulator: args => {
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

  test('E1779 Podman scopes the pinned image and all container operations to the selected rootless local machine', async t => {
    const output = 'TAP version 13\nnot ok 1 - synthetic Podman case\n1..1\n'
    for (const image of [imageId, pinned]) {
      const f = await fixture(t, { engineName: 'podman', machine: machineName, image, emulator: engine({ image, code: 18, output }) })
      const command = 'node --test chromium.mjs'
      const body = await f.run(command)
      assert.equal(body.exit_code, 18, JSON.stringify(body))
      assert.equal(body.output, output)
      assert.equal(body.commit, f.head)
      assert.equal(body.sandbox, 'container')
      assert.deepEqual(f.calls.map(({ args }) => args[0]), ['machine', 'info', 'image', 'create', 'start', 'wait', 'logs', 'rm'])
      for (const { args, argv } of f.calls) {
        assert.ok(argv.includes('-i'), 'the host client must use a scrubbed environment')
        assert.ok(!argv.includes(token))
        if (args[0] === 'machine') assert.equal(args.at(-1), machineName)
        else {
          assert.ok(argv.includes('--url'))
          assert.equal(argv[argv.indexOf('--url') + 1], 'unix://' + machineSocket)
          assert.ok(!argv.includes('--connection'))
        }
      }
      const { args } = f.calls.find(({ args }) => args[0] === 'create')
      assert.equal(args[args.indexOf('--pull') + 1], 'never')
      assert.equal(args[args.indexOf('--network') + 1], 'none')
      assert.equal(args[args.indexOf('--cap-drop') + 1], 'ALL')
      assert.ok(!args.includes('--privileged'))
      assert.ok(args.includes('--http-proxy=false'))
      assert.ok(args.includes(imageId))
      assert.ok(args.includes(command))
      const mounts = args.flatMap((arg, i) => arg === '--mount' ? [args[i + 1]] : [])
      assert.equal(mounts.length, 1)
      assert.match(mounts[0], /(?:^|,)(?:readonly|ro)(?:,|$)/)
      const source = /(?:^|,)(?:src|source)=([^,]+)/.exec(mounts[0])[1]
      assert.ok(source.startsWith(f.temp + '/.codebook-container-'), 'source must be staged inside the Podman-shared home directory')
      assert.equal(existsSync(source), false)
      assert.equal(f.calls.at(-1).args.at(-1), containerId)
    }
  })

  test('E1779 Podman rejects foreign sockets, mismatched machines and rootful or stopped machines before connecting', async t => {
    const invalid = [
      [machineName, 'running', 'false', 'ssh://foreign.example.test/run/podman.sock'],
      [machineName, 'running', 'false', machineSocket.replace(machineName, 'other-machine')],
      [machineName, 'running', 'false', machineSocket.replace('/xx/', '/yy/')],
      ['other-machine', 'running', 'false', machineSocket],
      [machineName, 'stopped', 'false', machineSocket],
      [machineName, 'running', 'true', machineSocket],
    ]
    for (const fields of invalid) {
      const f = await fixture(t, { engineName: 'podman', machine: machineName, podmanSocket: fields[3], emulator: engine({ machineReport: fields.join('\n') }) })
      const body = await f.run()
      assert.equal(body.exit_code, null, JSON.stringify(body))
      assert.equal(body.commit, null)
      assert.equal(body.output, '')
      assert.deepEqual(f.calls.map(({ args }) => args[0]), ['machine'])
    }
  })

  test('E1779 a missing local Podman socket, rootful service or mismatched immutable ID cannot start a proof', async t => {
    for (const problem of ['socket', 'rootful', 'image']) {
      const image = problem === 'image' ? 'sha256:' + '8'.repeat(64) : imageId
      const f = await fixture(t, { engineName: 'podman', machine: machineName, image, socketAvailable: problem !== 'socket',
        emulator: engine({ image, info: problem === 'rootful' ? 'linux false' : 'linux true' }) })
      const body = await f.run()
      assert.equal(body.exit_code, null, JSON.stringify(body))
      assert.equal(body.commit, null)
      assert.equal(body.output, '')
      const expectedCalls = problem === 'socket' ? ['machine'] : problem === 'rootful' ? ['machine', 'info'] : ['machine', 'info', 'image']
      assert.deepEqual(f.calls.map(({ args }) => args[0]), expectedCalls)
    }
  })
})

const liveEngine = process.env.CODEBOOK_PROOF_CONTAINER_ENGINE
const liveImage = process.env.CODEBOOK_PROOF_CONTAINER_IMAGE
const liveMachine = process.env.CODEBOOK_PROOF_CONTAINER_MACHINE
const unavailable = process.platform !== 'darwin' ? 'requires the macOS plugin host'
  : !liveEngine && !liveImage && !liveMachine ? 'no operator-selected local engine and installed pinned Chromium image' : false

test('Exercise the production local proof execution path with a real local container and a Chromium launch and inspect exit status, sandbox identity, and revision.', { skip: unavailable }, async t => {
  assert.ok(['docker', 'podman'].includes(liveEngine), 'select Docker Desktop or a rootless local Podman machine')
  const digest = liveEngine === 'podman' ? /^(?:[a-z0-9][a-z0-9./:_-]*@)?sha256:[0-9a-f]{64}$/ : /@sha256:[0-9a-f]{64}$/
  assert.match(liveImage || '', digest, 'select an installed immutable image supported by this engine')
  const f = await fixture(t, { engineName: liveEngine, image: liveImage, machine: liveMachine, live: true })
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
  if (liveEngine === 'docker') query[query.indexOf('--config') + 1] = f.temp
  else query[query.findIndex(arg => arg.startsWith('HOME='))] = 'HOME=' + f.temp
  const absent = await system([...query, 'container', 'inspect', id], { cwd: f.temp, timeout: 10000 })
  assert.notEqual(absent.exitCode, 0)
  assert.match(absent.stderr, /no such (?:object|container)|no container with (?:name or )?ID/i)
  t.diagnostic('Chromium case passed at fixture commit ' + f.head + ' in ' + liveImage)
})
