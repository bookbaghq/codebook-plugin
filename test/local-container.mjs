// Exercise the production claim, checkout, container transport and report path. The queue and report endpoint are local
// stand-ins. Contract cases emulate the selected engine; the opt-in E1778 case runs an actual container.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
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

// Linux contract workers emulate the Mac's /private/tmp spelling for host filesystem calls.
const hostStage = path => process.platform === 'linux' ? path.replace(/^\/private\/tmp\/codebook-container-/, '/tmp/codebook-container-') : path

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
  assert.equal(existsSync('proof.mjs'), false, 'the host-side plugin loader stays outside the fixture checkout')
  assert.deepEqual(readdirSync('.').sort(), ['.gitignore', 'chromium.mjs'])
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
  for (const base of ['/opt/codebook-browser/browsers', '/ms-playwright']) {
    if (!existsSync(base)) continue
    for (const dir of readdirSync(base).filter(name => name.startsWith('chromium'))) {
      for (const executable of ['chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-linux/headless_shell',
        'chrome-headless-shell-linux-arm64/chrome-headless-shell', 'chrome-headless-shell-linux64/chrome-headless-shell'])
        browsers.push(base + '/' + dir + '/' + executable)
    }
  }
  const chromium = browsers.find(existsSync)
  assert.ok(chromium, 'The installed image must provide a Chromium executable')
  t.diagnostic('Launching ' + chromium)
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
  const binary = engineName === 'podman-bwrap' ? 'podman' : engineName
  // Podman machine discovery needs the real operator home. Ordinary proof caches and the synthetic
  // checkout remain private to the fixture. Docker needs only its explicit local socket.
  const operatorHome = live && binary === 'podman' ? process.env.HOME : temp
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
  const reports = [], calls = [], stages = []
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
      if (argv[0] === '/usr/bin/mktemp' && argv[1] === '-d' && argv[2].endsWith('codebook-container-XXXXXXXX')) {
        const response = await system(live ? argv : argv.map(hostStage), options)
        if (response.exitCode === 0) {
          stages.push(response.stdout.trimEnd())
          if (!live && argv[2] !== hostStage(argv[2])) response.stdout = '/private' + response.stdout
        }
        return response
      }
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
        return answer(argv[2].endsWith('/bin/' + binary) ? 0 : 1)
      }
      if (!live && argv[0] === '/bin/test' && argv[1] === '-S') {
        const expectedSocket = engineName === 'docker' ? join(temp, '.docker/run/docker.sock') : podmanSocket
        return answer(socketAvailable && argv[2] === expectedSocket ? 0 : 1)
      }
      const engineAt = argv.findIndex(arg => arg.endsWith('/bin/docker') || arg.endsWith('/bin/podman'))
      if (engineAt !== -1 && argv[0] !== '/bin/test') {
        assert.ok(argv[engineAt].endsWith('/bin/' + binary), 'must use only the selected engine')
        const command = argv.slice(engineAt + 1).findIndex(arg => ['machine', 'info', 'version', 'image', 'create', 'start', 'wait', 'logs', 'kill', 'rm', 'container'].includes(arg))
        assert.notEqual(command, -1, 'unexpected engine command: ' + argv)
        const args = argv.slice(engineAt + 1 + command)
        const event = { args, argv, timeout: opts?.timeoutMs }
        if (live && args[0] === 'machine' && args[1] === 'ssh' && args.at(-1).endsWith('/guest.sh submit')) {
          assert.equal(stages.length, 1)
          event.attempt = JSON.parse(readFileSync(join(stages[0], 'request.json'), 'utf8')).attempt
          assert.match(event.attempt, /^[a-f0-9]{32}$/)
          // Preserve the host's restricted SSH wrapper for the read-only cleanup observation after stage removal.
          const client = join(temp, 'cleanup-client')
          await mkdir(client, { mode: 0o700 })
          await copyFile(join(stages[0], 'config', 'ssh'), join(client, 'ssh'))
          event.cleanupPrefix = argv.slice(0, -1).map(arg => arg.startsWith('PATH=') ? 'PATH=' + client + ':/usr/bin:/bin' : arg)
        }
        calls.push(event)
        if (!live) return emulator(args, opts)
      }
      return system(live ? argv : argv.map(hostStage), { ...options, cwd: opts?.cwd ?? repo, timeout: opts?.timeoutMs ?? 30000 })
    } },
  }
  async function run(command = chromiumLine, seconds = 60, requiredCommit = head) {
    line = command
    timeout = seconds
    expected = requiredCommit
    reports.length = calls.length = stages.length = 0
    const result = await runProof($, { proof, known: [{ repository, checkoutPath: repo }], localContainer: { engine: engineName, image, machine } })
    assert.equal(reports.length, 1, result.text)
    const body = reports[0]
    assert.equal(body.run, 124)
    assert.equal(body.output_sha256, createHash('sha256').update(body.output).digest('hex'))
    return body
  }
  return { head, run, repo, calls, stages, temp, git }
}

