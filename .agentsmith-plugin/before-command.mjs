// The repository guard, as far as it can be kept here. A loop that holds a run may push, open a pull request and comment
// only in the repositories its brief lists, plainly, and never on the default branch; a loop that holds none stays out of
// the repositories the held runs work on. hooks/guard/guard.ts reads the command, as it does in Claude Code. A hook here has no
// computer, so it cannot ask git where a remote goes: a push names its address. It cannot see inside a script either.
import { carriesKey, defaultBranchesOf, leaseOf, mayReach, ownedOf, placeOf, pushSpecOf, pushedOf, readCommand, repoNamed, repoOf, toldApart } from '../hooks/guard/guard.ts'
import { claims, live } from './runs.mjs'

/** Why the command may not run, or null. */
export function refusal(command, loop) {
  const lease = leaseOf(claims, loop)
  if (lease.kind === 'free') return null
  const held = live()
  const own = held.filter(one => one.agentId === loop)
  const repos = lease.kind === 'worker' ? lease.allowed : lease.held
  const repo = repos[0] ?? '<owner>/<name>'
  const place = placeOf(repo)
  const branch = own.find(one => one.branch)?.branch ?? '<your story branch>'
  const how = lease.kind === 'worker'
    ? ` Push plainly: git push https://${place.host}/${place.name}.git ${branch}. Open the pull request with ${/\bglab\b/.test(command) ? `glab mr create --draft --push=false --repo https://${place.host}/${place.name}` : `gh pr create --draft --repo ${repo}`}.`
    : ` The helper that claimed the run pushes there, until it calls complete_work or its claim runs out.`
  const say = why => `While CodeBook run ${lease.runs.join(', ')} is worked here, this was not run: ${why}.${how}`

  const reading = readCommand(command)
  if (reading === null) return say('it cannot be told where the command pushes or opens a pull request')
  if (reading.checks.some(check => check.kind === 'git-alias' || check.kind === 'gh')) return say('it uses a git, gh or glab word that is not their own, and what that does cannot be read')
  if (lease.kind === 'worker' && (reading.merges.length || reading.readies.length)) return say('a station keeps its pull requests as drafts, and the factory merges them')
  if (lease.kind === 'worker' && reading.approvals.length) return say('a station may not approve a pull request of its factory')

  for (const target of reading.targets) {
    const named = target.kind === 'push' ? target.remote : target.repo
    const reached = !named ? null : target.kind === 'push' || target.cli ? repoOf(named) : repoNamed(named)
    if (reached === null) return say(target.kind === 'push' ? 'the push does not name its repository\'s address' : 'the pull request does not name its repository')
    if (lease.kind !== 'worker' && toldApart(held, reached) === null) return say(`it reaches ${reached}, which may be a second address of ${repos.join(', ')}`)
    if (!mayReach(lease, reached)) return say(`it reaches ${reached}, and ${lease.kind === 'worker' ? `the run may only reach ${repos.join(', ') || 'no repository'}` : 'that run works there'}`)
    if (target.kind !== 'push') continue
    const listing = held.filter(one => one.repos.includes(reached))
    if (!listing.length) continue
    const pushed = pushedOf(pushSpecOf(target), null)
    if (pushed.kind === 'forced') return say('it is a force push, a deletion or more than a plain push of a branch')
    if (pushed.kind === 'unknown' || !pushed.branches.length) return say('it does not name the branch it pushes')
    const main = pushed.branches.find(one => defaultBranchesOf(listing, reached).includes(one))
    if (main) return say(`it would change the default branch ${main} of ${reached}`)
    const others = held.filter(one => one.agentId !== loop && ownedOf(one).includes(reached))
    const foreign = others.length && pushed.branches.find(one => !own.some(claim => claim.branch === one || carriesKey(one, claim.key)))
    if (foreign) return say(`branch ${foreign} is not this run's own`)
  }
  for (const comment of reading.comments) {
    const reached = comment.cli ? comment.repo : repoNamed(comment.repo)
    if (lease.kind === 'worker' && comment.input) return say('the text of its comment is in a file, which cannot be read here. Give it in the command')
    if (!mayReach(lease, reached)) return say(`it comments on ${reached}`)
    if (lease.kind === 'worker' && comment.review && !/^(?:COMMENT|REQUEST_CHANGES)$/i.test(comment.review.event ?? '')) {
      return say('a station may not approve a pull request, so its review says event=COMMENT or event=REQUEST_CHANGES in the command')
    }
  }
  return null
}

const deny = reason => ({ hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: reason } })

export default function beforeCommand({ tool_input: input, run }) {
  if (!live().length) return null
  try {
    const why = refusal(String(input.command ?? ''), run.id)
    return why === null ? null : deny(why)
  } catch {
    return deny('The repository guard failed, so the command was not run. Try again.')
  }
}
