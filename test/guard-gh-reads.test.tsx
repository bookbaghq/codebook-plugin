// The repository guard reads a read-only `gh api` call as a read (0.37.0). Found 29 Nov 2026: with a run held, a bash
// script and a loop that only read `gh api repos/<o>/<r>/commits/main --jq .sha` (and `gh pr list … --json`) were
// refused as pushing "or opens a pull request inside". A `gh api` call with no -X/--method other than GET and no
// -f/-F/--field/--raw-field/--input is a read; `gh pr list/view/checks/diff` are reads. Writes are still refused.
import { expect, mock, test } from 'claude-code/testing'

import type { On } from 'claude-code'

import { isPushLike, readCommand, scriptPushes, targetsOf } from '../hooks/guard/guard'
import { forgetShell } from '../hooks/guard/resolve'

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
      if (a === 'remote' && b === 'get-url') return (argv.at(-1) === 'origin' ? out(`${APP}\n`) : out('', 2)) as never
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

// Found 6 Dec 2026 on story #410, run 3240: after codebook-plugin #122 told workers to post inline review comments, the
// guard refused every `gh api repos/<o>/<r>/pulls/<n>/comments` call (-f fields, -X POST, --input) as a push it could
// not attribute. A review comment names its repository in its endpoint, so it is judged as `gh pr create --repo` is.
const OWN_REPO = 'repos/bookbaghq/codebook-app'
const COMMENT_FIELDS = "-f body='Missing null check before the lookup.' -f commit_id=0a1b2c3 -f path=src/sku.ts -F line=14 -f side=RIGHT"
const REVIEW_COMMENT_FORMS = [
  `gh api ${OWN_REPO}/pulls/12/comments ${COMMENT_FIELDS}`,
  `gh api -X POST ${OWN_REPO}/pulls/12/comments ${COMMENT_FIELDS}`,
  `gh api ${OWN_REPO}/pulls/12/comments -XPOST ${COMMENT_FIELDS}`,
  `gh api --method POST /repos/BookbagHQ/codebook-app/pulls/12/comments --input comment.json`,
  `gh api ${OWN_REPO}/pulls/12/comments --input=/work/app/comment.json --jq .html_url`,
  `cd /work/app && gh api ${OWN_REPO}/pulls/12/comments -H 'Accept: application/vnd.github+json' --input comment.json`,
  `gh api ${OWN_REPO}/pulls/comments/991/replies -f body='Fixed in the next commit.'`,
  `gh api ${OWN_REPO}/issues/12/comments -f body='Review summary: two findings.'`,
  `gh api ${OWN_REPO}/pulls/12/reviews -f event=COMMENT -f body='Two findings inline.'`,
  `gh api ${OWN_REPO}/pulls/12/reviews -X POST --input review.json`,
]
const COMMENT_FILES = {
  '/work/app/comment.json': '{"body":"Use `fitsBox` here.","commit_id":"0a1b2c3","path":"src/sku.ts","line":14,"side":"RIGHT"}',
  '/work/app/review.json': '{"event":"REQUEST_CHANGES","body":"See inline.","comments":[{"path":"src/sku.ts","line":14,"body":"x"}]}',
  '/work/app/approve.json': '{"event":"APPROVE","body":"LGTM"}',
}

test('gh api review comments are read with the repository their endpoint names', async () => {
  for (const command of REVIEW_COMMENT_FORMS) {
    const reading = readCommand(command)
    expect([command, reading === null]).toEqual([command, false])
    expect([command, reading?.targets, reading?.comments.map(one => one.repo)]).toEqual([command, [], ['bookbaghq/codebook-app']])
  }
  expect(readCommand(`gh api ${OWN_REPO}/pulls/12/reviews -f event=APPROVE`)?.comments[0]?.review).toEqual({ event: 'APPROVE', input: null })
  // On another host it is that host's repository.
  expect(readCommand(`gh api ${OWN_REPO}/pulls/12/comments --hostname ghe.example.com -f body=x`)?.comments.map(one => one.repo)).toEqual(['ghe.example.com/bookbaghq/codebook-app'])
  // Anything else written through the API, or a comment the guard cannot attribute, is still not read.
  for (const command of [
    `gh api ${OWN_REPO}/pulls/12/comments -X PATCH -f body=x`,
    `gh api -X DELETE ${OWN_REPO}/pulls/comments/991`,
    `gh api ${OWN_REPO}/pulls/12/requested_reviewers -f 'reviewers[]=someone'`,
    `gh api ${OWN_REPO}/pulls/12/reviews/5/events -f event=APPROVE`,
    `gh api ${OWN_REPO}/pulls/12/merge -X PUT`,
    'gh api repos/$OWNER/codebook-app/pulls/12/comments -f body=x',
    'gh api repos/{owner}/{repo}/pulls/12/comments -f body=x',
    `gh api ${OWN_REPO}/pulls/12/comments?x=1 -f body=x`,
    `gh api ${OWN_REPO}/pulls/12/comments --hostname $HOST -f body=x`,
    `GH_HOST=ghe.example.com gh api ${OWN_REPO}/pulls/12/comments -f body=x`,
    `gh api ${OWN_REPO}/pulls/12/comments $ARGS`,
    `gh api ${OWN_REPO}/pulls/12/comments -f body="$(cat review.md)"`,
    `gh api ${OWN_REPO}/pulls/12/comments ${OWN_REPO}/pulls/13/comments -f body=x`,
  ]) expect([command, targetsOf(command)]).toEqual([command, null])
})

