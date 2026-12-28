// What the repository guard decides about one command while a run is held, and how it says no.
//
// guard.ts reads the command, resolve.ts finds which repository it reaches, claims.ts knows who holds what. A station's
// worker pushes and opens pull requests only in the repositories of its brief; any other agent of the session reaches
// anything but those. With no run held everything goes through.

import type { EngineInterface } from 'claude-code'

import type { CodebookClaim } from '../../types'
import { ageOf, carriesKey, defaultBranchesOf, leaseOf, mayReach, ownedOf, readCommand, repoNamed, toldApart } from './guard'
import type { Comment, Lease, Merge, Reading, Target } from './guard'
import { actionIn } from './glab.ts'
import { checkOne, checkShellWords, inputText, ownPushOf, pushedFrom, reaches, reviewEventOf, shellState } from './resolve'
import type { ShellEnv } from './resolve'

/** Whether every repository a push reaches is a held run's, and the push is that run's own (ownPushOf). */
export async function isOwnPush($: EngineInterface, held: CodebookClaim[], target: Target): Promise<boolean> {
  if (target.kind !== 'push' || held.length === 0) return false
  const found = await reaches($, target, (await shellState($)).env)
  if (!Array.isArray(found) || found.length === 0) return false
  for (const repo of found) if ((await ownPushOf($, held, target, repo)) === null) return false
  return true
}

/** A push or a pull request, as a refusal says it. */
const saidOf = (target: Target): string => (target.kind === 'push' ? `git push to ${target.remote ?? 'the branch\'s default remote'}` : target.cli === 'glab' ? 'glab mr create' : 'gh pr create')

/** Who holds a run, as a refusal says it: "agent worker-1" or "the main conversation". */
const holderOf = (one: CodebookClaim): string => (one.agentId ? `agent ${one.agentId}` : 'the main conversation')

/** When a run's lease lapses, as a refusal says it (#173). */
const lapsesOf = (one: CodebookClaim): string => (one.expiresAt !== undefined ? `its lease lapses at ${new Date(one.expiresAt).toISOString()}` : 'its lease lapses')

/**
 * Each held run as a refusal names it (#145, #173): "run 811 on acme/payments, held by agent worker-1 (story SD-167,
 * branch codex/SD-167-x, lease until …)" or "… by the main conversation". The repositories are the ones it holds
 * against other loops (ownedOf): a read-only run holds none.
 */
function holdersOf(claims: CodebookClaim[], now?: number): string {
  return claims
    .map(one => {
      const owned = ownedOf(one)
      // How old the hold is (#327): a hold recorded long ago, with no lease, is the first thing to question.
      const age = now !== undefined && one.claimedAt !== undefined ? `, held here for ${ageOf(one.claimedAt, now)}` : ''
      const about = [one.key ? `story ${one.key}` : null, one.branch ? `branch ${one.branch}` : null, one.expiresAt !== undefined ? `lease until ${new Date(one.expiresAt).toISOString()}` : null, one.writesCode === false ? 'read-only' : null].filter(Boolean)
      return `run ${one.run} on ${owned.length > 0 ? owned.join(', ') : one.writesCode === false ? 'no repository (a read-only run holds none)' : 'no repository'}, held by ${holderOf(one)}${about.length > 0 ? ` (${about.join(', ')})` : ''}${age}`
    })
    .join('; ')
}

/** The story branch a worker's runs push (#173): its declared or brief branch, else any branch carrying its key. */
function storyBranchOf(claims: CodebookClaim[]): string {
  const named = claims.map(one => one.branch ?? (one.key ? `a branch carrying ${one.key}` : null)).filter(Boolean)
  return named.length > 0 ? named.join(' or ') : 'your story branch'
}

/** The branch a push sends, as a bystander's refusal says it (#173): " This push sends branch codex/SD-167-x.", or nothing when it cannot be told. */
async function branchSaid($: EngineInterface, target: Target): Promise<string> {
  if (target.kind !== 'push') return ''
  const pushed = await pushedFrom($, target)
  return pushed.kind === 'branches' && pushed.branches.length > 0 ? ` This push sends branch ${pushed.branches.join(', ')}.` : pushed.kind === 'forced' ? ' This push is a force push, a deletion or more than a plain push.' : ''
}

