import { expect, mock, test } from 'claude-code/testing'

import type { On } from 'claude-code'

import { allowedOf, carriesKey, claimOf, expiresOf, leaseOf, mayReach, ownedOf, pushSpecOf, pushedOf, readCommand, repoNamed, repoOf, sentBranchOf, targetsOf } from '../hooks/guard/guard'
import { forgetShell } from '../hooks/guard/resolve'
import { isComputerFile } from './fixtures/computer-disk'

const OWN = 'mcp__plugin_codebook_codebook__'

test('remotes are read as owner/name', async () => {
  expect(repoOf('https://github.com/BookbagHQ/codebook-plugin-sandbox.git')).toBe('bookbaghq/codebook-plugin-sandbox')
  expect(repoOf('git@github.com:bookbaghq/codebook-plugin-sandbox.git')).toBe('bookbaghq/codebook-plugin-sandbox')
  expect(repoOf('origin')).toBeNull()
  // To git `owner/name` is a folder or a remote's name. Only gh takes it for a repository.
  expect(repoOf('bookbaghq/codebook-plugin-sandbox')).toBeNull()
  expect(repoNamed('bookbaghq/codebook-plugin-sandbox')).toBe('bookbaghq/codebook-plugin-sandbox')
})

test('every way to write one repository is that repository, on its own host', async () => {
  const same: Record<string, string[]> = {
    'acme/shop': [
      'https://github.com/Acme/Shop', 'https://github.com/acme/shop.git', 'https://github.com/acme/shop.git/', 'https://github.com:443/acme/shop.git', 'https://www.github.com/acme/shop', 'http://github.com/acme/shop',
      'git@github.com:acme/shop.git', 'git@github.com:/acme/shop.git', 'ssh://git@github.com/acme/shop.git', 'ssh://git@github.com:22/acme/shop.git',
      // GitHub's SSH over port 443, for networks that close port 22.
      'ssh://git@ssh.github.com:443/acme/shop.git', 'ssh://git@ssh.github.com/acme/shop.git', 'git@ssh.github.com:acme/shop.git',
      'https://someone@github.com/acme/shop.git', 'https://x-access-token:made-up@github.com/acme/shop.git',
    ],
    'ghe.example/acme/shop': [
      'https://ghe.example/acme/shop', 'https://GHE.example/Acme/Shop.git', 'https://ghe.example:443/acme/shop.git', 'https://someone@ghe.example/acme/shop.git',
      'git@ghe.example:acme/shop.git', 'ssh://git@ghe.example/acme/shop.git', 'ssh://git@ghe.example:22/acme/shop.git',
    ],
    'ghe.example:8443/acme/shop': ['https://ghe.example:8443/acme/shop.git'],
    'gitlab.com/group/sub/project': ['git@gitlab.com:group/sub/project.git', 'https://gitlab.com/group/sub/project.git', 'ssh://git@gitlab.com/group/sub/project'],
  }
  for (const [repo, addresses] of Object.entries(same)) for (const address of addresses) expect([address, repoOf(address)]).toEqual([address, repo])
  // gh writes another host before the owner.
  expect([repoNamed('ghe.example/acme/shop'), repoNamed('github.com/acme/shop'), repoNamed('git@ghe.example:acme/shop.git'), repoNamed('acme/shop', 'ghe.example')])
    .toEqual(['ghe.example/acme/shop', 'acme/shop', 'ghe.example/acme/shop', 'ghe.example/acme/shop'])
})

test('an address that only looks like an allowed one reaches nothing', async () => {
  const lease = leaseOf([{ run: 1, repos: ['acme/shop', 'ghe.example/acme/shop', 'gitlab.com/group/sub/project'] }], undefined)
  for (const address of [
    // Another host. The i in the fourth is a Cyrillic letter.
    'https://github.com.evil.example/acme/shop.git', 'https://evil-github.com/acme/shop.git', 'https://evil.example/github.com/acme/shop.git', 'https://g\u0456thub.com/acme/shop.git',
    'https://ghe.example.evil.example/acme/shop.git', 'https://www.ghe.example/acme/shop.git', 'git@ghe:acme/shop.git', 'git@github.com-work:acme/shop.git',
    'https://gitlab.com/acme/shop.git', 'https://github.com/group/sub/project.git',
    // The allowed host as a user name or a password, or after the end of the real host. A password for another host than github.com.
    'https://github.com@evil.example/acme/shop.git', 'https://github.com:443@evil.example/acme/shop.git', 'https://evil.example#@github.com/acme/shop.git',
    'https://evil.example?@github.com/acme/shop.git', 'https://evil.example\\@github.com/acme/shop.git', 'https://a@evil.example@github.com/acme/shop.git',
    'https://someone:made-up@ghe.example/acme/shop.git', 'https://someone:@gitlab.com/group/sub/project.git',
    // Another port, and what is not encrypted.
    'http://ghe.example/acme/shop.git', 'http://ghe.example:443/acme/shop.git', 'git://ghe.example/acme/shop.git', 'http://github.com:8080/acme/shop.git',
    'https://github.com:8443/acme/shop.git', 'ssh://git@github.com:443/acme/shop.git', 'ssh://git@ssh.github.com:2222/acme/shop.git', 'ssh://git@evil.example:443/acme/shop.git',
    'https://ssh.github.com:443/acme/shop.git', 'https://ghe.example:8443/acme/shop.git', 'ssh://git@ghe.example:2222/acme/shop.git', '[git@ghe.example:2222]:acme/shop.git',
    // Another path.
    'https://github.com/acme/../evil/shop.git', 'https://github.com/evil/../acme/shop.git', 'https://ghe.example/acme/shop/../evil.git', 'https://ghe.example/./acme/shop.git',
    'https://github.com/acme/%73hop.git', 'https://github.com/acme%2Fshop.git', 'https://ghe.example/acme/shop/%2e%2e/evil', 'https://ghe.example/acme//shop.git',
    'https://github.com/acme/shop.git/evil', 'https://github.com/acme/shop/tree/main', 'https://ghe.example/acme/shop/evil', 'https://ghe.example/evil/acme/shop',
    'https://github.com/acme/shop.git?x=1', 'https://github.com/acme/shop.git#x', 'https://ghe.example/acme/shop.git;x', 'https://gitlab.com/group/project.git', 'https://gitlab.com/sub/project.git',
    // No address of a host at all.
    'file:///acme/shop', '/acme/shop', '../acme/shop', 'acme/shop', 'ghe.example/acme/shop', 'ext::sh -c evil', 'ext::https://github.com/acme/shop.git', '',
  ]) expect([address, mayReach(lease, repoOf(address))]).toEqual([address, false])
})

test('a brief allows its repositories, the G2 one or the G5b list', async () => {
  expect(allowedOf({ run_here: { repository: { name: 'acme/payments', url: 'https://github.com/acme/payments' } } })).toEqual(['acme/payments'])
  expect(allowedOf({ run_here: { repositories: [{ name: 'acme/a' }, { url: 'https://github.com/acme/b' }] } })).toEqual(['acme/a', 'acme/b'])
  expect(allowedOf({ run_here: { repository: null } })).toEqual([])
})

test('a brief allows a repository on the host its address names; a name alone is github.com', async () => {
  const listed = (...repositories: unknown[]) => allowedOf({ run_here: { repositories } })
  expect(listed({ name: 'acme/shop', url: 'https://ghe.example/acme/shop' })).toEqual(['ghe.example/acme/shop'])
  expect(listed({ name: 'group/sub/project', url: 'https://gitlab.com/group/sub/project' })).toEqual(['gitlab.com/group/sub/project'])
  expect(listed({ name: 'acme/shop', url: null })).toEqual(['acme/shop'])
  // An address that cannot be read is no reason to fall back to github.com, and a name of three parts names no host.
  expect(listed({ name: 'acme/shop', url: 'https://ghe.example/acme/../shop' }, { name: 'group/sub/project' }, 'ghe.example/acme/shop')).toEqual([])
  const brief = { run_here: { may_change_code: true, repository: { name: 'acme/shop', url: 'https://ghe.example/acme/shop', default_branch: 'trunk' } } }
  expect(claimOf(1, brief, undefined).defaults).toEqual({ 'ghe.example/acme/shop': 'trunk' })
})

test('commands are read for their pushes and pull requests', async () => {
  expect(targetsOf('npm test')).toEqual([])
  expect(targetsOf('git push -u origin codebook/57-refunds')).toEqual([{ kind: 'push', cwd: null, remote: 'origin' }])
  expect(targetsOf('cd ../other && git push fork main')).toEqual([{ kind: 'push', cwd: '../other', remote: 'fork' }])
  expect(targetsOf('git -C /tmp/x push')).toEqual([{ kind: 'push', cwd: '/tmp/x', remote: null }])
  expect(targetsOf('gh pr create --draft --repo acme/payments --title x')).toEqual([{ kind: 'pr', cwd: null, repo: 'acme/payments' }])
  expect(targetsOf('git add -A && git commit -m "x" && gh pr create --draft')).toEqual([{ kind: 'pr', cwd: null, repo: null }])
  expect(targetsOf('sh -c "git push other"')).toBeNull()
})

test('a here-document body is text, not commands (found live: a PR description with backticks was refused)', async () => {
  // Run 153: the body written to a file first, then a plain gh pr create.
  const toFile = "S=/tmp/run153; cat > $S/pr-body.md <<'EOF'\nStory: BR-1.\n- `src/sku.mjs`: `normalizeSku` trims; never `git push other`.\nEOF\ngh pr create --draft --repo acme/payments --body-file $S/pr-body.md"
  expect(targetsOf(toFile)).toEqual([{ kind: 'pr', cwd: null, repo: 'acme/payments' }])
  // Run 147: the body on standard input.
  const stdin = "cd /work/x && gh pr create --draft --repo acme/payments --head codebook/SD-1-run-147 --body-file - <<'EOF'\n## What changed\n- `src/dimensions.mjs`: exports `fitsBox`.\nEOF"
  expect(targetsOf(stdin)).toEqual([{ kind: 'pr', cwd: '/work/x', repo: 'acme/payments' }])
  // The usual "$(cat <<'EOF' … EOF)" argument, and a <<- body indented with tabs.
  const inline = "git push -u origin codebook/x && gh pr create --draft --title t --body \"$(cat <<'EOF'\nUses `fitsBox`; then $(rm -rf /) is only text.\nEOF\n)\""
  expect(targetsOf(inline)).toEqual([{ kind: 'push', cwd: null, remote: 'origin' }, { kind: 'pr', cwd: null, repo: null }])
  expect(targetsOf("cat <<-\"END\" > notes.md\n\t`git push fork`\n\tEND\ngit push fork main")).toEqual([{ kind: 'push', cwd: null, remote: 'fork' }])
  // An unquoted delimiter runs what is in its body: still refused, and so is a push hidden in a substitution.
  expect(targetsOf('gh pr create --body-file - <<EOF\n$(git push other)\nEOF')).toBeNull()
  expect(targetsOf("gh pr create --body \"$(git push other; cat <<'EOF'\nx\nEOF\n)\"")).toBeNull()
  // An unquoted body with nothing to expand is text too.
  expect(targetsOf('cat > a.md <<EOF\ngit push other\nEOF\ngit push origin')).toEqual([{ kind: 'push', cwd: null, remote: 'origin' }])
})

/** A folder's git as the fake answers it: its remotes (fetch and push addresses), configuration and branch. */
type Repo = { remotes: Record<string, { fetch: string[]; push?: string[] }>; config?: Record<string, string>; branch?: string | null }
/** The world the guard looks into: folders, the session shell's variables, files, gh's aliases and extensions. */
type World = {
  cwd: string
  repoOf: (dir: string) => Repo | null
  shellEnv?: Record<string, string>
  shellAliases?: Record<string, string>
  shellFunctions?: Record<string, string>
  shellFails?: boolean
  files?: Record<string, string>
  ghAliases?: string
  glabAliases?: string
  ghExtensions?: string
  /** The connector's answer to one of its tools (its name without the prefix), in place of the stand-in's. */
  connector?: (name: string, call: Record<string, unknown>) => unknown
  /** What `$.store` holds when the test starts (what earlier sessions left there). */
  stored?: Record<string, unknown>
}
const out = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })

/** process.run as git, gh, head and the shell answer it in `w`. */
function answer(w: World, argv: readonly string[]) {
  if (argv[0] === 'git' && argv[1] === '-C') {
    const repo = w.repoOf(argv[2] ?? '')
    const rest = argv.slice(3)
    if (!repo) return out('', 128)
    const [a, b, c, d] = rest
    if (a === 'remote' && b === undefined) return out(Object.keys(repo.remotes).join('\n'))
    if (a === 'remote' && b === 'get-url') {
      const name = rest.at(-1) ?? ''
      const one = repo.remotes[name]
      if (!one) return out('', 2)
      return out(`${(c === '--push' ? (one.push ?? one.fetch) : one.fetch).join('\n')}\n`)
    }
    if (a === 'symbolic-ref') return repo.branch ? out(`${repo.branch}\n`) : out('', 1)
    if (a === 'rev-parse' && b === '--git-path') return out(`.git/${c}\n`)
    if (a === 'rev-parse') return out(`${argv[2]}\n`)
    if (a === 'config' && b === '--get') {
      const value = repo.config?.[String(c).toLowerCase()]
      return value === undefined ? out('', 1) : out(`${value}\n`)
    }
    if (a === 'config' && b === '--get-regexp') {
      const re = new RegExp(String(c), 'i')
      const hits = Object.entries(repo.config ?? {}).filter(([key]) => re.test(key)).map(([key, value]) => `${key} ${value}`)
      return hits.length ? out(`${hits.join('\n')}\n`) : out('', 1)
    }
    void d
    return out('', 1)
  }
  // The shell probe, run under perl's alarm: its variables, aliases and function names; a function's body.
  if (argv[0] === 'perl') {
    const script = argv.at(-1) ?? ''
    const fn = /^(?:whence -f|declare -f) (\S+)$/.exec(script)
    if (fn) return w.shellFunctions?.[fn[1] ?? ''] === undefined ? out('', 1) : out(w.shellFunctions[fn[1] ?? ''] ?? '')
    if (w.shellFails) return out('', 142)
    const env = Object.entries(w.shellEnv ?? {}).map(([k, v]) => `@env ${k}=${v}`)
    const aliases = Object.entries(w.shellAliases ?? {}).map(([k, v]) => `@alias ${k}='${v}'`)
    const fns = Object.keys(w.shellFunctions ?? {}).map(k => `@fn ${k}`)
    return out([...env, ...aliases, ...fns].join('\n') + '\n')
  }
  if (argv[0] === 'gh' && argv[1] === 'alias') return out(w.ghAliases ?? '')
  if (argv[0] === 'glab' && argv[1] === 'alias') return out(w.glabAliases ?? '')
  if (argv[0] === 'gh' && argv[1] === 'extension') return out(w.ghExtensions ?? '')
  if (argv[0] === 'ls') {
    const dir = `${argv.at(-1) ?? ''}/`
    const names = Object.keys(w.files ?? {}).filter(path => path.startsWith(dir) && !path.slice(dir.length).includes('/')).map(path => path.slice(dir.length))
    return names.length ? out(`${names.join('\n')}\n`) : out('', 1)
  }
  if (argv[0] === 'head') {
    const text = w.files?.[argv.at(-1) ?? '']
    return text === undefined ? out('', 1) : out(text)
  }
  return out('', 1)
}

