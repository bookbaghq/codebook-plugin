// Proof runs on this computer (CodeBook Wave I, track A1): the plugin runs the repository's checks itself and reports
// them itself. The model can ASK for a proof (the connector's request_proof); it never runs the commands and never
// writes a result. This module:
//
//   1. takes the person's waiting proof from CodeBook (claim_proof, a call only the plugin may make: register.tsx
//      refuses it to the model), which answers the command lines of the repository's recipe and a single-use token;
//   2. runs each line in the person's checkout, boxed by the system's own sandbox where there is one (Seatbelt on macOS,
//      bubblewrap on Linux): writes limited to the checkout, the proof cache and temporary folders; no reading of the
//      folders credentials live in; a scrubbed environment; and no network beyond the computer itself unless the
//      repository's recipe says its checks need it, or a list of allowed hosts names some (egress.ts: a filtering
//      proxy outside the box is then the only way out);
//   3. when a check fails, runs the same line on the default branch in a separate worktree, so CodeBook can tell a
//      failure that was already there from one this change made;
//   4. reports each step to CodeBook over HTTPS with the token: exit code, the output (CodeBook reads the tests from
//      it), a SHA-256 of that output, the commit that was checked out, and whether the tree had uncommitted changes.
//
// Nothing here is given to the model except the closing summary, which CodeBook's own answer is the source of.

import type { EngineInterface } from 'claude-code'

import type { CodebookCheckout, CodebookClaim } from '../types'
import { call } from './connector'
import { runLocalContainer } from './local-container'
import { lockedDependencySource } from './lockedDependencies'
import { captureForMilestone, type NativeBrowserWork } from './browser-proof'
import { capabilityOf, canObserveLockedWitness, lockedSelection, observeLockedWitness } from './native-locked-witness'
import { FORWARD_PORT, forwarderSource, parseHosts, proxyEnvironment, proxySource, ruleText } from './egress'
import type { HostRule } from './egress'

/** A command on this computer may run this long: the engine's limit for one process. */
export const MAX_COMMAND_MS = 10 * 60 * 1000
/** Limit for ordinary command output in a single report. */
export const MAX_SENT_OUTPUT = 1_000_000
/**
 * Folders a repository's dependencies live in: linked into the baseline worktree instead of installed again. The one at
 * the repository's root, and the one beside every committed lock file below it (a web app's `nextjs-app/node_modules`).
 */
export const DEPENDENCY_FOLDERS = ['node_modules', '.venv', 'venv', 'vendor', 'target']
/** Files that pin dependencies: when the default branch's differ, the baseline is installed afresh. */
export const LOCK_FILES = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'poetry.lock', 'uv.lock', 'requirements.txt', 'Cargo.lock', 'go.sum', 'Gemfile.lock', 'composer.lock']
/** The lock files whose packages are installed beside them, in `node_modules`. */
const NODE_LOCK_FILES = LOCK_FILES.slice(0, 5)
/** No more folders with a lock file than this are looked at for the baseline's dependencies. */
export const MAX_LOCKED_FOLDERS = 40
/**
 * How the reason starts when a failure was not compared with the default branch. It is sent to CodeBook as the `error`
 * of the default-branch step, one sentence, and CodeBook keeps it as that step's output.
 */
export const NOT_COMPARED = 'Not compared with the default branch: '
/** Folders under the home folder that hold credentials: a boxed command cannot read them. */
export const SECRET_FOLDERS = ['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.config/gh', '.config/gcloud', '.azure', '.claude']
export const SECRET_FILES = ['.netrc', '.npmrc', '.pypirc', '.git-credentials']

type CaseReport = { version: 1; directory: string; definition: number; revision: number; hash: string }
type StoryBrowserPlan = { criterion: number; path: string; definition: string; visible_text: string[]; build?: {revision:number;build:string;install:string} | null }
export type ProofStep = { story_browser?: StoryBrowserPlan; native_witness?: unknown; delegated_focused?: boolean; case_report?: CaseReport; run: number; name: string; line: string; timeout_seconds: number; baseline: boolean; for_run?: number; ref?: string; commit?: string }
export type ProofWork = {
  proof: number | null
  token?: string
  report_url?: string
  group_stop_version?: number
  stop_token?: string
  repository?: { id: number; full_name: string; default_branch: string; url?: string }
  proof_scope?: string
  expected_commit?: string | null
  recipe?: { revision: number; install: string; network: string; hosts?: unknown } | null
  steps?: ProofStep[]
}
/**
 * A proof waiting for this computer, as `claim_proof { peek }` answers it. `commit` is the commit CodeBook wants proven
 * (today's CodeBook queues a model's request_proof with none). `run`, `branch` and `worktree` are what a newer CodeBook
 * may send of the run that asked (its declare_work); the plugin reads them when they are there.
 */
export type ProofWaiting = { story_browser_version?: number; witness_executor?: string; dependency_wait_version?: number; dependency_wait?: {code:string;detail:string;condition_hash:string}; delegated_focused_version?: number; case_report_version?: number; proof: number; repository: string; commands: string[]; commit: string | null; default_branch?: string; run?: number | null; branch?: string | null; worktree?: string | null }
/** What this session knows of the run that asked for a proof: its worktree and branch (declare_work), the story's key and branch (its brief). */
export type ProofHint = { run: number | null; worktree?: string; branch?: string; key?: string }
export type Sandbox = { kind: 'seatbelt' | 'bubblewrap' | 'none'; bin: string | null; privateProc?: boolean }
/** Where a boxed command's way out is: the proxy's port on this computer (macOS), or its socket and the forwarder that reaches it (Linux). */
export type Egress = { kind: 'tcp'; port: number } | { kind: 'unix'; socket: string; node: string }
/** What a run may reach: the computer itself, it and the hosts on a list, or everything. */
export type Reach = { network: 'loopback' | 'hosts' | 'full'; rules: HostRule[]; refused: { entry: string; reason: string; from: string }[] }
type Ran = { started?: boolean; exitCode: number | null; output: string; isTruncated: boolean; isTimedOut: boolean; error: string | null; ms: number }

/** Ordinary reports parse case events from text. Neither a partial prefix nor a clipped tail is a complete case record. */
export function containerResultForReport(ran: Ran): Ran {
  if (!ran.isTruncated && ran.output.length <= MAX_SENT_OUTPUT) return ran
  const exit = ran.exitCode === null ? '' : ` Command exited ${ran.exitCode}.`
  const incomplete = `Container output was truncated. No case results were submitted.${exit}`
  return { ...ran, output: '', exitCode: null, error: [ran.error, incomplete].filter(Boolean).join(' ') }
}

// The operator supplies intent only. The executor owns the grant, exit observations, and report.
export type ProofStopControl = { available: boolean; requested: boolean }
type StopObservation = { requested: () => boolean; unconfirmed: () => void }
export type StepOutcome = { name: string; baseline: boolean; status: string; exitCode: number | null; tests: number; newFailures: number | null; isDirty: boolean; commit: string | null; notCompared?: string | null }

/** One line of text for a reason: no line breaks, no closing full stop. */
const clause = (text: string) => text.replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '')
/** The one sentence CodeBook is sent when a failure was not compared with the default branch. */
export const notComparedSentence = (reason: string) => `${NOT_COMPARED}${clause(reason)}.`
/**
 * Returns the reason a check has no complete result, or null for a command that ended with a recorded exit.
 */
export function unfinished(name: string, where: string, ran: { isTimedOut: boolean; error: string | null; started?: boolean }, timeoutSeconds: number): string | null {
  if (ran.isTimedOut) {
    const limit = ran.started ? timeoutSeconds : Math.min(MAX_COMMAND_MS / 1000, Math.max(10, timeoutSeconds))
    return `${name} timed out ${where} after ${limit} seconds`
  }
  if (ran.error !== null) {
    const status = ran.started === true ? 'did not complete' : 'could not be started'
    return `${name} ${status} ${where} (${clause(clause(ran.error).split(/[.!?] /)[0] ?? '')})`
  }
  return null
}

/** `owner/name` of any git address (https, ssh, a host with a port), lower case; null when it has no two last parts. */
export function slugOf(remote: string): string | null {
  const cleaned = remote.trim().replace(/\.git\/?$/i, '').replace(/\/+$/, '')
  const match = /[:/]([^/:\s]+)\/([^/:\s]+)$/.exec(cleaned) ?? /^([^/:\s]+)\/([^/:\s]+)$/.exec(cleaned)
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null
}

const quote = (path: string) => `"${path.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

/**
 * The Seatbelt profile one command runs under. Everything is allowed, then:
 *   - no write anywhere but the checkout (`dirs`), the proof cache and the temporary folders;
 *   - no read of the folders and files credentials live in;
 *   - no network but the computer itself (a test may start a server and call it), unless `network` is "full".
 * A list of hosts ("hosts") is the same profile: Seatbelt cannot name a host, so the way to those hosts is the plugin's
 * filtering proxy on this computer (egress.ts), which the box reaches as it reaches anything on the computer itself.
 * `(local ip …)` is never allowed for network*: it also matches an outbound socket that has no address yet.
 */
export function seatbeltProfile({ dirs, home, network }: { dirs: string[]; home: string; network: string }): string {
  const lines = [
    '(version 1)',
    '(allow default)',
    '(deny file-write* (subpath "/"))',
    `(allow file-write* ${dirs.map(dir => `(subpath ${quote(dir)})`).join(' ')} (subpath "/private/tmp") (subpath "/private/var/folders") (subpath "/tmp") (literal "/dev/null") (literal "/dev/zero") (literal "/dev/stdout") (literal "/dev/stderr") (regex #"^/dev/tty") (regex #"^/dev/fd/") (literal "/dev/dtracehelper"))`,
    `(deny file-read* ${SECRET_FOLDERS.map(name => `(subpath ${quote(`${home}/${name}`)})`).join(' ')} ${SECRET_FILES.map(name => `(literal ${quote(`${home}/${name}`)})`).join(' ')})`,
  ]
  if (network !== 'full') {
    lines.push(
      '(deny network*)',
      '(allow network* (remote unix-socket))',
      '(allow network-outbound (remote ip "localhost:*"))',
      '(allow network-inbound (local ip "localhost:*"))',
      '(allow network-bind (local ip "localhost:*"))',
    )
  }
  return lines.join('\n')
}

/**
 * bubblewrap's arguments for one command: the whole system read-only, the checkout and cache writable, credentials
 * hidden, and a network of its own (only its own loopback) unless `network` is "full". With a list of hosts the box
 * keeps that network of its own; the proxy's socket is in the cache folder, which is bound in.
 */
export function bubblewrapArgs({ dirs, hidden, network }: { dirs: string[]; hidden: string[]; network: string }): string[] {
  return [
    '--ro-bind', '/', '/',
    '--dev', '/dev',
    '--proc', '/proc',
    '--tmpfs', '/tmp',
    ...dirs.flatMap(dir => ['--bind', dir, dir]),
    ...hidden.flatMap(path => ['--tmpfs', path]),
    ...(network === 'full' ? [] : ['--unshare-net']),
    '--die-with-parent',
    '--new-session',
  ]
}

/** The few variables a command is given: never this session's whole environment, which may hold keys. */
export function cleanEnvironment(base: Record<string, string | undefined>, cache: string): string[] {
  const kept = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TERM', 'TMPDIR', 'SHELL', 'USER', 'LOGNAME']
  const out: string[] = []
  for (const name of kept) if (base[name] !== undefined) out.push(`${name}=${base[name]}`)
  return [...out, 'CI=1', `npm_config_cache=${cache}/npm`, `YARN_CACHE_FOLDER=${cache}/yarn`, `PIP_CACHE_DIR=${cache}/pip`, 'GIT_TERMINAL_PROMPT=0']
}

/**
 * The whole argument vector of one boxed command: the sandbox, a clean environment, then the line through a shell.
 * With `egress` (a list of hosts) the command is told the proxy; in a Linux box the forwarder starts it.
 */