function engine({ code = 0, timedOut = false, unavailable, image = pinned, output = '', shared = true, started = true,
  machineReport = [machineName, 'running', 'false', machineSocket].join('\n'), info = 'linux true' } = {}) {
  let startMarker = ''
  return (args) => {
    if (args[0] === unavailable) return answer(1, '', 'fixture engine unavailable')
    switch (args[0]) {
      case 'version': return answer(0, 'linux\n')
      case 'machine': {
        if (args[1] === 'ssh') {
          assert.equal(args[2], machineName)
          const remote = args.slice(3).join(' ')
          const match = /^\/usr\/bin\/cat (\/private\/tmp\/codebook-container-[a-zA-Z0-9]{8})\/share-token$/.exec(remote)
          assert.ok(match, 'unexpected Podman guest command: ' + remote)
          const stage = hostStage(match[1])
          assert.equal(statSync(stage).mode & 0o077, 0, 'the per-attempt staging directory must be private')
          const marker = readFileSync(join(stage, 'share-token'), 'utf8').trimEnd()
          assert.match(marker, /^[0-9a-f]{32}$/)
          return shared ? answer(0, marker + '\n') : answer(0, 'different share\n')
        }
        assert.equal(args[1], 'inspect')
        assert.equal(args.at(-1), machineName)
        return answer(0, machineReport + '\n')
      }
      case 'info': return answer(0, info + '\n')
      case 'image':
        assert.equal(args.at(-1), image)
        return answer(0, imageId + ' linux none\n')
      case 'create': {
        const label = args[args.indexOf('--label') + 1]
        assert.match(label, /^com\.codebook\.proof-attempt=[a-f0-9]{32}$/)
        startMarker = 'CODEBOOK_STARTED_' + label.split('=')[1] + '\n'
        const mounts = args.flatMap((arg, index) => arg === '--mount' ? [args[index + 1]] : [])
        assert.equal(mounts.length, 1)
        const source = /(?:^|,)(?:src|source)=([^,]+)/.exec(mounts[0])?.[1]
        assert.ok(source, 'expected the staged checkout bind mount')
        assert.deepEqual(readdirSync(hostStage(source)).sort(), ['.gitignore', 'chromium.mjs'])
        return answer(0, containerId + '\n')
      }
      case 'start': return answer(0, containerId + '\n')
      case 'wait':
        if (timedOut) throw new Error('process timed out')
        return answer(0, code + '\n')
      case 'logs': return answer(0, (started ? startMarker : '') + output)
      case 'kill': case 'rm': return answer(0, containerId + '\n')
      default: throw new Error('unrecognized fixture engine command: ' + args[0])
    }
  }
}