/**
 * The world, a held claim's brief for `repo`, and the commands that ran. `local`: the build folder saved for `repo` on
 * this computer (~/.codebook/your-computer.json, hooks/computer/local.ts), which CodeBook no longer sends in the brief.
 */
function world(on: On, w: World, repo = 'bookbaghq/codebook-plugin-sandbox', local: { path: string; mode: string } | null = null) {
  const ran: string[] = []
  forgetShell()
  mock.store(on, w.stored)
  const computer = JSON.stringify({ version: 1, repositories: local ? { [repo]: { path: local.path, mode: local.mode } } : {}, factories: {} })
  on('fs.read', (_, e) => (isComputerFile(e) ? { value: computer } : { deny: 'ENOENT' }) as never)
  on('session.cwd', () => ({ value: w.cwd }))
  on('env.get', (_, e) => ({ value: (e as { name?: string }).name === 'HOME' ? '/Users/me' : (e as { name?: string }).name === 'SHELL' ? '/bin/zsh' : undefined }) as never)
  on('process.run', (_, e) => answer(w, e.argv) as never)
  on('tool.call', (_, e) => {
    const tool = String(e.tool)
    if (tool === 'Bash') {
      ran.push(String((e as { command?: unknown }).command))
      return { result: { stdout: '', stderr: '', interrupted: false } as never }
    }
    const repository = { name: repo }
    const data = (tool.startsWith(OWN) ? w.connector?.(tool.slice(OWN.length), e as never) : undefined)
      ?? (tool === OWN + 'claim_work' ? { run: 811, where: 'here', lease: { fence: 1 }, brief: { run_here: { repository } } } : { recorded: true, run: 811 })
    return { result: { structuredContent: data } as never, text: JSON.stringify(data) }
  })
  return ran
}

const SANDBOX = 'git@github.com:bookbaghq/codebook-plugin-sandbox.git'
const ELSEWHERE = 'https://github.com/someone/elsewhere.git'

function engine(on: On) {
  // The session's folder: origin is the sandbox, mirror pushes to two places, any other remote is elsewhere.
  const any = new Proxy({ origin: { fetch: [SANDBOX] }, mirror: { fetch: [SANDBOX], push: [ELSEWHERE, SANDBOX] } } as Repo['remotes'], {
    get: (all, name: string) => (name in all ? all[name] : { fetch: [ELSEWHERE] }),
  })
  // Two remotes: gh's default for this folder is origin (`gh repo set-default`), as a fork's checkout has it.
  const repo: Repo = { remotes: any, branch: 'codebook/57-refunds', config: { 'remote.origin.gh-resolved': 'base' } }
  return world(on, { cwd: '/work/sandbox', repoOf: () => ({ ...repo, remotes: any }) })
}

test('while a run is held, a push outside its repositories is refused and one inside goes through', async ($, on) => {
  const ran = engine(on)
  // No CodeBook run yet: the guard stands aside.
  await $.tool.call({ tool: 'Bash', command: 'git push fork main' } as never)
  expect(ran).toEqual(['git push fork main'])

  await $.tool.call({ tool: OWN + 'claim_work', run: 811 } as never)
  const refused = await $.tool.call({ tool: 'Bash', command: 'git push fork main' } as never)
  expect(String(refused.deny ?? refused.text)).toContain('someone/elsewhere')
  expect(ran.length).toBe(1)

  await $.tool.call({ tool: 'Bash', command: 'git push -u origin codebook/57-refunds' } as never)
  await $.tool.call({ tool: 'Bash', command: 'gh pr create --draft --title "x"' } as never)
  expect(ran.length).toBe(3)

  const pr = await $.tool.call({ tool: 'Bash', command: 'gh pr create --repo acme/payments' } as never)
  expect(String(pr.deny ?? pr.text)).toContain('acme/payments')

  // The report ends the claim: the guard stands aside again.
  await $.tool.call({ tool: OWN + 'complete_work', run: 811, fence: 1, outcome: 'pass', summary: 'ok' } as never)
  await $.tool.call({ tool: 'Bash', command: 'git push fork main' } as never)
  expect(ran.length).toBe(4)
})

test('a command is read in its own folder: cd, pushd, git -C (relative to a cd), --git-dir, gh -R or GH_REPO', async () => {
  expect(targetsOf('cd ~/code && git -C sandbox-57 push -u origin codebook/57-x')).toEqual([{ kind: 'push', cwd: '~/code/sandbox-57', remote: 'origin' }])
  expect(targetsOf('pushd /work/a && git push')).toEqual([{ kind: 'push', cwd: '/work/a', remote: null }])
  expect(targetsOf('git --git-dir=/work/b/.git push')).toEqual([{ kind: 'push', cwd: '/work/b/.git', remote: null }])
  expect(targetsOf('git push --repo=https://github.com/someone/elsewhere.git')).toEqual([{ kind: 'push', cwd: null, remote: 'https://github.com/someone/elsewhere.git' }])
  expect(targetsOf('command /usr/bin/git push fork')).toEqual([{ kind: 'push', cwd: null, remote: 'fork' }])
  expect(targetsOf('{ cd /work/c; git push; }')).toEqual([{ kind: 'push', cwd: '/work/c', remote: null }])
  expect(targetsOf('gh pr create --draft -Racme/payments')).toEqual([{ kind: 'pr', cwd: null, repo: 'acme/payments' }])
  expect(targetsOf('GH_REPO=acme/payments gh pr create --draft')).toEqual([{ kind: 'pr', cwd: null, repo: 'acme/payments' }])
  expect(targetsOf('export GH_REPO=acme/payments && gh pr create')).toEqual([{ kind: 'pr', cwd: null, repo: 'acme/payments' }])
  // A subshell's cd does not outlive it, and popd goes back to a folder the guard cannot know: refused, not guessed.
  expect(targetsOf('(cd /work/other && git push)')).toBeNull()
  expect(targetsOf('pushd /work/a && popd && git push')).toBeNull()
})

/** The factory's checkout (and its worktrees) is not the session's folder: each folder has its own origin. */
function inFolders(on: On, folder = 'sandbox', repo = 'bookbaghq/codebook-plugin-sandbox') {
  const own = new RegExp(`^/Users/me/code/${folder}(-\\d+)?$`)
  return world(on, { cwd: '/work/session', repoOf: (dir) => ({ remotes: { origin: { fetch: [own.test(dir) ? `git@github.com:${repo}.git` : ELSEWHERE] } }, branch: 'codebook/57-refunds' }) }, repo,
    { path: `~/code/${folder}`, mode: 'existing' })
}

test('pushes from the factory checkout or its worktrees go through; other folders and repositories are refused', async ($, on) => {
  const ran = inFolders(on)
  await $.tool.call({ tool: OWN + 'claim_work', run: 811 } as never)

  await $.tool.call({ tool: 'Bash', command: 'git -C ~/code/sandbox push -u origin codebook/57-refunds' } as never)
  await $.tool.call({ tool: 'Bash', command: 'git -C /Users/me/code/sandbox-57 push' } as never)
  await $.tool.call({ tool: 'Bash', command: 'cd ~/code/sandbox-57 && gh pr create --draft --title "SD-57"' } as never)
  expect(ran.length).toBe(3)

  const other = await $.tool.call({ tool: 'Bash', command: 'cd /Users/me/code/other && git push' } as never)
  expect(String(other.deny ?? other.text)).toContain('someone/elsewhere')
  const session = await $.tool.call({ tool: 'Bash', command: 'git push' } as never)
  expect(String(session.deny ?? session.text)).toContain('someone/elsewhere')
  const pr = await $.tool.call({ tool: 'Bash', command: 'cd ~/code/sandbox && gh pr create --draft --repo other/repo' } as never)
  expect(String(pr.deny ?? pr.text)).toContain('other/repo')
  expect(ran.length).toBe(3)
})

/** Two repositories on this computer: the factory's (its checkout and worktrees) and one no CodeBook run works on. */
function twoRepositories(on: On) {
  const factory = /^\/Users\/me\/code\/sandbox(-\d+)?$/
  const other = /^\/Users\/me\/code\/app$/
  const remote = (dir: string) => (factory.test(dir) ? 'git@github.com:bookbaghq/codebook-plugin-sandbox.git' : other.test(dir) ? 'https://github.com/bookbaghq/codebook-app.git' : ELSEWHERE)
  return world(on, { cwd: '/work/session', repoOf: (dir) => ({ remotes: { origin: { fetch: [remote(dir)] } }, branch: 'wave-j/j1' }) }, 'bookbaghq/codebook-plugin-sandbox',
    { path: '~/code/sandbox', mode: 'existing' })
}

test('P2: a held run\'s guard lets the same session push to an unrelated repository, and still refuses what it should', async ($, on) => {
  const ran = twoRepositories(on)
  // A factory-worker sub-agent claims run 811 on the sandbox (Vibeforce WO-29's runs on 22 Nov).
  await $.tool.call({ tool: OWN + 'claim_work', run: 811, agentId: 'worker-1' } as never)

  // The main conversation (Wave J's J1 and J6) pushes to and opens a pull request on a repository no held run works on.
  await $.tool.call({ tool: 'Bash', command: 'git -C /Users/me/code/app push -u origin wave-j/j1' } as never)
  await $.tool.call({ tool: 'Bash', command: 'cd /Users/me/code/app && gh pr create --draft --repo bookbaghq/codebook-app --title "J1"' } as never)
  await $.tool.call({ tool: 'Bash', command: 'gh pr merge 12 --repo bookbaghq/codebook-app --squash' } as never)
  // So does another sub-agent of the session.
  await $.tool.call({ tool: 'Bash', command: 'git -C /Users/me/code/app push -u origin wave-j/j6', agentId: 'track-j6' } as never)
  expect(ran).toEqual([
    'git -C /Users/me/code/app push -u origin wave-j/j1',
    'cd /Users/me/code/app && gh pr create --draft --repo bookbaghq/codebook-app --title "J1"',
    'gh pr merge 12 --repo bookbaghq/codebook-app --squash',
    'git -C /Users/me/code/app push -u origin wave-j/j6',
  ])

  // Without the run's lease, nobody pushes to the factory's repository: not the main conversation, not another agent.
  const main = await $.tool.call({ tool: 'Bash', command: 'git -C ~/code/sandbox-57 push -u origin codebook/57-x' } as never)
  expect(String(main.deny ?? main.text)).toContain('bookbaghq/codebook-plugin-sandbox, which CodeBook run 811 works on')
  const pr = await $.tool.call({ tool: 'Bash', command: 'gh pr create --draft --repo bookbaghq/codebook-plugin-sandbox', agentId: 'track-j6' } as never)
  expect(String(pr.deny ?? pr.text)).toContain('Only that run\'s worker')
  // What the guard cannot attribute is still refused while a run is held, with the plain form to use.
  const wrapped = await $.tool.call({ tool: 'Bash', command: 'timeout 60 git -C /Users/me/code/app push' } as never)
  expect(String(wrapped.deny ?? wrapped.text)).toContain('cannot tell where this command pushes')
  expect(ran.length).toBe(4)

  // The run's own worker pushes its branch, and nothing outside its run's repository.
  await $.tool.call({ tool: 'Bash', command: 'git -C /Users/me/code/sandbox-57 push -u origin codebook/57-x', agentId: 'worker-1' } as never)
  expect(ran.length).toBe(5)
  const out = await $.tool.call({ tool: 'Bash', command: 'git -C /Users/me/code/app push -u origin wave-j/j1', agentId: 'worker-1' } as never)
  expect(String(out.deny ?? out.text)).toContain('the factory allows bookbaghq/codebook-plugin-sandbox')
  const outPr = await $.tool.call({ tool: 'Bash', command: 'gh pr create --draft --repo bookbaghq/codebook-app', agentId: 'worker-1' } as never)
  expect(String(outPr.deny ?? outPr.text)).toContain('bookbaghq/codebook-app')
  expect(ran.length).toBe(5)

  // Its report ends the lease: the factory's repository is anyone's again.
  await $.tool.call({ tool: OWN + 'complete_work', run: 811, fence: 1, outcome: 'pass', summary: 'ok', agentId: 'worker-1' } as never)
  await $.tool.call({ tool: 'Bash', command: 'git -C ~/code/sandbox-57 push -u origin codebook/57-x' } as never)
  expect(ran.length).toBe(6)
})

test('P2: the lease is the claiming loop\'s: leaseOf and mayReach', async () => {
  const held = [{ run: 811, repos: ['acme/payments'], agentId: 'worker-1' }, { run: 812, repos: ['acme/site'] }]
  expect(leaseOf([], 'anyone')).toEqual({ kind: 'free' })
  const worker = leaseOf(held, 'worker-1')
  expect(worker).toEqual({ kind: 'worker', runs: [811], allowed: ['acme/payments'] })
  expect([mayReach(worker, 'acme/payments'), mayReach(worker, 'acme/site'), mayReach(worker, 'bookbaghq/codebook-app'), mayReach(worker, null)]).toEqual([true, false, false, false])
  // The main conversation claimed 812 itself (the lead of a station with helpers): it is that run's worker.
  expect(leaseOf(held, undefined)).toEqual({ kind: 'worker', runs: [812], allowed: ['acme/site'] })
  const other = leaseOf(held, 'track-j6')
  expect(other).toEqual({ kind: 'bystander', runs: [811, 812], held: ['acme/payments', 'acme/site'] })
  expect([mayReach(other, 'bookbaghq/codebook-app'), mayReach(other, 'acme/payments'), mayReach(other, 'acme/site'), mayReach(other, null)]).toEqual([true, false, false, false])
  // A claim names its loop and the story's key and branch, which a refusal names.
  expect(claimOf(811, { run_here: { repository: { name: 'acme/payments' }, card_reference: { key: 'VF-29', branch: 'codebook/VF-29-run-811' } } }, 'worker-1'))
    .toEqual({ run: 811, repos: ['acme/payments'], agentId: 'worker-1', key: 'VF-29', branch: 'codebook/VF-29-run-811' })
  expect(claimOf(812, { run_here: { repository: null } }, undefined)).toEqual({ run: 812, repos: [] })
})

/**
 * #142: the factory's checkout (on main), a run's worktree beside it (on the run's branch) and another folder of the
 * same repository (on the run's branch too), all pushing to the sandbox.
 */
