// A failed check is compared with the default branch (SD-302): the copy of the default branch has the story folder's
// installed dependencies, a comparison that cannot be made says why in one sentence, and the default branch's result
// goes to CodeBook with its failed tests' names and the commit it ran. The engine, CodeBook and this computer are one
// mocked world, as in proof.test.tsx: every process the plugin starts is recorded, and git answers what the world says.
import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { NOT_COMPARED, notComparedSentence, summaryOf, unfinished } from '../hooks/proof'

const OWN = 'mcp__plugin_codebook_codebook__'
const HEAD = 'a'.repeat(40)
const BASE = 'b'.repeat(40)
const DIR = '/Users/me/code/payments'
const TREE = '/Users/me/.codebook/proof/baseline/acme__payments'
const TOKEN = 'tok_' + 'x'.repeat(40)
const REPORT = 'https://app.codebook.work/kanban/api/proof/report'

type World = {
  /** What each line exits with and prints, by where it ran ("head" or "baseline"). */
  results: Record<string, { exit: number; output: string }>
  /** The committed lock files of the story folder, as `git ls-files` lists them. */
  locks?: string[]
  /** The lock files that differ between the default branch and the head, as `git diff --name-only` lists them. */
  changed?: string[]
  /** The paths that exist on this computer (`test -e`). */
  exists?: string[]
  /** Whether `git worktree add` of the default branch works. */
  checkout?: boolean
  /** Whether git can compare the two commits' lock files. */
  comparable?: boolean
  /** The steps CodeBook answers the claim with. */
  steps?: unknown[]
  /** The recipe's install line; "npm ci" when left out. */
  install?: string
  /** What CodeBook answers a failed head step as its new failures. */
  newFailures?: number | null
  /** The default branch on origin as this git sees it; none when null. */
  origin?: string | null
}

const STEPS = [
  { run: 71, name: 'test', line: 'npm test', timeout_seconds: 900, baseline: false },
  { run: 72, name: 'test', line: 'npm test', timeout_seconds: 900, baseline: true, for_run: 71, ref: 'main', commit: BASE },
]