/**
 * The refusal every loop gets in a repository any live claim lists (#173, manager's decision): a force, a deletion or
 * more than a plain push of branches; a push whose branches the guard cannot tell; the default branch. Otherwise the
 * branches the push updates. `runs` are the runs named as worked here; `own` the pushing loop's claims (none for a
 * loop that holds no run).
 */
async function protectedRefusal($: EngineInterface, held: CodebookClaim[], runs: number[], own: CodebookClaim[], target: Target, repo: string): Promise<string | { kind: 'branches'; branches: string[] }> {
  const what = saidOf(target)
  const yours = `Push your story branch (${storyBranchOf(own)}) plainly, without --force; the factory merges.`
  const pushed = await pushedFrom($, target)
  if (pushed.kind === 'forced') return `CodeBook: ${what} reaches ${repo} as a force push, a deletion or more than a plain push of branches (--force, --force-with-lease, +branch, --delete, --tags, --all, --mirror), which the guard always refuses while CodeBook run ${runs.join(', ')} is worked here. ${yours}`
  if (pushed.kind === 'unknown') return `CodeBook: ${what} reaches ${repo}, and the guard cannot tell which branches it updates (a wildcard, a destination such as tags/… or HEAD, HEAD on a detached checkout, or push.default / remote.<name>.push configuration), so it was not run while CodeBook run ${runs.join(', ')} is worked here. Name the branch: git -C <worktree> push <remote> <branch>. ${yours}`
  const defaults = defaultBranchesOf(held.filter(one => one.repos.includes(repo)), repo)
  const main = pushed.branches.find(branch => defaults.includes(branch))
  if (main !== undefined) return `CodeBook: ${what} would update the default branch ${main} of ${repo}, which the guard always refuses while CodeBook run ${runs.join(', ')} is worked here. ${yours}`
  return pushed
}

/**
 * Why a worker's push to `repo`, one of its own repositories, is refused (#173), or null when it goes through: a force,
 * a deletion or more than a plain push of branches; what the guard cannot tell; the default branch; another story's
 * branch in a repository another loop's write-capable run holds.
 */
async function workerPushRefusal($: EngineInterface, held: CodebookClaim[], runs: number[], target: Target, repo: string): Promise<string | null> {
  const own = held.filter(one => runs.includes(one.run))
  const what = saidOf(target)
  const kept = await protectedRefusal($, held, runs, own, target, repo)
  if (typeof kept === 'string') return kept
  const pushed = kept
  const others = held.filter(one => !runs.includes(one.run) && ownedOf(one).includes(repo))
  if (others.length === 0) return null
  const foreign = pushed.branches.find(branch => !own.some(one => one.branch === branch || carriesKey(branch, one.key)))
  if (foreign === undefined) return null
  const blocking = others.filter(one => one.branch === foreign || carriesKey(foreign, one.key))
  const named = blocking.length > 0 ? blocking : others
  const holders = named.map(one => `${one.run} (${[one.key ? `story ${one.key}` : null, one.branch ? `branch ${one.branch}` : null, `held by ${holderOf(one)}`].filter(Boolean).join(', ')})`).join(', ')
  const releases = named.map(one => `run ${one.run} finishes with complete_work, ${lapsesOf(one)}, or run ${one.run}'s own ${one.agentId ? 'agent' : 'holder'} makes this push`).join('; or ')
  const mine = own.map(one => `${one.run}${one.key ? ` (story ${one.key})` : ''}`).join(', ')
  return `CodeBook: ${what} reaches ${repo} on branch ${foreign}, which CodeBook run ${holders} works on in this session. Your run ${mine} does not own that branch. Releases when ${releases}. Your own story branch (${storyBranchOf(own)}), pushed plainly, is not blocked by other runs. Retrying the same command changes nothing.`
}