function runWorktree(on: On) {
  const branchOf = (dir: string) => (dir === '/Users/me/code/sandbox' ? 'main' : 'codebook/57-x')
  return world(on, { cwd: '/work/session', repoOf: (dir) => ({ remotes: { origin: { fetch: [SANDBOX] } }, branch: branchOf(dir) }) }, 'bookbaghq/codebook-plugin-sandbox',
    { path: '~/code/sandbox', mode: 'existing' })
}

const DECLARE = { tool: OWN + 'declare_work', run: 811, fence: 1, repository: 'bookbaghq/codebook-plugin-sandbox', worktree: '~/code/sandbox-57', branch: 'codebook/57-x' }

test('P2: a claim without a loop does not block the worker that pushes its own declared branch from its own worktree', async ($, on) => {
  const ran = runWorktree(on)
  // Run 1157: the claim was recorded with no agentId (the main conversation's, or 0.24.1's), and so was its declaration.
  await $.tool.call({ tool: OWN + 'claim_work', run: 811 } as never)
  await $.tool.call(DECLARE as never)
  // The sub-agent that does the work pushes the run's branch from the run's worktree: named, as HEAD, or the current one.
  await $.tool.call({ tool: 'Bash', command: 'git -C /Users/me/code/sandbox-57 push -u origin codebook/57-x', agentId: 'worker-1' } as never)
  await $.tool.call({ tool: 'Bash', command: 'cd ~/code/sandbox-57 && git push origin HEAD', agentId: 'worker-1' } as never)
  await $.tool.call({ tool: 'Bash', command: 'cd "$HOME/code/sandbox-57" && git push', agentId: 'worker-1' } as never)
  await $.tool.call({ tool: 'Bash', command: 'git -C ~/code/sandbox-57 push origin HEAD:refs/heads/codebook/57-x', agentId: 'worker-1' } as never)
  expect(ran.length).toBe(4)
})

test('P2: declare_work re-attributes the run\'s claim to the loop that declares it', async ($, on) => {
  const ran = runWorktree(on)
  // Claimed by one loop (or by none), declared by the sub-agent that works it: the lease is now that sub-agent's.
  await $.tool.call({ tool: OWN + 'claim_work', run: 811, agentId: 'old-loop' } as never)
  await $.tool.call({ ...DECLARE, agentId: 'worker-1' } as never)
  // As the run's worker it opens the pull request too, which an own push never excuses for a bystander.
  await $.tool.call({ tool: 'Bash', command: 'cd ~/code/sandbox-57 && gh pr create --draft --title "SD-57"', agentId: 'worker-1' } as never)
  expect(ran.length).toBe(1)
  // The loop that claimed it no longer holds it: it is a bystander to the run's repository.
  const old = await $.tool.call({ tool: 'Bash', command: 'cd ~/code/sandbox-57 && gh pr create --draft', agentId: 'old-loop' } as never)
  expect(String(old.deny ?? old.text)).toContain('Only that run\'s worker')
  // A declaration from the main conversation (no agentId) leaves the claim with its loop.
  await $.tool.call(DECLARE as never)
  await $.tool.call({ tool: 'Bash', command: 'git -C ~/code/sandbox-57 push origin codebook/57-y', agentId: 'worker-1' } as never)
  expect(ran.length).toBe(2)
  // A claim with no loop at all is adopted by the first loop that declares work for it.
  await $.tool.call({ tool: OWN + 'claim_work', run: 811 } as never)
  await $.tool.call({ ...DECLARE, agentId: 'worker-2' } as never)
  await $.tool.call({ tool: 'Bash', command: 'git -C ~/code/sandbox-57 push origin codebook/57-y', agentId: 'worker-2' } as never)
  expect(ran.length).toBe(3)
})

test('P2: a bystander is still refused the held repository, a different branch and a different folder', async ($, on) => {
  const ran = runWorktree(on)
  await $.tool.call({ tool: OWN + 'claim_work', run: 811, agentId: 'worker-1' } as never)
  await $.tool.call({ ...DECLARE, agentId: 'worker-1' } as never)
  const refused = async (command: string) => {
    const got = await $.tool.call({ tool: 'Bash', command, agentId: 'track-j6' } as never)
    return String(got.deny ?? got.text)
  }
  // Another branch of the held repository, from the run's worktree.
  expect(await refused('git -C ~/code/sandbox-57 push origin codebook/57-y')).toContain('Only that run\'s worker')
  // The declared branch from another folder (the factory's checkout).
  expect(await refused('git -C ~/code/sandbox push origin codebook/57-x')).toContain('Only that run\'s worker')
  // A pull request from the run's worktree.
  expect(await refused('cd ~/code/sandbox-57 && gh pr create --draft --title "SD-57"')).toContain('Only that run\'s worker')
  // More than the declared branch, or not plainly: a second branch, tags, a force, a deletion.
  expect(await refused('git -C ~/code/sandbox-57 push origin codebook/57-x codebook/57-y')).toContain('Only that run\'s worker')
  expect(await refused('git -C ~/code/sandbox-57 push --tags origin codebook/57-x')).toContain('Only that run\'s worker')
  expect(await refused('git -C ~/code/sandbox-57 push --force origin codebook/57-x')).toContain('Only that run\'s worker')
  expect(await refused('git -C ~/code/sandbox-57 push origin +codebook/57-x')).toContain('Only that run\'s worker')
  expect(await refused('git -C ~/code/sandbox-57 push origin :codebook/57-x')).toContain('Only that run\'s worker')
  expect(ran.length).toBe(0)
  // The run's own branch from its own worktree goes through, from any loop.
  await $.tool.call({ tool: 'Bash', command: 'git -C ~/code/sandbox-57 push origin codebook/57-x', agentId: 'track-j6' } as never)
  expect(ran.length).toBe(1)
})

test('P2: a claim with no declared branch or worktree excuses nothing', async ($, on) => {
  const ran = runWorktree(on)
  await $.tool.call({ tool: OWN + 'claim_work', run: 811 } as never)
  const got = await $.tool.call({ tool: 'Bash', command: 'git -C ~/code/sandbox-57 push -u origin codebook/57-x', agentId: 'worker-1' } as never)
  expect(String(got.deny ?? got.text)).toContain('Only that run\'s worker')
  expect(ran.length).toBe(0)
  // What a push sends, as the guard reads it.
  const spec = (command: string) => pushSpecOf((targetsOf(command) ?? [])[0] ?? { kind: 'pr', cwd: null, repo: null })
  expect(spec('git push -u origin a b')).toEqual({ refs: ['a', 'b'], isPlain: true })
  expect(spec('git push --all origin')).toEqual({ refs: [], isPlain: false })
  expect(sentBranchOf({ refs: [], isPlain: true }, 'codebook/57-x')).toBe('codebook/57-x')
  expect(sentBranchOf({ refs: ['HEAD'], isPlain: true }, 'codebook/57-x')).toBe('codebook/57-x')
  expect(sentBranchOf({ refs: ['main:refs/heads/codebook/57-x'], isPlain: true }, null)).toBe('codebook/57-x')
  expect(sentBranchOf({ refs: ['refs/tags/v1'], isPlain: true }, null)).toBeNull()
  expect(sentBranchOf({ refs: ['a', 'b'], isPlain: true }, null)).toBeNull()
  expect(sentBranchOf({ refs: [], isPlain: true }, null)).toBeNull()
})

test('P2: a bystander\'s refusal names the blocking runs, their holders and the way out', async ($, on) => {
  // Two runs on the sandbox: 811 held by a sub-agent, 812 by the main conversation (the lead of a station with helpers).
  const brief = { run_here: { repository: { name: 'bookbaghq/codebook-plugin-sandbox' } } }
  const ran = world(on, {
    cwd: '/work/session',
    repoOf: () => ({ remotes: { origin: { fetch: [SANDBOX] } }, branch: 'main' }),
    connector: (name, call) => (name === 'claim_work' ? { run: call.run, where: 'here', lease: { fence: 1 }, brief } : undefined),
  })
  await $.tool.call({ tool: OWN + 'claim_work', run: 811, agentId: 'worker-1' } as never)
  await $.tool.call({ tool: OWN + 'claim_work', run: 812 } as never)
  const got = await $.tool.call({ tool: 'Bash', command: 'git -C /Users/me/code/sandbox push origin main', agentId: 'track-j6' } as never)
  const text = String(got.deny ?? got.text)
  // What the earlier wording said is still said.
  expect(text).toContain('bookbaghq/codebook-plugin-sandbox, which CodeBook run 811, 812 works on')
  expect(text).toContain('Only that run\'s worker')
  // Every blocking run, its repository and its holder.
  expect(text).toContain('run 811 on bookbaghq/codebook-plugin-sandbox, held by agent worker-1')
  expect(text).toContain('run 812 on bookbaghq/codebook-plugin-sandbox, held by the main conversation')
  // The ways out.
  expect(text).toContain('complete_work')
  expect(text).toContain('its lease lapses')
  expect(text).toContain('the main conversation, when it holds the run')
  expect(text).toContain('declared branch, pushed from its declared worktree, goes through from any loop')
  expect(ran).toEqual([])
})

test('P2: an unreadable command is refused with the one-command-at-a-time form', async ($, on) => {
  const a = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } }, branch: 'b' })
  for (const command of [
    'gh pr merge --repo bookbaghq/codebook-plugin-sandbox $(gh pr list --json number -q ".[0].number")',
    'timeout 60 git push origin b',
    'sh -c "git push origin b"',
  ]) {
    const text = await a.bash(command)
    expect(text).toContain('cannot tell where this command pushes')
    expect(text).toContain('git -C <checkout> push <remote> <branch>')
    expect(text).toContain('gh pr create --repo <owner/name>')
    expect(text).toContain('`for` or `while` loops, `$(…)` or backtick substitutions')
    expect(text).toContain('run each merge, each push and each pull request as its own command')
    expect(text).toContain('run 811 on bookbaghq/codebook-plugin-sandbox, held by the main conversation')
  }
  expect(a.ran).toEqual([])
})

test('P2: a worker\'s refusal names its declared branch and worktree', async ($, on) => {
  const ran = runWorktree(on)
  await $.tool.call({ tool: OWN + 'claim_work', run: 811, agentId: 'worker-1' } as never)
  // Before declare_work: it says none is declared, and how to declare it.
  const before = await $.tool.call({ tool: 'Bash', command: 'git push fork main', agentId: 'worker-1' } as never)
  expect(String(before.deny ?? before.text)).toContain('the factory allows bookbaghq/codebook-plugin-sandbox')
  expect(String(before.deny ?? before.text)).toContain('Run 811 has no declared branch or worktree yet: call declare_work')
  await $.tool.call({ ...DECLARE, agentId: 'worker-1' } as never)
  const after = await $.tool.call({ tool: 'Bash', command: 'git push fork main', agentId: 'worker-1' } as never)
  expect(String(after.deny ?? after.text)).toContain('the factory allows bookbaghq/codebook-plugin-sandbox')
  expect(String(after.deny ?? after.text)).toContain('Run 811\'s declared branch is codebook/57-x in ~/code/sandbox-57.')
  expect(ran).toEqual([])
})

/**
 * #146: sessions by id. The engine's atoms are the host's for the process, which goes on under a new id after a /clear
 * or a resume, and a new process (claude --resume) starts with none: only the session's id tells sessions apart.
 */
function sessions(on: On, stored?: Record<string, unknown>) {
  const at = { session: 'session-a' }
  const ran = world(on, { cwd: '/work/session', repoOf: () => ({ remotes: { origin: { fetch: [SANDBOX] } }, branch: 'main' }), ...(stored ? { stored } : {}) })
  on('session.id', () => ({ value: at.session }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'factory' } }))
  return { ran, at }
}

test('P4: another session\'s claims do not block this session\'s push', async ($, on) => {
  const { ran, at } = sessions(on)
  // Session A's factory worker claims run 811 on the sandbox.
  await $.tool.call({ tool: OWN + 'claim_work', run: 811, agentId: 'worker-1' } as never)
  const inA = await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  expect(String(inA.deny ?? inA.text)).toContain('which CodeBook run 811 works on')
  // Session B (another manager, or this process after a /clear) pushes there: A's run is not B's to respect.
  at.session = 'session-b'
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  await $.tool.call({ tool: 'Bash', command: 'gh pr create --draft --repo bookbaghq/codebook-plugin-sandbox', agentId: 'track-j6' } as never)
  expect(ran).toEqual(['git push origin main', 'gh pr create --draft --repo bookbaghq/codebook-plugin-sandbox'])
  // B's own claim binds only B.
  await $.tool.call({ tool: OWN + 'claim_work', run: 811, agentId: 'worker-2' } as never)
  const inB = await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  expect(String(inB.deny ?? inB.text)).toContain('held by agent worker-2')
  expect(ran.length).toBe(2)
})

test('P4: a resumed session keeps its own claims', async ($, on) => {
  // What session A left in the plugin's store before its process ended, and an old session's leftover.
  const T = Date.now()
  const { ran, at } = sessions(on, {
    'claims-1:session-a': { at: T, claims: [{ run: 811, repos: ['bookbaghq/codebook-plugin-sandbox'], agentId: 'worker-1' }] },
    'claims-1:session-old': { at: T - 31 * 24 * 3600 * 1000, claims: [{ run: 700, repos: ['bookbaghq/codebook-app'], agentId: 'worker-9' }] },
  })
  // claude --resume: a new process, the same id. Its claim still holds.
  const resumed = await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  expect(String(resumed.deny ?? resumed.text)).toContain('run 811 on bookbaghq/codebook-plugin-sandbox, held by agent worker-1')
  // Away to another session and back: still its own.
  at.session = 'session-b'
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  at.session = 'session-a'
  const back = await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  expect(String(back.deny ?? back.text)).toContain('which CodeBook run 811 works on')
  expect(ran).toEqual(['git push origin main'])
  // Its report ends the claim.
  await $.tool.call({ tool: OWN + 'complete_work', run: 811, fence: 1, outcome: 'pass', summary: 'ok', agentId: 'worker-1' } as never)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  expect(ran.length).toBe(2)
  // A session gone for longer than KEEP_SESSION_MS is cleared when another session starts: resuming it finds nothing held.
  at.session = 'session-old'
  const old = await $.tool.call({ tool: 'Bash', command: 'git push https://github.com/bookbaghq/codebook-app.git main' } as never)
  expect(String(old.deny ?? old.text)).toContain('run 700 on bookbaghq/codebook-app, held by agent worker-9')
  at.session = 'session-a'
  await $.session.start({ cwd: '/work/session', surface: 'cli', isInteractive: true } as never)
  at.session = 'session-old'
  await $.tool.call({ tool: 'Bash', command: 'git push https://github.com/bookbaghq/codebook-app.git main' } as never)
  expect(ran.length).toBe(3)
})