export function boxedArgv({ sandbox, line, cwd, dirs, home, hidden, network, env, egress, stdoutOnly = false }: { stdoutOnly?: boolean; sandbox: Sandbox; line: string; cwd: string; dirs: string[]; home: string; hidden: string[]; network: string; env: string[]; egress?: Egress | null }): string[] {
  // Both streams in the order they were written: CodeBook reads the tests from one text.
  const shell = ['/bin/sh', '-c', `cd ${quote(cwd)} && { ${line}\n}${stdoutOnly ? '' : ' 2>&1'}`]
  const way = network === 'hosts' && egress ? egress : null
  const told = way === null ? env : [...env, ...proxyEnvironment(way.kind === 'tcp' ? way.port : FORWARD_PORT)]
  const inner = way?.kind === 'unix' ? ['/usr/bin/env', '-i', ...told, way.node, '-e', forwarderSource(), '--', way.socket, ...shell] : ['/usr/bin/env', '-i', ...told, ...shell]
  if (sandbox.kind === 'seatbelt' && sandbox.bin) return [sandbox.bin, '-p', seatbeltProfile({ dirs, home, network }), ...inner]
  if (sandbox.kind === 'bubblewrap' && sandbox.bin) return [sandbox.bin, ...bubblewrapArgs({ dirs, hidden, network }), ...inner]
  return inner
}

/**
 * What a run may reach. The recipe decides whether the checks need the network: "full" is everything, as before. Else
 * the hosts the recipe lists (Factory settings → Proof runs, when CodeBook sends them) and the ones the person lists
 * on this computer (the plugin's `proof_hosts` option) are the only hosts beyond the computer itself; with neither,
 * the computer itself alone, as before. An entry that does not pass the checks of egress.ts is left out and said.
 */
export function reachOf(recipe: ProofWork['recipe'], personal: unknown): Reach {
  if (recipe?.network === 'full') return { network: 'full', rules: [], refused: [] }
  const station = parseHosts(Array.isArray(recipe?.hosts) || typeof recipe?.hosts === 'string' ? (recipe.hosts as string | unknown[]) : null)
  const mine = parseHosts(typeof personal === 'string' || Array.isArray(personal) ? (personal as string | unknown[]) : null)
  const both = parseHosts([...station.rules, ...mine.rules].map(ruleText))
  const refused = [...station.refused.map(one => ({ ...one, from: 'the recipe' })), ...mine.refused.map(one => ({ ...one, from: 'proof_hosts' })), ...both.refused.map(one => ({ ...one, from: 'the list' }))]
  return { network: both.rules.length > 0 ? 'hosts' : 'loopback', rules: both.rules, refused }
}

/** One line for the summary when the run had a list of hosts: what it could reach, and how that was enforced. */
export function reachLine(reach: Reach, sandbox: Sandbox, refusedHosts: string[] = []): string | null {
  if (reach.network !== 'hosts') return null
  const listed = reach.rules.map(ruleText).join(', ')
  const how = sandbox.kind === 'none' ? 'asked of programs through the proxy variables only, as nothing boxed the commands' : 'through the plugin\'s filtering proxy; the sandbox refused every other way out'
  const denied = refusedHosts.length ? ` Refused by the list: ${refusedHosts.slice(0, 10).join(', ')}${refusedHosts.length > 10 ? `, and ${refusedHosts.length - 10} more` : ''}.` : ''
  return `  Network: this computer and ${listed} (${how}).${denied}`
}

/**
 * Starts the filtering proxy for a run with a list (egress.ts) and answers where the box finds it, a way to stop it
 * and read what it refused, or why it could not start (then the run reaches the computer itself alone).
 */
export async function startEgress(
  $: EngineInterface,
  { rules, sandbox, cache, proof, lifetimeMs }: { rules: HostRule[]; sandbox: Sandbox; cache: string; proof: number; lifetimeMs: number },
): Promise<{ egress: Egress; stop: () => Promise<string[]> } | { error: string }> {
  const found = await quiet($, ['/bin/sh', '-c', 'command -v node'])
  const node = found.stdout.trim().split('\n')[0] ?? ''
  if (found.exitCode !== 0 || !node.startsWith('/')) return { error: 'the list of allowed hosts needs Node.js on this computer\'s PATH for its proxy, and there is none' }
  const log = `${cache}/egress-${proof}.log`
  const listen = sandbox.kind === 'bubblewrap' ? `${cache}/egress-${proof}.sock` : 'tcp'
  await quiet($, ['rm', '-f', log])
  let stream: ReturnType<EngineInterface['process']['spawn']>
  try {
    stream = $.process.spawn({ argv: [node, '-e', proxySource(), '--', JSON.stringify(rules), listen, log, String(lifetimeMs)] })
  } catch (error) {
    return { error: `its proxy could not start (${error instanceof Error ? error.message : String(error)})` }
  }
  let said = ''
  let ready: RegExpExecArray | null = null
  try {
    while (ready === null) {
      const piece = await stream.next()
      if (piece.done) break
      if (piece.value.stream === 'stdout') said += piece.value.text
      ready = /^ready (\S+) (\d+)$/m.exec(said)
    }
  } catch (error) {
    return { error: `its proxy could not start (${error instanceof Error ? error.message : String(error)})` }
  }
  const stop = async (): Promise<string[]> => {
    try { await stream.return(undefined as never) } catch { /* it has ended already */ }
    const noted = await quiet($, ['cat', log])
    await quiet($, ['rm', '-f', log, ...(listen === 'tcp' ? [] : [listen])])
    return noted.exitCode === 0 ? [...new Set(noted.stdout.split('\n').map(one => one.split(' ')[0] ?? '').filter(Boolean))] : []
  }
  if (ready === null) {
    await stop()
    return { error: 'its proxy ended before it was ready' }
  }
  const where = ready[1] ?? ''
  if (listen === 'tcp') {
    const port = Number(where)
    if (!Number.isInteger(port) || port < 1 || port > 65535) { await stop(); return { error: 'its proxy named no port' } }
    return { egress: { kind: 'tcp', port }, stop }
  }
  return { egress: { kind: 'unix', socket: listen, node }, stop }
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

async function quiet($: EngineInterface, argv: string[], cwd?: string, timeoutMs = 30000, complete = false, unconfirmed?: () => void): Promise<{ exitCode: number; stdout: string }> {
  try {
    const ran = await $.process.run(argv, { ...(cwd ? { cwd } : {}), timeoutMs })
    if (!Number.isSafeInteger(ran.exitCode)) unconfirmed?.()
    return { exitCode: complete && ran.isStdoutTruncated ? 1 : ran.exitCode, stdout: ran.stdout }
  } catch {
    unconfirmed?.()
    return { exitCode: 127, stdout: '' }
  }
}

/** The sandbox this computer has: Seatbelt on macOS, bubblewrap on Linux, else none. Looked for once per proof. */
export async function findSandbox($: EngineInterface, unconfirmed?: () => void): Promise<Sandbox> {
  const probeWith = (argv: string[]) => quiet($, argv, undefined, undefined, false, unconfirmed)
  const system = (await probeWith(['uname', '-s'])).stdout.trim()
  if (system === 'Darwin') {
    const probe = await probeWith(['/usr/bin/sandbox-exec', '-p', '(version 1)(allow default)', '/usr/bin/true'])
    return probe.exitCode === 0 ? { kind: 'seatbelt', bin: '/usr/bin/sandbox-exec' } : { kind: 'none', bin: null }
  }
  if (system === 'Linux') {
    for (const bin of ['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap']) {
      const probe = await probeWith([bin, '--ro-bind', '/', '/', '/bin/true'])
      if (probe.exitCode === 0) return { kind: 'bubblewrap', bin }
    }
  }
  return { kind: 'none', bin: null }
}

async function runBoxed($: EngineInterface, argv: string[], cwd: string, timeoutSeconds: number, stdoutOnly = false): Promise<Ran> {
  const started = await $.clock.now()
  const timeoutMs = Math.min(MAX_COMMAND_MS, Math.max(10, timeoutSeconds) * 1000)
  try {
    const ran = await $.process.run(argv, { cwd, timeoutMs })
    return { exitCode: ran.exitCode, output: ran.stdout + (!stdoutOnly && ran.stderr ? `\n${ran.stderr}` : ''), isTruncated: ran.isStdoutTruncated || (!stdoutOnly && ran.isStderrTruncated), isTimedOut: false, error: null, ms: (await $.clock.now()) - started }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const ms = (await $.clock.now()) - started
    // The engine rejects a command still running at its time limit, and one that could not start.
    const isTimedOut = ms >= timeoutMs - 500 || /time(d)? ?out|still running/i.test(message)
    return { exitCode: null, output: '', isTruncated: false, isTimedOut, error: isTimedOut ? null : message.slice(0, 500), ms }
  }
}

async function report($: EngineInterface, work: ProofWork, body: Record<string, unknown>): Promise<{ ok: boolean; status?: string; tests?: number; newFailures?: number | null; message?: string }> {
  try {
    const answered = await $.http.fetch(work.report_url ?? '', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${work.token ?? ''}` },
      body: JSON.stringify(body),
    })
    const parsed = JSON.parse(answered.text || '{}') as { data?: boolean; status?: string; tests?: number; new_failures?: number | null; error?: string }
    if (!answered.ok || parsed.data !== true) return { ok: false, message: parsed.error ?? `CodeBook answered ${answered.status}.` }
    return { ok: true, status: parsed.status, tests: parsed.tests, newFailures: parsed.new_failures ?? null }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

async function reportGroupStopped($: EngineInterface, url: string, token: string, proof: number): Promise<string> {
  const unknown = `CodeBook did not confirm the stop for proof group #${proof}. Check its status before requesting another proof. Unfinished checks can expire normally.`
  try {
    const response = await $.http.fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ event: 'group_stopped', proof }),
    })
    if (!response.ok) return unknown
    const result = JSON.parse(response.text || '{}') as { data?: boolean; proof?: number; remaining?: number; retired?: number }
    const { retired } = result
    if (result.data !== true || result.proof !== proof || result.remaining !== 0
      || typeof retired !== 'number' || !Number.isSafeInteger(retired) || retired < 0) return unknown
    return `CodeBook stopped proof group #${proof} and retired ${retired} unfinished ${retired === 1 ? 'check' : 'checks'}. ${result.remaining} remaining. Use the usual proof request to retry.`
  } catch {
    return unknown
  }
}

/** The folder on this computer that holds `repository`: the one CodeBook was told, else this session's own, when its origin is that repository. */
export async function checkoutFor($: EngineInterface, repository: string, known: CodebookCheckout[], { github = false } = {}): Promise<string | null> {
  const home = (await $.env.get('HOME')) ?? ''
  const wanted = repository.toLowerCase()
  const git = github ? '/usr/bin/git' : 'git'
  const candidates = [...known.filter(one => one.repository.toLowerCase() === wanted && one.checkoutPath !== null).map(one => (one.checkoutPath ?? '').replace(/^~(?=\/|$)/, home)), '.']
  for (const dir of candidates) {
    const top = await quiet($, [git, '-C', dir, 'rev-parse', '--show-toplevel'])
    if (top.exitCode !== 0) continue
    const origin = await quiet($, [git, '-C', dir, 'remote', 'get-url', 'origin'])
    if (origin.exitCode !== 0 || slugOf(origin.stdout) !== wanted) continue
    if (github && !/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)[\w.-]+\/[\w.-]+$/i.test(origin.stdout.trim())) continue
    return top.stdout.trim()
  }
  return null
}

/**
 * The run a request_proof call is for, as this session holds it: the `run` the call named, else the run the calling
 * loop holds for that repository. Null when the session knows nothing of where that run works.
 */