/** What a loop refused a held run's repository can do about it (#145). */
const WAYS_OUT = 'Ways out: the holder finishes the run with complete_work, or its lease lapses, or the holder makes this push itself (the main conversation, when it holds the run). The run\'s declared branch, pushed from its declared worktree, goes through from any loop. Your own story branch (one carrying your run\'s story key), pushed by the loop that holds your run, is not blocked by other runs. Retrying the same command changes nothing.'

/** What to do instead of a command the guard cannot read (#145): one push, pull request or merge per command. */
const ONE_AT_A_TIME = 'The guard cannot read `for` or `while` loops, `$(…)` or backtick substitutions, subshells, or wrappers such as timeout and xargs: run each merge, each push and each pull request as its own command.'

/** How to post a review comment the guard can read (run 3240), said when a `gh api` call could not be read. */
const GH_API = /\bgh\b[^\n;&|]*\bapi\b/
const GLAB = /\bglab\b/
const REVIEW_COMMENTS = 'Post a review comment as its own command, naming the repository in its endpoint: gh api repos/<owner/name>/pulls/<n>/comments -f body=… -f commit_id=… -f path=… -F line=…. A body with backticks or $(…) goes in a JSON file, sent with --input <file.json>.'
const GLAB_COMMENTS = 'Post a comment as its own command: glab mr note <n> --repo https://<host>/<group>/<name> -m …, or on a line glab api --hostname <host> projects/<group%2Fname>/merge_requests/<n>/discussions with its fields or --input <file.json>. No line of it may be a command of GitLab that merges, approves or makes ready.'

/** A worker's runs, with the branch and worktree each declared (#145): where its own pushes go through. */
function declaredOf(claims: CodebookClaim[]): string {
  return claims
    .map(one => one.branch && one.worktree
      ? `Run ${one.run}'s declared branch is ${one.branch} in ${one.worktree}.`
      : `Run ${one.run} has no declared ${one.worktree ? 'branch' : one.branch ? 'worktree' : 'branch or worktree'} yet: call declare_work with them.`)
    .join(' ')
}

/**
 * Why a worker's `gh pr merge`, `gh pr ready` or approval falls under its station's rules (#327), or null when it does not: each
 * one is judged by the repository it reaches (its --repo, GH_REPO, else the folder's own, as gh decides it). In one of
 * the worker's runs' repositories, or where the guard cannot tell, the station's rule holds; in any other repository
 * (one no held run works on) it is not the station's business.
 */
async function stationRule($: EngineInterface, lease: Extract<Lease, { kind: 'worker' }>, all: Merge[], env: ShellEnv): Promise<string | null> {
  for (const one of all) {
    const found = await reaches($, { kind: 'pr', ...one }, env)
    const unknown = `The guard cannot tell which repository it reaches; name it with --repo ${one.cli ? 'https://<host>/<group>/<name>' : '<owner/name>'}.`
    if (!Array.isArray(found)) return unknown
    for (const repo of found) {
      if (repo === null) return unknown
      if (lease.allowed.includes(repo)) return `It reaches ${repo}, which this run works on.`
    }
  }
  return null
}

/**
 * Why a review comment posted through `gh api` is refused, or null when it may be posted (run 3240): it is judged by the
 * repository its endpoint names, as `gh pr create --repo` is. A worker posts on its runs' repositories only, and there a
 * review may not approve (an approval counts toward merging, which is the factory's at Done); a loop holding no run
 * posts anywhere but on a held run's repository.
 */
