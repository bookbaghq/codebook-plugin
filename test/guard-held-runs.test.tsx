// #327: the guard drops a held run CodeBook no longer reports claimed, applies a station's rules (drafts only, no
// merge) only in a held run's own repositories, and does not read read-only `gh pr` commands as pushes.
// Found 29 Nov 2026: run 1157 (story #138, finished on 28 Nov) was still held by the manager's main conversation.
import { expect, mock, test } from 'claude-code/testing'

import type { On } from 'claude-code'

import { readCommand, scriptPushes, stillHeldOf, targetsOf } from '../hooks/guard/guard'
import { forgetShell } from '../hooks/guard/resolve'

const OWN = 'mcp__plugin_codebook_codebook__'
const T0 = Date.parse('2026-11-29T06:00:00.000Z')
const APP = 'git@github.com:bookbaghq/codebook-app.git'
const TAILOR = 'https://github.com/Tailor/MasterController.git'

const out = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })

/**
 * A session holding run 1157 on bookbaghq/codebook-app, as the main conversation (no agentId) with no lease time (what a
 * crash before complete_work can leave). `codebook.work` is what list_my_work answers (null: CodeBook cannot be reached).
 */
function session(on: On, files: Record<string, string> = {}) {
  const ran: string[] = []
  const asked: string[] = []
  const codebook: { work: unknown[] | null } = { work: [] }
  forgetShell()
  mock.store(on)
  const clock = mock.clock(on, { now: T0 })
  on('session.cwd', () => ({ value: '/work/app' }))
  on('env.get', (_, e) => ({ value: (e as { name?: string }).name === 'HOME' ? '/Users/me' : (e as { name?: string }).name === 'SHELL' ? '/bin/zsh' : undefined }) as never)
  on('process.run', (_, e) => {
    const argv = e.argv
    if (argv[0] === 'git' && argv[1] === '-C') {
      const dir = argv[2] ?? ''
      const remote = dir.startsWith('/work/tailor') ? TAILOR : APP
      const [a, b] = argv.slice(3)
      if (a === 'remote' && b === undefined) return out('origin\n') as never
      if (a === 'remote' && b === 'get-url') return out(`${remote}\n`) as never
      if (a === 'symbolic-ref') return out('main\n') as never
      if (a === 'rev-parse' && b === '--git-path') return out('.git/hooks\n') as never
      return out('', 1) as never
    }
    if (argv[0] === 'perl') return out('\n') as never
    if (argv[0] === 'head') {
      const text = files[argv.at(-1) ?? '']
      return (text === undefined ? out('', 1) : out(text)) as never
    }
    return out('', 1) as never
  })
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'plugin:codebook:codebook' } }))
  on('mcp.call', (_, e) => {
    asked.push(String(e.tool))
    if (codebook.work === null) return { value: { content: [{ type: 'text', text: '{"error":{"code":"UNREACHABLE","message":"offline"}}' }], structuredContent: { error: { code: 'UNREACHABLE', message: 'offline' } }, isError: true } }
    const data = { work: codebook.work }
    return { value: { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: false } }
  })
  on('tool.call', (_, e) => {
    const tool = String(e.tool)
    if (tool === 'Bash') {
      ran.push(String((e as { command?: unknown }).command))
      return { result: { stdout: '', stderr: '', interrupted: false } as never }
    }
    const data = tool === OWN + 'claim_work'
      ? { run: 1157, where: 'here', lease: { fence: 1 }, brief: { run_here: { repository: { name: 'bookbaghq/codebook-app' }, card_reference: { key: 'SD-138', branch: 'codebook/SD-138-run-1157' } } } }
      : { recorded: true, run: 1157 }
    return { result: { structuredContent: data } as never, text: JSON.stringify(data) }
  })
  return { ran, asked, codebook, clock }
}

/** run 1157 as list_my_work lists it while it is claimed by this person. */
const LIVE = { run: 1157, story: 'st138', where: 'here', claimed: true, claimed_by_you: true, lease: { expires_at: new Date(T0 + 24 * 3_600_000).toISOString(), expired: false } }

