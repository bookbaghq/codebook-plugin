// The repository guard (G5 decision 6): while this session works a CodeBook run, a `git push` or `gh pr create`
// may reach only the repositories that run's brief lists. These helpers read a shell command for the pushes and
// pull requests it would make and name the repository each one reaches; judge.ts decides. What they cannot read
// with confidence they answer `null`, and the guard refuses rather than guesses.

import type { CodebookClaim } from '../../types'
import { addressOf } from '../shared/asking.mjs'
import { readGlab } from './glab.ts'

/**
 * One push or pull request a command would make, and how to find the repository it reaches. A push's `remote` is null
 * when the command names none: git then picks it from the branch's configuration (resolve.ts reads it as git does).
 * `cli` is there for GitLab's program: a push it makes before it opens a merge request, and the merge request.
 */
export type Target =
  | { kind: 'push'; cwd: string | null; remote: string | null; cli?: 'glab' }
  | { kind: 'pr'; cwd: string | null; repo: string | null; ghRepoUnset?: boolean; cli?: 'glab' }

/**
 * Something in a command that may push without saying so, for resolve.ts to look into before the command runs: a git
 * subcommand that is not git's own (an alias, `git p` = `push`), a gh or glab command that is not its own (an alias or an
 * extension), a script file, an npm / pnpm / yarn / bun script, or a make target. `isLost` when the folder it runs in
 * cannot be told (after a `cd` that may not have happened, or `popd`).
 */
export type Check =
  | { kind: 'git-alias'; cwd: string | null; name: string; isLost: boolean }
  | { kind: 'gh'; name: string; cli?: 'glab' }
  | { kind: 'file'; cwd: string | null; path: string; isLost: boolean }
  | { kind: 'npm'; cwd: string | null; name: string; isLost: boolean }
  | { kind: 'make'; cwd: string | null; target: string | null; isLost: boolean; file?: string | null }
  | { kind: 'hooks'; cwd: string | null; isLost: boolean }

/** A command as the guard reads it: the pushes and pull requests it names, and what else to look into. */
export type Reading = { targets: Target[]; checks: Check[]; programs: string[]; pushLike: boolean; merges: Merge[]; makesReady: boolean; readies: Merge[]; approvals: Merge[]; comments: Comment[] }

/**
 * A `gh pr merge` (or, in `readies`, a `gh pr ready`, and in `approvals` a `gh pr review --approve`) a command would make: the
 * folder it runs in and the repository it names, if it names one (0.20.0, #327).
 */
export type Merge = { cwd: string | null; repo: string | null; cli?: 'glab' }

/**
 * A review comment a command posts through `gh api` (run 3240): the repository its endpoint names, as gh names it, and
 * for a review (`…/pulls/<n>/reviews`) what says whether it approves: its `event` field as written (null when none is
 * given) and its `--input` file (null when none), read from the folder it runs in. `input` is the file a comment at GitLab
 * takes its text from.
 */
export type Comment = { cwd: string | null; repo: string; endpoint: string; review: { event: string | null; input: string | null } | null; cli?: 'glab'; input?: string }

/**
 * The repository a git address reaches: `owner/name` on github.com, and with its host before it anywhere else
 * (`ghe.example/owner/name`, `gitlab.com/group/sub/project`), as gh writes them. Two addresses are the same repository only
 * when these are equal, so a port that is not the usual one stays in it. Null for what is no address or cannot be read
 * with confidence. A password in the address is taken for github.com alone, where people already have one in their origin.
 */
export function repoOf(address: string): string | null {
  const at = addressOf(address)
  if (at === null) return null
  const name = at.name.toLowerCase()
  if (at.host === 'github.com') return at.port === '' && /^[\w.-]+\/[\w.-]+$/.test(name) ? name : null
  return at.password ? null : `${at.host}${at.port && `:${at.port}`}/${name}`
}

/** The repository a gh command names: `owner/name` on `host` (where gh goes by itself), `host/owner/name`, or an address. */
export function repoNamed(named: string, host = 'github.com'): string | null {
  const text = named.trim()
  if (/[:@]/.test(text)) return repoOf(text)
  return repoOf(`https://${text.split('/').length === 2 ? `${host}/` : ''}${text}`)
}

/** Where a repository is, and what it is called there. */
export function placeOf(repo: string): { host: string; name: string } {
  const [host = '', ...name] = repo.split('/')
  return name.length === 1 ? { host: 'github.com', name: repo } : { host, name: name.join('/') }
}

/**
 * A repository a loop without a run reaches, or null when it may be one of the held runs' under a second name: the same
 * owner and name at another host can be an SSH alias of it, or another port of the same server.
 */
export function toldApart(claims: CodebookClaim[], repo: string | null): string | null {
  if (repo === null || claims.some(one => one.repos.includes(repo))) return repo
  return claims.some(one => one.repos.some(held => placeOf(held).name === placeOf(repo).name)) ? null : repo
}

type Listed = { name?: string; full_name?: string; url?: string | null; default_branch?: unknown }

/** A repository as a brief lists it. Its address says the host. Without one, the name is `owner/name` on github.com. */
function listedRepo(one: unknown): string | null {
  const listed = (typeof one === 'string' ? { name: one } : one) as Listed | null
  if (listed?.url) return repoOf(listed.url)
  const name = listed?.name ?? listed?.full_name ?? ''
  return name.split('/').length === 2 ? repoNamed(name) : repoOf(name)
}

/** The repositories a brief allows, as repoOf names them: `run_here.repositories` (G5b) or the one `repository` (G2). */
export function allowedOf(brief: unknown): string[] {
  const here = (brief as { run_here?: { repository?: unknown; repositories?: unknown } } | null)?.run_here
  const listed = Array.isArray(here?.repositories) ? here.repositories : here?.repository ? [here.repository] : []
  return [...new Set(listed.map(listedRepo).filter((name): name is string => name !== null))]
}

/** Each repository's default branch a brief names (`default_branch` on `repositories` and `repository`), as repoOf names it. */
export function defaultsOf(brief: unknown): Record<string, string> {
  const here = (brief as { run_here?: { repository?: unknown; repositories?: unknown } } | null)?.run_here
  const listed = [...(Array.isArray(here?.repositories) ? here.repositories : []), ...(here?.repository ? [here.repository] : [])]
  const out: Record<string, string> = {}
  for (const one of listed) {
    const name = listedRepo(one)
    const branch = (one as Listed | null)?.default_branch
    if (name && typeof branch === 'string' && branch.trim() !== '') out[name] = branch.trim()
  }
  return out
}

/**
 * The claim a `claim_work` answer makes for the loop that called it: the run, its repositories, the loop (`agentId`,
 * absent on the main conversation), and the story's key and branch from `run_here.card_reference`, which a refusal
 * names (#173). Since #173 also whether it may change code (`may_change_code`), the
 * repository it holds against other loops (its story's own `repository`; none for a read-only run) and the default
 * branches.
 */
export function claimOf(run: number, brief: unknown, agentId: string | undefined, lease?: unknown): CodebookClaim {
  const here = (brief as { run_here?: { card_reference?: { key?: unknown; branch?: unknown }; may_change_code?: unknown; repository?: unknown } } | null)?.run_here
  const reference = here?.card_reference
  const text = (value: unknown) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined)
  const key = text(reference?.key)
  const branch = text(reference?.branch)
  const expiresAt = expiresOf(lease)
  const repos = allowedOf(brief)
  const writesCode = here?.may_change_code === false ? false : here?.may_change_code === true ? true : undefined
  const own = here?.repository ? allowedOf({ run_here: { repository: here.repository } }) : []
  const owns = writesCode === false ? [] : own.length > 0 && Array.isArray((here as { repositories?: unknown }).repositories) ? own : undefined
  const defaults = defaultsOf(brief)
  return {
    run, repos, ...(agentId ? { agentId } : {}), ...(key ? { key } : {}), ...(branch ? { branch } : {}), ...(expiresAt !== undefined ? { expiresAt } : {}),
    ...(writesCode !== undefined ? { writesCode } : {}), ...(owns ? { owns } : {}), ...(Object.keys(defaults).length > 0 ? { defaults } : {}),
  }
}

/** The repositories a claim holds against other loops' pushes (#173): none for a read-only run, else `owns`, else `repos`. */
export function ownedOf(claim: CodebookClaim): string[] {
  if (claim.writesCode === false) return []
  return claim.owns ?? claim.repos
}

/**
 * Whether `branch` carries the story key `key` (#173) as a whole word: `codebook/SD-173-run-1515` and `codex/SD-173-x`
 * carry SD-173; `codebook/SD-1734-x` and `codebook/XSD-173` do not. Case is ignored.
 */