async function commentRefusal($: EngineInterface, lease: Exclude<Lease, { kind: 'free' }>, held: CodebookClaim[], comment: Comment, now: number): Promise<string | null> {
  const runs = lease.runs.join(', ')
  const what = comment.review ? 'a pull request review' : 'a review comment'
  const api = `${comment.cli ?? 'gh'} api ${comment.endpoint}`
  if (!mayReach(lease, comment.repo)) {
    if (lease.kind === 'bystander') {
      const blocking = held.filter(one => ownedOf(one).includes(comment.repo))
      return `CodeBook: ${api} posts ${what} on ${comment.repo}, which CodeBook run ${blocking.map(one => one.run).join(', ')} works on in this session. This loop holds no run of its own; only that run's worker posts there while it is held. Held: ${holdersOf(blocking, now)}.`
    }
    const may = lease.allowed.length > 0 ? lease.allowed.join(', ') : 'no repository (its brief names none)'
    return `CodeBook: ${api} posts ${what} on ${comment.repo}. While CodeBook run ${runs} is worked here, review comments go only on the pull requests of ${may}.`
  }
  if (lease.kind === 'worker' && comment.input !== undefined) {
    const text = await inputText($, comment.cwd, comment.input)
    const action = text === null ? null : actionIn(text)
    if (text === null || action) return `CodeBook: the repository guard did not run this while CodeBook run ${runs} is worked here: ${action ? `the comment has the line /${action}, which GitLab carries out on ${comment.repo}` : `it cannot read ${comment.input}, where this comment's text comes from`}. The factory merges at Done.`
  }
  if (lease.kind !== 'worker' || comment.review === null) return null
  // The event its fields give (null: none), and its --input file's ('' when the file gives none, null when unreadable).
  const said: Array<string | null> = []
  if (comment.review.event !== null) said.push(comment.review.event)
  if (comment.review.input !== null) said.push(await reviewEventOf($, comment.cwd, comment.review.input))
  if (said.some(event => event !== null && event.toUpperCase() === 'APPROVE')) {
    return `CodeBook: the repository guard did not run this while CodeBook run ${runs} is worked here: this review approves a pull request of ${comment.repo}, and an approval counts toward merging, which the factory does at Done. Post it with event COMMENT or REQUEST_CHANGES.`
  }
  if (said.some(event => event === null || !/^(?:COMMENT|REQUEST_CHANGES)?$/i.test(event))) {
    return `CodeBook: the repository guard did not run this while CodeBook run ${runs} is worked here: it cannot tell whether this review approves a pull request of ${comment.repo}. Give its event plainly, as -f event=COMMENT or in a JSON file named with --input <file>.`
  }
  return null
}

/**
 * The guard's judgement of one command while runs are held, or null when it may run. A station's own rules (drafts
 * only, no merge) apply to a held run's own repositories only (#327): a merge in a repository no held run works on
 * is not refused for a station reason.
 */