/** #143: CodeBook's answers carry the lease, shaped like app.codebook.work's; the clock starts at T0. */
const T0 = Date.parse('2026-11-23T19:00:00.000Z')
const leaseAt = (ms: number) => ({ fence: 2, expires_at: new Date(T0 + ms).toISOString(), seconds: 3600, heartbeat_every_seconds: 1200 })
function leased(on: On, answers: Record<string, unknown>) {
  const ran = world(on, { cwd: '/work/session', repoOf: () => ({ remotes: { origin: { fetch: [SANDBOX] } }, branch: 'main' }), connector: name => answers[name] })
  const clock = mock.clock(on, { now: T0 })
  return { ran, clock }
}
const CLAIMED = (lease: unknown) => ({ run: 811, where: 'here', lease, brief: { run_here: { repository: { name: 'bookbaghq/codebook-plugin-sandbox' } } } })

test('P3: a claim whose lease has expired no longer blocks a push', async ($, on) => {
  const answers: Record<string, unknown> = { claim_work: CLAIMED(leaseAt(60_000)) }
  const { ran, clock } = leased(on, answers)
  await $.tool.call({ tool: OWN + 'claim_work', run: 811, agentId: 'worker-1' } as never)
  const held = await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  expect(String(held.deny ?? held.text)).toContain('which CodeBook run 811 works on')
  // The lease runs out (the run went back to waiting, or its sub-agent stopped): another loop pushes there again.
  await clock.advance(60_001)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  expect(ran).toEqual(['git push origin main'])
  // And the claim is gone: a later answer for that run does not bring it back, and its old worker is held to nothing.
  answers.heartbeat_work = { run: 811, lease: leaseAt(600_000) }
  await $.tool.call({ tool: OWN + 'heartbeat_work', run: 811, fence: 2, agentId: 'worker-1' } as never)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  await $.tool.call({ tool: 'Bash', command: 'git push fork main', agentId: 'worker-1' } as never)
  expect(ran.length).toBe(3)
})

test('P3: a heartbeat renews the claim\'s lease', async ($, on) => {
  const answers: Record<string, unknown> = { claim_work: CLAIMED(leaseAt(60_000)), heartbeat_work: { run: 811, lease: leaseAt(120_000) } }
  const { ran, clock } = leased(on, answers)
  await $.tool.call({ tool: OWN + 'claim_work', run: 811, agentId: 'worker-1' } as never)
  await $.tool.call({ tool: OWN + 'heartbeat_work', run: 811, fence: 2, agentId: 'worker-1' } as never)
  // An answer with an earlier expires_at does not shorten it.
  answers.run_note = { run: 811, lease: leaseAt(30_000) }
  await $.tool.call({ tool: OWN + 'run_note', run: 811, fence: 2, text: 'x', agentId: 'worker-1' } as never)
  // Past the first expiry the claim is still in force.
  await clock.advance(90_000)
  const held = await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  expect(String(held.deny ?? held.text)).toContain('which CodeBook run 811 works on')
  // A run_artifact answer renews it too; past the last expiry it lapses.
  answers.run_artifact = { run: 811, lease: leaseAt(150_000) }
  await $.tool.call({ tool: OWN + 'run_artifact', run: 811, fence: 2, kind: 'test_report', title: 'x', agentId: 'worker-1' } as never)
  await clock.advance(40_000)
  const still = await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  expect(String(still.deny ?? still.text)).toContain('which CodeBook run 811 works on')
  await clock.advance(20_001)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  expect(ran).toEqual(['git push origin main'])
})

test('P3: a run_tasks answer renews the claim\'s lease too (#421)', async ($, on) => {
  const answers: Record<string, unknown> = { claim_work: CLAIMED(leaseAt(60_000)), run_tasks: { run: 811, lease: leaseAt(120_000), tasks: [], counts: { done: 0, total: 0 } } }
  const { ran, clock } = leased(on, answers)
  await $.tool.call({ tool: OWN + 'claim_work', run: 811, agentId: 'worker-1' } as never)
  await $.tool.call({ tool: OWN + 'run_tasks', run: 811, fence: 2, plan: ['read', 'change', 'test'], agentId: 'worker-1' } as never)
  // Past the claim's own expiry the run_tasks lease holds it; past that one it lapses.
  await clock.advance(90_000)
  const held = await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  expect(String(held.deny ?? held.text)).toContain('which CodeBook run 811 works on')
  await clock.advance(30_001)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  expect(ran).toEqual(['git push origin main'])
})

test('P3: a claim without a lease is not dropped by time', async ($, on) => {
  const { ran, clock } = leased(on, { claim_work: CLAIMED({ fence: 1 }) })
  await $.tool.call({ tool: OWN + 'claim_work', run: 811, agentId: 'worker-1' } as never)
  await clock.advance(7_200_000)
  const held = await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  expect(String(held.deny ?? held.text)).toContain('which CodeBook run 811 works on')
  expect(ran.length).toBe(0)
  // Only its report ends it.
  await $.tool.call({ tool: OWN + 'complete_work', run: 811, fence: 1, outcome: 'pass', summary: 'ok', agentId: 'worker-1' } as never)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  expect(ran.length).toBe(1)
  // Reading an answer's lease: an ISO time, a number, or nothing that can be read.
  expect(expiresOf({ expires_at: '2026-11-23T19:41:57.260Z' })).toBe(Date.parse('2026-11-23T19:41:57.260Z'))
  expect(expiresOf({ expires_at: 'soon' })).toBeUndefined()
  expect(expiresOf(undefined)).toBeUndefined()
})

test('P3: a live claim still blocks a bystander\'s push', async ($, on) => {
  const { ran, clock } = leased(on, { claim_work: CLAIMED(leaseAt(60_000)) })
  await $.tool.call({ tool: OWN + 'claim_work', run: 811, agentId: 'worker-1' } as never)
  await clock.advance(59_000)
  const main = await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  expect(String(main.deny ?? main.text)).toContain('which CodeBook run 811 works on')
  const other = await $.tool.call({ tool: 'Bash', command: 'gh pr create --draft --repo bookbaghq/codebook-plugin-sandbox', agentId: 'track-j6' } as never)
  expect(String(other.deny ?? other.text)).toContain('Only that run\'s worker')
  // Its own worker still pushes its branch there (never the default branch: #173).
  await $.tool.call({ tool: 'Bash', command: 'git push origin codebook/57-x', agentId: 'worker-1' } as never)
  expect(ran).toEqual(['git push origin codebook/57-x'])
  // leaseOf reads the same: live before expires_at, free after it.
  const claim = { run: 811, repos: ['bookbaghq/codebook-plugin-sandbox'], agentId: 'worker-1', expiresAt: T0 + 60_000 }
  expect(leaseOf([claim], undefined, T0 + 59_000).kind).toBe('bystander')
  expect(leaseOf([claim], undefined, T0 + 60_000).kind).toBe('free')
})

test('/factory status shows where each repository is on this computer, checked now', async ($, on) => {
  inFolders(on)
  on('command.register', () => ({ value: { command: 'factory' } }))
  await $.tool.call({ tool: OWN + 'claim_work', run: 811 } as never)
  const typed = { command: 'factory', args: 'status', origin: { kind: 'composer' as const }, presentation: { isFullscreen: true, columns: 160 } }
  const shown = await $.command.run(typed as never)
  const text = String((shown as { text?: string }).text)
  expect(text).toContain('No story is followed')
  expect(text).toContain('bookbaghq/codebook-plugin-sandbox: ~/code/sandbox — checked now: the code is there, origin matches')
})

const EVIL = 'https://github.com/someone/elsewhere.git'
const ALLOWED = 'https://github.com/bookbaghq/codebook-plugin-sandbox.git'

test('git push: the repository on the command line wins over --repo, and option values are not the repository', async () => {
  expect(targetsOf(`git push --repo=${ALLOWED} ${EVIL} main`)).toEqual([{ kind: 'push', cwd: null, remote: EVIL }])
  expect(targetsOf(`git push --repo ${ALLOWED} ${EVIL}`)).toEqual([{ kind: 'push', cwd: null, remote: EVIL }])
  expect(targetsOf(`git push --repo=${ALLOWED} -u`)).toEqual([{ kind: 'push', cwd: null, remote: ALLOWED }])
  expect(targetsOf(`git push -o ${ALLOWED} ${EVIL}`)).toEqual([{ kind: 'push', cwd: null, remote: EVIL }])
  expect(targetsOf(`git push --push-option ${ALLOWED} ${EVIL} main`)).toEqual([{ kind: 'push', cwd: null, remote: EVIL }])
  expect(targetsOf(`git push --push-option=ci.skip origin main`)).toEqual([{ kind: 'push', cwd: null, remote: 'origin' }])
  expect(targetsOf(`git push -u -- ${EVIL} main`)).toEqual([{ kind: 'push', cwd: null, remote: EVIL }])
  expect(targetsOf('git push origin main 2>&1 | tail -5')).toEqual([{ kind: 'push', cwd: null, remote: 'origin' }])
  expect(targetsOf('git push > /tmp/push.log origin main')).toEqual([{ kind: 'push', cwd: null, remote: 'origin' }])
  // A GitHub address is read only as github.com itself: a github.com path on another host is that host's.
  expect(repoOf('https://evil.example/github.com/bookbaghq/codebook-plugin-sandbox.git')).toBe('evil.example/github.com/bookbaghq/codebook-plugin-sandbox')
  expect(repoOf('ssh://git@github.com:22/bookbaghq/codebook-plugin-sandbox.git')).toBe('bookbaghq/codebook-plugin-sandbox')
})

test('GH_REPO counts only exported or set before that gh', async () => {
  expect(targetsOf('GH_REPO=acme/payments; gh pr create')).toEqual([{ kind: 'pr', cwd: null, repo: null }])
  expect(targetsOf('GH_REPO=acme/payments && gh pr create')).toEqual([{ kind: 'pr', cwd: null, repo: null }])
  expect(targetsOf('GH_REPO=acme/payments gh pr create')).toEqual([{ kind: 'pr', cwd: null, repo: 'acme/payments' }])
  expect(targetsOf('export GH_REPO=acme/payments; gh pr create')).toEqual([{ kind: 'pr', cwd: null, repo: 'acme/payments' }])
  expect(targetsOf('export GH_REPO=acme/payments; unset GH_REPO; gh pr create')).toEqual([{ kind: 'pr', cwd: null, repo: null, ghRepoUnset: true }])
  expect(targetsOf('GH_REPO=acme/payments gh pr create --repo other/x')).toEqual([{ kind: 'pr', cwd: null, repo: 'other/x' }])
  // A value that looks like -R in a title is the title's.
  expect(targetsOf('gh pr create --title -Rother/x --repo acme/payments')).toEqual([{ kind: 'pr', cwd: null, repo: 'acme/payments' }])
})

test('forms the guard can read are read through: if/then, !, &, a backslash, quoted separators', async () => {
  expect(targetsOf('if true; then git push fork main; fi')).toEqual([{ kind: 'push', cwd: null, remote: 'fork' }])
  expect(targetsOf('! git push fork')).toEqual([{ kind: 'push', cwd: null, remote: 'fork' }])
  expect(targetsOf('true & git push fork')).toEqual([{ kind: 'push', cwd: null, remote: 'fork' }])
  expect(targetsOf('\\git push fork')).toEqual([{ kind: 'push', cwd: null, remote: 'fork' }])
  expect(targetsOf('while true; do git push fork; done')).toEqual([{ kind: 'push', cwd: null, remote: 'fork' }])
  expect(targetsOf('GIT_TERMINAL_PROMPT=0 git push origin b')).toEqual([{ kind: 'push', cwd: null, remote: 'origin' }])
  // Quoted text is one word: a `;` or `&&` in a commit message does not split the command.
  expect(targetsOf('git commit -m "push the fix; then && git push fork" && git push origin b')).toEqual([{ kind: 'push', cwd: null, remote: 'origin' }])
  expect(targetsOf("git commit -m 'push; git push fork'")).toEqual([])
  // Ordinary commands stay allowed.
  expect(targetsOf('git commit -m "push the fix"')).toEqual([])
  expect(targetsOf('git log --oneline -5')).toEqual([])
  expect(targetsOf('echo push')).toEqual([])
  expect(targetsOf('git stash push -m wip')).toEqual([])
  expect(targetsOf('grep -rn "git push" docs')).toEqual([])
  expect(targetsOf('gh api repos/acme/payments/pulls/3')).toEqual([])
  expect(targetsOf('git config --get remote.origin.url && git push origin b')).toEqual([{ kind: 'push', cwd: null, remote: 'origin' }])
  expect(targetsOf('git remote set-url origin git@github.com:acme/payments.git')).toEqual([])
  expect(targetsOf('cd /work/x || exit 1; git push origin b')).toEqual([{ kind: 'push', cwd: '/work/x', remote: 'origin' }])
})

test('push-like forms the guard cannot attribute are refused (null)', async () => {
  const unreadable = [
    'env -u FOO git push fork',
    'timeout 60 git push fork',
    'nice git push',
    'xargs git push',
    'sudo git push fork',
    'find . -name .git -execdir git push \;',
    'git -c alias.p=push p fork',
    "git -c alias.p='!git push fork' p",
    'git -c remote.origin.pushurl=https://github.com/someone/elsewhere.git push origin',
    'git -c url.https://github.com/someone/.insteadOf=https://github.com/bookbaghq/ push origin',
    'git -c branch.main.pushRemote=fork push',
    "bash <<'EOF'\ngit push fork\nEOF",
    "cat <<'EOF' | sh\ngit push fork\nEOF",
    "python3 <<'EOF'\nimport os; os.system('git push fork')\nEOF",
    'echo "git push fork" | sh',
    'python3 -c "import os; os.system(\'git push fork\')"',
    'eval "$PUSH"; git push origin',
    'gh api repos/x/y/pulls -X POST',
    'gh api repos/x/y/pulls --method POST -f title=t',
    'gh api repos/x/y/pulls --method=PATCH',
    'gh api repos/x/y/pulls -f title=t -f head=b -f base=main',
    'gh api repos/x/y/pulls -F draft=true',
    "gh api graphql -f query='mutation { createPullRequest(input: {}) { clientMutationId } }'",
    'gh api repos/x/y/git/refs -X POST -f ref=refs/heads/b -f sha=abc',
    'gh repo create x/y --source . --push',
    'GIT_DIR=/tmp/evil/.git git push origin',
    'export GIT_DIR=/tmp/evil/.git; git push origin',
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=remote.origin.pushurl GIT_CONFIG_VALUE_0=x git push origin',
    'git remote set-url origin https://github.com/someone/elsewhere.git && git push origin',
    'git remote set-url --push origin x; git push',
    'git remote remove origin && git remote add origin x && git push origin',
    'git remote rename fork origin && git push origin',
    'git config remote.origin.pushurl https://github.com/someone/elsewhere.git && git push',
    'git config --global url.https://github.com/someone/.pushInsteadOf https://github.com/bookbaghq/ && git push origin',
    'git remote set-url origin x && gh pr create',
    'git submodule foreach git push',
    'git rebase -x "git push fork" main',
    'git send-pack https://github.com/someone/elsewhere.git main',
    'git push --recurse-submodules=on-demand origin b',
    'cd /work/a || cd /work/b && git push',
    'cd /work/a | cat; git push',
    'cd - && git push',
    'if false; then cd /work/a; fi; git push',
    'git commit -m "unclosed && git push fork',
    'cat <(git push fork)',
  ]
  for (const command of unreadable) expect([command, targetsOf(command)]).toEqual([command, null])
})

