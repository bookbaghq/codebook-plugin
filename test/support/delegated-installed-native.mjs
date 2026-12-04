// A delegated check in a checkout that has its own installed dependencies (SD-297), with the production hook and the
// real system sandbox. Only CodeBook's queue and report address are stand-ins (and the sandbox itself where a second
// one cannot be applied: then its profile is read and the operating system's part is left out, which a NOTE line says).
// Nothing here reaches a network: the
// fixture's node_modules is written by hand in the shape npm leaves, and there is no npm cache at all, so a passing
// import can only have come from the checkout's own node_modules.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFile, mkdtemp, mkdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { loadHook, readableIn, systemSandbox } from './native-hooks.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const temp = await realpath(await mkdtemp(join(tmpdir(), 'codebook-delegated-installed-')))
const exec = promisify(execFile)
const sys = async (argv, cwd, timeout = 310000) => {
  try {
    const { stdout, stderr } = await exec(argv[0], argv.slice(1), {
      cwd,
      env: { PATH: process.env.PATH, HOME: temp, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
      timeout,
      maxBuffer: 16 << 20
    })
    return { exitCode: 0, stdout, stderr }
  } catch (e) {
    return { exitCode: e.code ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' }
  }
}
try {
  const { runProof } = await loadHook(root, temp, 'proof')
  // Where a second sandbox cannot be applied (inside a proof's own box), what the hook asks of the sandbox is read from
  // its profile and the operating system's part is not observed: see systemSandbox.
  const sandbox = await systemSandbox(sys)
  const repo = join(temp, 'fixture')
  const modules = join(repo, 'node_modules')
  const record = join(modules, '.package-lock.json')
  await mkdir(join(repo, 'test'), { recursive: true })
  const git = async (...args) => {
    const out = await sys(
      ['git', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', '-c', 'core.hooksPath=/dev/null', ...args],
      repo
    )
    assert.equal(out.exitCode, 0, out.stderr)
    return out.stdout.trim()
  }
  await git('init', '-b', 'main')
  await git('remote', 'add', 'origin', 'https://github.com/fixture/installed.git')

  // What the command must never read: this fixture's home, the developer's real one, ignored folders, Git's own.
  const realHome = homedir()
  await mkdir(join(temp, '.ssh'))
  await writeFile(join(temp, '.ssh', 'id_fixture'), 'a key that is not one')
  await writeFile(join(temp, 'home-note.txt'), 'a file in the home folder')

  const locked = {
    version: '1.0.0',
    resolved: 'https://registry.npmjs.org/unit-dep/-/unit-dep-1.0.0.tgz',
    integrity: 'sha512-' + createHash('sha512').update('unit-dep 1.0.0').digest('base64')
  }
  const lock = { name: 'fixture', lockfileVersion: 3, requires: true, packages: { '': { name: 'fixture' }, 'node_modules/unit-dep': locked } }
  await writeFile(join(repo, 'package.json'), JSON.stringify({ name: 'fixture', private: true, dependencies: { 'unit-dep': '1.0.0' } }))
  await writeFile(join(repo, 'package-lock.json'), JSON.stringify(lock))
  await writeFile(join(repo, '.gitignore'), 'node_modules\nlog/\n*.sqlite3\n')
  await writeFile(
    join(repo, 'test', 'unit.mjs'),
    "import assert from 'node:assert/strict'\nimport value from 'unit-dep'\nassert.equal(value, 42)\nconsole.log('PASS lockfile dependency loaded')\n"
  )
  await writeFile(
    join(repo, 'test', 'staged.mjs'),
    `import assert from 'node:assert/strict'
import fs from 'node:fs'
import value from 'unit-dep'
// The command runs in a copy of the commit: what Git ignores was never copied there, and the dependency is.
assert.notEqual(fs.realpathSync(process.cwd()), ${JSON.stringify(repo)})
assert.equal(fs.existsSync('log'), false)
assert.equal(fs.existsSync('local.sqlite3'), false)
assert.equal(fs.existsSync('test/staged.mjs'), true)
assert.equal(value, 42)
console.log('PASS ignored folders are not in the source')
`
  )
  await writeFile(
    join(repo, 'test', 'hidden.mjs'),
    `import assert from 'node:assert/strict'
import fs from 'node:fs'
const checkout = ${JSON.stringify(repo)}
const denied = process.platform === 'darwin' ? ['EPERM'] : ['ENOENT', 'EACCES', 'EPERM']
const refused = (path) => assert.throws(() => fs.readFileSync(path), error => denied.includes(error.code), path)
// The command runs in a copy of the commit: what Git ignores was never copied there.
assert.notEqual(fs.realpathSync(process.cwd()), checkout)
assert.equal(fs.existsSync('log'), false)
assert.equal(fs.existsSync('local.sqlite3'), false)
// And the checkout itself is closed to it, but for the dependencies.
refused(checkout + '/log/app.log')
refused(checkout + '/local.sqlite3')
refused(checkout + '/test/unit.mjs')
if (process.platform === 'linux') assert.deepEqual(fs.readdirSync(checkout), ['node_modules'])
else assert.throws(() => fs.readdirSync(checkout), { code: 'EPERM' })
assert.throws(() => fs.readdirSync(checkout + '/log'), error => denied.includes(error.code))
assert.match(fs.readFileSync(checkout + '/node_modules/unit-dep/index.cjs', 'utf8'), /42/)
// Something in node_modules that is no package of the lockfile is not a dependency either.
refused(checkout + '/node_modules/.cache/build.txt')
refused('node_modules/.cache/build.txt')
console.log('PASS ignored folders are not readable')
`
  )
  await writeFile(
    join(repo, 'test', 'box.mjs'),
    `import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
const checkout = ${JSON.stringify(repo)}
const homes = ${JSON.stringify([temp, realHome])}
const denied = process.platform === 'darwin' ? ['EPERM'] : ['ENOENT', 'EACCES', 'EPERM']
for (const home of homes) {
  assert.notEqual(process.env.HOME, home)
  if (process.platform === 'darwin') assert.throws(() => fs.readdirSync(home), { code: 'EPERM' }, home)
}
const refused = path => assert.throws(() => fs.readFileSync(path), error => denied.includes(error.code), path)
refused(homes[0] + '/home-note.txt')
refused(homes[0] + '/.ssh/id_fixture')
if (process.platform === 'linux') refused('/proc/1/root' + homes[0] + '/home-note.txt')
assert.equal(fs.existsSync('.git'), false)
refused(checkout + '/.git/HEAD')
assert.throws(() => fs.writeFileSync('package-lock.json', 'changed'))
assert.throws(() => fs.writeFileSync(checkout + '/node_modules/unit-dep/index.cjs', 'changed'), error =>
  (process.platform === 'darwin' ? ['EPERM'] : ['EROFS', 'EACCES', 'EPERM']).includes(error.code))
assert.match(fs.readFileSync(checkout + '/node_modules/unit-dep/index.cjs', 'utf8'), /42/)
// A host that is not this computer: the sandbox refuses the connection itself, so nothing is sent and nothing waits.
const outside = await new Promise((resolve) => {
  const socket = net.connect({ host: '192.0.2.1', port: 80 })
  const timer = setTimeout(() => { socket.destroy(); resolve('no answer') }, 4000)
  socket.once('connect', () => { clearTimeout(timer); socket.destroy(); resolve('connected') })
  socket.once('error', (error) => { clearTimeout(timer); resolve(error.code) })
})
assert.ok((process.platform === 'darwin' ? ['EPERM'] : ['ENETUNREACH', 'EPERM', 'EACCES']).includes(outside), outside)
// This computer itself stays reachable: a test may start a server and call it.
const server = http.createServer((_request, response) => response.end('loopback'))
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const answer = await fetch('http://127.0.0.1:' + server.address().port + '/')
assert.equal(await answer.text(), 'loopback')
server.close()
console.log('PASS box hides home and outside hosts')
`
  )
  await git('add', '.')
  await git('commit', '-m', 'pinned fixture with a lockfile')
  const commit = await git('rev-parse', 'HEAD')

  // The run's own installed dependencies, as "npm ci" leaves them, and what else lies about in a working checkout.
  const install = async () => {
    await rm(modules, { recursive: true, force: true })
    await mkdir(join(modules, 'unit-dep'), { recursive: true })
    await mkdir(join(modules, '.cache'))
    await writeFile(join(modules, 'unit-dep', 'package.json'), JSON.stringify({ name: 'unit-dep', version: '1.0.0', main: 'index.cjs' }))
    await writeFile(join(modules, 'unit-dep', 'index.cjs'), 'module.exports = 42\n')
    await writeFile(join(modules, '.cache', 'build.txt'), 'a build cache')
    await writeFile(record, JSON.stringify({ name: 'fixture', lockfileVersion: 3, requires: true, packages: { 'node_modules/unit-dep': locked } }))
  }
  await install()
  await mkdir(join(repo, 'log'))
  await writeFile(join(repo, 'log', 'app.log'), 'a private log line')
  await writeFile(join(repo, 'local.sqlite3'), 'a local database')
  assert.equal(await git('status', '--porcelain'), '')

  const target = {
    proof: 123,
    repository: 'fixture/installed',
    worktree: repo,
    branch: 'main',
    commands: ['fixture'],
    delegated_focused_version: 1,
    dependency_wait_version: 1,
    commit
  }
  let line = 'node test/unit.mjs'
  let reports = []
  let calls = []
  const $ = {
    clock: { now: async () => Date.now() },
    env: { get: async (name) => (name === 'HOME' ? temp : undefined) },
    cwd: async () => repo,
    process: {
      run: async (argv, opt) => {
        const res = await sandbox.run(argv, opt?.cwd || repo, opt?.timeoutMs)
        if (res.exitCode && argv.includes('-I')) console.error('Native preparer:', res.stderr.slice(-900))
        return res
      }
    },
    mcp: {
      connect: async () => ({ isConnected: true, server: 'plugin:codebook:codebook' }),
      call: async (_server, name, args) => {
        assert.equal(name, 'claim_proof')
        calls.push(args)
        const value = args.peek
          ? { waiting: [target] }
          : {
              proof: args.proof,
              token: 'fixture',
              report_url: 'http://fixture.invalid/proof',
              expected_commit: commit,
              repository: { id: 1, full_name: target.repository },
              proof_scope: 'focused',
              recipe: { revision: 1, install: '', network: 'loopback' },
              steps: [{ run: 124, name: 'fixture', line, timeout_seconds: 30, baseline: false, delegated_focused: true }]
            }
        return { structuredContent: value, content: [{ type: 'text', text: JSON.stringify(value) }] }
      }
    },
    http: {
      fetch: async (_url, req) => {
        const body = JSON.parse(req.body)
        reports.push(body)
        return { ok: true, text: JSON.stringify({ data: true, status: body.error ? 'error' : body.exit_code === 0 ? 'passed' : 'failed', tests: 1 }) }
      }
    }
  }
  /** One delegated proof of `command`, taken and reported: what CodeBook was sent, and what the session was told. */
  const prove = async (command) => {
    line = command
    reports = []
    calls = []
    sandbox.profiles.length = 0
    const result = await runProof($, { proof: 123, known: [{ repository: target.repository, checkoutPath: repo }], hint: { worktree: repo, branch: 'main' } })
    assert.equal(result.isRun, true, JSON.stringify(result))
    assert.equal(reports.length, 1, JSON.stringify(result))
    // Never left waiting: a proof in a checkout with installed dependencies runs or ends.
    assert.equal(calls.some((one) => one.dependency_wait), false)
    assert.equal(reports[0].sandbox, process.platform === 'darwin' ? 'seatbelt' : 'bubblewrap')
    assert.equal(reports[0].network, 'loopback')
    // The box the hook put around the command itself (macOS: the Seatbelt profile and the environment it was given).
    const box = sandbox.profiles.find((one) => one.argv.at(-1) === command.split(' ').at(-1) && one.argv.includes('node'))
    return { report: reports[0], text: result.text, box }
  }
  const covered = (box, path) => readableIn(box.profile).some((folder) => path === folder || path.startsWith(folder + '/'))
  const passed = (report, said) => {
    assert.equal(report.exit_code, 0, report.output + (report.error ?? ''))
    assert.match(report.output, said)
    assert.equal(report.commit, commit)
    assert.equal(report.dirty, false)
    assert.equal(report.error, undefined)
  }
  const notRun = (report) => {
    assert.equal(report.exit_code, null)
    assert.doesNotMatch(report.output, /PASS/)
  }

  // 1. The test imports a package the lockfile names; node_modules is in the checkout, ignored by Git.
  const ran = await prove('node test/unit.mjs')
  passed(ran.report, /PASS lockfile dependency loaded/)
  assert.match(ran.report.output, /Installed dependencies [a-f0-9]{64}; Node .+package-lock\.json=[a-f0-9]{64}; read-only from the run's worktree: package-lock\.json \(1 packages, install record [a-f0-9]{16}\)/)
  assert.equal(await git('status', '--porcelain'), '')
  console.log('PASS delegated proof runs a test that needs lockfile dependencies')

  // 2. Anything Git would report beside the commit still ends the proof before the command starts.
  await writeFile(join(repo, 'notes.txt'), 'not ignored')
  const untracked = await prove('node test/unit.mjs')
  notRun(untracked.report)
  assert.equal(untracked.report.commit, null)
  assert.equal(untracked.report.dirty, true)
  assert.match(untracked.report.error, /not the pinned commit alone/)
  assert.match(untracked.report.output, /untracked file that Git does not ignore: notes\.txt/)
  assert.match(untracked.text, /not run: .*untracked file that Git does not ignore: notes\.txt/)
  await rm(join(repo, 'notes.txt'))
  await appendFile(join(repo, 'test', 'unit.mjs'), "console.log('changed after the commit')\n")
  const changed = await prove('node test/unit.mjs')
  notRun(changed.report)
  assert.equal(changed.report.dirty, true)
  assert.match(changed.report.output, /changed tracked file: test\/unit\.mjs/)
  // A change Git was told not to look at is still a change.
  await git('update-index', '--assume-unchanged', 'test/unit.mjs')
  const unseen = await prove('node test/unit.mjs')
  notRun(unseen.report)
  assert.equal(unseen.report.dirty, true)
  assert.match(unseen.report.output, /does not compare with the checkout/)
  await git('update-index', '--no-assume-unchanged', 'test/unit.mjs')
  await git('checkout', '--', 'test/unit.mjs')
  assert.equal(await git('status', '--porcelain'), '')
  console.log('PASS delegated proof still refuses an untracked or changed file')

  // 3. log/ and a local database are ignored, so they are present, refuse nothing, and cannot be read.
  const staged = await prove('node test/staged.mjs')
  passed(staged.report, /PASS ignored folders are not in the source/)
  if (process.platform === 'darwin') {
    // What the hook asks of the sandbox: nothing is readable but what it names, and of the checkout it names only
    // node_modules, with the entry that is no lockfile package refused again after it.
    const { profile } = staged.box
    assert.ok(profile.split('\n').includes('(deny file-read* file-write* (subpath "/"))'))
    for (const path of ['/log/app.log', '/local.sqlite3', '/test/unit.mjs', '']) assert.equal(covered(staged.box, repo + path), false, path)
    assert.equal(covered(staged.box, modules + '/unit-dep/index.cjs'), true)
    const refusal = profile.indexOf('(deny file-read* (subpath "' + modules + '/.cache"))')
    assert.ok(refusal > profile.indexOf('(allow file-read* '), 'the build cache in node_modules is refused after the folder is allowed')
  }
  // And what the operating system then does with it.
  if (sandbox.applies) passed((await prove('node test/hidden.mjs')).report, /PASS ignored folders are not readable/)
  console.log('PASS delegated proof ignores and hides non-dependency ignored folders')

  // 4. Dependencies that are not the lockfile's, or cannot be shown to be, end the proof with that reason.
  const unprepared = async (reason) => {
    const { report, text } = await prove('node test/unit.mjs')
    notRun(report)
    assert.match(report.error, /^Dependencies could not be prepared, so the delegated check did not run: /)
    assert.match(report.error, reason)
    assert.match(text, reason)
    // The checkout itself was the commit alone: only its dependencies were not usable.
    assert.equal(report.commit, commit)
    assert.equal(report.dirty, false)
    await install()
  }
  const written = async (change) => {
    const saved = JSON.parse(await readFile(record, 'utf8'))
    change(saved.packages)
    await writeFile(record, JSON.stringify(saved))
  }
  await written((packages) => { packages['node_modules/unit-dep'].version = '1.0.1' })
  await unprepared(/Installed node_modules\/unit-dep differs from package-lock\.json/)
  await written((packages) => { packages['node_modules/unit-dep'].integrity = 'sha512-' + createHash('sha512').update('other bytes').digest('base64') })
  await unprepared(/Installed node_modules\/unit-dep differs from package-lock\.json/)
  await written((packages) => { packages['node_modules/left-over'] = { version: '2.0.0', extraneous: true } })
  await unprepared(/Installed node_modules\/left-over is not in package-lock\.json/)
  await written((packages) => { delete packages['node_modules/unit-dep'] })
  await unprepared(/node_modules\/unit-dep from package-lock\.json is not installed/)
  await writeFile(join(modules, 'unit-dep', 'package.json'), JSON.stringify({ name: 'unit-dep', version: '9.9.9', main: 'index.cjs' }))
  await unprepared(/installed files of node_modules\/unit-dep are not version 1\.0\.0 of package-lock\.json/)
  await rm(record)
  await unprepared(/node_modules has no npm install record \(\.package-lock\.json\)/)
  await rename(modules, join(temp, 'elsewhere'))
  await symlink(join(temp, 'elsewhere'), modules)
  await unprepared(/node_modules is a link or a file, not an installed folder/)
  console.log('PASS delegated proof names a dependency preparation failure')

  // 5. With dependencies readable, the box is otherwise what it was: no home folder, no Git folder, loopback only.
  const boxed = await prove('node test/unit.mjs')
  passed(boxed.report, /PASS lockfile dependency loaded/)
  if (process.platform === 'darwin') {
    const lines = boxed.box.profile.split('\n')
    for (const path of [temp + '/home-note.txt', temp + '/.ssh/id_fixture', realHome + '/.ssh/id_ed25519', realHome + '/Documents', repo + '/.git/HEAD', repo + '/package-lock.json'])
      assert.equal(covered(boxed.box, path), false, path)
    // No network but this computer.
    assert.ok(lines.includes('(deny network*)'))
    assert.deepEqual(lines.filter((one) => one.startsWith('(allow network')), [
      '(allow network-outbound (remote ip "localhost:*"))',
      '(allow network-inbound (local ip "localhost:*"))',
      '(allow network-bind (local ip "localhost:*"))'
    ])
    // One folder to write in, which is also the only home the command is told of.
    const writes = [...(lines.find((one) => one.startsWith('(allow file-write* ')) ?? '').matchAll(/\(subpath "([^"]*)"\)/g)].map((found) => found[1])
    assert.equal(writes.length, 1)
    assert.match(writes[0], /^(?:\/private)?\/tmp\/codebook-delegated-[A-Za-z0-9]+\/work$/)
    assert.deepEqual(boxed.box.argv.filter((one) => /^(?:HOME|TMPDIR)=/.test(one)), ['HOME=' + writes[0], 'TMPDIR=' + writes[0]])
    assert.deepEqual(boxed.box.argv.slice(0, 2), ['/usr/bin/env', '-i'])
  }
  if (sandbox.applies) passed((await prove('node test/box.mjs')).report, /PASS box hides home and outside hosts/)
  console.log('PASS delegated proof box still hides home and blocks outside hosts')
} finally {
  await rm(temp, { recursive: true, force: true })
}