test('a worker posts review comments on its own run\'s repository: -f fields, -X POST and --input', async ($, on) => {
  const { ran } = session(on, COMMENT_FILES)
  await $.tool.call({ tool: OWN + 'claim_work', run: 1157 } as never)
  for (const command of REVIEW_COMMENT_FORMS) {
    const got = (await $.tool.call({ tool: 'Bash', command } as never)) as { deny?: string }
    expect([command, got.deny]).toEqual([command, undefined])
  }
  expect(ran).toEqual(REVIEW_COMMENT_FORMS)
})

test('a worker\'s review comment on another repository is refused, naming it', async ($, on) => {
  const { ran } = session(on, COMMENT_FILES)
  await $.tool.call({ tool: OWN + 'claim_work', run: 1157 } as never)
  for (const command of REVIEW_COMMENT_FORMS.map(one => one.replace(/bookbaghq\/codebook-app|BookbagHQ\/codebook-app/, 'acme/other'))) {
    const got = (await $.tool.call({ tool: 'Bash', command } as never)) as { deny?: string }
    expect([command, String(got.deny ?? '').startsWith('CodeBook: gh api ')]).toEqual([command, true])
    expect([command, String(got.deny).includes('on acme/other. While CodeBook run 1157 is worked here, review comments go only on the pull requests of bookbaghq/codebook-app.')]).toEqual([command, true])
  }
  expect(ran).toEqual([])
})

test('review comments open no way to merge: gh pr merge, an approving review and other API writes are still refused', async ($, on) => {
  const { ran } = session(on, COMMENT_FILES)
  await $.tool.call({ tool: OWN + 'claim_work', run: 1157 } as never)
  const bash = async (command: string) => String(((await $.tool.call({ tool: 'Bash', command } as never)) as { deny?: string }).deny ?? '')
  expect(await bash('gh pr merge 12 --repo bookbaghq/codebook-app --squash')).toContain('Station workers keep pull requests as drafts')
  expect(await bash(`gh api ${OWN_REPO}/pulls/12/merge -X PUT`)).toContain('cannot tell where this command pushes')
  expect(await bash(`gh api ${OWN_REPO}/pulls/12/reviews -f event=APPROVE -f body=LGTM`)).toContain('this review approves a pull request of bookbaghq/codebook-app')
  expect(await bash(`gh api ${OWN_REPO}/pulls/12/reviews -F event=approve`)).toContain('this review approves')
  expect(await bash(`gh api ${OWN_REPO}/pulls/12/reviews --input approve.json`)).toContain('this review approves')
  expect(await bash(`gh api ${OWN_REPO}/pulls/12/reviews -f event=COMMENT -f event=APPROVE`)).toContain('this review approves')
  for (const command of [
    `gh api ${OWN_REPO}/pulls/12/reviews --input - <<'EOF'\n{"event":"APPROVE"}\nEOF`,
    `gh api ${OWN_REPO}/pulls/12/reviews --input missing.json`,
    `gh api ${OWN_REPO}/pulls/12/reviews -F event=@event.txt`,
    `gh api ${OWN_REPO}/pulls/12/reviews -f event=$EVENT`,
  ]) expect([command, (await bash(command)).includes('cannot tell whether this review approves')]).toEqual([command, true])
  // A comment the guard cannot read says how to post one it can.
  const unread = await bash(`gh api ${OWN_REPO}/pulls/12/comments -f body="$(cat review.md)"`)
  expect(unread).toContain('cannot tell where this command pushes')
  expect(unread).toContain('Post a review comment as its own command')
  expect(await bash('git push https://github.com/someone/elsewhere.git codebook/SD-138-run-1157')).toContain('reaches someone/elsewhere')
  expect(ran).toEqual([])
})

test('a loop holding no run posts review comments anywhere but on a held run\'s repository', async ($, on) => {
  const { ran } = session(on, COMMENT_FILES)
  await $.tool.call({ tool: OWN + 'claim_work', run: 1157, agentId: 'worker-1' } as never)
  const held = (await $.tool.call({ tool: 'Bash', command: `gh api ${OWN_REPO}/pulls/12/comments ${COMMENT_FIELDS}` } as never)) as { deny?: string }
  expect(String(held.deny)).toContain('posts a review comment on bookbaghq/codebook-app, which CodeBook run 1157 works on in this session')
  const elsewhere = `gh api repos/acme/other/pulls/3/comments ${COMMENT_FIELDS}`
  expect(((await $.tool.call({ tool: 'Bash', command: elsewhere } as never)) as { deny?: string }).deny).toBeUndefined()
  // The worker itself posts on its run's repository.
  const own = `gh api ${OWN_REPO}/pulls/12/comments --input comment.json`
  expect(((await $.tool.call({ tool: 'Bash', command: own, agentId: 'worker-1' } as never)) as { deny?: string }).deny).toBeUndefined()
  expect(ran).toEqual([elsewhere, own])
})