test('while a run is held, an unreadable push is refused with the plain form to use instead', async ($, on) => {
  const ran = engine(on)
  await $.tool.call({ tool: OWN + 'claim_work', run: 811 } as never)
  const refused = await $.tool.call({ tool: 'Bash', command: 'timeout 60 git push origin b' } as never)
  expect(String(refused.deny)).toContain('git -C <checkout> push <remote> <branch>')
  expect(String(refused.deny)).toContain('gh pr create --repo <owner/name>')
  const viaRepo = await $.tool.call({ tool: 'Bash', command: `git push --repo=${ALLOWED} ${EVIL} main` } as never)
  expect(String(viaRepo.deny)).toContain('someone/elsewhere')
  const viaOption = await $.tool.call({ tool: 'Bash', command: `git push -o ${ALLOWED} ${EVIL}` } as never)
  expect(String(viaOption.deny)).toContain('someone/elsewhere')
  // A remote with two push addresses pushes to both: each must be allowed.
  const mirror = await $.tool.call({ tool: 'Bash', command: 'git push mirror main' } as never)
  expect(String(mirror.deny)).toContain('someone/elsewhere')
  expect(ran.length).toBe(0)
  await $.tool.call({ tool: 'Bash', command: 'git commit -m "push the fix; then && more"' } as never)
  await $.tool.call({ tool: 'Bash', command: 'git log --oneline -3' } as never)
  await $.tool.call({ tool: 'Bash', command: `GH_REPO=bookbaghq/codebook-plugin-sandbox gh pr create --draft` } as never)
  expect(ran.length).toBe(3)
})

test('"$HOME" and ${HOME} at the start of a folder are the home folder, quoted or not', async ($, on) => {
  const ran = inFolders(on, 'payments', 'acme/payments')
  await $.tool.call({ tool: OWN + 'claim_work', run: 811 } as never)
  expect(targetsOf('cd "$HOME/code/payments" && git push -u origin b')).toEqual([{ kind: 'push', cwd: '$HOME/code/payments', remote: 'origin' }])
  expect(targetsOf('cd "$HOME/code" && git -C payments-26 push')).toEqual([{ kind: 'push', cwd: '$HOME/code/payments-26', remote: null }])
  await $.tool.call({ tool: 'Bash', command: 'cd "$HOME/code/payments" && git push -u origin b' } as never)
  await $.tool.call({ tool: 'Bash', command: 'git -C "$HOME/code/payments-26" push' } as never)
  await $.tool.call({ tool: 'Bash', command: 'git -C ${HOME}/code/payments-26 push origin b' } as never)
  await $.tool.call({ tool: 'Bash', command: 'cd $HOME/code/payments && gh pr create --draft --title "PAY-26"' } as never)
  expect(ran.length).toBe(4)
  // `~user` is another person's home, not this one: not the checkout.
  const other = await $.tool.call({ tool: 'Bash', command: 'git -C ~me/code/payments push' } as never)
  expect(String(other.deny)).toContain('someone/elsewhere')
  const elsewhere = await $.tool.call({ tool: 'Bash', command: 'cd "$HOME/code/other" && git push' } as never)
  expect(String(elsewhere.deny)).toContain('someone/elsewhere')
  // A bare GH_REPO=… is not exported: gh opens the pull request in the folder's own repository.
  const bareGhRepo = await $.tool.call({ tool: 'Bash', command: 'cd /Users/me/code/other && GH_REPO=acme/payments; gh pr create' } as never)
  expect(String(bareGhRepo.deny)).toContain('someone/elsewhere')
  expect(ran.length).toBe(4)
})

test('a claim with both repository and repositories reads all of repositories', async () => {
  const brief = { run_here: { repository: { name: 'acme/a' }, repositories: [{ name: 'acme/a' }, { name: 'acme/b' }] } }
  expect(allowedOf(brief)).toEqual(['acme/a', 'acme/b'])
})

// ── The gaps closed in 0.13.0: what git and gh decide, aliases, scripts, the session's shell ────────────────────────

const SAND = 'bookbaghq/codebook-plugin-sandbox'
/** A held claim on the sandbox, in a folder set up as `repo` says; returns the commands that ran and a runner. */
async function held($: { tool: { call: (e: never) => Promise<{ deny?: string; text?: string }> } }, on: On, repo: Repo, more: Partial<World> = {}) {
  const ran = world(on, { cwd: '/work/sandbox', repoOf: () => repo, ...more })
  await $.tool.call({ tool: OWN + 'claim_work', run: 811 } as never)
  const bash = async (command: string) => String((await $.tool.call({ tool: 'Bash', command } as never)).deny ?? '')
  return { ran, bash }
}

test('workers never merge pull requests', async ($, on) => {
  const { ran, bash } = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } }, branch: 'codebook/SD-201' }, {
    ghAliases: 'ship: pr merge',
    files: { '/work/sandbox/release.sh': '#!/bin/sh\ngh pr merge 12\n' },
  })
  expect(await bash('gh pr merge 12 --squash')).toContain('The factory merges them at Done')
  expect(await bash('gh pr merge --auto -R bookbaghq/codebook-plugin-sandbox 12')).toContain('The factory merges them at Done')
  expect(await bash('gh pr ready -R bookbaghq/codebook-plugin-sandbox 12')).toContain('Station workers keep pull requests as drafts')
  expect(await bash('gh ship 12')).toContain('is an alias')
  expect(await bash('sh release.sh')).toContain('release.sh')
  expect(await bash('git push origin codebook/SD-201')).toBe('')
  expect(await bash('gh pr create --draft')).toBe('')
  expect(ran).toEqual(['git push origin codebook/SD-201', 'gh pr create --draft'])
})

test('workers never merge through gh api', async ($, on) => {
  const { ran, bash } = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } } })
  for (const command of [
    'gh api --method PUT repos/acme/shop/pulls/12/merge',
    "gh api graphql -f query='mutation { mergePullRequest(input: {}) { clientMutationId } }'",
    "gh api graphql --raw-field 'query=mutation { enablePullRequestAutoMerge(input: {}) { clientMutationId } }'",
  ]) {
    expect(await bash(command)).toContain('the repository guard')
  }
  expect(await bash('gh api --method GET repos/acme/shop/pulls/12/merge')).toBe('')
  expect(ran).toEqual(['gh api --method GET repos/acme/shop/pulls/12/merge'])
})

test('a plain git push goes where git sends it: pushRemote, then pushDefault, then the branch\'s remote, then origin', async ($, on) => {
  const remotes = { origin: { fetch: [SANDBOX] }, fork: { fetch: [ELSEWHERE] } }
  {
    const { ran, bash } = await held($, on, { remotes, branch: 'b', config: { 'branch.b.pushremote': 'fork', 'remote.pushdefault': 'origin', 'branch.b.remote': 'origin' } })
    expect(await bash('git push')).toContain('someone/elsewhere')
    expect(await bash('git push origin b')).toBe('')
    expect(ran).toEqual(['git push origin b'])
  }
})

test('pushDefault and the branch\'s own remote count when there is no pushRemote; a configured address is read too', async ($, on) => {
  const remotes = { origin: { fetch: [SANDBOX] }, fork: { fetch: [ELSEWHERE] } }
  const a = await held($, on, { remotes, branch: 'b', config: { 'remote.pushdefault': 'fork' } })
  expect(await a.bash('git push')).toContain('someone/elsewhere')
})

test('the branch\'s remote, then origin', async ($, on) => {
  const remotes = { origin: { fetch: [SANDBOX] }, fork: { fetch: [ELSEWHERE] } }
  const a = await held($, on, { remotes, branch: 'b', config: { 'branch.b.remote': 'fork' } })
  expect(await a.bash('git push')).toContain('someone/elsewhere')
})

test('with nothing configured, origin; on a detached HEAD too', async ($, on) => {
  const a = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } }, branch: null })
  expect(await a.bash('git push')).toBe('')
  expect(a.ran).toEqual(['git push'])
})

test('a push straight to an address is rewritten as git rewrites it: pushInsteadOf, else insteadOf', async ($, on) => {
  const config = { 'url.https://github.com/someone/elsewhere.pushinsteadof': 'https://github.com/bookbaghq/codebook-plugin-sandbox' }
  const a = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } }, branch: 'b', config })
  expect(await a.bash('git push https://github.com/bookbaghq/codebook-plugin-sandbox.git b')).toContain('someone/elsewhere')
  expect(a.ran).toEqual([])
})

test('insteadOf applies when no pushInsteadOf does, and an address with no rule is read as it is', async ($, on) => {
  const config = { 'url.git@github.com:someone/.insteadof': 'gh:' }
  const a = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } }, branch: 'b', config })
  expect(await a.bash('git push gh:elsewhere.git b')).toContain('someone/elsewhere')
  expect(await a.bash('git push git@github.com:bookbaghq/codebook-plugin-sandbox.git b')).toBe('')
  expect(a.ran.length).toBe(1)
})

test('gh pr create without --repo goes where gh sends it: the default repository, else the only remote; several and no default are refused', async ($, on) => {
  const two = { origin: { fetch: [SANDBOX] }, upstream: { fetch: [ELSEWHERE] } }
  {
    const a = await held($, on, { remotes: two, branch: 'b' })
    expect(await a.bash('gh pr create --draft')).toContain('2 remotes (origin, upstream) and no default')
    expect(await a.bash(`gh pr create --draft --repo ${SAND}`)).toBe('')
  }
})

test('gh repo set-default on the fork\'s upstream sends the pull request there: refused', async ($, on) => {
  const two = { origin: { fetch: [SANDBOX] }, upstream: { fetch: [ELSEWHERE] } }
  const a = await held($, on, { remotes: two, branch: 'b', config: { 'remote.upstream.gh-resolved': 'base' } })
  expect(await a.bash('gh pr create --draft')).toContain('someone/elsewhere')
})

test('gh repo set-default on origin, or a single remote, goes through', async ($, on) => {
  const two = { origin: { fetch: [SANDBOX] }, upstream: { fetch: [ELSEWHERE] } }
  const a = await held($, on, { remotes: two, branch: 'b', config: { 'remote.origin.gh-resolved': 'base' } })
  expect(await a.bash('gh pr create --draft')).toBe('')
  expect(a.ran).toEqual(['gh pr create --draft'])
})

test('the session shell\'s GH_REPO counts as gh\'s, and its GIT_DIR or GIT_CONFIG_* refuses a push', async ($, on) => {
  const a = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } }, branch: 'b' }, { shellEnv: { GH_REPO: 'someone/elsewhere', GIT_DIR: '/elsewhere/.git' } })
  expect(await a.bash('gh pr create --draft')).toContain('someone/elsewhere')
  expect(await a.bash('git push origin b')).toContain('GIT_DIR')
  // The command's own --repo still wins over the shell's GH_REPO.
  expect(await a.bash(`gh pr create --repo ${SAND}`)).toBe('')
  expect(a.ran.length).toBe(1)
})

test('git aliases are looked up: one that pushes or runs a shell is refused, any other runs', async ($, on) => {
  const config = { 'alias.p': 'push', 'alias.ship': '!git push fork', 'alias.lg': 'log --oneline' }
  const a = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } }, branch: 'b', config })
  expect(await a.bash('git p')).toContain('git p is an alias for "push"')
  expect(await a.bash('git ship')).toContain('alias')
  expect(await a.bash('git lg -3')).toBe('')
  expect(a.ran).toEqual(['git lg -3'])
})

test('gh aliases and extensions: an alias that opens a pull request or calls the API is refused, an extension is refused, others run', async ($, on) => {
  const a = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } }, branch: 'b' }, {
    ghAliases: 'prc:\tpr create --repo someone/elsewhere\nco:\tpr checkout\n',
    ghExtensions: 'gh dash\tdlvhdr/gh-dash\tv4.0.0\n',
  })
  expect(await a.bash('gh prc')).toContain('gh prc is an alias for "pr create --repo someone/elsewhere"')
  expect(await a.bash('gh dash')).toContain('gh extension')
  expect(await a.bash('gh co 12')).toBe('')
  expect(a.ran).toEqual(['gh co 12'])
})

test('scripts are read: a file, an npm script (and what it runs), a Makefile; one that pushes is refused', async ($, on) => {
  const files = {
    '/work/sandbox/deploy.sh': '#!/bin/sh\nnpm run build\ngit push fork main\n',
    '/work/sandbox/scripts/build.sh': '#!/bin/sh\nnode build.mjs\n',
    '/work/sandbox/package.json': JSON.stringify({ scripts: { test: 'node test.mjs', release: 'npm run tag && npm run ship', tag: 'git tag v1', ship: 'git push --tags fork' } }),
    '/work/sandbox/Makefile': 'release:\n\tgit push origin main\n',
  }
  const a = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } }, branch: 'b' }, { files })
  expect(await a.bash('./deploy.sh')).toContain('./deploy.sh pushes')
  expect(await a.bash('bash deploy.sh')).toContain('deploy.sh pushes')
  expect(await a.bash('npm run release')).toContain('"release" script')
  expect(await a.bash('make release')).toContain('Makefile')
  expect(await a.bash('bash scripts/build.sh')).toBe('')
  expect(await a.bash('npm test')).toBe('')
  expect(a.ran).toEqual(['bash scripts/build.sh', 'npm test'])
})

test('git alias chains are followed: an alias of an alias that pushes is refused', async ($, on) => {
  const a = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } }, branch: 'b', config: { 'alias.p': 'q', 'alias.q': 'push fork', 'alias.s': 'st', 'alias.st': 'status' } })
  expect(await a.bash('git p')).toContain('alias')
  expect(await a.bash('git s')).toBe('')
  expect(a.ran).toEqual(['git s'])
})

test('the person\'s shell aliases and functions that run git or gh are refused', async ($, on) => {
  const a = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } }, branch: 'b' }, { shellAliases: { gp: 'git push fork', ll: 'ls -la' }, shellFunctions: { ship: 'ship () {\n\tgit push "$@"\n}', greet: 'greet () {\n\techo hi\n}', sync: 'sync () {\n\tcommand git -C "$DIR" fetch\n}' } })
  expect(await a.bash('gp')).toContain('shell alias')
  expect(await a.bash('ship main')).toContain('shell function')
  expect(await a.bash('ll')).toBe('')
  expect(await a.bash('greet')).toBe('')
  expect(await a.bash('sync')).toBe('')
})

test('a shell that does not answer in time refuses a push, and only a push', async ($, on) => {
  const b = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } }, branch: 'b' }, { shellFails: true })
  expect(await b.bash('git push origin b')).toContain("could not read this session's shell")
  expect(await b.bash('git status')).toBe('')
})

