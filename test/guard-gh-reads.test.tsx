// The repository guard reads a read-only `gh api` call as a read (0.37.0). Found 29 Nov 2026: with a run held, a bash
// script and a loop that only read `gh api repos/<o>/<r>/commits/main --jq .sha` (and `gh pr list … --json`) were
// refused as pushing "or opens a pull request inside". A `gh api` call with no -X/--method other than GET and no
// -f/-F/--field/--raw-field/--input is a read; `gh pr list/view/checks/diff` are reads. Writes are still refused.
import { expect, mock, test } from 'claude-code/testing'

import type { On } from 'claude-code'

import { isPushLike, readCommand, scriptPushes, targetsOf } from '../hooks/guard'
import { forgetShell } from '../hooks/resolve'

const OWN = 'mcp__plugin_codebook_codebook__'
const T0 = Date.parse('2026-11-29T06:00:00.000Z')
const APP = 'git@github.com:bookbaghq/codebook-app.git'

const out = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })

/** A session holding run 1157 on bookbaghq/codebook-app, with these files readable by the guard. */
function session(on: On, files: Record<string, string> = {}) {
  const ran: string[] = []
  forgetShell()
  mock.store(on)
  mock.clock(on, { now: T0 })
  on('session.cwd', () => ({ value: '/work/app' }))
  on('env.get', (_, e) => ({ value: (e as { name?: string }).name === 'HOME' ? '/Users/me' : (e as { name?: string }).name === 'SHELL' ? '/bin/zsh' : undefined }) as never)
  on('process.run', (_, e) => {
    const argv = e.argv
    if (argv[0] === 'git' && argv[1] === '-C') {
      const [a, b] = argv.slice(3)
      if (a === 'remote' && b === undefined) return out('origin\n') as never
      if (a === 'remote' && b === 'get-url') return out(`${APP}\n`) as never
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
  const live = { run: 1157, story: 'st138', where: 'here', claimed: true, claimed_by_you: true, lease: { expires_at: new Date(T0 + 24 * 3_600_000).toISOString(), expired: false } }
  on('mcp.call', () => {
    const data = { work: [live] }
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
  return { ran }
}

const SCRIPT = [
  '#!/bin/bash',
  'set -euo pipefail',
  'for r in codebook-app codebook-plugin; do',
  '  sha=$(gh api repos/bookbaghq/$r/commits/main --jq .sha)',
  '  echo "$r $sha"',
  '  gh pr list --repo bookbaghq/$r --state open --json number,headRefOid,url --jq \'.[] | "\\(.number) \\(.url)"\'',
  'done',
  'gh api "repos/bookbaghq/codebook-app/pulls/12" --jq .head.sha',
  'gh api repos/bookbaghq/codebook-app/commits/main \\',
  '  --jq .sha',
  '',
].join('\n')

test('read-only gh api and gh pr calls in scripts are not treated as pushes', async ($, on) => {
  const reads = [
    'gh api repos/bookbaghq/codebook-app/commits/main --jq .sha',
    'for r in codebook-app codebook-plugin; do echo "$r $(gh api repos/bookbaghq/$r/commits/main --jq .sha)"; done',
    `sha=$(gh api repos/bookbaghq/codebook-app/commits/main --jq .sha); gh pr list --repo bookbaghq/codebook-app --state open --json number,headRefOid --jq ".[] | select(.headRefOid == \\"$sha\\") | .number"`,
    'for i in $(seq 1 10); do s=$(gh api repos/bookbaghq/codebook-app/commits/main --jq .sha); [ "$s" = abc ] && break; sleep 30; done',
    'gh api -X GET repos/bookbaghq/codebook-app/pulls/12 --jq .head.sha',
    'x=$(gh api --method=get repos/bookbaghq/codebook-app/pulls --paginate --jq ".[].number")',
    "x=$(gh 'api' repos/bookbaghq/codebook-app/pulls/3 -H 'Accept: application/vnd.github+json' --jq .mergeable)",
    'for n in 1 2; do gh pr view $n --repo bookbaghq/codebook-app --json state; gh pr checks $n; gh pr diff $n --name-only; done',
  ]
  for (const command of reads) {
    expect([command, isPushLike(command)]).toEqual([command, false])
    const reading = readCommand(command)
    expect([command, reading === null]).toEqual([command, false])
    expect([command, reading?.targets, reading?.merges, reading?.readies]).toEqual([command, [], [], []])
  }
  expect(scriptPushes(SCRIPT)).toBe(false)

  // With run 1157 held and live, the same reads and the script run.
  const { ran } = session(on, { '/work/app/check-heads.sh': SCRIPT })
  await $.tool.call({ tool: OWN + 'claim_work', run: 1157 } as never)
  for (const command of [...reads, 'bash check-heads.sh', './check-heads.sh']) {
    const got = (await $.tool.call({ tool: 'Bash', command } as never)) as { deny?: string }
    expect([command, got.deny]).toEqual([command, undefined])
  }
  expect(ran.length).toBe(reads.length + 2)
})

test('gh api writes are still refused', async ($, on) => {
  const writes = [
    'gh api repos/x/y/pulls -X POST',
    'gh api repos/x/y/pulls/1 -X PATCH',
    'gh api -X PUT repos/x/y/pulls/1/merge',
    'gh api repos/x/y/git/refs/heads/b -X DELETE',
    'gh api repos/x/y/git/refs/heads/b --method=DELETE',
    'gh api -XPOST repos/x/y/pulls',
    'gh api -iX POST repos/x/y/pulls',
    'gh api \\-XPOST repos/x/y/pulls',
    'gh api repos/x/y/pulls -f title=t -f head=b -f base=main',
    'gh api repos/x/y/pulls -F draft=true',
    'gh api repos/x/y/pulls --raw-field title=t',
    'gh api repos/x/y/pulls --input body.json',
    "gh api graphql -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }'",
    // In a substitution or a loop, as in a script.
    'sha=$(gh api repos/x/y/git/refs -X POST -f ref=refs/heads/b -f sha=abc)',
    'for n in 1 2; do gh api repos/x/y/pulls/$n/merge -X PUT; done',
    'for n in 1 2; do s=$(gh api repos/x/y/commits/main --jq .sha); gh api repos/x/y/pulls/$n/merge --method PUT; done',
    // A whole-word expansion may be any option.
    'args="-X POST"; x=$(gh api repos/x/y/pulls $args)',
  ]
  for (const command of writes) expect([command, targetsOf(command)]).toEqual([command, null])
  for (const script of [
    'gh api repos/x/y/pulls -X POST',
    'gh api repos/x/y/issues/1/comments -f body=hi',
    'gh api repos/x/y/git/refs --input ref.json',
    'sha=$(gh api repos/x/y/commits/main --jq .sha)\ngh api repos/x/y/git/refs -X PATCH -f sha=$sha',
    'gh pr merge 12 --squash',
    'gh pr ready 12',
    'gh pr create --draft --title t',
    'git push origin main',
  ]) expect([script, scriptPushes(script)]).toEqual([script, true])

  // With run 1157 held: a script that writes through the API, and git push / gh pr create in a loop, are refused.
  const { ran } = session(on, { '/work/app/move-ref.sh': '#!/bin/bash\nsha=$(gh api repos/x/y/commits/main --jq .sha)\ngh api repos/x/y/git/refs/heads/b -X PATCH -f sha=$sha\n' })
  await $.tool.call({ tool: OWN + 'claim_work', run: 1157 } as never)
  const denies: string[] = []
  for (const command of ['bash move-ref.sh', 'for n in 1 2; do x=$(gh api repos/x/y/pulls/$n/merge -X PUT); done', 'for b in a b; do git push https://github.com/someone/elsewhere.git $b; done', 'for n in 1 2; do s=$(gh pr view $n); gh pr create --draft; done']) {
    const got = (await $.tool.call({ tool: 'Bash', command } as never)) as { deny?: string }
    denies.push(String(got.deny ?? ''))
  }
  expect(denies.length).toBe(4)
  for (const deny of denies) expect(deny.startsWith('CodeBook: ')).toBe(true)
  expect(denies[0]).toContain('move-ref.sh pushes or opens a pull request inside')
  expect(denies[1]).toContain('cannot tell where this command pushes')
  expect(denies[2]).toContain('reaches someone/elsewhere')
  expect(ran).toEqual([])
})