/** The world; `w` may be changed between two proofs of one test. What ran and what was reported come back. */
function world(on: On, w: World) {
  const processes: string[][] = []
  const reports: Record<string, unknown>[] = []
  let now = 1_000_000
  mock.store(on)
  on('clock.now', () => ({ value: (now += 250) }))
  on('ui.status', () => ({ value: undefined }))
  on('env.get', (_, e) => ({ value: ({ HOME: '/Users/me', PATH: '/usr/bin:/bin', SHELL: '/bin/zsh' } as Record<string, string>)[(e as { name: string }).name] }) as never)
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'plugin:codebook:codebook' } }))
  const out = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
  on('process.run', (_, e) => {
    const argv = [...e.argv]
    processes.push(argv)
    const joined = argv.join(' ')
    if (argv[0] === 'uname') return out('Darwin\n') as never
    if (argv[0] === '/usr/bin/sandbox-exec' && argv.at(-1) === '/usr/bin/true') return out('') as never
    if (argv[0] === 'git') {
      if (joined.includes('worktree add')) return out('', w.checkout === false ? 128 : 0) as never
      if (joined.includes(' ls-files ')) return out((w.locks ?? []).map(path => `${path}\n`).join('')) as never
      if (joined.includes('diff --name-only')) return out((w.changed ?? []).map(path => `${path}\n`).join(''), w.comparable === false ? 128 : 0) as never
      if (joined.includes('rev-parse --show-toplevel')) return out(`${DIR}\n`) as never
      if (joined.includes('remote get-url origin')) return out('git@github.com:acme/payments.git\n') as never
      if (joined.includes('rev-parse HEAD')) return out(`${HEAD}\n`) as never
      if (joined.includes('refs/remotes/origin/main')) return (w.origin === null ? out('', 1) : out(`${w.origin ?? BASE}\n`)) as never
      return out('') as never
    }
    if (argv[0] === 'test') return out('', (w.exists ?? []).includes(String(argv[2])) ? 0 : 1) as never
    // A recipe line, boxed: the shell's own argument names the folder it runs in.
    const shell = argv.at(-1) ?? ''
    if (argv.includes('/bin/sh')) {
      const where = shell.includes('/.codebook/proof/baseline/') ? 'baseline' : 'head'
      const line = /&& \{ ([^\n]+)\n\}(?: 2>&1)?$/.exec(shell)?.[1] ?? ''
      const result = w.results[`${where}:${line}`] ?? { exit: 127, output: `no such line: ${line}` }
      return out(result.output, result.exit) as never
    }
    return out('') as never
  })
  const answer = (tool: string, args: Record<string, unknown>) =>
    tool === 'claim_proof'
      ? args.peek
        ? { waiting: [{ proof: 70, repository: 'acme/payments', default_branch: 'main', commands: ['test'], commit: null }] }
        : { proof: 70, token: TOKEN, report_url: REPORT, repository: { id: 5, full_name: 'acme/payments', default_branch: 'main' }, proof_scope: 'repository_recipe', expected_commit: null, recipe: { revision: 2, install: w.install ?? 'npm ci', network: 'loopback' }, steps: w.steps ?? STEPS }
      : tool === 'request_proof'
        ? { proof: 70, where: 'here', repository: 'acme/payments', commands: [{ name: 'test', status: 'queued' }] }
        : { ok: true }
  on('mcp.call', (_, e) => {
    const data = answer(e.tool, e.args ?? {})
    return { value: { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: false } }
  })
  on('tool.call', (_, e) => {
    const data = answer(String(e.tool).replace(OWN, ''), e as Record<string, unknown>)
    return { result: { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data } as never, text: JSON.stringify(data) }
  })
  // CodeBook's answer to a report, as recordResult decides it: a skipped step is cancelled, a timed-out one a timeout,
  // one with an error an error; only a failed head step is compared, and only with a default-branch step that ran.
  on('http.fetch', (_, e) => {
    const body = JSON.parse(String(e.init?.body ?? '{}')) as Record<string, unknown>
    reports.push(body)
    const status = body.skipped ? 'cancelled' : body.timed_out ? 'timeout' : body.error || typeof body.exit_code !== 'number' ? 'error' : body.exit_code === 0 ? 'passed' : 'failed'
    const compared = status === 'failed' && body.run === 71 ? (w.newFailures === undefined ? 0 : w.newFailures) : status === 'passed' ? 0 : null
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ data: true, recorded: true, status, tests: status === 'failed' || status === 'passed' ? 3 : 0, new_failures: compared, remaining: 0 }) } }
  })
  /** One proof, asked for by the model and run by the plugin: what was started and reported for it, and what the model read. */
  const prove = async ($: { tool: { call: (e: never) => Promise<{ context?: string[] }> } }) => {
    const before = [processes.length, reports.length] as const
    const asked = await $.tool.call({ tool: `${OWN}request_proof`, story: '6KjN' } as never)
    return { ran: processes.slice(before[0]), sent: reports.slice(before[1]), told: (asked.context ?? []).join('\n') }
  }
  return { prove }
}

const started = (ran: string[][], command: string) => ran.findIndex(argv => argv.join(' ') === command)
const ranLine = (ran: string[][], where: 'head' | 'baseline', line: string) =>
  ran.findIndex(argv => argv.includes('/bin/sh') && (argv.at(-1) ?? '').includes(`{ ${line}\n}`) && (argv.at(-1) ?? '').includes('/.codebook/proof/baseline/') === (where === 'baseline'))
const FAILED = { exit: 1, output: 'ok 1 - a\nnot ok 2 - billing seats\nnot ok 3 - admin members\n' }