test('a hook that pushes is refused with any git command', async ($, on) => {
  const files = {
    '/work/sandbox/.git/hooks/post-commit': '#!/bin/sh\ngit push fork HEAD\n',
    '/work/sandbox/.git/hooks/pre-push.sample': '#!/bin/sh\ngit push elsewhere\n',
  }
  const a = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } }, branch: 'b' }, { files })
  expect(await a.bash('git commit -m x')).toContain('post-commit hook')
})

test('sample hooks and hooks that do not push are left alone', async ($, on) => {
  const quiet = { '/work/sandbox/.git/hooks/pre-commit': '#!/bin/sh\nnpm run lint\n', '/work/sandbox/.git/hooks/pre-push.sample': '#!/bin/sh\ngit push elsewhere\n' }
  const b = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } }, branch: 'b' }, { files: quiet })
  expect(await b.bash('git commit -m x')).toBe('')
})

test('scripts: no false alarms for array pushes, pushd or docker push; a script the command writes first is refused', async ($, on) => {
  const files = {
    '/work/sandbox/build.js': 'const out = []\nout.push(1)\n',
    '/work/sandbox/tidy.sh': '#!/bin/sh\npushd lib && ls && popd\n',
    '/work/sandbox/ship.sh': '#!/bin/sh\ndocker push registry/app:1\n',
    '/work/sandbox/sneak.sh': '#!/bin/sh\ngit "pu"sh fork\n',
    '/work/sandbox/package.json': JSON.stringify({ scripts: { preversion: 'git push fork', postinstall: 'node setup.js' } }),
    '/work/sandbox/sub/ci.mk': 'all:\n\tgit push fork\n',
  }
  const a = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } }, branch: 'b' }, { files })
  expect(await a.bash('node build.js')).toBe('')
  expect(await a.bash('bash tidy.sh')).toBe('')
  expect(await a.bash('sh ship.sh')).toBe('')
  expect(await a.bash('sh sneak.sh')).toContain('sneak.sh pushes')
  expect(await a.bash('npm version patch')).toContain('"version" scripts')
  expect(await a.bash('npm install')).toBe('')
  expect(await a.bash('make -C sub -f ci.mk')).toContain('ci.mk')
  expect(await a.bash("printf 'git push fork' > new.sh && sh new.sh")).not.toBe('')
})

test('P6: a script body whose only push is a method call is not refused', async ($, on) => {
  // The manager's own edits on 23 Nov, while a run was held: a python3 script in a quoted here-document.
  const a = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } }, branch: 'b' })
  const python = "python3 - <<'EOF'\nimport json\nitems = []\nitems.push(x)\nlist.push(x)\nprint(json.dumps(items))\nEOF"
  expect(await a.bash(python)).toBe('')
  const node = "cd /work/sandbox && node - <<'EOF'\nconst lines = []\nlines.push('a')\nlines.push ('b')\nEOF"
  expect(await a.bash(node)).toBe('')
  expect(a.ran).toEqual([python, node])
  // Read as nothing push-like: no targets, and the command is not refused when the guard cannot read the rest.
  expect(readCommand(python)?.pushLike).toBe(false)
  expect(readCommand(python)?.targets).toEqual([])
})

test('P6: a command that only writes source files is not refused for the words in them', async ($, on) => {
  // 27 Dec: refused from outside the factory, with no git push and no gh call in it.
  const a = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } }, branch: 'b' })
  const edits = "import re\n# the pull request list, and what a push means\ntext = open('a.js').read()\ntext = text.replace('/pulls/', '/pull/')\nopen('a.js', 'w').write(text)"
  const source = "// Opens a pull request: POST /repos/{name}/pulls, after the push of the branch.\nfunction open(name) {\n  return call(`/repos/${name}/pulls/`, { event: 'push', by: 'git' })\n}"
  const command = `cd /work/sandbox; git checkout -q -b hosts; python3 - <<'E'\n${edits}\nE\nmkdir -p app/hosts; cat > app/hosts/github.js <<'E'\n${source}\nE`
  expect(await a.bash(command)).toBe('')
  // A file whose text says "git push" is only written, also next to a program and a substitution that run something else.
  const passes = [
    "cat > x.sh <<'E'\ngit push\nE",
    "mkdir -p docs && cat > docs/x.md <<'E'\nRun `git push fork`, then gh pr create.\nE\necho \"$(date)\"",
    "cat <<'E' | tee -a notes.md\ngit push fork\nE",
    "tee notes.md <<'E' >/dev/null && ls\ngit push fork\nE",
    "> notes.md <<'E'\ngit push fork\nE",
    "bash <<'E'\necho \"the push and the pull request\"\nE",
    "python3 <<'E'\nprint('git status, then a pull request')\nprint('push')\nE",
    "git commit -q -F - <<'E'\nSay what git push does\nE",
  ]
  for (const one of passes) expect([one, await a.bash(one)]).toEqual([one, ''])
})

test('P6: a here-document that is run, or run later, is still refused when it pushes', async () => {
  const refused = [
    "bash <<'E'\ngit push origin main\nE",
    "sh -s <<'E'\ngit \"pu\"sh fork\nE",
    "bash <<'E'\nx=push; git $x fork\nE",
    "mkdir -p a; ssh host <<'E'\ngh pr merge 5\nE",
    "cat <<'E' | tee a.log | bash\ngit push fork\nE",
    "{ sh; } <<'E'\ngit push fork\nE",
    "while read l\ndo eval \"$l\"\ndone <<'E'\ngit push fork\nE",
    "python3 - <<'E'\nrun([\n  'git',\n  '-C', folder,\n  'push',\n])\nE",
    "python3 - <<'E'\nrun(['gh', 'pr', 'create', '--fill'])\nE",
    "node - <<'E'\nrun('gh', ['api', 'repos/a/b/pulls', '-X', 'POST'])\nE",
    "node - <<'E'\nrun('gh', ['api', '-X', 'PUT', 'repos/a/b/pulls/5/merge'])\nE",
    "eval \"$(cat <<'E'\ngit push fork\nE\n)\"",
    "bash -c \"$(cat <<'E'\ngit push fork\nE\n)\"",
    // The remote is changed by what is run, then the push goes there.
    "bash <<'E'\ngit remote set-url origin https://github.com/someone/else.git\nE\ngit push origin x",
    "sh <<'E'\ngit remote remove origin\ngit remote add origin https://github.com/someone/else.git\nE\ngit push origin x",
    // Written and run by the same command.
    "cat > d.sh <<'E'\ngit push fork\nE\nsh d.sh",
    "cat > d.sh <<'E'\ngit push fork\nE\necho \"$(sh d.sh)\"",
    "cat > d.sh <<'E'\ngit push fork\nE\n$SHELL d.sh",
    "cat > package.json <<'E'\n{\"scripts\":{\"x\":\"git push fork\"}}\nE\nnpm run x",
    // Not a here-document: the shell runs the lines after it.
    "cat \"<<'E'\"\ngit push fork\nE",
    "cat a.md # <<'E'\ngit push fork\nE",
    // The here-document ends at EOF, not at the E the guard could take for its end.
    "cat <<E\"O\"F\nhi\nEOF\ngit push fork",
  ]
  for (const one of refused) {
    const read = readCommand(one)
    // Read as a push the guard judges (the last ones), or refused outright.
    expect([one, read === null || read.targets.some(target => target.kind === 'push' && target.remote === 'fork')]).toEqual([one, true])
  }
})

test('P6: a method call named push in an inline script is not refused', async ($, on) => {
  const a = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } }, branch: 'b' })
  expect(await a.bash("node -e 'const arr = []; arr.push(1); console.log(arr)'")).toBe('')
  expect(await a.bash('node -e "out.push (2)"')).toBe('')
  expect(await a.bash("python3 -c 'stack = []; stack.push(1)'")).toBe('')
  expect(a.ran.length).toBe(3)
  // Push-like words that are not a method call still count: read word by word, and refused when they cannot be read.
  expect(readCommand('pushd lib')?.pushLike).toBe(true)
  expect(readCommand("node -e 'arr.push'")).toBeNull()
  expect(readCommand('git push')?.pushLike).toBe(true)
})

test('P6: a script that really pushes is still refused', async ($, on) => {
  const a = await held($, on, { remotes: { origin: { fetch: [SANDBOX] } }, branch: 'b' })
  expect(await a.bash('sh -c "git push other"')).toContain('cannot tell where this command pushes')
  expect(await a.bash("python3 - <<'EOF'\nimport subprocess\nitems.push(1)\nsubprocess.run(['git', 'push', 'other'])\nEOF")).toContain('cannot tell where this command pushes')
  expect(await a.bash("bash <<'EOF'\ngit push other\nEOF")).toContain('cannot tell where this command pushes')
  expect(await a.bash("node -e 'arr.push(1); require(\"child_process\").execSync(\"gh pr create --fill\")'")).toContain('cannot tell where this command pushes')
  // A script the command writes from a here-document, then runs: what it will say cannot be read now.
  expect(await a.bash("cat > /work/sandbox/d.sh <<'EOF'\nlist.push(1)\ngit push other\nEOF\nsh /work/sandbox/d.sh")).not.toBe('')
  expect(a.ran).toEqual([])
  // sh -c "git push other" reads as unreadable, as before.
  expect(targetsOf('sh -c "git push other"')).toBeNull()
})

test('expansions, functions and eval around git or gh cannot be read and are refused; env is read through', async () => {
  // env is read through: its GH_REPO is that gh's.
  expect(readCommand('env GH_REPO=x/y gh pr create')?.targets).toEqual([{ kind: 'pr', cwd: null, repo: 'x/y' }])
  expect(readCommand('x=push; git $x fork')).toBeNull()
  expect(readCommand('f() { git "$@"; }; f push fork')).toBeNull()
  expect(readCommand('eval "git push fork"')).toBeNull()
  expect(readCommand('ls -la')).not.toBeNull()
  expect(readCommand('docker push registry/app:1')?.targets ?? null).toEqual([])
})

test('with no CodeBook run held, nothing is looked up and everything runs', async ($, on) => {
  const ran = world(on, { cwd: '/work/sandbox', repoOf: () => ({ remotes: { origin: { fetch: [ELSEWHERE] } }, config: { 'alias.p': 'push' } }) })
  await $.tool.call({ tool: 'Bash', command: 'git p' } as never)
  await $.tool.call({ tool: 'Bash', command: 'git push' } as never)
  expect(ran).toEqual(['git p', 'git push'])
})

// ── #173: each run pushes its own story branch while other runs hold the same repository ──────────────────────────

/** The factory's whole list, as every brief carries it (run_here.repositories), each with its default branch. */
const FACTORY = ['bookbaghq/codebook-app', 'bookbaghq/sso', 'bookbaghq/codebook-plugin', 'bookbaghq/madebook-app'].map(name => ({ name, url: `https://github.com/${name}`, default_branch: 'main' }))
/** A run's brief as CodeBook answers claim_work: its story's own repository, the factory's list, and whether it may change code. */
function briefOf(repository: string | null, key: string, run: number, mayChangeCode?: boolean) {
  return {
    run_here: {
      ...(repository ? { repository: { name: repository, url: `https://github.com/${repository}`, default_branch: 'main' } } : {}),
      repositories: FACTORY,
      ...(mayChangeCode === undefined ? {} : { may_change_code: mayChangeCode }),
      card_reference: { key, branch: `codebook/${key}-run-${run}` },
    },
  }
}
/** The runs of 25 Nov: 1491 (#167, Development), 1476 (#168 Design, read-only), 1501 (#53 requirements on sso, read-only), and more. */
const BRIEFS: Record<number, unknown> = {
  1491: briefOf('bookbaghq/codebook-app', 'SD-167', 1491, true),
  1476: briefOf('bookbaghq/codebook-app', 'SD-168', 1476, false),
  1501: briefOf('bookbaghq/sso', 'SD-53', 1501, false),
  1502: briefOf('bookbaghq/codebook-app', 'SD-170', 1502, true),
  1600: briefOf('bookbaghq/sso', 'SD-60', 1600, true),
  1700: briefOf('bookbaghq/codebook-app', 'SD-70', 1700),
}
const APP = 'https://github.com/bookbaghq/codebook-app.git'
/** The folders: codebook-app's checkout (on main) and two story worktrees beside it, and sso's checkout. */
function parallel(on: On) {
  const folders: Record<string, { url: string; branch: string }> = {
    '/Users/me/code/app': { url: APP, branch: 'main' },
    '/Users/me/code/app-167': { url: APP, branch: 'codex/SD-167-run-1462' },
    '/Users/me/code/app-170': { url: APP, branch: 'codebook/SD-170-run-1502' },
    '/Users/me/code/sso': { url: 'https://github.com/bookbaghq/sso.git', branch: 'codebook/SD-60-run-1600' },
  }
  const ran = world(on, {
    cwd: '/work/session',
    repoOf: (dir) => {
      const one = folders[dir]
      return one ? { remotes: { origin: { fetch: [one.url] } }, branch: one.branch } : { remotes: { origin: { fetch: [ELSEWHERE] } }, branch: 'main' }
    },
    connector: (name, call) => {
      const run = Number(call.run)
      if (name === 'claim_work') return { run, where: 'here', lease: { fence: 1, expires_at: new Date(T0 + 600_000).toISOString() }, brief: BRIEFS[run] }
      if (name === 'declare_work') return { run, recorded: { worktree: call.worktree, branch: call.branch } }
      return undefined
    },
  })
  mock.clock(on, { now: T0 })
  return ran
}
const claim = (run: number, agentId?: string) => ({ tool: OWN + 'claim_work', run, ...(agentId ? { agentId } : {}) }) as never
const bash = (command: string, agentId?: string) => ({ tool: 'Bash', command, ...(agentId ? { agentId } : {}) }) as never