export function carriesKey(branch: string, key: string | undefined): boolean {
  if (!key) return false
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(?:^|[^A-Za-z0-9])${escaped}(?![0-9])`, 'i').test(branch)
}

/** The default branches a push to `repo` must not update (#173): what the claims say, else main and master. */
export function defaultBranchesOf(claims: CodebookClaim[], repo: string): string[] {
  const named = [...new Set(claims.map(one => one.defaults?.[repo]).filter((name): name is string => typeof name === 'string'))]
  return named.length > 0 ? named : ['main', 'master']
}

/**
 * The branches a plain push updates (#173), from its refspecs and the folder's current branch (`current`, for no
 * refspec or `HEAD`): `forced` for a force, a deletion or any option beyond a plain push (pushSpecOf), `unknown`
 * for what cannot be told (a wildcard, `HEAD` on a detached checkout). Tags and other refs are not branches.
 */
export type Pushed = { kind: 'forced' } | { kind: 'unknown' } | { kind: 'branches'; branches: string[] }
export function pushedOf(spec: PushSpec, current: string | null): Pushed {
  if (!spec.isPlain) return { kind: 'forced' }
  if (spec.refs.length === 0) return { kind: 'branches', branches: current ? [current] : [] }
  const branches: string[] = []
  for (const ref of spec.refs) {
    if (ref.startsWith('+')) return { kind: 'forced' }
    const parts = ref.split(':')
    if (parts.length > 2 || ref.includes('*')) return { kind: 'unknown' }
    if (parts.length === 2 && parts[0] === '') return { kind: 'forced' }
    const to = destinationOf(parts, current)
    if (to.kind === 'unknown') return { kind: 'unknown' }
    if (to.kind === 'branch') branches.push(to.branch)
  }
  return { kind: 'branches', branches: [...new Set(branches)] }
}

/** Ref namespaces git may resolve an unqualified destination into (`tags/v1` is refs/tags/v1), besides `heads/`. */
const NAMESPACES = /^(?:heads|tags|remotes|notes|pull|merge-requests|changes|stash)(?:\/|$)/

/**
 * The branch a refspec's destination names (#173), as git resolves it on the remote: `refs/heads/x` and `heads/x` are
 * branch x; `HEAD` alone is the current branch; any other `refs/…` is not a branch (a tag). Anything else that is not
 * a plain branch name is `unknown`: a namespace git may resolve it into (`tags/`, `remotes/`, a second `heads/`), an
 * explicit `HEAD` destination (the remote's HEAD is its default branch), or characters no branch name may have.
 */
export function destinationOf(parts: string[], current: string | null): { kind: 'branch'; branch: string } | { kind: 'other' } | { kind: 'unknown' } {
  let to = parts[1] ?? parts[0] ?? ''
  if (to === 'HEAD') {
    if (parts.length === 2 || !current) return { kind: 'unknown' }
    to = current
  }
  if (to.startsWith('refs/heads/')) to = to.slice('refs/heads/'.length)
  else if (to.startsWith('refs/')) return { kind: 'other' }
  else if (to.startsWith('heads/')) to = to.slice('heads/'.length)
  if (to === '' || to === 'HEAD' || to.startsWith('refs/') || NAMESPACES.test(to)) return { kind: 'unknown' }
  if (/[\s~^:?*[\\]|\.\.|@\{|^[-/.]|[/.]$|\/\/|\.lock(?:\/|$)/.test(to)) return { kind: 'unknown' }
  return { kind: 'branch', branch: to }
}

/**
 * When a lease runs out, from an answer's `lease` (`{ expires_at: "2026-11-23T19:41:57.260Z", … }`), in ms since the
 * epoch; undefined when the answer carries none that can be read (#143).
 */
export function expiresOf(lease: unknown): number | undefined {
  const at = (lease as { expires_at?: unknown } | null | undefined)?.expires_at
  const ms = typeof at === 'string' ? Date.parse(at) : typeof at === 'number' ? at : NaN
  return Number.isFinite(ms) ? ms : undefined
}

/** The claims whose lease has not run out at `now`. A claim with no known lease never runs out by time (#143). */
export function liveClaims(claims: CodebookClaim[], now: number): CodebookClaim[] {
  return claims.filter(one => one.expiresAt === undefined || one.expiresAt > now)
}

/** One run as `list_my_work` lists it, as far as the guard reads it (#327). */
export type ListedRun = { run?: unknown; claimed?: unknown; claimed_by_you?: unknown; lease?: { expires_at?: unknown; expired?: unknown } | null }

/**
 * The claims CodeBook still reports held (#327), from a `list_my_work` answer's `work`: a run listed as claimed by
 * this person, whose lease has not expired, with its lease time renewed from the list. A run that is not listed
 * (finished, superseded or unknown to CodeBook), listed as waiting again, claimed by someone else or listed with an
 * expired lease holds nothing. `null` when the answer cannot be read: the claims are then left as they are.
 */
export function stillHeldOf(claims: CodebookClaim[], work: unknown): { held: CodebookClaim[]; dropped: CodebookClaim[] } | null {
  if (!Array.isArray(work)) return null
  const listed = new Map<number, ListedRun>()
  for (const one of work as ListedRun[]) if (typeof one?.run === 'number') listed.set(one.run, one)
  const held: CodebookClaim[] = []
  const dropped: CodebookClaim[] = []
  for (const claim of claims) {
    const row = listed.get(claim.run)
    const isHeld = row !== undefined && row.claimed === true && row.claimed_by_you !== false && row.lease?.expired !== true
    if (!isHeld) {
      dropped.push(claim)
      continue
    }
    const expiresAt = expiresOf(row.lease)
    held.push(expiresAt !== undefined && (claim.expiresAt === undefined || expiresAt > claim.expiresAt) ? { ...claim, expiresAt } : claim)
  }
  return { held, dropped }
}

/** How long ago a claim was recorded, as a refusal says it (#327): "3 h 5 min", "12 min", "under a minute". */
export function ageOf(since: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - since) / 60_000)
  if (minutes < 1) return 'under a minute'
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const rest = minutes % 60
  return [days ? `${days} d` : '', hours ? `${hours} h` : '', !days && rest ? `${rest} min` : ''].filter(Boolean).join(' ')
}

/**
 * Who may push where while runs are held (P2). The guard is per run, not per session: a run's lease belongs to the
 * agent loop that claimed it.
 *
 *   - `worker`: this loop holds runs. It may reach their repositories and nothing else (it is a station's worker).
 *   - `bystander`: this loop holds none, while other loops of the session do. It may reach any repository except the
 *     ones those runs hold (ownedOf: a write-capable run's own repository, #173); any other repository is its own business.
 *   - `free`: nothing is held. The guard stands aside.
 */
export type Lease =
  | { kind: 'free' }
  | { kind: 'worker'; runs: number[]; allowed: string[] }
  | { kind: 'bystander'; runs: number[]; held: string[] }

export function leaseOf(all: CodebookClaim[], agentId: string | undefined, now: number = Date.now()): Lease {
  // A claim whose lease ran out (the run went back to waiting, was finished elsewhere, or its agent stopped) holds nothing.
  const claims = liveClaims(all, now)
  if (claims.length === 0) return { kind: 'free' }
  const loop = agentId || undefined
  const own = claims.filter(one => (one.agentId || undefined) === loop)
  if (own.length > 0) return { kind: 'worker', runs: own.map(one => one.run), allowed: [...new Set(own.flatMap(one => one.repos))] }
  // Only what write-capable runs hold blocks a bystander (#173): a read-only run holds nothing, a run only its own repository.
  return { kind: 'bystander', runs: claims.map(one => one.run), held: [...new Set(claims.flatMap(ownedOf))] }
}

/** Whether a loop with this lease may reach `repo` (null: a repository the guard could not tell, never allowed). */
export function mayReach(lease: Lease, repo: string | null): boolean {
  if (lease.kind === 'free') return true
  if (repo === null) return false
  return lease.kind === 'worker' ? lease.allowed.includes(repo) : !lease.held.includes(repo)
}

/**
 * Anything that might push, open a pull request or change where a push goes. A command without any of these is not
 * read at all (`git log`, `npm test`); one with any of them is read word by word, and what cannot be read is refused.
 * A method call named push (`list.push(x)`, `arr.push (1)`: a dot right before it, a `(` after it) is not push-like
 * by itself (#144): `pushd`, `git push`, `"push"`, `git-push` and `list.push` without a call still are. `gh api` counts
 * only as gh's own command word (#327): in `gh pr view 5; curl https://x/api/health` the later word "api" is not gh's.
 * GitLab's `glab` is read the same way.
 */
const GH_API = String.raw`\b(?:gh|glab)(?:\s+-\S+(?:\s+[^\s-]\S*)?)*\s+["']?api\b`
const PUSH_LIKE = new RegExp(String.raw`(?:(?<!\.)\bpush|\bpush(?!\s*\())|send-pack|\bpr\s+(?:create|new|merge|ready)\b|\bpr\s+review\b[^\n;&|]*\s(?:--approve|-a)\b|\bmr\s+(?:create|new|merge|accept|update|approve)\b|\bpulls\b|\bmerge_requests\b|createpullrequest|\bmutation\b|${GH_API}|set-url|\bremote\.|\burl\.|insteadof|\bGIT_\w+`, 'i')

/** Whether text (a command, an alias's expansion, a script's body) might push or open a pull request. */
export function isPushLike(text: string): boolean {
  return PUSH_LIKE.test(withoutGhApiReads(text))
}

/** `gh api` options that make a call a write: a body field or an input file (gh then sends POST unless told GET). */
const GH_API_FIELD = /^(?:-[fF]|--field|--raw-field|--form|--input)(?:=|$)|^-[fF]\S/
/** A short-option cluster (`-iX`, `-iXPOST`, `-if`): gh reads each letter as its own option. */
const GH_SHORT_CLUSTER = /^-[A-Za-z]{2,}/

/**
 * The words of one `gh api` call, from just after its "api" to the end of that simple command (an unquoted `;`, `&`,
 * `|`, `)` or line end). null when its words cannot be read with confidence: an unclosed quote, or a
 * substitution (`$(…)`, backticks, `<(…)`) anywhere in them, which runs commands of its own.
 */
function ghApiWords(text: string, from: number): { words: string[]; end: number } | null {
  const words: string[] = []
  let word: string | null = null
  let quote: '"' | "'" | null = null
  let at = from
  for (; at < text.length; at++) {
    const ch = text[at] ?? ''
    if (quote !== null) {
      if (ch === quote) quote = null
      else if (quote === '"' && (ch === '`' || (ch === '$' && text[at + 1] === '('))) return null
      else word = (word ?? '') + (ch === '\\' && quote === '"' ? (text[++at] ?? '') : ch)
      continue
    }
    if (ch === '\\' && text[at + 1] === '\n') { at++; continue }
    if (ch === '\\') { word = (word ?? '') + (text[++at] ?? ''); continue }
    if (ch === "'" || ch === '"') { quote = ch; word = word ?? ''; continue }
    if (ch === '`' || ((ch === '$' || ch === '<' || ch === '>') && text[at + 1] === '(')) return null
    if (/[;&|)\n]/.test(ch)) break
    if (/\s/.test(ch)) { if (word !== null) words.push(word); word = null; continue }
    word = (word ?? '') + ch
  }
  if (quote !== null) return null
  if (word !== null) words.push(word)
  return { words, end: at }
}

/**
 * Whether one `gh api` call (its words after "api") only reads: no `-X`/`--method` other than GET and no
 * `-f`/`-F`/`--field`/`--raw-field`/`--input`. A word that is a whole expansion (`$args`, `"$@"`, `${opts}`) may be
 * any option, so it is not a read; an expansion inside an endpoint (`repos/$o/$r/commits/main`) is.
 */
export function apiReads(raw: string[]): boolean {
  for (let at = 0; at < raw.length; at++) {
    const word = raw[at] ?? ''
    if (/^\$(?:\w+|[@*#?!$-]|\{[^}]*\})$/.test(word)) return false
    if (GH_API_FIELD.test(word)) return false
    let method: string | null = null
    if (word === '-X' || word === '--method') method = raw[++at] ?? ''
    else if (word.startsWith('--method=')) method = word.slice('--method='.length)
    else if (/^-X\S/.test(word)) method = word.slice(2).replace(/^=/, '')
    else if (GH_SHORT_CLUSTER.test(word) && !word.startsWith('--')) {
      // `-iX POST`, `-iXPOST`, `-if x=1`: a cluster with a field option writes; one ending in X names the method.
      const letters = word.slice(1)
      if (/[fF]/.test(letters.split('X')[0] ?? '')) return false
      const x = letters.indexOf('X')
      if (x >= 0) method = letters.slice(x + 1) || (raw[++at] ?? '')
    } else if (GH_API_VALUES.has(word)) at++
    if (method !== null && method.toUpperCase() !== 'GET') return false
  }
  return true
}

/**
 * The text with every read-only `gh api` call taken out (`gh api repos/o/r/commits/main --jq .sha`), so that what is
 * left is judged for pushes as before. A write, or a call that cannot be read, stays in.
 */
export function withoutGhApiReads(text: string): string {
  const joinedLines = text.replace(/\\\n/g, ' ')
  let out = ''
  let last = 0
  for (const match of joinedLines.matchAll(new RegExp(GH_API, 'gi'))) {
    const start = match.index ?? 0
    if (start < last) continue
    let from = start + match[0].length
    // `gh 'api' …`: the quote the match opened is closed right after "api".
    const opened = /["'](?=api$)/i.exec(match[0])?.[0]
    if (opened !== undefined) {
      if (joinedLines[from] !== opened) continue
      from++
    }
    const read = ghApiWords(joinedLines, from)
    if (read === null || !apiReads(read.words)) continue
    out += joinedLines.slice(last, start)
    last = read.end
  }
  return out + joinedLines.slice(last)
}

/**
 * Whether a script's text (a file, a package.json script, a Makefile) pushes or opens a pull request: git or gh words
 * on one line, not any "push" (`arr.push(`, `pushd`, `docker push` are not git pushes). resolve.ts also reads a shell
 * script's lines as commands (readCommand), which sees through quoting such as `git "pu"sh`.
 */
export function scriptPushes(text: string): boolean {
  return SCRIPT_PUSHES.test(withoutGhApiReads(text))
}
const SCRIPT_PUSHES = new RegExp(String.raw`\bgit\b[^\n]{0,200}?\b(?:push|send-pack)\b|\bgh\b[^\n]{0,200}?\b(?:pr\s+(?:create|new|merge|ready)|repo\s+create\b[^\n]*--push)|\bglab\b[^\n]{0,200}?\b(?:mr\s+(?:create|new|merge|accept|approve)|stack\s+sync)|${GH_API}|createpullrequest|api\.github\.com[^\n]*\/(?:pulls|git\/refs|merges)|\/api\/v4\/[^\n]*\/(?:merge_requests|repository\/)|\bhub\s+(?:push|pull-request)\b`, 'i')

/** The programs whose commands are read word by word. */
const PROGRAMS = new Set(['git', 'gh', 'glab'])

/** gh's own top-level commands: any other word is an alias or an extension, whose expansion resolve.ts reads. */
const GH_BUILTIN = new Set(
  ('agent-task alias api attestation auth browse cache codespace completion config copilot extension gist gpg-key help ' +
    'issue label org pr preview project release repo ruleset run search secret ssh-key status variable version workflow').split(' '),
)

/** Programs that run a script file given as their first word (`bash deploy.sh`, `node release.mjs`). */
const SCRIPT_RUNNERS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'source', '.', 'python', 'python3', 'node', 'perl', 'ruby', 'deno', 'tsx', 'ts-node'])

/** Package managers whose scripts are read from package.json, and the words that run one. */
const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun'])
const NPM_SHORTHANDS = new Set(['test', 't', 'start', 'stop', 'restart'])

/** The home folder at the start of a path: `~`, `$HOME` or `${HOME}` (resolve.ts expands them). */
export const HOME_PREFIX = /^(?:~|\$HOME|\$\{HOME\})(?=\/|$)/

/** git's own options that take the next word as their value. */
const GIT_OPTIONS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix', '--exec-path'])

/** `git push` options that take the next word as their value (so it is not the repository). */
const PUSH_OPTIONS_WITH_VALUE = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec'])

/** Configuration that changes where a push goes or what a git word runs: refused next to a push. */
const RISKY_CONFIG = /^(?:alias|remote|url|push|branch|include|includeif)\./i

/** `GIT_*` variables that cannot change where a push goes; any other next to a push is refused. */
const HARMLESS_GIT_VARS = /^GIT_(?:TERMINAL_PROMPT|TRACE\w*|EDITOR|SEQUENCE_EDITOR|PAGER|ASKPASS|SSH_COMMAND|SSH|AUTHOR_\w+|COMMITTER_\w+|PROGRESS_DELAY|FLUSH|OPTIONAL_LOCKS|ADVICE|MERGE_AUTOEDIT)$/

/** git subcommands known not to run other commands (an unknown one may be an alias). */
const GIT_PLAIN = new Set(
  ('add am apply archive blame branch bundle cat-file checkout cherry cherry-pick clean clone commit config count-objects describe diff ' +
    'diff-files diff-index diff-tree fetch format-patch fsck gc grep hash-object help init log ls-files ls-remote ls-tree maintenance merge ' +
    'merge-base mv name-rev notes pull push range-diff read-tree reflog remote repack replace reset restore rev-list rev-parse revert rm ' +
    'shortlog show show-branch show-ref sparse-checkout stash status switch symbolic-ref tag update-index update-ref var verify-commit ' +
    'version whatchanged worktree write-tree').split(' '),
)

/** Words that run the command after them (`command git push`, `env X=1 git push`): read past them. */
const RUNNERS = new Set(['command', 'builtin', 'env', 'exec', 'nohup', 'time'])

/** Programs that run text as commands: next to anything push-like, the guard cannot read what they run. */
const INTERPRETERS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'eval', 'source', '.', 'python', 'python3', 'node', 'perl', 'ruby', 'deno', 'bun', 'osascript'])

/** Programs whose words are only printed, never run. */
const INERT = new Set(['echo', 'printf', 'true', 'false', ':'])

/** Programs that read a here-document's body as text (a file, a pull request's body, a commit message). */
const TEXT_READERS = new Set(['cat', 'tee', 'gh', 'glab', 'git'])

/** The shells: a here-document they get is commands, read as this file reads a command. */
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'eval', 'source', '.'])