export async function guardRefusal($: EngineInterface, command: string, agentId: string | undefined, held: CodebookClaim[], now: number): Promise<{ deny: string } | null> {
  const lease = leaseOf(held, agentId, now)
  if (lease.kind === 'free') return null
  const reading = readCommand(command)
  const runs = lease.runs.join(', ')
  if (reading === null) {
    return { deny: `CodeBook: the repository guard cannot tell where this command pushes or opens a pull request, so it was not run while CodeBook run ${runs} is worked here (${holdersOf(held, now)}). Run the push on its own, plainly: git -C <checkout> push <remote> <branch>, and open the pull request with ${GLAB.test(command) ? 'glab mr create --draft --repo https://<host>/<group>/<name>' : 'gh pr create --repo <owner/name>'}.${GLAB.test(command) ? ` ${GLAB_COMMENTS}` : GH_API.test(command) ? ` ${REVIEW_COMMENTS}` : ''} ${ONE_AT_A_TIME}` }
  }
  const say = (why: string) => ({ deny: `CodeBook: the repository guard did not run this while CodeBook run ${runs} is worked here: ${why}` })
  // The person's own shell aliases and functions (`gp` for `git push fork`), probed once every ten minutes.
  const shell = await shellState($)
  if (lease.kind === 'worker') {
    const own = held.filter(one => lease.runs.includes(one.run))
    const kept = await stationRule($, lease, [...reading.merges, ...reading.readies], shell.env)
    const draft = reading.readies.some(one => one.cli) ? ' At GitLab a draft is a title that begins with "Draft:".' : ''
    if (kept !== null) return say(`Station workers keep pull requests as drafts.${draft} The factory merges them at Done. ${kept} Held: ${holdersOf(own, now)}.`)
    const approved = await stationRule($, lease, reading.approvals, shell.env)
    if (approved !== null) return say(`Station workers approve no pull request of their factory: an approval counts toward merging, which the factory does at Done. ${approved} Held: ${holdersOf(own, now)}.`)
  }
  const ownWords = await checkShellWords($, reading.programs, shell)
  if (ownWords) return say(ownWords.deny)
  // What may push without saying so: an alias, an extension, a script, a make target, the hooks (resolve.ts).
  for (const check of reading.checks) {
    const refused = await checkOne($, check, reading.pushLike)
    if (refused) return say(refused.deny)
  }
  const targets = reading.targets
  if (targets.length > 0 && !shell.ok) return say("the guard could not read this session's shell (its GH_REPO and GIT_* settings) in time, so it cannot tell where this goes. Try again; if it keeps failing, check that your shell starts without waiting for input.")
  const env = shell.env
  for (const target of targets) {
    const found = await reaches($, target, env)
    if (!Array.isArray(found)) return { deny: `CodeBook: the repository guard did not run this while CodeBook run ${runs} is worked here: ${found.deny}` }
    for (const reached of found) {
      const repo = lease.kind === 'bystander' ? toldApart(held, reached) : reached
      if (mayReach(lease, repo)) {
        if (target.kind !== 'push' || repo === null) continue
        if (lease.kind === 'bystander') {
          // Any loop, in any repository a live claim lists (read-only runs' included): never the default branch, never
          // forced (#173, manager's decision). A repository no live claim mentions stays the loop's own business.
          const listing = held.filter(one => one.repos.includes(repo))
          if (listing.length === 0) continue
          const kept = await protectedRefusal($, held, listing.map(one => one.run), [], target, repo)
          if (typeof kept === 'string') return { deny: kept }
          continue
        }
        if (lease.kind !== 'worker') continue
        // A worker's push in its own repositories (#173): never the default branch, never forced, and in a repository
        // another loop's write-capable run holds, only its own story's branches (its declared one, or one carrying its key).
        const refused = await workerPushRefusal($, held, lease.runs, target, repo)
        if (refused) return { deny: refused }
        continue
      }
      // A held run's own push (#142): its declared branch from its declared worktree, whichever loop makes it.
      if ((await ownPushOf($, held, target, repo)) !== null) continue
      const what = saidOf(target)
      const where = repo ?? 'a repository the guard could not tell'
      if (lease.kind === 'bystander') {
        const blocking = repo === null ? held : held.filter(one => ownedOf(one).includes(repo))
        return { deny: repo === null
          ? `CodeBook: ${what} reaches ${where}, and CodeBook run ${runs} is worked in this session on ${lease.held.join(', ')}, so the guard cannot tell it is not one of those. Push with an address or remote it can read, plainly: git -C <checkout> push <remote> <branch>. Held: ${holdersOf(blocking, now)}.`
          : `CodeBook: ${what} reaches ${where}, which CodeBook run ${blocking.map(one => one.run).join(', ')} works on in this session.${await branchSaid($, target)} This loop holds no run of its own. Only that run's worker (the agent that claimed it) pushes there while it is held; any other repository is not the guard's. Held: ${holdersOf(blocking, now)}. ${WAYS_OUT}` }
      }
      const may = lease.allowed.length > 0 ? lease.allowed.join(', ') : 'no repository (its brief names none)'
      const own = held.filter(one => lease.runs.includes(one.run))
      return { deny: `CodeBook: ${what} reaches ${where}. While CodeBook run ${runs} is worked here, the factory allows ${may}. ${declaredOf(own)}` }
    }
  }
  for (const comment of reading.comments) {
    const repo = comment.cli ? comment.repo : repoNamed(comment.repo, env.get('GH_HOST')) ?? comment.repo
    const refused = await commentRefusal($, lease, held, { ...comment, repo }, now)
    if (refused !== null) return { deny: refused }
  }
  return null
}