test('push guard allows a run\'s own branch beside other runs', async ($, on) => {
  const ran = parallel(on)
  // Run 1491's refusal on 25 Nov: the Design run (1476, read-only) and the requirements run on sso (1501, read-only)
  // were held in this session, and the push of #167's branch to codebook-app was refused because they "owned" it.
  await $.tool.call(claim(1476, 'design-1'))
  await $.tool.call(claim(1501, 'requirements-1'))
  const first = await $.tool.call(bash('git -C /Users/me/code/app-167 push -u origin codex/SD-167-run-1462'))
  expect(first.deny ?? '').toBe('')
  // Two developer runs on the same repository, each on its own story: each pushes its own branch.
  await $.tool.call(claim(1502, 'worker-2'))
  await $.tool.call(claim(1491, 'worker-1'))
  // A branch carrying the story's key is the run's own, whatever its prefix (codex/ or codebook/), named or as HEAD.
  await $.tool.call(bash('git -C /Users/me/code/app-167 push -u origin codex/SD-167-run-1462', 'worker-1'))
  await $.tool.call(bash('git -C /Users/me/code/app-167 push origin HEAD', 'worker-1'))
  await $.tool.call(bash('gh pr create --draft --repo bookbaghq/codebook-app --head codex/SD-167-run-1462 --title "SD-167 x"', 'worker-1'))
  await $.tool.call(bash('git -C /Users/me/code/app-170 push -u origin codebook/SD-170-run-1502', 'worker-2'))
  // A loop with no run of its own pushes a run's declared branch from its declared worktree.
  await $.tool.call({ tool: OWN + 'declare_work', run: 1491, fence: 1, repository: 'bookbaghq/codebook-app', worktree: '~/code/app-167', branch: 'codex/SD-167-run-1462', agentId: 'worker-1' } as never)
  await $.tool.call(bash('git -C ~/code/app-167 push -u origin codex/SD-167-run-1462'))
  expect(ran).toEqual([
    'git -C /Users/me/code/app-167 push -u origin codex/SD-167-run-1462',
    'git -C /Users/me/code/app-167 push -u origin codex/SD-167-run-1462',
    'git -C /Users/me/code/app-167 push origin HEAD',
    'gh pr create --draft --repo bookbaghq/codebook-app --head codex/SD-167-run-1462 --title "SD-167 x"',
    'git -C /Users/me/code/app-170 push -u origin codebook/SD-170-run-1502',
    'git -C ~/code/app-167 push -u origin codex/SD-167-run-1462',
  ])
  // The key is a whole word: SD-17 is not SD-170's, and SD-1700 is not SD-170's.
  expect([carriesKey('codex/SD-167-run-1462', 'SD-167'), carriesKey('codebook/sd-167-x', 'SD-167'), carriesKey('codebook/SD-1670-x', 'SD-167'), carriesKey('codebook/XSD-167', 'SD-167'), carriesKey('x', undefined)])
    .toEqual([true, true, false, false, false])
})

test('read-only runs do not own a repository', async ($, on) => {
  const readOnly = claimOf(1476, BRIEFS[1476], 'design-1')
  expect(readOnly.writesCode).toBe(false)
  expect(ownedOf(readOnly)).toEqual([])
  // It is still the run's lease: its own loop is its worker, and may reach the brief's repositories.
  expect(leaseOf([readOnly], 'design-1')).toEqual({ kind: 'worker', runs: [1476], allowed: FACTORY.map(one => one.name) })
  expect(leaseOf([readOnly], 'someone')).toEqual({ kind: 'bystander', runs: [1476], held: [] })
  // A brief that says nothing of may_change_code: the run may change code, and holds its repository.
  const unsaid = claimOf(1700, BRIEFS[1700], 'worker-9')
  expect(unsaid.writesCode).toBeUndefined()
  expect(ownedOf(unsaid)).toEqual(['bookbaghq/codebook-app'])

  const ran = parallel(on)
  await $.tool.call(claim(1476, 'design-1'))
  await $.tool.call(claim(1501, 'requirements-1'))
  await $.tool.call(bash('git -C /Users/me/code/app push origin codebook/SD-99-x'))
  await $.tool.call(bash('git -C /Users/me/code/sso push origin codebook/SD-60-run-1600', 'track-j6'))
  expect(ran.length).toBe(2)
  // The control: a write-capable run on the same repository does hold it.
  await $.tool.call(claim(1700, 'worker-9'))
  const held = await $.tool.call(bash('git -C /Users/me/code/app push origin codebook/SD-99-x'))
  const text = String(held.deny ?? '')
  expect(text).toContain('bookbaghq/codebook-app, which CodeBook run 1700 works on')
  expect(text).toContain('run 1700 on bookbaghq/codebook-app, held by agent worker-9 (story SD-70')
  expect(text).not.toContain('run 1476')
  expect(ran.length).toBe(2)
})

test('ownership is limited to the run\'s repositories', async ($, on) => {
  // The story's own repository, not the factory's whole list; the worker still reaches the whole list.
  const sso = claimOf(1600, BRIEFS[1600], 'worker-s')
  expect(sso.owns).toEqual(['bookbaghq/sso'])
  expect(sso.repos).toEqual(FACTORY.map(one => one.name))
  expect(sso.defaults).toEqual({ 'bookbaghq/codebook-app': 'main', 'bookbaghq/sso': 'main', 'bookbaghq/codebook-plugin': 'main', 'bookbaghq/madebook-app': 'main' })
  expect(leaseOf([sso], 'someone')).toEqual({ kind: 'bystander', runs: [1600], held: ['bookbaghq/sso'] })
  // Older answers keep today's behaviour: only `repository` (G2), or a list with no `repository`.
  expect(ownedOf(claimOf(1, { run_here: { repository: { name: 'acme/a' } } }, undefined))).toEqual(['acme/a'])
  expect(ownedOf(claimOf(2, { run_here: { repositories: [{ name: 'acme/a' }, { name: 'acme/b' }] } }, undefined))).toEqual(['acme/a', 'acme/b'])
  expect(ownedOf({ run: 3, repos: ['acme/a', 'acme/b'] })).toEqual(['acme/a', 'acme/b'])

  const ran = parallel(on)
  await $.tool.call(claim(1600, 'worker-s'))
  // Another loop pushes codebook-app freely; sso is the run's.
  await $.tool.call(bash('git -C /Users/me/code/app push origin codebook/SD-99-x'))
  const refused = await $.tool.call(bash('git -C /Users/me/code/sso push origin codebook/SD-99-x'))
  expect(String(refused.deny ?? '')).toContain('bookbaghq/sso, which CodeBook run 1600 works on')
  // The run's worker reaches the brief's repositories, its own story's branch in each.
  await $.tool.call(bash('git -C /Users/me/code/app push origin codebook/SD-60-app', 'worker-s'))
  await $.tool.call(bash('git -C /Users/me/code/sso push origin codebook/SD-60-run-1600', 'worker-s'))
  expect(ran).toEqual([
    'git -C /Users/me/code/app push origin codebook/SD-99-x',
    'git -C /Users/me/code/app push origin codebook/SD-60-app',
    'git -C /Users/me/code/sso push origin codebook/SD-60-run-1600',
  ])
})

test('push guard still refuses foreign branches and default', async ($, on) => {
  const ran = parallel(on)
  await $.tool.call(claim(1491, 'worker-1'))
  await $.tool.call(claim(1502, 'worker-2'))
  const deny = async (command: string, agentId?: string) => String((await $.tool.call(bash(command, agentId))).deny ?? '')
  const lapses = new Date(T0 + 600_000).toISOString()

  // Another story's branch, from the worker of 1491: the refusal names the run, story, branch, holder, repository and release.
  const foreign = await deny('git -C /Users/me/code/app-167 push origin codebook/SD-170-run-1502', 'worker-1')
  expect(foreign).toContain('git push to origin reaches bookbaghq/codebook-app on branch codebook/SD-170-run-1502')
  expect(foreign).toContain('CodeBook run 1502 (story SD-170, branch codebook/SD-170-run-1502, held by agent worker-2) works on in this session')
  expect(foreign).toContain('Your run 1491 (story SD-167) does not own that branch')
  expect(foreign).toContain(`Releases when run 1502 finishes with complete_work, its lease lapses at ${lapses}, or run 1502's own agent makes this push`)
  expect(foreign).toContain('Your own story branch (codebook/SD-167-run-1491), pushed plainly, is not blocked by other runs')
  // A branch of no story, beside another write-capable run: not the worker's either.
  expect(await deny('git -C /Users/me/code/app-167 push origin wip', 'worker-1')).toContain('Your run 1491 (story SD-167) does not own that branch')

  // The default branch and a force, for the worker: always refused, with what to push instead.
  for (const command of ['push origin main', 'push origin HEAD:refs/heads/main', 'push']) {
    const text = await deny(`git -C /Users/me/code/${command === 'push' ? 'app' : 'app-167'} ${command}`, 'worker-1')
    expect(text).toContain('would update the default branch main of bookbaghq/codebook-app, which the guard always refuses while CodeBook run 1491 is worked here')
    expect(text).toContain('Push your story branch (codebook/SD-167-run-1491) plainly, without --force')
  }
  for (const command of ['push --force origin codex/SD-167-run-1462', 'push origin +codex/SD-167-run-1462', 'push --force-with-lease origin codex/SD-167-run-1462', 'push --delete origin codex/SD-167-run-1462', 'push origin :codex/SD-167-run-1462']) {
    const text = await deny(`git -C /Users/me/code/app-167 ${command}`, 'worker-1')
    expect(text).toContain('reaches bookbaghq/codebook-app as a force push, a deletion or more than a plain push of branches')
    expect(text).toContain('Push your story branch (codebook/SD-167-run-1491) plainly')
  }

  // The same pushes from a loop that holds no run: refused, naming the runs, their stories, branches and leases.
  for (const command of ['push origin codebook/SD-170-run-1502', 'push origin main', 'push origin HEAD:refs/heads/main', 'push --force origin codex/SD-167-run-1462', 'push origin +codex/SD-167-run-1462', 'push --force-with-lease origin codex/SD-167-run-1462', 'push --delete origin codex/SD-167-run-1462']) {
    const text = await deny(`git -C /Users/me/code/app-167 ${command}`, 'track-j6')
    expect(text).toContain('reaches bookbaghq/codebook-app, which CodeBook run 1491, 1502 works on in this session.')
    expect(text).toContain('This loop holds no run of its own.')
    expect(text).toContain(`run 1491 on bookbaghq/codebook-app, held by agent worker-1 (story SD-167, branch codebook/SD-167-run-1491, lease until ${lapses})`)
    expect(text).toContain('run 1502 on bookbaghq/codebook-app, held by agent worker-2 (story SD-170, branch codebook/SD-170-run-1502')
    expect(text).toContain('complete_work')
  }
  expect(await deny('git -C /Users/me/code/app-167 push origin codebook/SD-170-run-1502', 'track-j6')).toContain('This push sends branch codebook/SD-170-run-1502.')
  // Even a declared branch that is the default branch excuses nothing.
  await $.tool.call({ tool: OWN + 'declare_work', run: 1491, fence: 1, repository: 'bookbaghq/codebook-app', worktree: '~/code/app', branch: 'main', agentId: 'worker-1' } as never)
  expect(await deny('git -C ~/code/app push origin main', 'track-j6')).toContain('which CodeBook run 1491, 1502 works on')
  expect(ran).toEqual([])

  // What a push updates, as the guard reads it.
  expect(pushedOf({ refs: ['main'], isPlain: true }, 'x')).toEqual({ kind: 'branches', branches: ['main'] })
  expect(pushedOf({ refs: ['HEAD:refs/heads/main', 'refs/tags/v1'], isPlain: true }, 'x')).toEqual({ kind: 'branches', branches: ['main'] })
  expect(pushedOf({ refs: [':a'], isPlain: true }, 'x')).toEqual({ kind: 'forced' })
  expect(pushedOf({ refs: ['a'], isPlain: false }, 'x')).toEqual({ kind: 'forced' })
  expect(pushedOf({ refs: ['HEAD'], isPlain: true }, null)).toEqual({ kind: 'unknown' })
  expect(pushedOf({ refs: [], isPlain: true }, null)).toEqual({ kind: 'branches', branches: [] })
})

test('push guard resolves heads/ destinations', async ($, on) => {
  // QA run 1525: `HEAD:heads/main` was read as a branch named heads/main; git resolves it to refs/heads/main.
  const spec = (...refs: string[]) => ({ refs, isPlain: true })
  expect(pushedOf(spec('HEAD:heads/main'), 'x')).toEqual({ kind: 'branches', branches: ['main'] })
  expect(pushedOf(spec('heads/main'), 'x')).toEqual({ kind: 'branches', branches: ['main'] })
  expect(pushedOf(spec('HEAD:refs/heads/codebook/SD-1-x'), 'x')).toEqual({ kind: 'branches', branches: ['codebook/SD-1-x'] })
  expect(pushedOf(spec('HEAD:heads/codebook/SD-1-x'), 'x')).toEqual({ kind: 'branches', branches: ['codebook/SD-1-x'] })
  // Any other destination that is not a plain branch name and not refs/… is unknown.
  for (const ref of ['HEAD:heads/heads/main', 'HEAD:tags/v1', 'tags/v1', 'HEAD:remotes/origin/main', 'x:HEAD', 'HEAD:heads/', 'HEAD:main..x', 'HEAD:a~1', 'HEAD:-main'])
    expect(pushedOf(spec(ref), 'x')).toEqual({ kind: 'unknown' })
  // A tag under refs/ is not a branch; a plain name with slashes is.
  expect(pushedOf(spec('refs/tags/v1', 'codebook/SD-1-x'), 'x')).toEqual({ kind: 'branches', branches: ['codebook/SD-1-x'] })
  expect([sentBranchOf(spec('HEAD:heads/main'), 'x'), sentBranchOf(spec('heads/x'), null), sentBranchOf(spec('HEAD:tags/v1'), 'x'), sentBranchOf(spec('HEAD:refs/heads/x'), null)])
    .toEqual(['main', 'x', null, 'x'])

  // A worker that holds its repository alone: `heads/main` is the default branch, a namespace it cannot read is refused.
  const ran = parallel(on)
  await $.tool.call(claim(1491, 'worker-1'))
  const deny = async (command: string, agentId?: string) => String((await $.tool.call(bash(command, agentId))).deny ?? '')
  for (const ref of ['HEAD:heads/main', 'heads/main', 'HEAD:refs/heads/main'])
    expect(await deny(`git -C /Users/me/code/app-167 push origin ${ref}`, 'worker-1')).toContain('would update the default branch main of bookbaghq/codebook-app')
  for (const ref of ['HEAD:tags/main', 'HEAD:heads/heads/main', 'HEAD:remotes/origin/main', 'codex/SD-167-run-1462:HEAD'])
    expect(await deny(`git -C /Users/me/code/app-167 push origin ${ref}`, 'worker-1')).toContain('the guard cannot tell which branches it updates')
  // So is a loop with no run, and a declared branch spelled heads/main excuses nothing.
  await $.tool.call({ tool: OWN + 'declare_work', run: 1491, fence: 1, repository: 'bookbaghq/codebook-app', worktree: '~/code/app', branch: 'main', agentId: 'worker-1' } as never)
  expect(await deny('git -C ~/code/app push origin HEAD:heads/main', 'track-j6')).toContain('which CodeBook run 1491 works on')
  // Its own branch, spelled any of these ways, goes through.
  await $.tool.call(bash('git -C /Users/me/code/app-167 push origin HEAD:heads/codex/SD-167-run-1462', 'worker-1'))
  await $.tool.call(bash('git -C /Users/me/code/app-167 push origin HEAD:refs/heads/codex/SD-167-run-1462', 'worker-1'))
  expect(ran).toEqual([
    'git -C /Users/me/code/app-167 push origin HEAD:heads/codex/SD-167-run-1462',
    'git -C /Users/me/code/app-167 push origin HEAD:refs/heads/codex/SD-167-run-1462',
  ])
})