const HEREDOC = /(?<!<)<<(?!<)(-?)[ \t]*((?=[A-Za-z_'"\\])(?:'[^'\n]*'|"[^"\n]*"|\\.|[^\s;&|<>()'"\\`])+)/g

/** Stands for a here-document among a command's words. */
const HERE = '\u0000'

/** A command that runs a file, in a command too unusual to read: a program with a folder, a variable, or one of these. */
const RUNS_A_FILE = /(?:^|[\n;&|(`{]|\b(?:do|then|else|env|command|exec|nohup|time)\s)\s*(?:\w+=\S*\s+)*["']?(?:\$|[^\s;&|()`]*\/|(?:sh|bash|zsh|dash|ksh|fish|source|\.|eval|python3?|node|perl|ruby|deno|tsx|bun|npx|npm|pnpm|yarn|g?make|xargs|sudo|timeout|nice)(?![\w-]))/

/** Changes where a push goes, in text that is run. */
const MOVES_REMOTES = /set-url|\bremote\.\w|\burl\.\S|insteadof|\bremote["'`,\s]+(?:add|rename|remove|rm)\b/i

/** What stripHeredocs finds. `text`: the command without the bodies. The rest: what a body that is run, or written, does. */
type Stripped = { text: string; runsPush: boolean; writesPush: boolean; movesRemotes: boolean }

/**
 * The command without its here-documents' bodies, and what those bodies do. A quoted delimiter (`<<'EOF'`,
 * `<<"EOF"`, `<<\EOF`) makes the body plain text, such as a pull request's description with backticks in it; and
 * `"$(cat <<'EOF' … EOF)"`, the usual way to pass such a body as one argument, becomes one word. Text that goes to
 * `cat`, `tee`, a file, git or gh runs nothing, whatever words are in it; only a script written that way counts, when
 * the same command could run it. A body that goes to a shell or another program is run: it counts when something in
 * it pushes or opens or merges a pull request, not for the words alone. An unquoted delimiter expands `$(...)` and
 * backticks in its body, so a body with either is run too, and keeps a `$(` for readCommand to refuse.
 */
function stripHeredocs(command: string): Stripped {
  const lines = command.split('\n')
  let out = ''
  let runsPush = false
  let writesPush = false
  let movesRemotes = false
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? ''
    const above = out
    out += `${line}\n`
    for (const start of line.matchAll(HEREDOC)) {
      const from = start.index ?? 0
      const word = start[2] ?? ''
      const to = readerOf(above + line.slice(0, from), line.slice(from + start[0].length))
      if (to === null) continue
      const delimiter = word.replace(/'([^']*)'|"([^"]*)"|\\(.)/g, (_, single, double, one) => single ?? double ?? one ?? '')
      const body: string[] = []
      let isClosed = false
      while (at + 1 < lines.length && !isClosed) {
        const next = lines[++at] ?? ''
        isClosed = (start[1] ? next.replace(/^\t+/, '') : next) === delimiter
        if (!isClosed) body.push(next)
      }
      const text = body.join('\n')
      const expands = word === delimiter && /\$\(|`/.test(text)
      if (expands) out += '$(\n'
      // Without its end the body may be commands the shell runs: judged as those.
      if (to.isText && isClosed && !expands) {
        if (scriptPushes(text)) writesPush = true
        continue
      }
      if (scriptPushes(text) || buildsPush(text) || ((to.isShell || !isClosed) && shellPushes(text))) runsPush = true
      if (MOVES_REMOTES.test(text)) movesRemotes = true
    }
  }
  const text = out.replace(/\$\(\s*cat\s+<<-?\s*(?:'[^'\n]+'|"[^"\n]+"|\\[A-Za-z_][A-Za-z0-9_]*)\s*\n\s*\)/g, 'BODY')
  return { text, runsPush, writesPush, movesRemotes }
}

/**
 * Who reads the here-document that stands between `before` and `after` (the rest of its line): programs that only read
 * it as text, or anything else, and whether a shell is among them. null when it is none: a `<<` in quotes, in a
 * comment or in arithmetic.
 */
function readerOf(before: string, after: string): { isText: boolean; isShell: boolean } | null {
  // `--body "$(cat <<'EOF'`: read by the program that gets it as an argument.
  const outer = after.trim() === '' ? before.replace(/"?\$\(\s*cat\s+$/, '') : before
  const isArgument = outer !== before
  let read = simpleCommands(`${outer} ${HERE}`)
  if (read === null && isArgument) read = simpleCommands(`${outer} ${HERE}"`)
  if (read === null) return /\$\(|`/.test(before) ? { isText: false, isShell: true } : null
  const isHere = (one: Simple): boolean => one.words.some(word => word.includes(HERE))
  if (/\(\([^)]*$/.test(before) || !read.some(isHere)) return null
  if (!isArgument) read = simpleCommands(`${outer} ${HERE} ${after}`)
  if (read === null) return { isText: false, isShell: true }
  // The command it goes to, and those its output is piped to.
  const first = read.findIndex(isHere)
  const readers = read.slice(first, 1 + read.findIndex((one, at) => at >= first && one.after !== '|'))
  if (readers.length === 0) return { isText: false, isShell: true }
  return {
    isText: readers.every(one => {
      const { argv, keywords } = commandWords(one.words.filter(word => !word.includes(HERE)))
      if (one.hasParen) return false
      return argv.length === 0 ? keywords.length === 0 : TEXT_READERS.has(program(argv[0])) || INERT.has(program(argv[0]))
    }),
    isShell: readers.some(one => one.words.some(word => SHELLS.has(program(word)))),
  }
}

/** Whether a program's text names git and push, or gh and a pull request, as words it puts a command together from. */
function buildsPush(text: string): boolean {
  const names = (words: string): boolean => new RegExp(String.raw`(["'\x60])\s*(?:${words})\s*\1`).test(text)
  if (names('git') && names('push|send-pack')) return true
  if (/mergepullrequest/i.test(text)) return true
  if (names('glab') && names('mr') && names('create|new|merge|accept|approve')) return true
  return names('gh|glab') && ((names('pr') && names('create|new|merge|ready')) || (names('api') && /\bpulls\b|\bmerge_requests\b|\bmerges?\b|git\/refs|graphql/.test(text)))
}

/** Whether shell commands push or open or merge a pull request, or run git or gh in a way that cannot be read. */
function shellPushes(text: string): boolean {
  const read = readCommand(text)
  return read === null ? /\b(?:git|gh|glab)\b/.test(text) : read.targets.length > 0 || read.merges.length > 0 || read.readies.length > 0
}

/** One simple command: its words (quotes removed, redirections dropped) and the operators around it. */
type Simple = { words: string[]; before: string; after: string; hasParen: boolean }

/**
 * A command split as the shell splits it: on `;`, `&`, `&&`, `|`, `||` and new lines outside quotes, so a `;` in a
 * commit message stays in its word. Quotes and backslashes are removed, comments and redirections (`2>&1`, `> f`,
 * `<<'EOF'`) dropped; an unquoted `(` or `)` is noted. `null` for an unclosed quote.
 */
function simpleCommands(command: string): Simple[] | null {
  const out: Simple[] = []
  let words: string[] = []
  let cur = ''
  let isWord = false
  let isTarget = false
  let hasParen = false
  let before = ''
  const endWord = (): void => {
    if (isWord) {
      if (isTarget) isTarget = false
      else words.push(cur)
    }
    cur = ''
    isWord = false
  }
  const endCommand = (op: string): void => {
    endWord()
    isTarget = false
    if (words.length > 0 || hasParen) out.push({ words, before, after: op, hasParen })
    words = []
    hasParen = false
    before = op
  }
  for (let at = 0; at < command.length; at++) {
    const c = command[at] ?? ''
    const next = command[at + 1] ?? ''
    if (c === "'") {
      const end = command.indexOf("'", at + 1)
      if (end < 0) return null
      cur += command.slice(at + 1, end)
      isWord = true
      at = end
      continue
    }
    if (c === '"') {
      let end = at + 1
      for (; end < command.length && command[end] !== '"'; end++) {
        if (command[end] === '\\' && /[\\"$`\n]/.test(command[end + 1] ?? '')) {
          end++
          if (command[end] !== '\n') cur += command[end]
        } else {
          cur += command[end]
        }
      }
      if (end >= command.length) return null
      isWord = true
      at = end
      continue
    }
    if (c === '\\') {
      if (next !== '\n') {
        cur += next
        isWord = true
      }
      at++
      continue
    }
    if (c === '#' && !isWord) {
      const end = command.indexOf('\n', at)
      at = (end < 0 ? command.length : end) - 1
      continue
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      endWord()
      continue
    }
    if (c === '<' || c === '>' || (c === '&' && next === '>')) {
      if (isWord && /^\d+$/.test(cur)) {
        cur = ''
        isWord = false
      } else {
        endWord()
      }
      let op = ''
      while (/[<>&|-]/.test(command[at] ?? '') && !(command[at] === '&' && command[at + 1] === '&')) {
        if (command[at] === '|' && !op.endsWith('>')) break
        if (command[at] === '-' && !op.endsWith('<<') && !op.endsWith('&')) break
        op += command[at]
        at++
      }
      // `2>&1`, `>&-`: a descriptor, not a file.
      if (op.endsWith('&') && /[\d-]/.test(command[at] ?? '')) {
        while (/[\d-]/.test(command[at] ?? '')) at++
      } else if (!op.endsWith('&-')) {
        isTarget = true
      }
      at--
      continue
    }
    if (c === '\n' || c === ';' || c === '&' || c === '|') {
      let op = c
      if ((c === '&' || c === '|' || c === ';') && next === c) {
        op += next
        at++
      } else if (c === '|' && next === '&') {
        at++
      }
      endCommand(op)
      continue
    }
    if (c === '(' || c === ')') {
      endWord()
      hasParen = true
      continue
    }
    cur += c
    isWord = true
  }
  endCommand('')
  return out
}

type Words = { argv: string[]; keywords: string[]; assigns: Array<[string, string]>; exports: Array<[string, string | null]> }

/** A simple command's words without its leading keywords, variable assignments, `export` and runners. */
function commandWords(words: string[]): Words {
  const argv = [...words]
  const keywords: string[] = []
  const assigns: Array<[string, string]> = []
  const exports: Array<[string, string | null]> = []
  while (argv.length > 0) {
    const word = argv[0] ?? ''
    if (['!', '{', '}', 'if', 'then', 'else', 'elif', 'do', 'while', 'until', 'fi', 'done', 'esac', 'for', 'select', 'case'].includes(word)) {
      keywords.push(argv.shift() ?? '')
      if (word === 'for' || word === 'select' || word === 'case') argv.length = 0
      continue
    }
    const assign = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/.exec(word)
    if (assign) {
      assigns.push([assign[1] ?? '', assign[2] ?? ''])
      argv.shift()
      continue
    }
    if (['export', 'declare', 'typeset', 'readonly'].includes(word)) {
      argv.shift()
      for (const one of argv) {
        const named = /^([A-Za-z_][A-Za-z0-9_]*)(?:=([\s\S]*))?$/.exec(one)
        if (named) exports.push([named[1] ?? '', named[2] ?? null])
      }
      argv.length = 0
      continue
    }
    if (RUNNERS.has(word) && !(argv[1] ?? '').startsWith('-')) {
      argv.shift()
      continue
    }
    break
  }
  if (argv.at(-1) === '}') argv.pop()
  return { argv, keywords, assigns, exports }
}

/** `to` as seen from `from` (a `cd`, a `git -C`): absolute and home paths stand alone; null is the session's folder. */
function joined(from: string | null, to: string): string {
  return to.startsWith('/') || HOME_PREFIX.test(to) || from === null ? to : `${from}/${to}`
}

/** The command word of a git, gh or glab line: the first word after the program and its own options (and their values). */
function firstWordOf(argv: string[]): string | null {
  for (let at = 1; at < argv.length; at++) {
    const word = argv[at] ?? ''
    if (GIT_OPTIONS_WITH_VALUE.has(word) || word === '-R' || word === '--repo') at++
    else if (!word.startsWith('-')) return word
  }
  return null
}

/** A program name without its folder: `/usr/bin/git` is `git`. */
function program(word: string | undefined): string {
  return (word ?? '').replace(/^.*\//, '')
}

/** A `GIT_*` variable that can change where a push goes (`GIT_DIR`, `GIT_CONFIG_*`, …). */
export function isRiskyGitVar(name: string): boolean {
  return name.startsWith('GIT_') && !HARMLESS_GIT_VARS.test(name)
}

/**
 * What a `git push` sends, beside where it goes (#142): the refspecs after its repository, and whether it uses only
 * options that send nothing more than them (`-u`, `-q`, `-v`, `-n`, …). `--all`, `--mirror`, `--tags`, `--delete`, a
 * force, a push option or any other option makes it not plain: such a push is never a run's own.
 */
export type PushSpec = { refs: string[]; isPlain: boolean }

/** `git push` options that send nothing beyond the refspecs named (or the current branch). */
const PLAIN_PUSH_OPTIONS = new Set(['-u', '--set-upstream', '-q', '--quiet', '-v', '--verbose', '--progress', '--no-progress', '-n', '--dry-run', '--porcelain'])

/** Each push target's spec, kept beside the target so that the targets keep their shape. */
const PUSH_SPECS = new WeakMap<Target, PushSpec>()

/** The refspecs and options of a push target that readCommand read, or null for any other target. */
export function pushSpecOf(target: Target): PushSpec | null {
  return target.kind === 'push' ? PUSH_SPECS.get(target) ?? null : null
}

function readPushSpec(rest: string[]): PushSpec {
  const words: string[] = []
  let isPlain = true
  let isAfterDashes = false
  for (const word of rest) {
    if (!isAfterDashes && word === '--') isAfterDashes = true
    else if (!isAfterDashes && word.startsWith('-')) isPlain = isPlain && PLAIN_PUSH_OPTIONS.has(word)
    else words.push(word)
  }
  return { refs: words.slice(1), isPlain }
}

/**
 * The one branch a plain push sends (`current` is the folder's branch, for no refspec or `HEAD`), or null when it sends
 * anything else: several branches, a tag or other ref, a deletion, a forced or wildcard refspec, or nothing it can tell.
 */
export function sentBranchOf(spec: PushSpec, current: string | null): string | null {
  if (!spec.isPlain) return null
  if (spec.refs.length === 0) return current
  let sent: string | null = null
  for (const ref of spec.refs) {
    const parts = ref.split(':')
    if (parts.length > 2 || parts.some(part => part === '') || ref.startsWith('+') || ref.includes('*')) return null
    // `refs/heads/x` and `heads/x` are branch x (#173); a tag, an unknown namespace or a second branch is not one branch.
    const to = destinationOf(parts, current)
    if (to.kind !== 'branch' || (sent !== null && sent !== to.branch)) return null
    sent = to.branch
  }
  return sent
}

type GitRead = { push?: { cwd: string | null; remote: string | null }; spec?: PushSpec; isUnreadable?: boolean; changesRemotes?: boolean; alias?: { cwd: string | null; name: string } }

/** One `git …` command: its push (folder and repository), or that it changes remotes, or that it cannot be read. */
function readGit(argv: string[], cwd: string | null): GitRead {
  let at = 1
  let here = cwd
  while (at < argv.length && (argv[at] ?? '').startsWith('-')) {
    const option = argv[at] ?? ''
    if (option === '-C' || option === '--git-dir') here = joined(here, argv[at + 1] ?? '.')
    if (option.startsWith('--git-dir=')) here = joined(here, option.slice('--git-dir='.length))
    if (option === '-c' && RISKY_CONFIG.test(argv[at + 1] ?? '')) return { isUnreadable: true }
    if (option.startsWith('--config-env')) return { isUnreadable: true }
    at += GIT_OPTIONS_WITH_VALUE.has(option) ? 2 : 1
  }
  const sub = argv[at] ?? ''
  const rest = argv.slice(at + 1)
  if (sub === 'push') {
    let positional: string | null = null
    let repoFlag: string | null = null
    for (let i = 0; i < rest.length; i++) {
      const word = rest[i] ?? ''
      if (word === '--') {
        positional = rest[i + 1] ?? null
        break
      }
      if (word === '--repo') repoFlag = rest[i + 1] ?? null
      else if (word.startsWith('--repo=')) repoFlag = word.slice('--repo='.length)
      if (/^--recurse-submodules=(?:on-demand|only)$/.test(word)) return { isUnreadable: true }
      if (PUSH_OPTIONS_WITH_VALUE.has(word) || /^-[A-Za-z]*o$/.test(word)) {
        i++
        continue
      }
      if (word.startsWith('-')) continue
      positional = word
      break
    }
    // The repository on the command line wins over --repo (`git push --repo=<a> <b>` pushes to <b>). None named: git's
    // own choice from the branch's configuration (pushRemote, pushDefault, the branch's remote, origin), read later.
    return { push: { cwd: here, remote: positional ?? repoFlag ?? null }, spec: readPushSpec(rest) }
  }
  if (sub === 'send-pack') return { isUnreadable: true }
  if (sub === 'remote' && ['add', 'set-url', 'rename', 'remove', 'rm'].includes(rest[0] ?? '')) return { changesRemotes: true }
  if (sub === 'config') {
    const isRead = rest.some(word => ['--get', '--get-all', '--get-regexp', '--list', '-l', 'get', 'list'].includes(word))
    if (!isRead && rest.some(word => RISKY_CONFIG.test(word))) return { changesRemotes: true }
  }
  // An alias, or a subcommand that runs others (`git submodule foreach git push`, `git rebase -x "git push …"`).
  const runsOthers = !GIT_PLAIN.has(sub) || sub === 'rebase'
  if (runsOthers && rest.some(word => /\bpush\b|send-pack/.test(word))) return { isUnreadable: true }
  // Not one of git's own: perhaps an alias (`git p` for `push`), whose expansion is read before the command runs.
  if (sub !== '' && !GIT_PLAIN.has(sub)) return { alias: { cwd: here, name: sub } }
  return {}
}

/** gh options that take the next word as their value, for `gh pr create` and for `gh api`. */
const GH_PR_VALUES = new Set(['-t', '--title', '-b', '--body', '-F', '--body-file', '-B', '--base', '-H', '--head', '-a', '--assignee', '-l', '--label', '-m', '--milestone', '-p', '--project', '-r', '--reviewer', '-T', '--template', '--recover', '-R', '--repo'])
const GH_API_VALUES = new Set(['-X', '--method', '-f', '--raw-field', '-F', '--field', '-H', '--header', '--input', '-q', '--jq', '-t', '--template', '--hostname', '--cache', '-p', '--preview', '-R', '--repo', '--output', '--placeholder'])

type Named = Omit<Merge, 'cwd'>

/** What one gh or glab command does. `push`: the branch glab pushes before it opens the merge request, '' for the folder's own. */
export type GhRead = { pr?: Named; push?: string; merge?: Named; ready?: Named; approval?: Named; comment?: Omit<Comment, 'cwd'>; isUnreadable?: boolean; isWrite?: boolean; other?: string }

/**
 * The endpoints a review comment is posted to, each naming its repository (run 3240, after codebook-plugin #122 told
 * workers to post inline review comments): an inline comment on a pull request, a review, a pull request's (or an
 * issue's) conversation comment, and a reply to an inline comment. Literal numbers only; no query string.
 */
const REVIEW_ENDPOINT = /^\/?repos\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(?:pulls\/\d+\/(comments|reviews)|issues\/\d+\/comments|pulls\/comments\/\d+\/replies)\/?$/

/** `gh api` options a review comment may carry beside its method and fields: they change what is shown, not where it goes. */
const GH_API_SHOWS = new Set(['-H', '--header', '-q', '--jq', '-t', '--template', '--output'])
const GH_API_FLAGS = new Set(['-i', '--include', '--silent', '--verbose'])

/**
 * One `gh api` or `glab api` write (its words after "api") read as a comment, or null when it is anything else or cannot be
 * read with confidence: an endpoint other than `endpoints` (or with an expansion in it), a method other than POST,
 * a whole-word expansion (`$args`, which may be any option), a `--hostname` that is no host, an option it does not know,
 * or a second endpoint. The caller then refuses it as before.
 */
export function commentOf(raw: string[], endpoints: RegExp): { host: string; endpoint: string; match: RegExpExecArray; event: string | null; input: string | null } | null {
  let endpoint: string | null = null
  let method: string | null = null
  let input: string | null = null
  let event: string | null = null
  let host = ''
  for (let at = 0; at < raw.length; at++) {
    const word = raw[at] ?? ''
    if (/^\$(?:\w+|[@*#?!$-]|\{[^}]*\})$/.test(word)) return null
    let field: string | null = null
    if (word === '-X' || word === '--method') method = raw[++at] ?? ''
    else if (word.startsWith('--method=')) method = word.slice('--method='.length)
    else if (/^-X\S/.test(word)) method = word.slice(2).replace(/^=/, '')
    else if (['-f', '-F', '--field', '--raw-field'].includes(word)) field = raw[++at] ?? ''
    else if (/^--(?:raw-)?field=/.test(word)) field = word.slice(word.indexOf('=') + 1)
    else if (/^-[fF]\S/.test(word)) field = word.slice(2)
    else if (word === '--input') input = raw[++at] ?? ''
    else if (word.startsWith('--input=')) input = word.slice('--input='.length)
    else if (word === '--hostname' || word.startsWith('--hostname=')) {
      const named = word === '--hostname' ? raw[++at] ?? '' : word.slice('--hostname='.length)
      if (!/^[a-z0-9.-]+(?::\d+)?$/i.test(named)) return null
      host = `${named}/`
    } else if (GH_API_SHOWS.has(word)) at++
    else if (/^--(?:header|jq|template)=/.test(word) || /^-[Hqt]\S/.test(word) || GH_API_FLAGS.has(word)) continue
    else if (word.startsWith('-')) return null
    else if (endpoint === null) endpoint = word
    else return null
    if (field !== null) {
      const key = field.split('=')[0] ?? ''
      // A key that is an expansion may be `event`, and two different events leave gh to choose: neither can be told.
      if (key === 'event' || key.includes('$')) {
        const said = key === 'event' ? field.slice(key.length + 1) : '$'
        event = event === null || event === said ? said : '$'
      }
      // `-F body=@file`: the text is in a file.
      if (/^(?:-F|--field)/.test(word) && field.slice(key.length).startsWith('=@')) input = field.slice(key.length + 2)
    }
  }
  if (method !== null && method.toUpperCase() !== 'POST') return null
  const match = endpoints.exec(endpoint ?? '')
  return match && { host, endpoint: endpoint ?? '', match, event, input }
}

/** A `gh api` write as a review comment on the repository its endpoint names, or null. */
function reviewCommentOf(raw: string[]): Omit<Comment, 'cwd'> | null {
  const read = commentOf(raw, REVIEW_ENDPOINT)
  if (read === null) return null
  const repo = `${read.host}${read.match[1]}/${read.match[2]}`.toLowerCase()
  if (repoNamed(repo) === null) return null
  return { repo, endpoint: read.endpoint, review: read.match[3] === 'reviews' ? { event: read.event, input: read.input } : null }
}

/** The options of `gh pr merge`, `ready` and `review` that take the next word as their value. */
const GH_ON_PR_VALUES = /^(?:-[A-Za-z]*[AbFtR]|--(?:author-email|body|body-file|subject|match-head-commit|repo))$/

/** The page of the pull request a gh command is about: its repository, which counts more than `--repo`. */
const ghPageOf = (argv: string[]): string | null =>
  argv.map((word, i) => (GH_ON_PR_VALUES.test(argv[i - 1] ?? '') ? null : /^(https:\/\/[^/]+\/[^/]+\/[^/]+)\/pull\/\d+/.exec(word)?.[1])).find(Boolean) ?? null

/** The `-R`/`--repo` a gh command names, or null. */
function ghRepoOf(argv: string[]): string | null {
  let repo: string | null = null
  for (let at = 1; at < argv.length; at++) {
    const word = argv[at] ?? ''
    if (word === '-R' || word === '--repo') repo = argv[at + 1] ?? null
    else if (word.startsWith('--repo=')) repo = word.slice('--repo='.length)
    else if (/^-R\S+$/.test(word)) repo = word.slice(2).replace(/^=/, '')
  }
  return repo
}

/** One `gh …` command: the pull request it opens (with its `-R`/`--repo`), or that it writes where the guard cannot read. */
function readGh(argv: string[]): GhRead {
  if (program(argv[0]) === 'glab') return readGlab(argv)
  const positional: string[] = []
  for (let at = 1; at < argv.length && positional.length < 2; at++) {
    const word = argv[at] ?? ''
    if (word === '-R' || word === '--repo') at++
    else if (!word.startsWith('-')) positional.push(word)
  }
  const [command = '', sub = ''] = positional
  // Which repository a merge or a ready names (#327): a station's rules apply only to a held run's own repository.
  if (command === 'pr' && sub === 'ready') return { ready: { repo: ghPageOf(argv) ?? ghRepoOf(argv) } }
  if (command === 'pr' && sub === 'merge') return { merge: { repo: ghPageOf(argv) ?? ghRepoOf(argv) } }
  if (command === 'pr' && sub === 'review' && argv.some(word => /^(?:--approve(?:=true)?$|-[cr]*a)/.test(word))) return { approval: { repo: ghPageOf(argv) ?? ghRepoOf(argv) } }
  if (command === 'pr' && (sub === 'create' || sub === 'new')) {
    let repo: string | null = null
    for (let at = 1; at < argv.length; at++) {
      const word = argv[at] ?? ''
      if (word === '-R' || word === '--repo') repo = argv[at + 1] ?? null
      else if (word.startsWith('--repo=')) repo = word.slice('--repo='.length)
      else if (/^-R\S+$/.test(word)) repo = word.slice(2).replace(/^=/, '')
      if (GH_PR_VALUES.has(word)) at++
    }
    return { pr: { repo } }
  }
  if (command === 'api') {
    // A read is no -X/--method other than GET and no -f/-F/--field/--raw-field/--input (withoutGhApiReads' rule).
    const isWrite = !apiReads(argv.slice(argv.indexOf('api') + 1))
    // A review comment names its repository in its endpoint: judged as a `gh pr create --repo` is (run 3240).
    const comment = isWrite ? reviewCommentOf(argv.slice(argv.indexOf('api') + 1)) : null
    if (comment !== null) return { comment }
    const reachesCode = argv.some(word => /pulls|\/git\/|\/contents\/|\/merges|\/forks|graphql|createpullrequest|mutation/i.test(word))
    // A write through the API always counts as one, however it is spelled (#327: "api" as gh's word is push-like, a
    // later "api" in the line is not, so a quoted or unusual spelling must not slip through as harmless).
    return isWrite && reachesCode ? { isUnreadable: true, isWrite: true } : {}
  }
  if (command === 'repo' && sub === 'create' && argv.includes('--push')) return { isUnreadable: true }
  // Not one of gh's own commands: an alias or an extension, looked into before the command runs.
  if (command !== '' && !GH_BUILTIN.has(command)) return { other: command }
  return {}
}

/** A script a simple command runs, if any: a file it executes, an npm-like script, or a make target. */
function scriptOf(argv: string[], cwd: string | null, isLost: boolean): Check | null {
  const name = program(argv[0])
  const first = argv[0] ?? ''
  if (first.includes('/') && !['git', 'gh', 'glab'].includes(name)) return { kind: 'file', cwd, path: first, isLost }
  // `deno run x.ts`, `bun run x.ts`, `npx tsx x.ts`, `pnpm dlx tsx x.ts`, `bunx tsx x.ts`: the file after the runner.
  if (['deno', 'npx', 'bunx'].includes(name) || (name === 'pnpm' && argv[1] === 'dlx') || (name === 'bun' && /\.(?:[cm]?[jt]sx?)$/.test(argv[2] ?? ''))) {
    const file = argv.slice(1).find(word => /\.(?:[cm]?[jt]sx?|sh|py|rb|pl)$/.test(word))
    if (file) return { kind: 'file', cwd, path: file, isLost }
    if (name !== 'bun') return null
  }
  if (SCRIPT_RUNNERS.has(name)) {
    const args = argv.slice(1)
    if (args.some(word => word === '-c' || word === '-e' || word === '--eval' || word === '-p')) return null
    const file = args.find(word => !word.startsWith('-'))
    return file ? { kind: 'file', cwd, path: file, isLost } : null
  }
  if (PACKAGE_MANAGERS.has(name)) {
    // `npm --prefix <dir>`, `npm -C <dir>`, `pnpm -C <dir>`, `yarn --cwd <dir>`: the scripts of that folder.
    let here = cwd
    const rest: string[] = []
    for (let at = 1; at < argv.length; at++) {
      const word = argv[at] ?? ''
      if (['--prefix', '-C', '--cwd', '--dir'].includes(word)) here = joined(here, argv[++at] ?? '.')
      else if (/^--(?:prefix|cwd|dir)=/.test(word)) here = joined(here, word.replace(/^--\w+=/, ''))
      else if (!word.startsWith('-')) rest.push(word)
    }
    const [verb = '', next = ''] = rest
    // A workspace's or a filter's scripts live in another package.json: the guard cannot tell which.
    if (verb === 'workspace' || verb === 'workspaces' || argv.some(word => /^--(?:filter|workspace|ws)/.test(word) || word === '-r' || word === '--recursive')) return { kind: 'npm', cwd: here, name: '*', isLost: true }
    if (verb === 'run' || verb === 'run-script') return next ? { kind: 'npm', cwd: here, name: next, isLost } : null
    // `npm version` runs preversion, version and postversion; installing runs the package's own lifecycle scripts.
    if (verb === 'version') return { kind: 'npm', cwd: here, name: 'version', isLost }
    if (['install', 'i', 'ci', 'add'].includes(verb) || verb === '') return { kind: 'npm', cwd: here, name: 'install', isLost }
    if (name === 'npm') return NPM_SHORTHANDS.has(verb) ? { kind: 'npm', cwd: here, name: verb === 't' ? 'test' : verb, isLost } : null
    // pnpm, yarn and bun run a package script by its bare name too (`pnpm deploy`, `yarn release`).
    return verb && !['remove', 'exec', 'dlx', 'x', 'create', 'init', 'why', 'list', 'ls', 'outdated', 'audit', 'info'].includes(verb)
      ? { kind: 'npm', cwd: here, name: verb, isLost }
      : null
  }
  if (name === 'make' || name === 'gmake') {
    let here = cwd
    let file: string | null = null
    let target: string | null = null
    for (let at = 1; at < argv.length; at++) {
      const word = argv[at] ?? ''
      if (word === '-C' || word === '--directory') here = joined(here, argv[++at] ?? '.')
      else if (word.startsWith('--directory=')) here = joined(here, word.slice('--directory='.length))
      else if (word === '-f' || word === '--file' || word === '--makefile') file = argv[++at] ?? null
      else if (/^--(?:file|makefile)=/.test(word)) file = word.replace(/^--\w+=/, '')
      else if (!word.startsWith('-') && !word.includes('=') && target === null) target = word
    }
    return { kind: 'make', cwd: here, target, isLost, file }
  }
  return null
}

/**
 * The pushes and pull requests a shell command would make, each with the folder it runs in. The command is split as
 * the shell splits it (simpleCommands) and each simple command read past `!`, `if`/`then`/`do`, assignments and
 * runners (`command`, `env`, `exec`, `nohup`, `time`), following `cd`/`pushd`, `git -C <dir>` and `--git-dir`, and
 * `gh`'s `-R`/`--repo` (or `GH_REPO`, exported or set before that `gh`); here-documents' bodies are text when only
 * read. `null` when a push-like command does something the guard cannot attribute with confidence: a substitution, a
 * subshell, a shell or interpreter, a wrapper (`timeout`, `xargs`, `nice`, `env -u`), git configuration or `GIT_*`
 * variables that change where it goes, a remote changed in the same command, a write through `gh api` (except a review
 * comment whose endpoint names its repository, read into `comments`), or a push after `popd` or after a `cd` that may
 * not have happened. The caller refuses rather than guesses.
 */
export function targetsOf(full: string): Target[] | null {
  return readCommand(full)?.targets ?? null
}

/**
 * The command as the guard reads it (targetsOf's rules), plus what may push without saying so (`checks`, for
 * resolve.ts). A command with nothing push-like in it is never refused here: what cannot be read in it only ends the
 * reading, with the checks found so far.
 */
export function readCommand(full: string): Reading | null {
  // Push-like is decided on the command without its here-documents' bodies (#144): a python3 script's `list.push(x)` or
  // a pull request's description is text. A body that is run and pushes cannot be followed.
  const { text: command, runsPush, writesPush, movesRemotes } = stripHeredocs(full)
  if (runsPush) return null
  const pushLike = isPushLike(command)
  const checks: Check[] = []
  const targets: Target[] = []
  // What cannot be read is refused when it pushes, or when a shell function or eval wraps git or gh: a function body
  // (`f(){ git "$1"sh …; }; f pu`) or an eval may hide a push without saying "push".
  const hidesGit = /(?:\b[A-Za-z_][\w-]*\s*\(\s*\)\s*\{|\bfunction\s+[A-Za-z_]|\beval\b)[\s\S]*\b(?:git|gh|glab)\b|\b(?:git|gh|glab)\b[\s\S]*\beval\b/.test(command)
  // A script that pushes, written here: what cannot be read may run it.
  const mayRunIt = writesPush && RUNS_A_FILE.test(command)
  const programs: string[] = []
  const merges: Merge[] = []
  const readies: Merge[] = []
  const approvals: Merge[] = []
  const comments: Comment[] = []
  const unreadable = (): Reading | null => (pushLike || hidesGit || mayRunIt ? null : { targets: [], checks, programs, pushLike, merges: [], makesReady: false, readies: [], approvals: [], comments: [] })
  if ((pushLike || mayRunIt) && /\$\(|`|<\(|>\(/.test(command)) return null
  const simple = simpleCommands(command)
  if (simple === null) return unreadable()
  let cwd: string | null = null
  let isLost = false
  let isTainted = movesRemotes
  let ghRepo: string | null = null
  let ghRepoUnset = false
  let ghAliasChanged = false
  let ghHostSet = false
  let makesReady = false
  let feedsPush = false
  let sawGit = false
  let gitCwd: string | null = null
  let depth = 0
  for (const one of simple) {
    if (one.hasParen) return unreadable()
    const { argv, keywords, assigns, exports } = commandWords(one.words)
    for (const word of keywords) {
      if (['if', 'while', 'until', 'for', 'select', 'case'].includes(word)) depth++
      if (['fi', 'done', 'esac'].includes(word)) depth = Math.max(0, depth - 1)
    }
    for (const [name] of [...assigns, ...exports]) if (isRiskyGitVar(name)) isTainted = true
    for (const [name, value] of exports) if (name === 'GH_REPO') ghRepo = value
    // GH_HOST sends gh to another host, where `<owner>/<name>` is not the repository it reads as. glab has more of them.
    if ([...assigns, ...exports].some(([name]) => /^(?:GH_HOST|GL_HOST|GITLAB_(?:HOST|URI|API_HOST|SUBFOLDER|REPO|HEAD_REPO)|GLAB_REMOTE_ALIAS)$/.test(name))) ghHostSet = true
    // `GH_REPO=x gh …` sets it for that gh only; a bare `GH_REPO=x;` is not exported, so gh never sees it.
    const prefixGhRepo = assigns.find(([name]) => name === 'GH_REPO')?.[1] ?? null
    if (argv.length === 0) continue
    const name = program(argv[0])
    if (argv[0]) programs.push(argv[0])
    if (name === 'unset' && argv.includes('GH_REPO')) {
      ghRepo = null
      ghRepoUnset = true
    }
    if (name === 'cd' || name === 'pushd') {
      const to = argv.slice(1).find(word => !/^-[LPe@]+$/.test(word) && word !== '--')
      const mayNotRun = depth > 0 || one.before === '||' || one.before === '|' || one.after === '|' || one.after === '&'
      if (mayNotRun || to === '-' || (to !== undefined && /^[+-]\d+$/.test(to)) || (name === 'pushd' && to === undefined)) isLost = true
      else cwd = joined(cwd, to ?? '~')
      continue
    }
    if (name === 'popd') {
      isLost = true
      continue
    }
    // An expansion as the program or as git's or gh's command word (`git ${x}sh`): what runs cannot be read.
    if (/\$/.test(argv[0] ?? '') || (PROGRAMS.has(name) && /\$/.test(firstWordOf(argv) ?? ''))) return pushLike || writesPush || /\b(?:git|gh|glab)\b/.test(command) ? null : unreadable()
    if (!PROGRAMS.has(name) && !INERT.has(name) && one.words.slice(1).some(word => scriptPushes(word))) feedsPush = true
    if (INERT.has(name) && one.words.slice(1).some(word => scriptPushes(word))) feedsPush = true
    if ((name === 'gh' || name === 'glab') && (argv[1] === 'alias' && ['set', 'import', 'delete'].includes(argv[2] ?? ''))) ghAliasChanged = true
    if (name === 'git') {
      sawGit = true
      gitCwd = gitCwd ?? cwd
      const read = readGit(argv, cwd)
      if (read.isUnreadable) return unreadable()
      if (read.changesRemotes) isTainted = true
      if (read.alias) checks.push({ kind: 'git-alias', ...read.alias, isLost })
      if (read.push) {
        if (isLost) return unreadable()
        const target: Target = { kind: 'push', ...read.push }
        if (read.spec) PUSH_SPECS.set(target, read.spec)
        targets.push(target)
      }
      continue
    }
    if (name === 'gh' || name === 'glab') {
      const read = readGh(argv)
      if (read.isWrite) return null
      if (read.isUnreadable) return unreadable()
      if (read.ready) makesReady = true
      if ((read.ready || read.pr || read.merge || read.approval) && (isLost || ghHostSet)) return unreadable()
      // GH_REPO is gh's alone.
      const at = (named: Named): Merge => (named.cli ? { cwd, ...named } : { cwd, repo: named.repo ?? prefixGhRepo ?? ghRepo })
      if (read.ready) readies.push(at(read.ready))
      if (read.other) checks.push({ kind: 'gh', name: read.other, ...(name === 'glab' && { cli: 'glab' as const }) })
      if (read.push !== undefined) {
        const target: Target = { kind: 'push', cwd, remote: null, cli: 'glab' }
        PUSH_SPECS.set(target, { refs: read.push === '' ? [] : [read.push], isPlain: true })
        targets.push(target)
      }
      if (read.pr) targets.push({ kind: 'pr', ...at(read.pr), ...(ghRepoUnset && !read.pr.cli ? { ghRepoUnset: true } : {}) })
      if (read.merge) merges.push(at(read.merge))
      if (read.approval) approvals.push(at(read.approval))
      if (read.comment) {
        // Its repository is in its endpoint; only a review's --input file is read from the folder it runs in.
        if (ghHostSet || (isLost && (read.comment.review?.input ?? read.comment.input) != null)) return unreadable()
        comments.push({ cwd, ...read.comment })
      }
      continue
    }
    if (INERT.has(name)) continue
    const script = scriptOf(argv, cwd, isLost)
    if (script) checks.push(script)
    // A shell or interpreter running push-like text, or reading it from a pipe.
    const runsText = name === 'eval' || name === 'source' || name === '.' || one.before === '|' || one.words.some(word => isPushLike(word))
    if (INTERPRETERS.has(name) && runsText) return unreadable()
    // A wrapper around git or gh (`timeout 60 git push`, `xargs git push`, `nice`, `sudo`, `env -u X git push`).
    // Read as one line, so `pr create` (two words) is seen too.
    if (argv.slice(1).some(word => PROGRAMS.has(program(word))) && isPushLike(argv.join(' '))) return unreadable()
  }
  // A remote, git's configuration (an alias included) or a GIT_* variable changed in the same command: the push, or the
  // alias it then runs, may not go where it reads.
  if (isTainted && (targets.length > 0 || checks.some(check => check.kind === 'git-alias'))) return null
  // A gh alias set or imported in the same command, then used: it cannot be read before it exists.
  if (ghAliasChanged && checks.some(check => check.kind === 'gh')) return null
  // Text that pushes handed to a program that is not git push or gh pr create (`npm pkg set scripts.x="git push …"`,
  // `echo 'git push …' > d.sh`) in a command that then runs a script: what the script will say cannot be read now.
  if (pushLike && feedsPush && checks.some(check => check.kind === 'file' || check.kind === 'npm' || check.kind === 'make')) return null
  // The same for a script a here-document writes, when it is the one that runs (`cat > d.sh <<'EOF' … EOF; sh d.sh`).
  const isWrittenHere = (check: Check): boolean => {
    if (check.kind === 'npm') return /package\.json/.test(command)
    if (check.kind === 'make') return /makefile|\.mk\b/i.test(command)
    return check.kind === 'file' && command.split(program(check.path)).length > 2
  }
  if (writesPush && checks.some(isWrittenHere)) return null
  // Any git command runs the repository's hooks (pre-commit, pre-push): resolve.ts reads them.
  if (sawGit) checks.push({ kind: 'hooks', cwd: gitCwd, isLost })
  return { targets, checks, programs, pushLike: pushLike || writesPush, merges, makesReady, readies, approvals, comments }
}