test('the baseline run has the story folder\'s dependencies', async ($, on) => {
  const w: World = {
    results: { 'head:npm test': FAILED, 'baseline:npm test': FAILED },
    // A web app and an SDK beside the root, each with its own lock file; the SDK's packages are not installed here.
    locks: ['package-lock.json', 'nextjs-app/package-lock.json', 'sdk/typescript/package-lock.json', 'node_modules/left-pad/package-lock.json'],
    exists: [`${DIR}/node_modules`, `${DIR}/nextjs-app/node_modules`],
  }
  const { prove } = world(on, w)
  const same = await prove($ as never)
  // One question to git about every lock file at any depth, between the default branch's commit and the head.
  const asked = same.ran.find(argv => argv.join(' ').startsWith(`git -C ${DIR} diff --name-only ${BASE} HEAD --`))
  expect(asked?.includes(':(glob)**/package-lock.json')).toBe(true)
  expect(asked?.includes(':(glob)**/pnpm-lock.yaml')).toBe(true)
  // The root's dependencies and the web app's are linked into the copy, before the check runs there.
  const root = started(same.ran, `ln -s ${DIR}/node_modules ${TREE}/node_modules`)
  const nested = started(same.ran, `ln -s ${DIR}/nextjs-app/node_modules ${TREE}/nextjs-app/node_modules`)
  const checked = ranLine(same.ran, 'baseline', 'npm test')
  expect(root > -1 && nested > -1 && checked > nested && checked > root).toBe(true)
  // Nothing is installed again, nothing is linked that the story folder does not have, and a lock file inside
  // node_modules is nobody's dependency folder.
  expect(same.ran.filter(argv => argv[0] === 'ln').length).toBe(2)
  expect(same.ran.some(argv => (argv.at(-1) ?? '').includes('npm ci'))).toBe(false)
  expect(same.ran.some(argv => argv.join(' ').includes('node_modules/left-pad/node_modules'))).toBe(false)
  expect(same.sent.map(one => [one.run, one.exit_code])).toEqual([[72, 1], [71, 1]])
  expect(same.told).toContain('test: the default branch ran with the story folder\'s dependencies (node_modules, nextjs-app/node_modules).')
  // The same gap on both sides is said.
  expect(same.told).toContain('test: sdk/typescript has a lock file and no installed dependencies in the story folder, so the default branch ran without them too.')

  // The web app pins different dependencies on the default branch: the recipe's install line runs in the copy, before
  // anything is linked. It installs the root only, so the web app's are not guessed: nothing is compared.
  w.changed = ['nextjs-app/package-lock.json']
  w.results['baseline:npm ci'] = { exit: 0, output: 'added 12 packages\n' }
  const differs = await prove($ as never)
  const installed = ranLine(differs.ran, 'baseline', 'npm ci')
  expect(installed > -1 && installed < started(differs.ran, `ln -s ${DIR}/node_modules ${TREE}/node_modules`)).toBe(true)
  expect(started(differs.ran, `ln -s ${DIR}/nextjs-app/node_modules ${TREE}/nextjs-app/node_modules`)).toBe(-1)
  expect(ranLine(differs.ran, 'baseline', 'npm test')).toBe(-1)
  expect(differs.sent[0]).toEqual({ run: 72, skipped: true, error: 'Not compared with the default branch: the default branch pins different dependencies in nextjs-app/package-lock.json and the recipe\'s install line did not install them there.' })

  // An install line that installs the web app too: its folder is in the copy, so the check runs there with it.
  w.exists = [...(w.exists ?? []), `${TREE}/nextjs-app/node_modules`]
  const both = await prove($ as never)
  expect(ranLine(both.ran, 'baseline', 'npm test') > ranLine(both.ran, 'baseline', 'npm ci')).toBe(true)
  expect(both.ran.some(argv => argv[0] === 'ln' && argv.join(' ').includes('nextjs-app'))).toBe(false)
  expect(both.sent.map(one => [one.run, one.exit_code, one.error])).toEqual([[72, 1, undefined], [71, 1, undefined]])
})