export function hintOf(claims: CodebookClaim[], run: unknown, agentId: string | undefined, repository: string | null): ProofHint | null {
  const number = Number(run)
  const named = Number.isSafeInteger(number) && number > 0 ? claims.find(one => one.run === number) : undefined
  const wanted = repository ? slugOf(repository) : null
  const loop = agentId || undefined
  const held = named ?? claims.filter(one => (one.agentId || undefined) === loop).find(one => wanted === null || one.repos.length === 0 || one.repos.includes(wanted))
  if (!held || (!held.worktree && !held.branch && !held.key)) return null
  return { run: held.run, ...(held.worktree ? { worktree: held.worktree } : {}), ...(held.branch ? { branch: held.branch } : {}), ...(held.key ? { key: held.key } : {}) }
}

/** One working tree of a repository on this computer: its folder, the commit it has checked out and its branch. */
type Tree = { path: string; head: string; branch: string | null }

/** The working trees of the repository `top` belongs to (the main checkout and every linked worktree), as git lists them. */
async function treesOf($: EngineInterface, top: string): Promise<Tree[]> {
  const listed = await quiet($, ['git', '-C', top, 'worktree', 'list', '--porcelain'])
  const trees: (Tree & { gone: boolean })[] = []
  if (listed.exitCode === 0) {
    let at: (Tree & { gone: boolean }) | null = null
    for (const line of listed.stdout.split('\n')) {
      if (line.startsWith('worktree ')) trees.push((at = { path: line.slice('worktree '.length).trim(), head: '', branch: null, gone: false }))
      else if (at && line.startsWith('HEAD ')) at.head = line.slice('HEAD '.length).trim().toLowerCase()
      else if (at && line.startsWith('branch ')) at.branch = line.slice('branch '.length).trim().replace(/^refs\/heads\//, '')
      else if (at && (line === 'bare' || line.startsWith('prunable'))) at.gone = true
    }
  }
  const kept = trees.filter(one => !one.gone && /^[0-9a-f]{40,64}$/.test(one.head)).map(({ path, head, branch }) => ({ path, head, branch }))
  if (kept.some(one => one.path === top)) return kept
  // An older git, or a list that did not name this folder: the folder itself, as it stands.
  const head = (await quiet($, ['git', '-C', top, 'rev-parse', 'HEAD'])).stdout.trim().toLowerCase()
  const branch = (await quiet($, ['git', '-C', top, 'symbolic-ref', '--short', '-q', 'HEAD'])).stdout.trim()
  return /^[0-9a-f]{40,64}$/.test(head) ? [...kept, { path: top, head, branch: branch || null }] : kept
}

const NOT_HERE = (repository: string) => `A proof run for ${repository} is waiting, and its code is not in this session's folder or in a folder CodeBook knows on this computer. Open Claude Code in its checkout, or save the folder (Factory settings → Your computer), then run /factory prove.`

/**
 * The folder a proof runs in (P1): the claiming run's own worktree at its pull request's head, never the person's
 * checkout on another branch.
 *
 *   - CodeBook named the commit (`commit`): the working tree of the repository that has it checked out (the run's own
 *     first), else nothing runs.
 *   - The session knows the run (`hint`: its declared worktree, its branch, the story's key): among the repository's
 *     working trees (the declared one, those on the run's branch, those whose branch carries the story's key), the one
 *     whose commit is its branch's tip on origin, the pull request's head. With none at the tip, only the run's own
 *     declared worktree runs (and the summary says what ran is not the head); the person's checkout never does.
 *   - Neither (/factory prove for "Try it", an older flow): the saved checkout, else this session's folder, as before.
 */
export async function proofFolder(
  $: EngineInterface,
  { repository, known, hint, commit, proof }: { repository: string; known: CodebookCheckout[]; hint: ProofHint | null; commit: string | null; proof: number },
): Promise<{ dir: string; notes: string[] } | { refused: string }> {
  const want = commit && /^[0-9a-f]{7,64}$/i.test(commit.trim()) ? commit.trim().toLowerCase() : null
  if (hint === null && want === null) {
    const dir = await checkoutFor($, repository, known)
    return dir === null ? { refused: NOT_HERE(repository) } : { dir, notes: [] }
  }
  const home = (await $.env.get('HOME')) ?? ''
  const expand = (path: string) => path.replace(/^~(?=\/|$)/, home)
  const wanted = repository.toLowerCase()
  const isOurs = async (dir: string): Promise<string | null> => {
    const top = await quiet($, ['git', '-C', dir, 'rev-parse', '--show-toplevel'])
    if (top.exitCode !== 0) return null
    const origin = await quiet($, ['git', '-C', dir, 'remote', 'get-url', 'origin'])
    return origin.exitCode === 0 && slugOf(origin.stdout) === wanted ? top.stdout.trim() : null
  }
  const declared = hint?.worktree ? await isOurs(expand(hint.worktree)) : null
  const saved = known.filter(one => one.repository.toLowerCase() === wanted && one.checkoutPath !== null).map(one => expand(one.checkoutPath ?? ''))
  const tops: string[] = []
  for (const dir of [...(declared ? [declared] : []), ...saved, '.']) {
    const top = dir === declared ? declared : await isOurs(dir)
    if (top !== null && !tops.includes(top)) tops.push(top)
  }
  if (tops.length === 0) return { refused: NOT_HERE(repository) }
  // Every working tree of the repository on this computer, but the plugin's own baseline worktrees.
  const trees: Tree[] = []
  for (const top of tops) for (const tree of await treesOf($, top)) if (!trees.some(one => one.path === tree.path) && !tree.path.startsWith(`${home}/.codebook/proof/`)) trees.push(tree)
  const describe = (tree: Tree) => `${tree.path} (${tree.branch ?? 'no branch'} at ${tree.head.slice(0, 7)})`
  const checkouts = tops.filter(top => top !== declared).map(top => trees.find(one => one.path === top)).filter((one): one is Tree => one !== undefined)
  const keyed = hint?.key ? new RegExp(`(?:^|[^A-Za-z0-9])${hint.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![0-9])`, 'i') : null
  const rank = (tree: Tree) => (declared !== null && tree.path === declared ? 0 : hint?.branch && tree.branch === hint.branch ? 1 : keyed && tree.branch && keyed.test(tree.branch) ? 2 : 3)
  const byRank = (a: Tree, b: Tree) => rank(a) - rank(b)

  if (want !== null) {
    const at = trees.filter(tree => tree.head.startsWith(want) || want.startsWith(tree.head)).sort(byRank)[0]
    if (at) return { dir: at.path, notes: [] }
    return { refused: `Proof ${proof} is for commit ${want.slice(0, 7)} of ${repository}, and no checkout or worktree of it on this computer has that commit checked out (${trees.slice(0, 4).map(describe).join('; ') || 'none found'}), so nothing ran. Check the commit out in the run's worktree, then run /factory prove ${proof}.` }
  }

  const matches = trees.filter(tree => rank(tree) < 3)
  const run = hint?.run ? `run ${hint.run}` : 'the run that asked'
  if (matches.length === 0) {
    const looked = [hint?.worktree ? `its worktree ${hint.worktree}${declared === null ? ' is not a checkout of it' : ''}` : null, hint?.branch ? `branch ${hint.branch}` : null, hint?.key ? `a branch naming ${hint.key}` : null].filter(Boolean).join(', ')
    const where = checkouts.map(describe).join('; ')
    return { refused: `Proof ${proof} is for ${run} of ${repository}, and no working tree of it on this computer is that run's (${looked}), so nothing ran. ${where ? `Your checkout ${where} is not the pull request's head, and the proof never runs there in its place.` : ''} Say the run's worktree with declare_work (worktree, branch), push its branch, then ask for the proof again (or /factory prove ${proof}).`.replace(/\s+/g, ' ').trim() }
  }
  // The pull request's head is its branch as origin has it: fetched now, once per branch.
  const tips = new Map<string, string | null>()
  for (const branch of [...new Set(matches.map(tree => tree.branch).filter((one): one is string => one !== null))]) {
    const where = matches.find(tree => tree.branch === branch)?.path ?? '.'
    await quiet($, ['git', '-C', where, 'fetch', '--quiet', 'origin', branch], undefined, 20000)
    const tip = (await quiet($, ['git', '-C', where, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`])).stdout.trim().toLowerCase()
    tips.set(branch, /^[0-9a-f]{40,64}$/.test(tip) ? tip : null)
  }
  const tipOf = (tree: Tree) => (tree.branch ? (tips.get(tree.branch) ?? null) : null)
  const pushed = matches.filter(tree => tipOf(tree) === tree.head).sort(byRank)
  if (pushed.length > 1 && rank(pushed[0] as Tree) === rank(pushed[1] as Tree)) {
    // Two of the same rank at their tips (the story's branches of two runs): the newest commit is the run's work.
    const when = new Map<string, number>()
    for (const tree of pushed) when.set(tree.path, Number((await quiet($, ['git', '-C', tree.path, 'log', '-1', '--format=%ct', 'HEAD'])).stdout.trim()) || 0)
    pushed.sort((a, b) => byRank(a, b) || (when.get(b.path) ?? 0) - (when.get(a.path) ?? 0))
  }
  const best = pushed[0]
  if (best) return { dir: best.path, notes: [] }
  // Nothing is at its pull request's head. The run's own declared worktree still runs, and says so; nothing else does.
  const own = matches.find(tree => declared !== null && tree.path === declared)
  const offHead = (tree: Tree) => {
    const tip = tipOf(tree)
    return tree.branch === null ? `${tree.path} has no branch checked out` : tip === null ? `${tree.branch} is not on origin yet` : `${tree.path} is at ${tree.head.slice(0, 7)} and origin/${tree.branch}, the pull request's head, at ${tip.slice(0, 7)}`
  }
  if (own) return { dir: own.path, notes: [`  Not the pull request's head: ${offHead(own)}, so this proves no pull request's head. Push, then ask for the proof again.`] }
  return { refused: `Proof ${proof} is for ${run} of ${repository}, and no working tree of it on this computer is at its pull request's head (${matches.slice(0, 3).map(offHead).join('; ')}), so nothing ran. Push the branch, then ask for the proof again (or /factory prove ${proof}).` }
}