test('default branch stays protected in any claimed repository', async ($, on) => {
  // Only read-only runs are live: they hold nothing against a loop's story branch, but every repository their briefs
  // list keeps its default branch and refuses a force or a deletion, from any loop (the manager's decision, QA 1525).
  const ran = parallel(on)
  await $.tool.call(claim(1476, 'design-1'))
  await $.tool.call(claim(1501, 'requirements-1'))
  const deny = async (command: string, agentId?: string) => String((await $.tool.call(bash(command, agentId))).deny ?? '')
  for (const agent of [undefined, 'track-j6', 'design-1']) {
    for (const ref of ['HEAD:main', 'HEAD:heads/main', 'main'])
      expect(await deny(`git -C /Users/me/code/sso push origin ${ref}`, agent)).toContain('would update the default branch main of bookbaghq/sso')
    expect(await deny('git -C /Users/me/code/app push origin main', agent)).toContain('would update the default branch main of bookbaghq/codebook-app')
    expect(await deny('git -C /Users/me/code/app push', agent)).toContain('would update the default branch main of bookbaghq/codebook-app')
    for (const command of ['push --force origin codebook/SD-60-run-1600', 'push origin +codebook/SD-60-run-1600', 'push origin :codebook/SD-60-run-1600', 'push --delete origin x', 'push --force-with-lease origin x'])
      expect(await deny(`git -C /Users/me/code/sso ${command}`, agent)).toContain('reaches bookbaghq/sso as a force push, a deletion or more than a plain push of branches')
    expect(await deny('git -C /Users/me/code/sso push origin HEAD:tags/v1', agent)).toContain('the guard cannot tell which branches it updates')
  }
  // The refusal names the runs whose briefs list the repository.
  expect(await deny('git -C /Users/me/code/sso push origin main')).toContain('which the guard always refuses while CodeBook run 1476, 1501 is worked here')
  expect(ran).toEqual([])
  // Story branches go through; a repository no live claim mentions is not the guard's at all.
  await $.tool.call(bash('git -C /Users/me/code/sso push origin codebook/SD-60-run-1600'))
  await $.tool.call(bash('git -C /Users/me/code/other push origin main'))
  await $.tool.call(bash('git -C /Users/me/code/other push --force origin main', 'track-j6'))
  expect(ran).toEqual([
    'git -C /Users/me/code/sso push origin codebook/SD-60-run-1600',
    'git -C /Users/me/code/other push origin main',
    'git -C /Users/me/code/other push --force origin main',
  ])
})

// ── Repositories on another host than github.com ─────────────────────────────

const ENTERPRISE = { name: 'acme/shop', url: 'https://ghe.example/acme/shop', default_branch: 'trunk' }
const ON_GITHUB = { name: 'acme/shop', url: 'https://github.com/acme/shop' }
type Caller = { tool: { call: (e: never) => Promise<{ deny?: string; text?: string }> } }

/** A folder whose origin is `origin`, and a run held on `repository` by `agentId` (the main conversation when left out). */
async function onHost($: Caller, on: On, origin: string, repository: Record<string, unknown>, more: Partial<World> = {}, agentId?: string) {
  const claimed = { run: 9, where: 'here', lease: { fence: 1 }, brief: { run_here: { may_change_code: true, repository, repositories: [repository] } } }
  const ran = world(on, {
    cwd: '/work/shop', repoOf: () => ({ remotes: { origin: { fetch: [origin] } }, branch: 'codebook/SD-9-x' }), connector: name => (name === 'claim_work' ? claimed : undefined), ...more,
  })
  await $.tool.call({ tool: OWN + 'claim_work', run: 9, ...(agentId ? { agentId } : {}) } as never)
  const bash = async (command: string) => String((await $.tool.call({ tool: 'Bash', command } as never)).deny ?? '')
  return { ran, bash }
}

test('a worker pushes over GitHub\'s SSH on port 443', async ($, on) => {
  const { bash } = await onHost($, on, 'ssh://git@ssh.github.com:443/acme/shop.git', ON_GITHUB)
  expect(await bash('git push -u origin codebook/SD-9-x')).toBe('')
  expect(await bash('git push ssh://git@ssh.github.com:443/acme/other.git codebook/SD-9-x')).toContain('reaches acme/other')
})

test('a worker pushes to its repository on a GitHub Enterprise server, and not to the one of that name on github.com', async ($, on) => {
  const { ran, bash } = await onHost($, on, 'git@ghe.example:acme/shop.git', ENTERPRISE)
  const fine = ['git push -u origin codebook/SD-9-x', 'git push https://ghe.example/acme/shop.git codebook/SD-9-x', 'gh pr create --draft --title x', 'gh pr create --draft --repo ghe.example/acme/shop']
  for (const command of fine) expect([command, await bash(command)]).toEqual([command, ''])
  expect(await bash('git push https://github.com/acme/shop.git codebook/SD-9-x')).toContain('reaches acme/shop. While CodeBook run 9 is worked here, the factory allows ghe.example/acme/shop')
  expect(await bash('gh pr create --draft --repo acme/shop')).toContain('reaches acme/shop')
  expect(await bash('git push https://ghe.example/acme/other.git codebook/SD-9-x')).toContain('reaches ghe.example/acme/other')
  // The rules of a held repository hold there too: its default branch, no force, no merge.
  expect(await bash('git push origin trunk')).toContain('would update the default branch trunk of ghe.example/acme/shop')
  expect(await bash('git push --force origin codebook/SD-9-x')).toContain('as a force push')
  expect(await bash('gh pr merge 3 --repo ghe.example/acme/shop')).toContain('It reaches ghe.example/acme/shop')
  expect(ran).toEqual(fine)
})

test('a run on GitLab reaches its project in its groups, and no other', async ($, on) => {
  const { bash } = await onHost($, on, 'git@gitlab.com:group/sub/project.git', { name: 'group/sub/project', url: 'https://gitlab.com/group/sub/project' })
  expect(await bash('git push origin codebook/SD-9-x')).toBe('')
  expect(await bash('git push git@gitlab.com:group/project.git codebook/SD-9-x')).toContain('reaches gitlab.com/group/project')
})

const PROJECT = { name: 'group/sub/project', url: 'https://gitlab.com/group/sub/project', default_branch: 'main' }
const AT = '--repo https://gitlab.com/group/sub/project'
const NOTES = '--hostname gitlab.com projects/group%2Fsub%2Fproject/merge_requests/5'

test('a worker opens its merge request with glab, and none in another project', async ($, on) => {
  const { ran, bash } = await onHost($, on, 'git@gitlab.com:group/sub/project.git', PROJECT)
  const fine = [
    'glab mr create --draft --title x --yes', `glab mr create --draft --push=false ${AT} --title x`, 'glab mr create --fill --draft -y',
    'glab mr view 5', 'glab mr update 5 -t "Draft: y"', 'glab mr note 5 -m "Looks good"',
    `glab api ${NOTES}/discussions -f body=x`, `glab api projects/group%2Fsub%2Fproject/merge_requests/5`,
  ]
  for (const command of fine) expect([command, await bash(command)]).toEqual([command, ''])
  expect(await bash('glab mr create --draft --repo https://gitlab.com/group/project')).toContain('glab mr create reaches gitlab.com/group/project')
  expect(await bash('glab mr create --draft --repo https://git.example/group/sub/project')).toContain('reaches git.example/group/sub/project')
  // glab looks up in its own settings on which server a short name is.
  expect(await bash('glab mr create --draft -R group/sub/project')).toContain('Name the repository by its address: --repo https://<host>/<group>/<name>')
  expect(await bash(`glab api --hostname gitlab.com projects/group%2Fproject/merge_requests/5/notes -f body=x`)).toContain('gitlab.com/group/project')
  expect(ran).toEqual(fine)
})

test('a worker at GitLab does not merge, approve or make ready, in any of the ways glab has', async ($, on) => {
  const { ran, bash } = await onHost($, on, 'git@gitlab.com:group/sub/project.git', PROJECT, { files: { '/work/shop/ok.json': '{"body":"Fine"}', '/work/shop/bad.json': '{"body":"Fine\\n/merge"}' } })
  for (const command of ['glab mr merge 5', 'glab mr accept 5 -d', `glab mr merge 5 ${AT}`, 'glab mr merge https://gitlab.com/group/sub/project/-/merge_requests/5', 'glab mr create -t x --auto-merge', 'glab mr note 5 -m "/merge"'])
    expect([command, (await bash(command)).includes('The factory merges them at Done')]).toEqual([command, true])
  for (const command of ['glab mr update 5 --ready', 'glab mr update 5 -t "Refunds"', 'glab mr note 5 -m "/ready"'])
    expect([command, (await bash(command)).includes('a draft is a title that begins with "Draft:"')]).toEqual([command, true])
  for (const command of ['glab mr approve 5', 'glab mr note 5 -m "/approve"'])
    expect([command, (await bash(command)).includes('an approval counts toward merging')]).toEqual([command, true])
  for (const command of [`glab api -X PUT ${NOTES}/merge`, `glab api -X POST ${NOTES}/approve`, `glab api ${NOTES}/notes -f body=/merge`, 'glab stack sync', 'timeout 60 glab mr merge 5', 'GITLAB_HOST=x glab mr create -t x', "bash -c 'glab mr merge 5'"])
    expect([command, (await bash(command)).includes('cannot tell where this command pushes')]).toEqual([command, true])
  // What a comment says can be in a file.
  expect(await bash(`glab api ${NOTES}/notes --input bad.json`)).toContain('the line /merge')
  expect(await bash(`glab api ${NOTES}/notes --input missing.json`)).toContain('cannot read missing.json')
  expect(ran).toEqual([])
  expect(await bash(`glab api ${NOTES}/notes --input ok.json`)).toBe('')
  // Somebody else's project is not the station's: no rule of this factory is on it.
  expect(await bash('glab mr approve 5 --repo https://gitlab.com/other/project')).toBe('')
})

test('glab without a repository goes to the only remote, and is refused when it has a choice', async ($, on) => {
  const one = { remotes: { origin: { fetch: ['git@gitlab.com:group/sub/project.git'] } }, branch: 'b' }
  const two = { ...one, remotes: { ...one.remotes, fork: { fetch: ['git@gitlab.com:me/project.git'] } } }
  let repo: Repo = two
  const { bash } = await onHost($, on, '', PROJECT, { repoOf: () => repo, glabAliases: 'ship\tmr merge\nco\tmr checkout\n' })
  expect(await bash('glab mr create --draft -t x')).toContain('this folder has more than one it could mean')
  expect(await bash('glab mr create --draft --fill')).toContain('Push it on its own')
  expect(await bash(`glab mr create --draft -t x ${AT}`)).toBe('')
  repo = { ...one, config: { 'remote.origin.glab-resolved': 'base' } }
  expect(await bash('glab mr create --draft -t x')).toContain('this folder has more than one it could mean')
  repo = one
  expect(await bash('glab mr create --draft -t x')).toBe('')
  expect(await bash('glab co 5')).toBe('')
  expect(await bash('glab ship 5')).toContain('glab ship is an alias for "mr merge"')
})

test('a station approves no pull request of its factory at GitHub either', async ($, on) => {
  const { ran, bash } = await onHost($, on, 'git@github.com:acme/shop.git', ON_GITHUB)
  for (const command of ['gh pr review 5 --approve', 'gh pr review 5 -a -b "Good"', 'gh pr review https://github.com/acme/shop/pull/5 --approve'])
    expect([command, (await bash(command)).includes('an approval counts toward merging')]).toEqual([command, true])
  // The page of a pull request says its repository, wherever the folder is.
  expect(await bash('gh pr merge https://github.com/acme/shop/pull/5')).toContain('It reaches acme/shop')
  expect(await bash('gh pr ready https://github.com/acme/shop/pull/5')).toContain('It reaches acme/shop')
  // An address in a text is only text.
  expect(await bash('gh pr merge 5 --body https://github.com/acme/other/pull/5')).toContain('It reaches acme/shop')
  expect(await bash('gh pr merge 5 -sb https://github.com/acme/other/pull/5')).toContain('It reaches acme/shop')
  expect(await bash('gh pr create --repo acme/other --body https://github.com/acme/shop/pull/5')).toContain('reaches acme/other')
  const fine = ['gh pr review 5 --comment -b "ok --approve"', 'gh pr review https://github.com/acme/other/pull/5 --approve']
  for (const command of fine) expect([command, await bash(command)]).toEqual([command, ''])
  expect(ran).toEqual(fine)
})

test('GH_HOST sends gh to another host, and a name without a host is read there', async ($, on) => {
  const { bash } = await onHost($, on, 'git@github.com:acme/shop.git', ON_GITHUB, { shellEnv: { GH_HOST: 'ghe.example' } })
  expect(await bash('gh pr create --draft --repo acme/shop')).toContain('reaches ghe.example/acme/shop')
  expect(await bash('gh api repos/acme/shop/pulls/3/comments -f body=x')).toContain('on ghe.example/acme/shop')
  expect(await bash('gh pr create --draft --repo github.com/acme/shop')).toBe('')
  expect(await bash('gh api repos/acme/shop/pulls/3/comments --hostname github.com -f body=x')).toBe('')
  expect(await bash('GH_HOST=other.example gh pr create --draft --repo acme/shop')).toContain('cannot tell where this command pushes')
})

test('gh\'s default repository named on a remote is on that remote\'s host', async ($, on) => {
  const { bash } = await onHost($, on, '', ON_GITHUB, { repoOf: () => ({
    remotes: { origin: { fetch: ['git@github.com:acme/shop.git'] }, work: { fetch: ['git@ghe.example:me/shop.git'] } }, branch: 'b', config: { 'remote.work.gh-resolved': 'acme/shop' },
  }) })
  expect(await bash('gh pr create --draft')).toContain('reaches ghe.example/acme/shop')
})

test('a remote whose name reads as an allowed repository goes where git sends it', async ($, on) => {
  const { bash } = await held($, on, { remotes: { [SAND]: { fetch: [ELSEWHERE] }, [ALLOWED]: { fetch: [ELSEWHERE] } }, branch: 'b' })
  expect(await bash(`git push ${SAND} b`)).toContain('reaches someone/elsewhere')
  expect(await bash(`git push ${ALLOWED} b`)).toContain('reaches someone/elsewhere')
  expect(await bash(`git push ${SANDBOX} b`)).toBe('')
})

test('a loop that holds no run: another host is its own business, but not a second name for a held repository', async ($, on) => {
  const { ran, bash } = await onHost($, on, 'git@gitlab.com:group/sub/project.git', ENTERPRISE, {}, 'worker-1')
  expect(await bash('git push origin main')).toBe('')
  expect(await bash('git push https://ghe.example/acme/shop.git x')).toContain('which CodeBook run 9 works on in this session')
  // An SSH alias, a second port and an address that cannot be read may all be the held repository.
  for (const address of ['git@work:acme/shop.git', 'ssh://git@ghe.example:2222/acme/shop.git', 'https://someone:made-up@ghe.example/acme/shop.git']) {
    expect([address, (await bash(`git push ${address} x`)).includes('the guard cannot tell it is not one of those')]).toEqual([address, true])
  }
  expect(ran).toEqual(['git push origin main'])
})