function guestEngine({ code = 0, output = '', timedOut = false, available = true, cleanup = true } = {}) {
  const control = engine()
  const requests = []
  function respond(args) {
    const guest = args[0] === 'machine' && args[1] === 'ssh' ? args.slice(3).join(' ') : ''
    if (!guest.startsWith('/usr/bin/bash ')) return control(args)
    assert.equal(args[2], machineName)
    const call = /^\/usr\/bin\/bash (\/private\/tmp\/codebook-container-[a-zA-Z0-9]{8})\/guest\.sh (submit|cancel)$/.exec(guest)
    assert.ok(call, 'unexpected guest-side controller: ' + guest)
    if (!available) return answer(127, '', '/usr/bin/bash: not found')
    const [, guestStage, operation] = call
    if (operation === 'cancel') return answer()
    const stage = hostStage(guestStage)
    const request = JSON.parse(readFileSync(join(stage, 'request.json'), 'utf8'))
    assert.match(request.attempt, /^[0-9a-f]{32}$/)
    assert.equal(request.stage, guestStage)
    assert.equal(request.image, imageId)
    assert.deepEqual(readdirSync(join(stage, 'source')).sort(), ['.gitignore', 'chromium.mjs'])
    assert.equal(guest.includes(request.line), false, 'the approved command must stay out of the VM control command')
    assert.ok(!JSON.stringify(request).includes(token))
    requests.push(request)
    writeFileSync(join(stage, 'started'), '')
    writeFileSync(join(stage, 'output'), output)
    writeFileSync(join(stage, 'final.json'), JSON.stringify({ started: true, exitCode: timedOut || !cleanup ? null : code, isTimedOut: timedOut,
      isTruncated: false, cleanupConfirmed: cleanup, ms: 8, error: cleanup ? null : 'Guest cleanup is unconfirmed.' }))
    return answer()
  }
  return { respond, requests }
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
    const stop = f.calls.findIndex(({ args }) => args[0] === 'kill')
    assert.ok(stop > 0)
    assert.deepEqual(f.calls.slice(stop).map(({ args }) => [args[0], args.at(-1)]),
      [['kill', containerId], ['logs', containerId], ['rm', containerId]])
  })

  test('E1779 an OCI container that cannot prepare its working directory reports a setup failure', async t => {
    const f = await fixture(t, { engineName: 'podman', machine: machineName,
      emulator: engine({ started: false, code: 1, output: 'cp: cannot create /work/chromium.mjs: Permission denied\n' }) })
    const body = await f.run()
    assert.equal(body.exit_code, null, JSON.stringify(body))
    assert.equal(body.commit, null)
    assert.match(body.error, /start|setup|working directory/i)
    assert.doesNotMatch(body.output, /^(?:not )?ok \d/m)
    assert.equal(f.calls.at(-1).args[0], 'rm')
    assert.equal(existsSync(f.stages[0]), false)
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
      const control = f.calls.filter(({ args }) => args[0] !== 'machine' || args[1] !== 'ssh')
      const shares = f.calls.filter(({ args }) => args[0] === 'machine' && args[1] === 'ssh')
      assert.equal(shares.length, 1)
      assert.ok(f.calls.indexOf(shares[0]) < f.calls.indexOf(f.calls.find(({ args }) => args[0] === 'create')))
      assert.deepEqual(control.map(({ args }) => args[0]), ['machine', 'info', 'image', 'create', 'start', 'logs', 'wait', 'logs', 'rm'])
      for (const { args, argv } of f.calls) {
        assert.ok(argv.includes('-i'), 'the host client must use a scrubbed environment')
        assert.ok(!argv.includes(token))
        if (args[0] === 'machine') assert.equal(args[1] === 'ssh' ? args[2] : args.at(-1), machineName)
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
      assert.match(source, /^\/private\/tmp\/codebook-container-[a-zA-Z0-9]{8}\/source$/)
      assert.ok(args.some(arg => arg.startsWith('/work:') && arg.split(',').includes('mode=1777')))
      assert.equal(existsSync(hostStage(source)), false)
      assert.equal(f.calls.at(-1).args.at(-1), containerId)
    }
  })

  test('E1779 Podman refuses a private stage that the selected machine cannot identify', async t => {
    for (const engineName of ['podman', 'podman-bwrap']) {
      const f = await fixture(t, { engineName, machine: machineName, emulator: engine({ shared: false }) })
      const body = await f.run()
      assert.equal(body.exit_code, null, JSON.stringify(body))
      assert.equal(body.commit, null)
      assert.equal(body.output, '')
      assert.ok(f.calls.some(({ args }) => args[0] === 'machine' && args[1] === 'ssh'))
      assert.ok(!f.calls.some(({ args }) => args[0] === 'create' || args.at(-1).endsWith('/guest.sh submit')))
      assert.equal(f.stages.length, 1)
      assert.equal(existsSync(f.stages[0]), false)
    }
  })

  test('E1779 the selected Podman guest preserves the immutable image, source, saved deadline and actual output', async t => {
    const command = 'node --test chromium.mjs'
    const output = 'TAP version 13\nnot ok 1 - intentional guest fixture failure\n1..1\n'
    for (const timedOut of [false, true]) {
      const guest = guestEngine({ code: 17, output, timedOut })
      const f = await fixture(t, { engineName: 'podman-bwrap', machine: machineName, emulator: guest.respond })
      const body = await f.run(command, 18)
      assert.equal(body.sandbox, 'container', JSON.stringify(body))
      assert.equal(body.commit, f.head)
      assert.equal(body.exit_code, timedOut ? null : 17)
      assert.equal(body.timed_out, timedOut)
      assert.equal(body.output, output)
      assert.equal(guest.requests.length, 1)
      const [request] = guest.requests
      assert.equal(request.commit, f.head)
      assert.equal(request.line, command)
      assert.equal(request.timeout, 18)
      assert.ok(!f.calls.some(({ args }) => ['pull', 'create', 'start'].includes(args[0])))
      assert.equal(f.stages.length, 1)
      assert.equal(existsSync(f.stages[0]), false)
    }
  })

  test('E1779 an unavailable guest prerequisite or unconfirmed cleanup cannot pass the proof', async t => {
    for (const available of [false, true]) {
      const guest = guestEngine({ available, cleanup: false })
      const f = await fixture(t, { engineName: 'podman-bwrap', machine: machineName, emulator: guest.respond })
      const body = await f.run()
      assert.equal(body.exit_code, null, JSON.stringify(body))
      assert.match(body.error, available ? /cleanup/i : /guest|shell|setup|start/i)
      assert.equal(guest.requests.length, available ? 1 : 0)
      assert.ok(!f.calls.some(({ args }) => ['create', 'pull'].includes(args[0])))
      if (!available) {
        assert.equal(body.commit, null)
        assert.equal(body.output, '')
      }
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
  assert.ok(['docker', 'podman', 'podman-bwrap'].includes(liveEngine), 'select docker, podman or podman-bwrap on this Mac')
  const digest = liveEngine === 'docker' ? /@sha256:[0-9a-f]{64}$/ : /^(?:[a-z0-9][a-z0-9./:_-]*@)?sha256:[0-9a-f]{64}$/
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
  assert.equal(f.stages.length, 1)
  assert.equal(existsSync(f.stages[0]), false, 'the owned host stage must be removed')
  assert.equal(await f.git('status', '--porcelain'), '', 'the original checkout must stay clean')
  if (liveEngine === 'podman-bwrap') {
    const submitted = f.calls.find(event => event.attempt)
    assert.ok(submitted, 'the named guest must receive a run-scoped sandbox request')
    const unit = 'codebook-proof-' + submitted.attempt
    const query = async command => system([...submitted.cleanupPrefix, command], { cwd: f.temp, timeout: 10000 })
    // ExecStopPost publishes the receipt just before systemd finishes deactivation and drops RuntimeDirectory.
    const state = await query('for n in 1 2 3 4 5; do state=$(/usr/bin/systemctl --user show --value --property=ActiveState '
      + unit + '.service); [ "$state" = inactive ] && exit 0; /usr/bin/sleep 1; done; exit 1')
    assert.equal(state.exitCode, 0, JSON.stringify(state))
    const runtime = await query('/usr/bin/test ! -e "/run/user/$(id -u)/' + unit + '"')
    assert.equal(runtime.exitCode, 0, JSON.stringify(runtime))
    const storage = await query('/usr/bin/podman container exists ' + unit)
    assert.equal(storage.exitCode, 1, JSON.stringify(storage))
  } else {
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
  }
  t.diagnostic('Chromium case passed at fixture commit ' + f.head + ' in ' + liveImage)
})