test('a proof that cannot compare says why', async ($, on) => {
  const w: World = { results: { 'head:npm test': FAILED, 'baseline:npm test': FAILED }, locks: ['package-lock.json'], exists: [`${DIR}/node_modules`], newFailures: null }
  const { prove } = world(on, w)
  /** The default-branch step's report and the head's line of the summary, for the world as it is now. */
  const said = async () => {
    const one = await prove($ as never)
    const report = one.sent.find(body => body.run === 72)
    const reason = String(report?.error ?? '')
    // One sentence with the fixed start, and the same reason on the head's own line of what the model reads.
    expect(reason.startsWith(NOT_COMPARED)).toBe(true)
    expect(reason.endsWith('.') && !reason.includes('\n') && !reason.slice(0, -1).includes('. ')).toBe(true)
    expect(one.told).toContain(`test: FAILED (exit ${one.sent.find(body => body.run === 71)?.exit_code ?? '?'}), 3 tests read, not compared with the default branch: ${reason.slice(NOT_COMPARED.length, -1)} at aaaaaaa`)
    return { report, reason, ...one }
  }

  // No checkout of the default branch.
  w.checkout = false
  const none = await said()
  expect(none.report).toEqual({ run: 72, skipped: true, error: 'Not compared with the default branch: main at bbbbbbb could not be checked out beside the story folder.' })
  expect(ranLine(none.ran, 'baseline', 'npm test')).toBe(-1)
  // The head's own result is sent as it ran, after it: the reason is the default-branch step's, never the head's error.
  expect(none.sent.map(body => [body.run, body.exit_code, body.error])).toEqual([[72, undefined, none.reason], [71, 1, undefined]])
  w.checkout = true

  // The default branch pins other dependencies and they cannot be installed there.
  w.changed = ['package-lock.json']
  w.results['baseline:npm ci'] = { exit: 1, output: 'npm error network\n' }
  expect((await said()).report).toEqual({ run: 72, skipped: true, error: 'Not compared with the default branch: the default branch\'s dependencies could not be installed (npm ci exited 1).' })
  // …or the recipe has no install line: the check is not run there without them.
  w.install = ''
  const bare = await said()
  expect(bare.report).toEqual({ run: 72, skipped: true, error: 'Not compared with the default branch: the default branch pins different dependencies in package-lock.json and the recipe has no install line.' })
  expect(ranLine(bare.ran, 'baseline', 'npm test')).toBe(-1)
  w.install = 'npm ci'
  w.changed = []

  // Git cannot say whether the lock files differ.
  w.comparable = false
  expect((await said()).reason).toBe('Not compared with the default branch: git could not compare the lock files of the default branch with the head\'s.')
  w.comparable = true

  // CodeBook names no commit of the default branch for the step.
  w.steps = [STEPS[0], { ...STEPS[1], commit: undefined }]
  expect((await said()).report).toEqual({ run: 72, skipped: true, error: 'Not compared with the default branch: CodeBook named no commit of the default branch.' })

  // A check that passes at the head needs no comparison and gives no reason.
  w.steps = STEPS
  w.results['head:npm test'] = { exit: 0, output: 'ok 1 - a\n' }
  expect((await prove($ as never)).sent[0]).toEqual({ run: 72, skipped: true })
  w.results['head:npm test'] = FAILED

  // No default-branch step at all: this git has no origin/main, so CodeBook was told no commit to compare at.
  w.steps = [STEPS[0]]
  w.origin = null
  const alone = await prove($ as never)
  expect(alone.sent.map(body => [body.run, body.base_commit, body.error])).toEqual([[71, undefined, undefined]])
  expect(alone.told).toContain('test: FAILED (exit 1), 3 tests read, not compared with the default branch: this checkout has no origin/main at aaaaaaa')

  // A check that did not end, on the default branch or at the head: it ran into its time limit (the engine's ten minutes
  // at most), or the engine could not start it. One that ended, whatever it exited with, is not this.
  expect(unfinished('test', 'on the default branch', { isTimedOut: true, error: null }, 900)).toBe('test timed out on the default branch after 600 seconds')
  expect(unfinished('test', 'at the head', { isTimedOut: true, error: null }, 120)).toBe('test timed out at the head after 120 seconds')
  expect(unfinished('test', 'on the default branch', { isTimedOut: false, error: 'spawn /usr/bin/sandbox-exec ENOENT.\nIs it installed?' }, 900)).toBe('test could not be started on the default branch (spawn /usr/bin/sandbox-exec ENOENT)')
  expect(unfinished('test', 'on the default branch', { isTimedOut: false, error: null }, 900)).toBe(null)

  // The sentence is one line whatever the reason holds, and the summary keeps its old words when no reason is known.
  expect(notComparedSentence('  it broke.\nTwice.  ')).toBe('Not compared with the default branch: it broke. Twice.')
  const line = (notCompared?: string) => summaryOf('acme/payments', { kind: 'seatbelt', bin: '/usr/bin/sandbox-exec' }, [{ name: 'test', baseline: false, status: 'failed', exitCode: 1, tests: 0, newFailures: null, isDirty: false, commit: null, notCompared }], [])
  expect(line().endsWith('test: FAILED (exit 1), not compared with the default branch')).toBe(true)
  expect(line('no checkout')).toContain('test: FAILED (exit 1), not compared with the default branch: no checkout')
})

