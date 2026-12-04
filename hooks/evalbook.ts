// EvalBook owns execution, the standalone program and the signed receipt.
import type { EngineInterface } from 'claude-code'
import type { CodebookCheckout } from '../types'
import { checkoutFor } from './proof'
import { acquireProgram, programSha256 } from './evalbook-program'

const prefixes = ['/opt/homebrew', '/usr/local', '/usr']
const runnerFiles = prefixes.map(prefix => prefix + '/lib/node_modules/evalbook-runner/evalbook-runner.mjs')
const hostPath = 'PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'
const cleanNode = ['/usr/bin/env', '-u', 'NODE_OPTIONS', '-u', 'NODE_PATH', hostPath]
const deployedOrigin = 'https://evalbook.bookbag.ai'
// Resolve only global npm installations. A symlink into a development/story checkout is ineligible.
const findRunner = `const fs = require('node:fs');
const { dirname } = require('node:path');
if (Number(process.versions.node.split('.')[0]) < 20) process.exit(1);
function trusted(file) {
  for (let current = file; current !== '/'; current = dirname(current)) {
    const stat = fs.statSync(current);
    if ((stat.mode & 0o002) || (stat.uid !== 0 && stat.uid !== process.getuid())) return false;
  }
  return true;
}
for (const file of process.argv.slice(1)) {
  try {
    if (fs.realpathSync(file) === file && fs.statSync(file).isFile() && trusted(file)) {
      process.stdout.write(file); break;
    }
  } catch {}
}`

// The plugin host closes pending effects when a hook returns. A detached Node supervisor keeps the ordered CLI runs alive.
export const runProofs = `const { spawnSync } = require('node:child_process');
const [digest, runner, checkout, endpoint, ...ids] = process.argv.slice(1);
const fs = require('node:fs');
const { createHash } = require('node:crypto');
function verifyPinned() {
  const fd = fs.openSync(runner, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    return stat.isFile() && stat.uid === process.getuid() && stat.nlink === 1 && !(stat.mode & 0o077) &&
      stat.size > 0 && stat.size <= 512 * 1024 && createHash('sha256').update(fs.readFileSync(fd)).digest('hex') === digest;
  } finally { fs.closeSync(fd) }
}
for (let i = 0; i < ids.length; i += 2) {
  if (digest !== '-' && !verifyPinned()) process.exit(1);
  const result = spawnSync(process.execPath, [runner, '--proof', ids[i], '--checkout', checkout, '--project', ids[i + 1], '--url', endpoint], {stdio: 'ignore', cwd: '/'});
  if (result.error) process.exitCode = 1;
}`
export const startProofs = `const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['-e', ...process.argv.slice(1)], {detached: true, stdio: 'ignore', cwd: '/'});
child.once('error', () => { process.exitCode = 1 });
child.once('spawn', () => { child.unref(); process.stdout.write('started') });`

// The native hook runtime supplies URL, while the host declaration set excludes the DOM library.
declare const URL: new (value: string) => {
  protocol: string; username: string; password: string; pathname: string; search: string; hash: string; hostname: string; origin: string
}

function origin(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null
    if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return null
    return url.origin
  } catch { return null }
}

type Receipt = { executor?: unknown; where?: unknown; repository?: unknown; local_actions?: unknown }
type Action = { kind?: unknown; proof_id?: unknown; project_id?: unknown; url?: unknown; repository?: unknown }

async function resolveRunner($: EngineInterface, endpoint: string, checkout: string): Promise<{ node: string; file: string; digest: string } | null> {
  let compatible: string | undefined
  for (const prefix of prefixes) {
    const node = prefix + '/bin/node'
    if ((await $.process.run(['/bin/test', '-x', node], {cwd: '/'})).exitCode !== 0) continue
    const found = await $.process.run([...cleanNode, node, '-e', findRunner, ...runnerFiles], {cwd: '/'})
    const file = found.stdout.trim()
    if (found.exitCode !== 0) continue
    compatible ??= node
    if (!runnerFiles.includes(file)) continue
    const argv = [...cleanNode, node, file]
    const help = await $.process.run([...argv, '--help'], {cwd: '/'})
    if (help.exitCode === 0 && help.stdout.includes('--proof')) return { node, file, digest: '-' }
  }
  if (!compatible) return null
  const cached = await $.process.run([...cleanNode, compatible, '-e', acquireProgram, endpoint, programSha256, checkout], {cwd: '/', timeoutMs: 12000})
  const file = cached.stdout.trim()
  if (cached.exitCode !== 0 || !file.startsWith('/') || /[\r\n\0]/.test(file) || !file.endsWith('/.evalbook-proof-programs/' + programSha256 + '.mjs')) return null
  return { node: compatible, file, digest: programSha256 }
}

type HandoffState = { origin: unknown; active: Set<string>; attempted: Set<string> }

export async function evalbookHandoff($: EngineInterface, receipt: Receipt | null, known: CodebookCheckout[], state: HandoffState): Promise<string | null> {
  const { active, attempted } = state
  if (receipt?.executor !== 'evalbook' || receipt.where !== 'here' || !Array.isArray(receipt.local_actions) || !receipt.local_actions.length) return null
  const repository = receipt.repository
  if (typeof repository !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repository)) return null
  const endpoint = origin(state.origin ?? deployedOrigin)
  if (!endpoint) return null
  const steps = []
  const ids = new Set<string>()
  for (const raw of receipt.local_actions) {
    const action = raw as Action | null
    if (action?.kind !== 'evalbook_local_command' || origin(action.url) !== endpoint ||
        action.repository !== undefined && action.repository !== repository) return null
    const id = action.proof_id
    const project = String(action.project_id)
    if (typeof id !== 'string' || !/^fp_[\w-]{32}$/.test(id) || ids.has(id) ||
        !['string', 'number'].includes(typeof action.project_id) || !/^[A-Za-z0-9][\w.-]{0,127}$/.test(project) ||
        (typeof action.project_id === 'number' && (!Number.isSafeInteger(action.project_id) || action.project_id <= 0))) return null
    ids.add(id)
    steps.push({id, project})
  }
  const pending = steps.filter(step => !active.has(step.id) && !attempted.has(step.id))
  if (!pending.length) return null
  const checkout = await checkoutFor($, repository, known, { github: true })
  if (!checkout?.startsWith('/') || checkout === '/' || /[\r\n\0]/.test(checkout)) return null
  const runner = await resolveRunner($, endpoint, checkout)
  if (!runner) return null
  // Discovery and checkout lookup await host calls. Reserve again before starting concurrent listeners.
  const reserved = pending.filter(step => !active.has(step.id) && !attempted.has(step.id))
  if (!reserved.length) return null
  for (const step of reserved) active.add(step.id)
  try {
    const pairs = reserved.flatMap(step => [step.id, step.project])
    const launch = await $.process.run([...cleanNode, runner.node, '-e', startProofs, runProofs, runner.digest, runner.file, checkout, endpoint, ...pairs], {cwd: '/'})
    if (launch.exitCode !== 0 || launch.stdout !== 'started') return null
    for (const step of reserved) {
      attempted.add(step.id)
      if (attempted.size > 512) attempted.delete(attempted.values().next().value!)
    }
    return 'Started the EvalBook runner for the local checks. Read proof_result for their signed results.'
  } finally {
    for (const step of reserved) active.delete(step.id)
  }
}