const CASE_LINE = 'node --test --test-reporter=junit'
const CASE_DIRECTORY = /^(?:[A-Za-z0-9][A-Za-z0-9._-]*)(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/

// Git and the physical checkout must identify the same directory. Reject untracked
// discovery inputs (including ignored files), symlinks/submodules, partial listings or a changed HEAD.
async function caseDirectory($: EngineInterface, root: string, relative: string, sha: string): Promise<string | null> {
  if (!CASE_DIRECTORY.test(relative) || relative.length > 200 || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) return null
  const git = (...args: string[]) => quiet($, ['git', '-C', root, ...args], undefined, 30000, true)
  const head = await git('rev-parse', 'HEAD')
  const status = await git('status', '--porcelain')
  const extra = await git('ls-files', '--others', '--directory', '-z', '--', relative)
  if (head.exitCode || head.stdout.trim() !== sha || status.exitCode || status.stdout || extra.exitCode || extra.stdout) return null
  const tree = await git('ls-tree', '-rz', sha, '--', relative)
  if (tree.exitCode || tree.stdout.length > 65536 || !tree.stdout.endsWith('\0')) return null
  const entries = tree.stdout.slice(0, -1).split('\0')
  if (!entries.length || entries.some(entry => !/^100(?:644|755) blob [0-9a-f]+\t/.test(entry) || !entry.slice(entry.indexOf('\t') + 1).startsWith(relative + '/'))) return null
  const base = await quiet($, ['realpath', root])
  const cwd = root + '/' + relative
  const physical = await quiet($, ['realpath', cwd])
  return !base.exitCode && !physical.exitCode && physical.stdout.trimEnd() === base.stdout.trimEnd() + '/' + relative ? cwd : null
}

const FULL_COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

// These commands come from the server's routine-check grammar. Execute individual arguments,
// never an arbitrary shell expression. A newer grammar needs a new negotiated capability.
function delegatedCommand(line: string): string[] | null {
  const argv = line.split(' ')
  const env = argv[0] === 'KANBAN_TEST_PG=throwaway' ? [argv.shift()!] : []
  const [program, ...args] = argv
  if (program === 'bash' && !env.length && args.length === 2 && args[0] === 'scripts/smoke.sh'
      && /^test\/smoke\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.sh$/.test(args[1] ?? '')) return argv
  if (program !== 'node') return null
  const files = [...args]
  const tests = files[0] === '--test'
  if (tests) {
    files.shift()
    const flags = new Set(['--test-reporter=tap', '--test-force-exit'])
    while (flags.delete(files[0] ?? '')) files.shift()
  }
  if (!files.length || files.length > (tests ? 2 : 1) || files.some(path =>
    !/^test\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.(?:mjs|cjs|js)$/.test(path)
    || /(?:^|\/)(?:run[-_]?all|all[-_]?tests|full[-_]?suite)(?:\.|\/)/i.test(path))) return null
  return [...env, ...argv]
}

const RUNTIME_PATHS = ['/bin', '/sbin', '/usr/bin', '/usr/sbin', '/usr/lib', '/usr/lib64', '/usr/share',
  '/lib', '/lib64', '/usr/local/bin', '/usr/local/lib', '/opt/homebrew/bin', '/opt/homebrew/opt', '/opt/homebrew/Cellar']
const TOOL_PATH = '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin'

/** The run's own installed dependencies a delegated command may read, and what inside them it may not. */
type Dependencies = { reads: string[]; hides: [string, 'dir' | 'file'][] }

// A delegated command receives a read-only checkout, fresh HOME/temp and system runtimes.
// The ordinary personal box may use saved host rules and shared caches; this one never starts that proxy.
// `deps` adds the verified node_modules folders of the run's worktree, read-only, and nothing else of that worktree.
function delegatedBox(sandbox: Sandbox, dir: string, scratch: string, args: string[], gitDirIsFolder: boolean | null, metadata: string[] = [], deps: Dependencies = { reads: [], hides: [] }): string[] | null {
  if (!sandbox.bin) return null
  const path = sandbox.kind === 'seatbelt' ? '/Applications/Xcode.app/Contents/Developer/usr/bin:/Library/Developer/CommandLineTools/usr/bin:' + TOOL_PATH : TOOL_PATH
  const inner = ['/usr/bin/env', '-i', 'PATH=' + path, 'HOME=' + scratch, 'TMPDIR=' + scratch,
    'CI=1', 'GIT_TERMINAL_PROMPT=0', ...args]
  if (sandbox.kind === 'bubblewrap') return [sandbox.bin, '--unshare-all', '--die-with-parent', '--new-session',
    ...RUNTIME_PATHS.flatMap(path => ['--ro-bind-try', path, path]),
    // Delegated commands use pipes. A private /dev without terminals also works inside rootless containers.
    '--tmpfs', '/dev', ...['null', 'zero', 'random', 'urandom'].flatMap(name => ['--dev-bind', '/dev/' + name, '/dev/' + name]),
    ...(sandbox.privateProc ? ['--proc', '/proc', '--symlink', '/proc/self/fd', '/dev/fd', '--symlink', 'fd/0', '/dev/stdin',
      '--symlink', 'fd/1', '/dev/stdout', '--symlink', 'fd/2', '/dev/stderr'] : []),
    '--tmpfs', '/tmp',
    '--ro-bind', dir, dir, ...metadata.flatMap(path => ['--ro-bind-try', path, path]),
    ...deps.reads.flatMap(path => ['--ro-bind', path, path]),
    ...deps.hides.flatMap(([path, kind]) => kind === 'dir' ? ['--tmpfs', path] : ['--ro-bind', '/dev/null', path]),
    ...(metadata.length || gitDirIsFolder === null ? [] : gitDirIsFolder ? ['--tmpfs', dir+'/.git'] : ['--ro-bind', '/dev/null', dir+'/.git']),
    '--bind', scratch, scratch, '--chdir', dir, ...inner]
  if (sandbox.kind !== 'seatbelt') return null
  const readable = [...RUNTIME_PATHS, '/System', '/Library/Developer/CommandLineTools', '/usr/libexec', '/Applications/Xcode.app/Contents/Developer/usr', dir, scratch, ...metadata, ...deps.reads]
  const profile = ['(version 1)', '(allow default)', '(deny file-read* file-write* (subpath "/"))',
    '(allow file-read-metadata)', '(allow file-read* ' + readable.map(path => '(subpath ' + quote(path) + ')').join(' ')
      + ' (literal "/") (literal "/dev/null") (literal "/dev/zero") (literal "/dev/random") (literal "/dev/urandom") (regex #"^/dev/fd/"))',
    '(allow file-write* (subpath '+quote(scratch)+') (literal "/dev/null") (regex #"^/dev/fd/"))',
    ...(metadata.length ? [] : ['(deny file-read* (subpath '+quote(dir+'/.git')+'))']),
    // The last matching rule decides: these come after the folders they sit in.
    ...deps.hides.map(([path]) => '(deny file-read* (subpath '+quote(path)+'))'),
    '(deny mach-lookup)', '(deny network*)', ...(metadata.length ? [] : ['(allow network-outbound (remote ip "localhost:*"))',
    '(allow network-inbound (local ip "localhost:*"))', '(allow network-bind (local ip "localhost:*"))'])].join('\n')
  return [sandbox.bin, '-p', profile, ...inner]
}

async function cleanPinned($: EngineInterface, sha: string, box: (argv: string[]) => string[] | null) {
  const git = async (...args: string[]) => {
    const argv = box(['git', '--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args])
    return argv ? quiet($, argv, undefined, 30000, true) : {exitCode:1, stdout:''}
  }
  const head = await git('rev-parse', 'HEAD')
  // Ordinary cached entries have tag H. Refuse entries Git can omit from worktree checks.
  const index = await git('ls-files', '--cached', '-v', '-z')
  if (index.exitCode !== 0 || !index.stdout.endsWith('\0')
      || !index.stdout.slice(0, -1).split('\0').every(entry => entry.startsWith('H '))) return false
  const status = await git('status', '--porcelain')
  const extra = await git('ls-files', '--others', '--directory', '-z')
  return head.exitCode === 0 && head.stdout.trim() === sha && status.exitCode === 0 && !status.stdout
    && extra.exitCode === 0 && !extra.stdout
}

/**
 * Why a delegated check's source and dependencies could not be made ready. `final` means waiting cannot change the
 * answer (the checkout is not the commit alone, or the dependencies the run installed are not its lockfile's): the
 * proof ends with this reason. Without it the proof stays queued in CodeBook as a dependency wait.
 */
type DependencyProblem = { code: 'missing' | 'lock_mismatch' | 'runtime_mismatch' | 'unsupported' | 'dirty'; detail: string; final?: boolean }
/**
 * A delegated check's source and dependencies, ready. `deps` are the run's own node_modules folders the command may
 * read (none when the packages were rebuilt from the npm cache); `recheck` looks at the checkout again after the
 * command ran, when it read anything there.
 */
type Prepared = { source: string; work: string; provenance: string; deps: Dependencies; recheck: (() => Promise<DependencyProblem | null>) | null }
const unavailable = (detail: string): DependencyProblem => ({ code: 'unsupported', detail })
const PROBLEM_CODES = ['missing', 'lock_mismatch', 'runtime_mismatch', 'unsupported', 'dirty']
/**
 * The error a proof ends with when its check never started for a reason that waiting cannot change. A checkout that
 * is not the commit alone is reported as dirty, and CodeBook may put its own sentence in place of this one: what Git
 * named goes in the output, which it keeps.
 */
export function endedBecause(problem: { code: string; detail: string }): string {
  return problem.code === 'dirty'
    ? 'The checkout is not the pinned commit alone, so the delegated check did not run.'
    : 'Dependencies could not be prepared, so the delegated check did not run: ' + problem.detail
}
const CHANGED_MEANWHILE = 'The checkout or its installed dependencies changed while the check ran, so its result does not count.'

async function prepareLocked(
  $: EngineInterface,
  target: ProofWaiting,
  dir: string,
  sandbox: Sandbox,
  scratch: string
): Promise<Prepared | DependencyProblem> {
  const physical = (await quiet($, ['realpath', scratch])).stdout.trim()
  const checkout = (await quiet($, ['realpath', dir])).stdout.trim()
  const home = await $.env.get('HOME')
  const gitDir = await quiet($, ['git', '-C', dir, 'rev-parse', '--absolute-git-dir'])
  const gitCommon = await quiet($, ['git', '-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'])
  const metadata = [...new Set([gitDir.stdout.trim(), gitCommon.stdout.trim()])]
  if (
    !(physical === scratch || physical === '/private' + scratch) ||
    !home?.startsWith('/') ||
    !checkout.startsWith('/') ||
    checkout === '/' ||
    checkout === home ||
    gitDir.exitCode ||
    gitCommon.exitCode ||
    metadata.some((path) => !path.startsWith('/') || !/\/\.git(?:\/worktrees\/[^/]+)?$/.test(path))
  )
    return unavailable('The selected checkout or native scratch directory could not be verified.')
  const source = physical + '/source',
    cache = home + '/.npm/_cacache/content-v2/sha512'
  const headers = ['/usr/local/include/node', '/usr/include/node', '/opt/homebrew/include/node']
  type Answer = {
    ready?: boolean
    identity?: string
    runtime?: string
    locks?: [string, string][]
    installed?: { lock: string; modules: string; record: string; packages: number }[]
    absent?: string[]
    hidden?: [string, string][]
    code?: DependencyProblem['code']
    detail?: string
    final?: boolean
  }
  // Only fixed preparer code sees the content-addressed cache, the checkout as it stands or original Git metadata.
  // The compiler receives none of them.
  const preparer = async (mode: 'stage' | 'build' | 'check'): Promise<Answer | DependencyProblem> => {
    const systemPython =
      sandbox.kind === 'seatbelt' ? ['/Applications/Xcode.app/Contents/Developer/Library/Frameworks/Python3.framework'] : []
    const scope = mode === 'build' ? [...headers, ...systemPython] : [...metadata, ...(mode === 'stage' ? [cache] : []), ...systemPython]
    const argv = delegatedBox(
      sandbox,
      mode === 'build' ? source : checkout,
      physical,
      ['python3', '-I', '-S', '-c', lockedDependencySource, mode, checkout, target.commit!, physical, cache],
      null,
      scope
    )
    if (!argv) return unavailable('The system cannot confine the offline dependency preparer.')
    const ran = await quiet($, argv, physical, 300000, true)
    let answer: Answer
    try {
      answer = JSON.parse(ran.stdout)
    } catch {
      return unavailable(
        'The isolated ' + mode + ' process could not start or complete with the system Python, Git and Node runtimes.'
      )
    }
    if (ran.exitCode || !answer.ready)
      return answer.code && PROBLEM_CODES.includes(answer.code) && typeof answer.detail === 'string'
        ? { code: answer.code, detail: answer.detail.slice(0, 430), ...(answer.final === true ? { final: true } : {}) }
        : unavailable('The isolated dependency preparation failed.')
    return answer
  }
  let identity = '',
    provenance = ''
  const deps: Dependencies = { reads: [], hides: [] }
  for (const mode of ['stage', 'build'] as const) {
    const answer = await preparer(mode)
    if ('code' in answer && answer.code) return answer as DependencyProblem
    const ready = answer as Answer
    if (!/^[a-f0-9]{64}$/.test(ready.identity ?? '') || (identity && identity !== ready.identity))
      return { code: 'lock_mismatch', detail: 'The staged lockfile or runtime identity changed.' }
    identity = ready.identity!
    if (
      !Array.isArray(ready.locks) ||
      ready.locks.length > 64 ||
      !ready.locks.every(([name, digest]) => typeof name === 'string' && name.length <= 256 && /^[a-f0-9]{64}$/.test(digest))
    )
      return unavailable('The bundle lockfile manifest is unavailable.')
    const locks = ready.locks.map(([name, digest]) => name + '=' + digest).join(', ')
    // The run's own node_modules, accepted by the preparer: each is that lockfile's folder inside this checkout, and
    // every entry hidden from the command lies inside one of them. Anything else is not given to the box.
    const installed = Array.isArray(ready.installed) ? ready.installed : []
    const hidden = Array.isArray(ready.hidden) ? ready.hidden : []
    const absent = Array.isArray(ready.absent) ? ready.absent.filter(name => typeof name === 'string') : []
    const plainPath = (path: unknown): path is string => typeof path === 'string' && path.length <= 4096 && !/[\u0000-\u001f\u007f]/.test(path) && !path.split('/').includes('..')
    const reads = installed.map(one => one?.modules)
    const lockOf = new Set(ready.locks.map(([name]) => checkout + '/' + name.replace(/package-lock\.json$/, 'node_modules')))
    if (
      installed.length > 64 || hidden.length > 64 * 64 ||
      !installed.every(one => plainPath(one?.modules) && lockOf.has(one.modules) && typeof one.lock === 'string' && /^[a-f0-9]{64}$/.test(one.record ?? '') && Number.isSafeInteger(one.packages)) ||
      !hidden.every(one => Array.isArray(one) && plainPath(one[0]) && (one[1] === 'dir' || one[1] === 'file') && reads.some(read => one[0].startsWith(read + '/')))
    )
      return { code: 'unsupported', detail: 'The preparer named a dependency folder outside the checkout.', final: true }
    deps.reads = reads as string[]
    deps.hides = hidden.map(([path, kind]) => [path, kind === 'dir' ? 'dir' : 'file'])
    provenance = installed.length
      ? 'Installed dependencies ' + identity + '; ' + ready.runtime + '; ' + locks
        + '; read-only from the run\'s worktree: ' + installed.map(one => one.lock + ' (' + one.packages + ' packages, install record ' + one.record.slice(0, 16) + ')').join(', ')
        + (absent.length ? '; not installed there, so not given: ' + absent.slice(0, 8).join(', ') : '')
        + (deps.hides.length ? '; ' + deps.hides.length + ' other ' + (deps.hides.length === 1 ? 'entry' : 'entries') + ' in node_modules hidden' : '')
      : 'Offline dependencies ' + identity + '; ' + ready.runtime + (locks ? '; ' + locks : '; no locks')
  }
  const recheck = deps.reads.length
    ? async (): Promise<DependencyProblem | null> => {
        const answer = await preparer('check')
        return 'code' in answer && answer.code ? (answer as DependencyProblem) : null
      }
    : null
  return { source, work: physical + '/work', provenance, deps, recheck }
}

async function parkDependency($: EngineInterface, target: ProofWaiting, problem: DependencyProblem) {
  const condition_hash = await sha256Hex(JSON.stringify([target.repository, target.commit, problem.code, problem.detail]))
  if (condition_hash !== target.dependency_wait?.condition_hash) {
    const lockfile = problem.detail.includes('nextjs-app/package-lock.json')
      ? 'nextjs-app/package-lock.json'
      : problem.detail.includes('package-lock.json')
        ? 'package-lock.json'
        : null
    const saved = await call<{ waiting_for_dependencies?: boolean }>($, 'claim_proof', {
      proof: target.proof,
      delegated_focused_version: 1,
      dependency_wait: { ...problem, condition_hash, ...(lockfile ? { lockfile } : {}) }
    })
    if (!saved.ok || !saved.data.waiting_for_dependencies)
      return { isRun: false, text: 'Offline dependencies: ' + problem.detail + ' CodeBook could not record the wait.' }
  }
  return { isRun: false, text: 'Waiting for offline dependencies: ' + problem.detail }
}

async function runDelegated($: EngineInterface, target: ProofWaiting, work: ProofWork, dir: string, sandbox: Sandbox, prepared?:Prepared, problem?:DependencyProblem) {
  const steps = work.steps ?? [], sha = work.expected_commit ?? ''
  const refused = 'Delegated proof requires a supported native sandbox, clean exact checkout and bounded loopback check without setup or baseline.'
  const valid = target.delegated_focused_version === 1 && target.commit === sha && FULL_COMMIT.test(sha) && !!sandbox.bin
    && work.proof_scope === 'focused' && work.repository?.full_name.toLowerCase() === target.repository.toLowerCase() && work.recipe?.network === 'loopback'
    && work.recipe.install === '' && (!work.recipe.hosts || (Array.isArray(work.recipe.hosts) && !work.recipe.hosts.length))
    && steps.length > 0 && steps.length === target.commands.length && steps.every(s => typeof s.line === 'string' && target.commands.includes(s.name) && s.delegated_focused === true && !s.case_report && s.baseline === false
      && s.for_run == null && Number.isSafeInteger(s.timeout_seconds) && s.timeout_seconds >= 10 && s.timeout_seconds <= 360
      && !!delegatedCommand(s.line))
  const outcomes: StepOutcome[] = [], notes: string[] = []
  for (const step of steps) {
    let ran: Ran = { exitCode:null, output:'', isTruncated:false, isTimedOut:false, error:refused, ms:0 }
    let pinned = false
    let said = ''
    if (valid && problem) {
      // Nothing ran. A dependency problem was found on a checkout the preparer had shown to be the commit alone;
      // a checkout that is not is reported as such, with what Git named.
      pinned = problem.code !== 'dirty'
      said = pinned ? '' : problem.detail
      ran = { ...ran, error: endedBecause(problem) }
    } else if (valid && prepared) {
      const command=delegatedCommand(step.line)
      const argv=command ? delegatedBox(sandbox,prepared.source,prepared.work,command,null,[],prepared.deps) : null
      if (argv) {
        ran=await runBoxed($,argv,prepared.source,step.timeout_seconds)
        // The source was built from the pinned commit outside this command's write grants, and so were dependencies
        // rebuilt from the cache. Dependencies read from the run's worktree are looked at again now.
        const after = prepared.recheck ? await prepared.recheck() : null
        pinned = after === null
        if (after) { said = after.detail; ran = { ...ran, exitCode:null, output:'', error:CHANGED_MEANWHILE } }
      }
    } else if (valid) {
      const temp = await quiet($, ['/usr/bin/mktemp', '-d', '/tmp/codebook-delegated-XXXXXXXX'])
      const scratch = temp.stdout.trim()
      if (!temp.exitCode && /^\/tmp\/codebook-delegated-[A-Za-z0-9]+$/.test(scratch)) {
        try {
          // Seatbelt matches physical paths; macOS /tmp is a symlink to /private/tmp.
          const physical = (await quiet($, ['realpath', scratch])).stdout.trim()
          const checkout = (await quiet($, ['realpath', dir])).stdout.trim()
          const gitDir = await quiet($, ['git', '-C', dir, 'rev-parse', '--absolute-git-dir'])
          const gitCommon = await quiet($, ['git', '-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir'])
          const metadata = [...new Set([gitDir.stdout.trim(), gitCommon.stdout.trim()])]
          const standalone = gitDir.stdout.trim() === checkout+'/.git'
          if (checkout.startsWith('/') && checkout !== '/' && checkout !== await $.env.get('HOME') && !gitDir.exitCode && !gitCommon.exitCode
              && metadata.every(path => path.startsWith('/') && /\/\.git(?:\/worktrees\/[^/]+)?$/.test(path))
              && (physical === scratch || physical === '/private'+scratch)) {
            const validation = (args: string[]) => delegatedBox(sandbox, checkout, physical, ['git', '-C', checkout, ...args.slice(1)], standalone, metadata)
            const command = delegatedCommand(step.line)
            const argv = command ? delegatedBox(sandbox, checkout, physical, command, standalone) : null
            if (argv && await cleanPinned($, sha, validation)) {
              ran = await runBoxed($, argv, checkout, step.timeout_seconds)
              pinned = await cleanPinned($, sha, validation)
              if (!pinned) ran = { ...ran, exitCode:null, output:'', error:refused }
            }
          }
        } finally {
          await quiet($, ['/bin/rm', '-rf', scratch])
        }
      }
    }
    const output = (said || ran.output+(prepared?'\n'+prepared.provenance:'')).slice(-MAX_SENT_OUTPUT)
    const sent = await report($, work, {run:step.run, delegated_focused_version:1, network:'loopback',
      sandbox:sandbox.kind, exit_code:ran.exitCode, output, output_sha256:await sha256Hex(output),
      commit:pinned ? sha : null, dirty:!pinned, duration_ms:ran.ms, timed_out:ran.isTimedOut, ...(ran.error ? {error:ran.error} : {})})
    if (!sent.ok) notes.push('CodeBook did not record ' + step.name + ': ' + sent.message)
    outcomes.push({name:step.name, baseline:step.baseline, status:ran.error ? 'not run: '+ran.error+(said ? ' '+said : '') : (sent.status ?? 'not recorded'),
      exitCode:ran.exitCode, tests:sent.tests ?? 0, newFailures:null, isDirty:!pinned, commit:pinned ? sha : null})
  }
  return {isRun:true, text:summaryOf(target.repository, sandbox, outcomes, notes, 'Network: local loopback only.')}
}

/** What is waiting for this person's computer, without taking any of it. */
export async function waitingProofs($: EngineInterface): Promise<{ ok: true; waiting: ProofWaiting[] } | { ok: false; message: string }> {
  const capability = capabilityOf((await findSandbox($)).kind)
  const browser = { peek: true, local_browser_version: 1 }
  const storyBrowser = { peek: true, story_browser_version: 1 }
  const browsers = { ...browser, ...storyBrowser }
  const witness = capability ? { peek: true, native_witness: capability } : null
  const requests = witness
    ? [{ ...browsers, ...witness }, { ...browser, ...witness }, { ...storyBrowser, ...witness }, browsers, witness, browser, storyBrowser, { peek: true }]
    : [browsers, browser, storyBrowser, { peek: true }]
  // Read-only negotiation for older servers that accept only some of these capability fields.
  let peeked = await call<{ waiting?: ProofWaiting[] }>($, 'claim_proof', requests[0]!)
  for (const request of requests.slice(1)) {
    if (peeked.ok || !(['INVALID', 'INVALID_INPUT', 'INVALID_PARAMS'].includes(peeked.code)
        || /unknown|unexpected|additional|unsupported|unrecognized|invalid.*argument/i.test(peeked.message))) break
    peeked = await call<{ waiting?: ProofWaiting[] }>($, 'claim_proof', request)
  }
  if (!peeked.ok) return { ok: false, message: peeked.message }
  const waiting = peeked.data.waiting ?? []
  if (waiting.some(item=>item.witness_executor !== undefined) && (!capability || !await canObserveLockedWitness($,capability))) {
    return {ok:true,waiting:waiting.filter(item=>item.witness_executor===undefined)}
  }
  return { ok: true, waiting }
}

/** One line per step, for the person and for the model: what CodeBook recorded, in its words. */
export function summaryOf(repository: string, sandbox: Sandbox | { kind: 'container' }, outcomes: StepOutcome[], notes: string[], network: string | null = null): string {
  const boxed = sandbox.kind === 'seatbelt' ? 'boxed by the macOS sandbox' : sandbox.kind === 'bubblewrap' ? 'boxed by bubblewrap' : 'NOT boxed: this computer has no sandbox the plugin can use'
  const lines = outcomes
    .filter(one => !one.baseline)
    .map(one => {
      const verdict = one.status === 'passed' ? 'passed' : one.status === 'failed' ? `FAILED (exit ${one.exitCode ?? '?'})` : one.status
      const tests = one.tests > 0 ? `, ${one.tests} tests read` : ''
      const compared = one.status === 'failed' ? (one.newFailures === null ? `, not compared with the default branch${one.notCompared ? `: ${one.notCompared}` : ''}` : `, ${one.newFailures} new ${one.newFailures === 1 ? 'failure' : 'failures'}`) : ''
      const at = one.commit ? ` at ${one.commit.slice(0, 7)}` : ''
      return `  ${one.name}: ${verdict}${tests}${compared}${at}${one.isDirty ? ' — ON UNCOMMITTED CHANGES, so it proves no commit' : ''}`
    })
  const title = sandbox.kind === 'container' ? `CodeBook proof run for ${repository} (local Linux container selected):` :
    `CodeBook proof run for ${repository} (run by the plugin on this computer, ${boxed}; recorded as verified evidence):`
  return [title, ...lines, ...(network ? [network] : []), ...notes].join('\n')
}

function displayContainerOption(value: string, limit: number): string {
  const label = value.slice(0, limit).replace(/[^A-Za-z0-9_.:@/-]/g, '?')
  if (value.length > limit) return label + '…'
  return label || '(unset)'
}

/**
 * Take one proof and run it. `proof` names it; without it the oldest one waiting is taken. `known` are the checkouts
 * CodeBook last told this session; `hosts` the person's own list of allowed hosts (the `proof_hosts` option). → the
 * summary, or why nothing ran.
 */
export async function runProof($: EngineInterface, { proof = null, known = [], hosts = null, hint = null, expected, authorized, operatorStop, localContainer }: { localContainer?: {engine:string; image:string; machine?:string}; proof?: number | null; expected?: { repository: string; commit: string }; authorized?: () => Promise<boolean>; known?: CodebookCheckout[]; hosts?: unknown; hint?: ProofHint | null; operatorStop?: ProofStopControl }): Promise<{ isRun: boolean; text: string; stopResult?: string }> {
  const peeked = await waitingProofs($)
  if (!peeked.ok) return { isRun: false, text: peeked.message }
  const target = proof === null ? (peeked.waiting.find(one=>!one.dependency_wait) ?? peeked.waiting[0]) : peeked.waiting.find(one => one.proof === proof)
  if (!target) return { isRun: false, text: proof === null ? 'No proof run is waiting for this computer.' : `Proof run ${proof} is not waiting for this computer (it may already have been run, or it was asked for someone else's).` }

  if (expected && (target.repository !== expected.repository || target.commit !== expected.commit || target.commands.length !== 1 || target.commands[0] !== 'test')) {
    return {isRun:false, text:`Proof ${proof} is waiting for a matching own-test, repository and exact commit.`}
  }
  const delegated = target.delegated_focused_version !== undefined
  const delegatedSandbox = delegated ? await findSandbox($) : null
  if (delegated && (target.delegated_focused_version !== 1 || !delegatedSandbox?.bin || !FULL_COMMIT.test(target.commit ?? ''))) {
    return { isRun:false, text:'The waiting delegated proof requires protocol version 1, a native sandbox and a full commit.' }
  }

  if (delegatedSandbox?.kind === 'bubblewrap' && delegatedSandbox.bin) {
    // Some rootless hosts cannot mount another procfs. Probe with a trusted program before any repository code runs.
    const probe = await quiet($, [delegatedSandbox.bin, '--unshare-all', '--ro-bind', '/', '/', '--proc', '/proc', '/bin/true'])
    delegatedSandbox.privateProc = probe.exitCode === 0
  }

  // Where the run that asked works (P1): what CodeBook says of it first, then what this session holds.
  const sent = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined)
  const fromServer = { worktree: sent(target.worktree), branch: sent(target.branch) }
  const asked: ProofHint | null = hint || fromServer.worktree || fromServer.branch
    ? { ...hint, run: typeof target.run === 'number' ? target.run : (hint?.run ?? null), ...(fromServer.worktree ? { worktree: fromServer.worktree } : {}), ...(fromServer.branch ? { branch: fromServer.branch } : {}) }
    : null
  const placed = await proofFolder($, { repository: target.repository, known, hint: asked, commit: target.commit, proof: target.proof })
  if ('refused' in placed) return { isRun: false, text: placed.refused }
  const dir = placed.dir

  if (target.story_browser_version !== undefined || target.commands.includes('story_browser')) {
    if (target.story_browser_version !== 1 || target.commands.length !== 1 || target.commands[0] !== 'story_browser' ||
        target.witness_executor !== undefined || delegated || !FULL_COMMIT.test(target.commit ?? '')) {
      return { isRun: false, text: 'This story browser proof requires its exact commit and supported browser operation.' }
    }
    if (authorized && !await authorized()) return { isRun: false, text: 'The recovery route changed before the proof claim.' }
    const claimed = await call<ProofWork>($, 'claim_proof', { proof: target.proof, story_browser_version: 1 })
    if (!claimed.ok) return { isRun: false, text: claimed.message }
    const work = claimed.data
    const step = work.steps?.[0]
    if (work.proof !== target.proof || work.proof_scope !== 'story_browser_v1' || !work.token || !work.report_url ||
        work.steps?.length !== 1 || step?.name !== 'story_browser' || step.run !== target.proof || !step.story_browser ||
        step.native_witness !== undefined || step.delegated_focused || step.line !== undefined ||
        !work.repository?.url || work.repository.full_name !== target.repository || !target.commit || work.expected_commit !== target.commit) {
      return { isRun: false, text: 'The native static browser request is no longer available.' }
    }
    const job = { dir, repository: work.repository.url, commit: target.commit, plan: step.story_browser }
    let capture: Record<string, unknown> = { unavailable: 'capture_failed' }
    try {
      const stream = $.process.spawn({
        argv: ['/usr/bin/env', '-i', 'PATH=/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin', 'node',
          `${$.plugin.root}/scripts/story-browser.mjs`, JSON.stringify(job)],
      })
      let output = ''
      for await (const chunk of stream) {
        if (chunk.stream === 'stdout') output += chunk.text
        if (output.length > 400000) throw Error('Oversized browser evidence')
      }
      capture = JSON.parse(output)
    } catch { /* Only bounded evidence from the helper may leave the hook. */ }
    const result = await report($, work, { ...capture, run: step.run })
    return { isRun: true, text: result.ok ? `Static browser proof ${target.proof}: ${result.status}.` : `CodeBook could not record the browser check: ${result.message}` }
  }

  if (target.witness_executor !== undefined) {
    const capability = capabilityOf((await findSandbox($)).kind)
    if (!capability || target.witness_executor !== 'locked-dependencies-v1-'+capability.platform ||
        !FULL_COMMIT.test(target.commit ?? '') || target.commands.length !== 1) {
      return {isRun:false,text:'This proof is waiting for its selected native witness and sandbox.'}
    }
    if (authorized && !await authorized()) return {isRun:false,text:'The recovery route changed before the proof claim.'}
    const claimed = await call<ProofWork>($,'claim_proof',{proof:target.proof,native_witness:capability})
    if (!claimed.ok) return {isRun:false,text:claimed.message}
    const work = claimed.data, step = work.steps?.[0], selection = step?.native_witness
    if (!step || work.proof !== target.proof || work.proof_scope !== 'focused' || !work.token || !work.report_url ||
        work.steps?.length !== 1 || work.repository?.full_name !== target.repository || work.expected_commit !== target.commit ||
        !lockedSelection(selection,capability,target.proof,work.repository.id,target.commit!) ||
        step.name !== target.commands[0] || step.run !== target.proof || step.baseline !== false || step.line !== undefined ||
        step.case_report || step.delegated_focused || work.recipe?.network !== 'loopback' || work.recipe?.install ||
        !Number.isSafeInteger(step.timeout_seconds) || step.timeout_seconds < 10) {
      return {isRun:false,text:'The claimed fixture selection does not match the waiting native proof.'}
    }
    let cases = null
    try { cases = await observeLockedWitness($,dir,selection,Math.min(step.timeout_seconds,120)) } catch { /* An incomplete witness cannot earn credit. */ }
    const sent = await report($,work,cases ? {run:step.run,commit:selection.commit,dirty:false,sandbox:selection.sandbox,
      exit_code:0,native_witness:{selection,cases}} : {run:step.run,error:'The fixed native fixture did not complete both observations.'})
    return {isRun:true,text:sent.ok && cases && sent.status === 'passed' ? 'The installed native witness recorded both dependency cases at '+selection.commit+'.' :
      (sent.message ?? 'The fixed native dependency witness has incomplete evidence.')}
  }

  if (delegated && delegatedSandbox) {
    let scratch: string | undefined
    try {
      let prepared: Prepared | DependencyProblem | undefined
      if (target.dependency_wait_version === 1) {
        const temp = await quiet($, ['/usr/bin/mktemp', '-d', '/tmp/codebook-delegated-XXXXXXXX'])
        const candidate = temp.stdout.trim()
        if (!temp.exitCode && /^\/tmp\/codebook-delegated-[A-Za-z0-9]+$/.test(candidate)) {
          scratch = candidate
          prepared = await prepareLocked($, target, dir, delegatedSandbox, scratch)
        } else {
          prepared = unavailable('Cannot allocate an isolated temporary checkout.')
        }
      }
      // Offline preparation can outlive the manager's route. Recheck before either queue mutation.
      if (authorized && !await authorized()) return { isRun: false, text: 'The recovery route changed before the proof claim.' }
      const problem = prepared && 'code' in prepared ? prepared : undefined
      // A problem that waiting can mend (a package missing from the npm cache) keeps the proof queued. One it cannot
      // (the checkout is not the commit alone, the installed dependencies are not the lockfile's) ends the proof with
      // that reason, so whoever asked reads why and nothing stays waiting.
      if (problem && !problem.final) return await parkDependency($, target, problem)
      const claimed = await call<ProofWork>($, 'claim_proof', {
        proof: target.proof,
        delegated_focused_version: 1,
        // A proof parked earlier is only given to an executor that names the dependency protocol.
        ...(prepared && (!problem || target.dependency_wait) ? { dependency_wait_version: 1 } : {})
      })
      if (!claimed.ok) return { isRun: false, text: claimed.message }
      const work = claimed.data
      if (work.proof !== target.proof || !work.token || !work.report_url || !work.steps)
        return { isRun: false, text: 'The delegated proof was unavailable.' }
      return await runDelegated($, target, work, dir, delegatedSandbox, problem ? undefined : prepared as Prepared | undefined, problem)
    } finally {
      if (scratch) await quiet($, ['/bin/rm', '-rf', scratch])
    }
  }

  // The commit that is checked out, whether anything is uncommitted, and the default branch as this git knows it.
  const head = (await quiet($, ['git', '-C', dir, 'rev-parse', 'HEAD'])).stdout.trim()
  const status = await quiet($, ['git', '-C', dir, 'status', '--porcelain'])
  const isDirty = status.exitCode !== 0 || status.stdout.trim() !== ''
  if (target.commands.length === 1 && target.commands[0] === 'milestone_browser') {
    const claim = await call<NativeBrowserWork>($, 'claim_proof', { proof: target.proof, local_browser_version: 1 })
    if (!claim.ok) return { isRun: false, text: claim.message }
    const work = claim.data
    if (work.proof !== target.proof || work.repository?.full_name !== target.repository || work.expected_commit !== target.commit || !work.token || !work.report_url || work.steps?.length !== 1 || !work.steps[0]?.local_browser) return { isRun: false, text: 'This native browser proof is no longer available.' }
    let profile: string | undefined
    if (work.steps[0].local_browser.adapter === 'node-loopback-v1' && (await findSandbox($)).kind === 'seatbelt') {
      profile = seatbeltProfile({ dirs: ['__CODEBOOK_DISPOSABLE_SITE__'], home: (await $.env.get('HOME')) ?? '', network: 'loopback' })
    }
    const payload = await captureForMilestone($, work, dir, head, isDirty, profile)
    const answer = await report($, work, payload)
    const outcome = answer.status === 'passed' || answer.status === 'failed' ? `Receipt ${work.proof} ${answer.status}.` : 'No verified browser receipt was issued.'
    return { isRun: true, text: answer.ok ? outcome : `CodeBook could not record the browser capture: ${answer.message}` }
  }
  const branch = target.default_branch ?? 'main'
  await quiet($, ['git', '-C', dir, 'fetch', '--quiet', 'origin', branch], undefined, 20000)
  const base = (await quiet($, ['git', '-C', dir, 'rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`])).stdout.trim()

  if (expected && (head !== expected.commit || isDirty || (authorized && !await authorized()))) {
    return {isRun:false, text:"The recovery proof requires a clean checkout at its authorized commit and a current route."}
  }
  const offerStop = Boolean(operatorStop && proof === target.proof && !expected && !authorized && !hint && !delegated && !target.case_report_version)
  const claimArgs = {
    proof: target.proof,
    ...(target.case_report_version === 1 ? { case_report_version: 1 } : {}),
    ...(/^[0-9a-f]{40,64}$/.test(base) ? { base: { ref: branch, commit: base } } : {}),
  }
  let claimed = await call<ProofWork>($, 'claim_proof', offerStop ? { ...claimArgs, group_stop_version: 1 } : claimArgs)
  // An explicit argument rejection precedes execution. An ambiguous claim may already have succeeded.
  if (offerStop && !claimed.ok && ['INVALID', 'INVALID_INPUT', 'INVALID_PARAMS'].includes(claimed.code)
    && /group_stop_version/.test(claimed.message) && /unknown|unexpected|unrecognized|extra|additional/i.test(claimed.message)) {
    claimed = await call<ProofWork>($, 'claim_proof', claimArgs)
  }
  if (!claimed.ok) return { isRun: false, text: claimed.message }
  const work = claimed.data
  if (work.proof === null || !work.token || !work.report_url || !work.steps) return { isRun: false, text: 'The proof run was taken by another session first.' }

  if (expected && (work.proof !== target.proof || work.expected_commit !== expected.commit
      || work.repository?.full_name !== expected.repository || !work.steps.some(s => !s.baseline && s.name === 'test')
      || work.steps.some(s => !s.baseline && s.name !== 'test'))) {
    return {isRun:false, text:"The proof claim no longer matches the recovery target."}
  }
  if (work.steps.some(step => step.story_browser !== undefined)) return {isRun:false,text:'The story browser check requires the matching native selection.'}
  if (work.steps.some(step => step.native_witness !== undefined)) return {isRun:false,text:'The typed witness requires the matching native selection.'}
  if (work.steps.some(step => step.delegated_focused !== undefined && step.delegated_focused !== false)) {
    return runDelegated($, target, work, dir, {kind:'none', bin:null})
  }

  let confirmed = true
  const stop: StopObservation = {
    requested: () => Boolean(operatorStop?.available && operatorStop.requested),
    unconfirmed: () => { confirmed = false },
  }

  const home = (await $.env.get('HOME')) ?? ''
  const cache = `${home}/.codebook/proof`
  await quiet($, ['mkdir', '-p', `${cache}/npm`, `${cache}/baseline`], undefined, undefined, false, stop.unconfirmed)
  const sandbox = await findSandbox($, stop.unconfirmed)
  const environment = cleanEnvironment(
    { PATH: await $.env.get('PATH'), HOME: home, LANG: await $.env.get('LANG'), LC_ALL: await $.env.get('LC_ALL'), TERM: await $.env.get('TERM'), TMPDIR: await $.env.get('TMPDIR'), SHELL: await $.env.get('SHELL'), USER: await $.env.get('USER'), LOGNAME: await $.env.get('LOGNAME') },
    cache,
  )
  // bubblewrap hides a folder by mounting an empty one over it, which needs the folder to exist.
  const hidden: string[] = []
  if (sandbox.kind === 'bubblewrap') for (const name of SECRET_FOLDERS) if ((await quiet($, ['test', '-d', `${home}/${name}`], undefined, undefined, false, stop.unconfirmed)).exitCode === 0) hidden.push(`${home}/${name}`)
  const outcomes: StepOutcome[] = []
  const notes: string[] = [...placed.notes]
  const reach = reachOf(work.recipe, hosts)
  const selected = localContainer && (localContainer.engine || localContainer.image || localContainer.machine)
  const ordinary = (work.proof_scope === 'repository_recipe' || work.proof_scope === 'focused' || work.proof_scope === undefined)
    && target.case_report_version === undefined && !work.steps.some(step => step.case_report)
  const container = selected && ordinary && work.recipe?.network === 'loopback' && reach.network === 'loopback'
    && (sandbox.kind === 'seatbelt' || (sandbox.kind === 'none' && (await quiet($, ['uname', '-s'])).stdout.trim() === 'Darwin'))
    ? localContainer : null
  if (container && (work.proof !== target.proof || work.repository?.full_name !== target.repository)) {
    return {isRun:false, text:'The claimed proof or repository does not match the selected command.'}
  }
  const pinned = work.expected_commit ?? target.commit ?? ''
  const runInContainer = async (step: ProofStep, revision: string): Promise<Ran> => {
    if (!container || !FULL_COMMIT.test(pinned) || !FULL_COMMIT.test(revision) || (target.commit && target.commit !== pinned)
      || !target.commands.includes(step.name) || typeof step.line !== 'string' || !step.line.trim()
      || !Number.isSafeInteger(step.timeout_seconds) || step.timeout_seconds <= 0) {
      return {started:false, exitCode:null, output:'', isTruncated:false, isTimedOut:false, ms:0,
        error:'Check did not start. The saved command, timeout, repository or exact commit does not match the requested proof.'}
    }
    const engine = displayContainerOption(container.engine, 32)
    const usesPodman = container.engine === 'podman' || container.engine === 'podman-bwrap'
    const machine = container.machine || (usesPodman ? 'podman-machine-default' : '')
    const runtime = machine ? `${engine} (machine ${displayContainerOption(machine, 128)})` : engine
    await $.ui.status(`Checking ${runtime} with image ${displayContainerOption(container.image, 328)} for ${step.name} at ${revision}…`)
    const ran = await runLocalContainer($, {...container, directory:dir, commit:revision, checkoutCommit:pinned,
      line:step.line, timeoutSeconds:step.timeout_seconds,
      onStart: async () => { await $.ui.status(`Running ${step.name} in local Linux container at ${revision}…`) }})
    if (!ran.cleanupConfirmed) stop.unconfirmed()
    return containerResultForReport(ran)
  }
  // The streaming proxy API cannot attest to shutdown. Keep groups that use it on ordinary reporting and expiry.
  const stopToken = offerStop && work.proof === target.proof && work.group_stop_version === 1
    && typeof work.stop_token === 'string' && work.stop_token.trim() && work.stop_token !== work.token
    && reach.network !== 'hosts' && !work.steps.some(step => step.case_report) ? work.stop_token : null
  for (const one of reach.refused.slice(0, 10)) notes.push(`  Left out of the allowed hosts (${one.from}): ${one.entry}, as ${one.reason}.`)
  // A list of hosts needs the proxy; without it the run reaches the computer itself alone, never more.
  let egress: Egress | null = null
  let stopEgress: (() => Promise<string[]>) | null = null
  if (reach.network === 'hosts') {
    const lifetimeMs = Math.min(4 * 60 * 60 * 1000, (work.steps ?? []).reduce((sum, step) => sum + Math.min(MAX_COMMAND_MS, Math.max(10, step.timeout_seconds) * 1000), 0) + 10 * 60 * 1000)
    const started = await startEgress($, { rules: reach.rules, sandbox, cache, proof: work.proof, lifetimeMs })
    if ('error' in started) {
      notes.push(`  The allowed hosts were not reachable: ${started.error}, so the checks reached this computer only.`)
      reach.network = 'loopback'
      reach.rules = []
    } else {
      egress = started.egress
      stopEgress = started.stop
    }
  }
  const network = reach.network
  const box = (line: string, cwd: string, dirs: string[], wanted: string = network, stdoutOnly = false) => boxedArgv({stdoutOnly, sandbox, line, cwd, dirs, home, hidden, network: wanted, env: environment, egress })
  // `reason` is why a default-branch step gives no comparison (sent as its `error`); `notCompared` is the same reason on
  // the head's own line of the summary; `comparedWith` is the default branch's commit the head is to be compared at.
  const send = async (step: ProofStep, ran: Ran | null, commit: string | null, dirty: boolean, { reason = null, notCompared = null, comparedWith = base }: { reason?: string | null; notCompared?: string | null; comparedWith?: string } = {}): Promise<void> => {
    const error = reason ? notComparedSentence(reason) : ran?.error
    const complete = Boolean(step.case_report && ran && !ran.isTruncated && ran.output && ran.output.length <= 60000 && new TextEncoder().encode(ran.output).length <= 60000)
    const output = step.case_report ? (complete ? ran!.output : '') : ran?.output.slice(-MAX_SENT_OUTPUT) ?? ''
    if (container && ran) {
      const label = step.name + (step.baseline ? ' (default branch)' : '')
      if (!ran.started) { commit = null; dirty = isDirty; notes.push(`  ${label}: ${ran.error}`) }
      else if (ran.isTimedOut) notes.push(`  ${label}: ${ran.error ?? ('Timed out at the saved limit of ' + step.timeout_seconds + 's.')} Output is partial.`)
      else notes.push(`  ${label} at ${commit}: ${ran.error ?? ('command exited ' + ran.exitCode + '.')}`)
    }
    const answered = await report($, work, ran === null
      ? { run: step.run, skipped: true, ...(error ? { error } : {}) }
      : { run: step.run, ...(step.case_report ? {case_report:step.case_report, case_checkout:dir, complete} : {}), exit_code: ran.exitCode, output, output_sha256: await sha256Hex(output), commit, dirty, duration_ms: ran.ms, ...(container ? (ran.started ? {sandbox:'container', network:'loopback'} : {}) : {sandbox:sandbox.kind}), ...(network === 'hosts' && !step.case_report ? { network, hosts: reach.rules.map(ruleText) } : {}), timed_out: ran.isTimedOut, ...(error ? { error } : {}), ...(/^[0-9a-f]{40,64}$/.test(comparedWith) ? { base_commit: comparedWith } : {}) })
    if (!answered.ok) notes.push(container ? `  Receipt unconfirmed for ${step.name}. Check proof #${target.proof} before retrying. ${answered.message}` :
      `  ${step.name}${step.baseline ? ' (default branch)' : ''}: CodeBook did not record it — ${answered.message}`)
    outcomes.push({ name: step.name, baseline: step.baseline, status: answered.status ?? (ran === null ? 'not run' : 'not recorded'), exitCode: ran?.exitCode ?? null, tests: answered.tests ?? 0, newFailures: answered.newFailures ?? null, isDirty: dirty, commit, notCompared })
  }

  const steps = work.steps
  // A proof whose every step is the default branch (a dry run of the recipe) runs in the checkout as it stands.
  const isAllBaseline = steps.every(step => step.baseline)
  let refusedHosts: string[] = []
  let requestedStop = false
  if (operatorStop) operatorStop.available = stopToken !== null
  try {
    for (const step of steps.filter(one => isAllBaseline || !one.baseline)) {
      if (stop.requested()) break
      await $.ui.status(`CodeBook proof: ${step.name}…`)
      if (stop.requested()) break
      if (step.case_report) {
        const descriptor = step.case_report, sha = work.expected_commit ?? ''
        const valid = descriptor.version === 1 && step.line === CASE_LINE && !step.baseline
          && sandbox.kind !== 'none' && Number.isSafeInteger(descriptor.definition) && Number.isSafeInteger(descriptor.revision)
          && /^[0-9a-f]{64}$/.test(descriptor.hash)
        const cwd = valid ? await caseDirectory($, dir, descriptor.directory, sha) : null
        const refused: Ran = { exitCode:null, output:'', isTruncated:false, isTimedOut:false, error:'The approved case directory or clean pinned checkout could not be verified.', ms:0 }
        if (!cwd) { await send(step, refused, null, true); continue }
        const ran = await runBoxed($, box(CASE_LINE, cwd, [cache], 'loopback', true), cwd, step.timeout_seconds, true)
        const unchanged = Boolean(await caseDirectory($, dir, descriptor.directory, sha))
        await send(step, unchanged ? ran : refused, unchanged ? sha : null, !unchanged)
        continue
      }
      const revision = isAllBaseline ? step.commit ?? pinned : pinned
      const ran = container ? await runInContainer(step, revision) :
        await runBoxed($, box(step.line, dir, [dir, cache]), dir, step.timeout_seconds)
      if (!Number.isSafeInteger(ran.exitCode)) stop.unconfirmed()
      const failed = ran.exitCode !== 0 && !ran.isTimedOut && ran.error === null
      const baseline = isAllBaseline ? undefined : steps.find(one => one.baseline && one.for_run === step.run)
      // The same check on the default branch first, so CodeBook can compare when the head's result arrives: its output
      // (CodeBook reads the failed tests' names from it) and the commit it ran, which the head's report names again.
      // When there is nothing to compare with, the reason goes with the default-branch step, in one sentence.
      let notCompared: string | null = null
      if (baseline && !stop.requested()) {
        if (failed && baseline.commit) {
          await $.ui.status(`CodeBook proof: ${step.name} on ${baseline.ref ?? branch}…`)
          if (!stop.requested()) {
            const compared = container ? {ran: await runInContainer(baseline, baseline.commit), reason:null, notes:[]} :
              await runBaseline($, { dir, cache, baseline, work, box, stop: stopToken ? stop : undefined })
            notes.push(...compared.notes)
            notCompared = compared.reason ?? (container && compared.ran ? unfinished(step.name, 'on the default branch', compared.ran, baseline.timeout_seconds) : null)
            if (compared.ran || !stop.requested()) await send(baseline, compared.ran, baseline.commit, false, { reason: compared.reason, comparedWith: baseline.commit })
          }
        } else {
          const stopped = unfinished(step.name, 'at the head', ran, step.timeout_seconds)
          if (failed) notCompared = 'CodeBook named no commit of the default branch'
          else if (stopped) notCompared = `${stopped}, so there was no failure to compare`
          await send(baseline, null, null, false, { reason: notCompared })
        }
      } else if (!baseline && failed && !isAllBaseline) {
        // No default-branch step came with this check. CodeBook may still hold an earlier run of it to compare with; when
        // its answer says it does not, this is why.
        notCompared = /^[0-9a-f]{40,64}$/.test(base) ? 'CodeBook sent no default-branch step for this check' : `this checkout has no origin/${branch}`
      }
      await send(step, ran, container ? revision : head || null, container ? false : isDirty, { notCompared, ...(baseline?.commit ? { comparedWith: baseline.commit } : {}) })
    }
  } finally {
    requestedStop = stop.requested()
    if (operatorStop) operatorStop.available = false
    if (stopEgress) refusedHosts = await stopEgress()
    try { await $.ui.status(undefined) } catch { /* A lost status line does not change what ran. */ }
  }
  const stopResult = requestedStop && stopToken
    ? confirmed
      ? await reportGroupStopped($, work.report_url, stopToken, target.proof)
      : `The plugin could not confirm child termination and cleanup for proof group #${target.proof}. Unfinished checks can expire normally.`
    : undefined
  if (stopResult) notes.push(stopResult)
  if (!container && isDirty) notes.push('  The checkout had uncommitted changes, so these results are evidence of no commit: commit, then ask for the proof again.')
  if (!container && work.expected_commit && head && !head.startsWith(work.expected_commit) && !work.expected_commit.startsWith(head)) notes.push(`  CodeBook asked about commit ${work.expected_commit.slice(0, 7)}; the checkout is at ${head.slice(0, 7)}, which is what ran.`)
  return { isRun: true, text: summaryOf(target.repository, container ? {kind:'container'} : sandbox, outcomes, notes, container ? 'Network: container loopback only.' : reachLine(reach, sandbox, refusedHosts)), ...(stopResult ? { stopResult } : {}) }
}

/** The folder of a repository-relative path: "" for the root. */
const folderOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '')

/**
 * The folders of the checkout that have a committed lock file, the root first ("" is the root), and the lock files that
 * differ between the default branch's commit and the head (null when git could not say). A lock file inside a dependency
 * folder is someone else's and is left out.
 */
async function lockedFolders($: EngineInterface, dir: string, commit: string, unconfirmed?: () => void): Promise<{ folders: { rel: string; locks: string[] }[]; changed: string[] | null }> {
  const everywhere = LOCK_FILES.map(name => `:(glob)**/${name}`)
  const paths = (text: string) => text.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('"') && !line.split('/').some(part => DEPENDENCY_FOLDERS.includes(part)))
  const listed = await quiet($, ['git', '-C', dir, 'ls-files', '--', ...everywhere], undefined, 30000, true, unconfirmed)
  const differing = await quiet($, ['git', '-C', dir, 'diff', '--name-only', commit, 'HEAD', '--', ...everywhere], undefined, 30000, true, unconfirmed)
  const byFolder = new Map<string, string[]>([['', []]])
  for (const path of listed.exitCode === 0 ? paths(listed.stdout) : []) byFolder.set(folderOf(path), [...(byFolder.get(folderOf(path)) ?? []), path])
  const folders = [...byFolder].map(([rel, locks]) => ({ rel, locks })).sort((a, b) => a.rel.split('/').length - b.rel.split('/').length || (a.rel < b.rel ? -1 : 1)).slice(0, MAX_LOCKED_FOLDERS)
  return { folders, changed: differing.exitCode === 0 ? paths(differing.stdout) : null }
}

/**
 * The failed check again, on the default branch, in a worktree of its own. Nothing of the person's checkout is touched.
 * The worktree gets the dependencies the story folder has: the dependency folder at the root and the one beside every
 * committed lock file below it, each linked when both commits pin the same ones there. Where they pin different ones the
 * recipe's install line runs in the worktree; dependencies it leaves missing are not guessed. → what ran (null when
 * nothing could be compared), why not in a few words, and what to tell the person.
 */
async function runBaseline(
  $: EngineInterface,
  { dir, cache, baseline, work, box, stop }: { dir: string; cache: string; baseline: ProofStep; work: ProofWork; box: (line: string, cwd: string, dirs: string[], wanted?: string) => string[]; stop?: StopObservation },
): Promise<{ ran: Ran | null; reason: string | null; notes: string[] }> {
  const repository = (work.repository?.full_name ?? 'repository').replace(/[^A-Za-z0-9._-]+/g, '__')
  const tree = `${cache}/baseline/${repository}${stop ? `-${work.proof}` : ''}`
  const commit = baseline.commit ?? ''
  const notes: string[] = []
  const stopped = (reason: string, ran: Ran | null = null) => ({ ran, reason, notes: [...notes, `  ${baseline.name}: ${clause(reason)}, so the failure was not compared with the default branch.`] })
  const run = (argv: string[], timeoutMs?: number) => quiet($, argv, undefined, timeoutMs, false, stop?.unconfirmed)
  const remove = ['git', '-C', dir, 'worktree', 'remove', '--force', tree]
  await run(remove)
  if ((await run(['rm', '-rf', tree])).exitCode !== 0) stop?.unconfirmed()
  if (stop?.requested()) return { ran: null, reason: null, notes }
  const added = await run(['git', '-C', dir, 'worktree', 'add', '--detach', '--force', tree, commit], 120000)
  if (added.exitCode !== 0) {
    stop?.unconfirmed()
    return stopped(`${baseline.ref ?? 'the default branch'} at ${commit.slice(0, 7)} could not be checked out beside the story folder`)
  }
  try {
    if (stop?.requested()) return { ran: null, reason: null, notes }
    const { folders, changed } = await lockedFolders($, dir, commit, stop?.unconfirmed)
    if (stop?.requested()) return { ran: null, reason: null, notes }
    if (changed === null) return stopped('git could not compare the lock files of the default branch with the head\'s')
    const differing = (rel: string, names: string[] = LOCK_FILES) => changed.filter(path => folderOf(path) === rel && names.includes(path.slice(path.lastIndexOf('/') + 1)))
    const install = work.recipe?.install ?? ''
    // Where the commits pin different dependencies, the recipe's install, which may reach the registries. It runs before
    // anything is linked, so it can never write through a link into the story folder.
    const isInstalled = changed.length > 0 && install !== ''
    if (isInstalled) {
      const installed = await runBoxed($, box(install, tree, [tree, cache], 'full'), tree, 600)
      if (!Number.isSafeInteger(installed.exitCode)) stop?.unconfirmed()
      if (installed.exitCode !== 0) return stopped(`the default branch's dependencies could not be installed (${install} exited ${installed.exitCode ?? '?'})`)
    }
    const linked: string[] = []
    const unmet: string[] = []
    for (const { rel, locks } of folders) {
      const under = rel ? `${rel}/` : ''
      let found = 0
      for (const folder of DEPENDENCY_FOLDERS) {
        if (stop?.requested()) return { ran: null, reason: null, notes }
        if ((await run(['test', '-e', `${dir}/${under}${folder}`])).exitCode !== 0) continue
        found += 1
        // node_modules is filled from the lock file beside it, so only that lock file decides for it; any other folder
        // is left to the install line as soon as a lock file beside it differs, as it always was.
        const pinned = folder === 'node_modules' ? differing(rel, NODE_LOCK_FILES) : differing(rel)
        const isThere = async () => (await run(['test', '-e', `${tree}/${under}${folder}`])).exitCode === 0
        if (!pinned.length) {
          // The same dependencies, linked: nothing is installed again. After an install, only what it left out.
          if (isInstalled && await isThere()) continue
          if ((await run(['ln', '-s', `${dir}/${under}${folder}`, `${tree}/${under}${folder}`])).exitCode === 0) linked.push(`${under}${folder}`)
        } else if (folder === 'node_modules' && !(isInstalled && await isThere())) {
          // Other packages than the story folder has, and nothing installed them here: the check is not run without them.
          unmet.push(...pinned)
        }
      }
      // The same gap on both sides is said, not hidden: a test that needs them fails on the default branch for that too.
      if (rel && !found && locks.some(path => NODE_LOCK_FILES.some(name => path.endsWith(`/${name}`)))) notes.push(`  ${baseline.name}: ${rel} has a lock file and no installed dependencies in the story folder, so the default branch ran without them too.`)
    }
    if (unmet.length) {
      const where = [...new Set(unmet)].slice(0, 5).join(', ')
      return stopped(`the default branch pins different dependencies in ${where} and ${install ? 'the recipe\'s install line did not install them there' : 'the recipe has no install line'}`)
    }
    if (linked.length) notes.push(`  ${baseline.name}: the default branch ran with the story folder's dependencies (${linked.join(', ')}).`)
    if (stop?.requested()) return { ran: null, reason: null, notes }
    const ran = await runBoxed($, box(baseline.line, tree, [tree, cache]), tree, baseline.timeout_seconds)
    if (!Number.isSafeInteger(ran.exitCode)) stop?.unconfirmed()
    const unended = unfinished(baseline.name, 'on the default branch', ran, baseline.timeout_seconds)
    return unended ? stopped(unended, ran) : { ran, reason: null, notes }
  } finally {
    if ((await run(remove)).exitCode !== 0) stop?.unconfirmed()
    if ((await run(['rm', '-rf', tree])).exitCode !== 0) stop?.unconfirmed()
  }
}