test('the baseline result is sent with its failing test names', async ($, on) => {
  // Two tests fail at the head; one of them fails on the default branch too, with the same name.
  const head = 'TAP version 13\nok 1 - refunds\nnot ok 2 - billing seats\n  ---\n  error: seats were 3\n  ...\nnot ok 3 - admin members\n# fail 2\n'
  const base = 'TAP version 13\nok 1 - refunds\nnot ok 2 - billing seats\n  ---\n  error: seats were 3\n  ...\nok 3 - admin members\n# fail 1\n'
  const w: World = { results: { 'head:npm test': { exit: 1, output: head }, 'baseline:npm test': { exit: 1, output: base } }, locks: ['package-lock.json'], exists: [`${DIR}/node_modules`], newFailures: 1 }
  const { prove } = world(on, w)
  const one = await prove($ as never)
  // The default branch's step first, so CodeBook has it when the head's result arrives.
  expect(one.sent.map(body => body.run)).toEqual([72, 71])
  const [baseline, mine] = one.sent
  // Its whole output, where CodeBook reads the failed tests' names, with a hash of that text.
  expect(baseline?.output).toBe(base)
  expect(String(baseline?.output).includes('not ok 2 - billing seats')).toBe(true)
  expect(String(baseline?.output_sha256)).toMatch(/^[0-9a-f]{64}$/)
  // A verdict CodeBook can compare with: the exit code, the commit it ran (the one CodeBook named for the step), a clean
  // tree, the sandbox, and neither a reason nor a skip.
  expect([baseline?.exit_code, baseline?.commit, baseline?.dirty, baseline?.sandbox, baseline?.timed_out]).toEqual([1, BASE, false, 'seatbelt', false])
  expect([baseline?.error, baseline?.skipped]).toEqual([undefined, undefined])
  // The head's result names that same commit as the one to compare at, and carries its own names.
  expect([mine?.exit_code, mine?.commit, mine?.base_commit]).toEqual([1, HEAD, BASE])
  expect(mine?.base_commit).toBe(baseline?.commit)
  expect(String(mine?.output).includes('not ok 3 - admin members')).toBe(true)
  // What CodeBook counted is what the model reads.
  expect(one.told).toContain('test: FAILED (exit 1), 3 tests read, 1 new failure at aaaaaaa')

  // The commit CodeBook named for the step is the one sent with both, even when origin/main has moved on this computer since.
  const moved = 'c'.repeat(40)
  w.origin = moved
  const later = await prove($ as never)
  expect(later.ran.some(argv => argv.join(' ') === `git -C ${DIR} worktree add --detach --force ${TREE} ${BASE}`)).toBe(true)
  expect(later.sent.map(body => [body.run, body.commit, body.base_commit])).toEqual([[72, BASE, BASE], [71, HEAD, BASE]])
})