test('a finished or unknown held run no longer guards the session', async ($, on) => {
  const { ran, asked, codebook, clock } = session(on)
  await $.tool.call({ tool: OWN + 'claim_work', run: 1157 } as never)
  const bash = async (command: string) => $.tool.call({ tool: 'Bash', command } as never) as Promise<{ deny?: string; context?: string[] }>

  // While CodeBook still lists the run as claimed here, the station's rule holds in its repository, and the refusal
  // says which run and how old the hold is.
  codebook.work = [LIVE]
  await clock.advance(2 * 3600_000 + 5 * 60_000)
  const live = await bash('gh pr merge 12 --repo bookbaghq/codebook-app --squash')
  expect(String(live.deny)).toContain('Station workers keep pull requests as drafts')
  expect(String(live.deny)).toContain('run 1157 on bookbaghq/codebook-app')
  expect(String(live.deny)).toContain('held here for 2 h 5 min')
  expect(asked).toContain('list_my_work')

  // CodeBook cannot be reached: nothing is dropped on a guess.
  codebook.work = null
  expect(String((await bash('gh pr merge 12 --repo bookbaghq/codebook-app --squash')).deny)).toContain('Station workers keep pull requests as drafts')

  // Back to waiting (its lease ran out at CodeBook) or listed with an expired lease: dropped.
  expect(stillHeldOf([{ run: 1157, repos: ['bookbaghq/codebook-app'] }], [{ ...LIVE, claimed: false, claimed_by_you: false }])?.held).toEqual([])
  expect(stillHeldOf([{ run: 1157, repos: ['bookbaghq/codebook-app'] }], [{ ...LIVE, lease: { expired: true } }])?.held).toEqual([])
  expect(stillHeldOf([{ run: 1157, repos: ['bookbaghq/codebook-app'] }], undefined)).toBeNull()

  // Finished long ago (story #138 is Done; run 1157 is not among CodeBook's runs): the hold is dropped before the
  // refusal, the command runs, and a note says which hold went.
  codebook.work = [{ run: 2855, claimed: true, claimed_by_you: true }]
  const done = await bash('gh pr merge 12 --repo bookbaghq/codebook-app --squash')
  expect(done.deny).toBeUndefined()
  expect(String(done.context?.join(' '))).toContain('dropped run 1157 (story SD-138), held here for 2 h 5 min')
  expect(ran).toEqual(['gh pr merge 12 --repo bookbaghq/codebook-app --squash'])

  // Nothing is held any more: the guard stands aside without asking CodeBook again.
  const before = asked.length
  await bash('gh pr ready 2 --repo bookbaghq/codebook-app')
  await bash('for n in 1 2; do gh pr merge $n --repo bookbaghq/codebook-app; done')
  expect(ran.length).toBe(3)
  expect(asked.length).toBe(before)
})

test('a repository outside every factory is not refused for station rules', async ($, on) => {
  const { ran, codebook } = session(on)
  codebook.work = [LIVE]
  await $.tool.call({ tool: OWN + 'claim_work', run: 1157 } as never)
  const deny = async (command: string) => String(((await $.tool.call({ tool: 'Bash', command } as never)) as { deny?: string }).deny ?? '')

  // The manager's commands of 29 Nov, on repositories no factory works on: not the held run's business.
  expect(await deny('gh pr merge 8 --repo Tailor/MasterController --squash')).toBe('')
  expect(await deny('gh pr ready 2 --repo Tailor/sync-mysql2')).toBe('')
  expect(await deny('GH_REPO=Tailor/sync-mysql2 gh pr merge 2 --merge')).toBe('')
  // Named by the folder: a checkout of Tailor/MasterController is not the run's repository either.
  expect(await deny('cd /work/tailor && gh pr ready 3 && gh pr merge 3 --squash')).toBe('')
  expect(ran).toEqual([
    'gh pr merge 8 --repo Tailor/MasterController --squash',
    'gh pr ready 2 --repo Tailor/sync-mysql2',
    'GH_REPO=Tailor/sync-mysql2 gh pr merge 2 --merge',
    'cd /work/tailor && gh pr ready 3 && gh pr merge 3 --squash',
  ])

  // In the held run's own repository the station's rule still holds: by --repo, or by the folder's own origin.
  expect(await deny('gh pr merge 12 --repo bookbaghq/codebook-app --squash')).toContain('It reaches bookbaghq/codebook-app, which this run works on.')
  expect(await deny('gh pr ready 12')).toContain('Station workers keep pull requests as drafts')
  // One merge in the run's repository among others is enough to refuse the command.
  expect(await deny('gh pr merge 8 --repo Tailor/MasterController && gh pr merge 12 --repo bookbaghq/codebook-app')).toContain('The factory merges them at Done')
  expect(ran.length).toBe(4)
})

test('read-only gh pr commands in a loop are not treated as pushes', async ($, on) => {
  // The manager's read-only checks of 29 Nov: a substitution, a loop, and a later "/api/" in the same line.
  const checks = [
    `echo "codebook-app#486 $(gh pr view 486 --repo bookbaghq/codebook-app --json state,mergedAt,mergeable --jq '[.state,(.mergedAt//"-"),.mergeable]|join(" ")')"; curl -s -m 10 https://app.codebook.work/api/health | head -c 300`,
    `for i in $(seq 1 20); do s=$(gh pr view 500 --repo bookbaghq/codebook-app --json state,mergedAt --jq '.state+" "+(.mergedAt//"")'); case "$s" in MERGED*|CLOSED*) echo "$s"; break;; esac; sleep 30; done; echo "pr: $s"; curl -s https://app.codebook.work/api/health`,
    `for r in Tailor/MasterController Tailor/sync-mysql2; do gh pr list -R $r --state open --json number,url --jq '.[]|"\\(.number) \\(.url)"'; gh pr checks 2 --repo "$r"; done`,
    `while read n; do gh pr view "$n" --repo bookbaghq/codebook-app --json statusCheckRollup; done < numbers.txt`,
  ]
  for (const command of checks) {
    const reading = readCommand(command)
    expect([command, reading === null]).toEqual([command, false])
    expect([command, reading?.targets, reading?.merges, reading?.readies]).toEqual([command, [], [], []])
  }
  // A script whose only gh words are read-only is not a pushing script, "api" later in its line or not.
  expect(scriptPushes('for n in 1 2; do gh pr view $n --json state; curl https://x.test/api/health; done')).toBe(false)
  // Writes through the API are still refused however they are spelled, and so is a merge or a create in a loop.
  for (const command of [
    'x=$(gh api repos/x/y/pulls -X POST)',
    "gh 'api' repos/x/y/pulls -X POST",
    'gh -R x/y api repos/x/y/pulls/1/merge --method PUT',
    'for n in 1 2; do gh pr merge $(echo $n); done',
    'for n in 1 2; do s=$(gh pr view $n); gh pr create --draft; done',
  ]) expect([command, targetsOf(command)]).toEqual([command, null])
  expect(scriptPushes('gh api repos/x/y/pulls -X POST')).toBe(true)

  // With run 1157 held and live, the same checks run: nothing in them pushes, merges or opens a pull request.
  const { ran, codebook } = session(on, { '/work/app/check.sh': '#!/bin/sh\nfor n in 1 2; do gh pr view $n --json state; curl https://x.test/api/health; done\n' })
  codebook.work = [LIVE]
  await $.tool.call({ tool: OWN + 'claim_work', run: 1157 } as never)
  for (const command of [...checks, 'bash check.sh']) {
    const got = (await $.tool.call({ tool: 'Bash', command } as never)) as { deny?: string }
    expect([command, got.deny]).toEqual([command, undefined])
  }
  expect(ran.length).toBe(checks.length + 1)
})
