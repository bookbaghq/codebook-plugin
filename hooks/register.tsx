// The CodeBook plugin's hooks: the /factory command, the Factory pane beside the chat, the timer that follows the
// story, the repository guard and a checkout that knows its factory (checkout.ts). The plugin itself only reads
// CodeBook for the pane. The native meter also delivers confirmed usage for monitored claims.
// Station writes are the worker’s own calls.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { CodebookActive, CodebookClaim, CodebookLink, CodebookStory, CodebookWatch } from '../types'
import { call, ownSavedAnswer, savedAnswer, sessionSaid, words } from './connector'
import { hostGuidance } from '../skills/factory-manager/scripts/host-guidance.mjs'
import { proposalGuidance } from '../skills/factory-manager/scripts/proposal-guidance.mjs'
import { continuationCurrent, continuationGeneration, flushContinuation, hasContinuation, manageUsage, pollContinuation, restoreContinuation, watchContinuation, watchWorkflow, workflowStatus } from './continuation'
import { rulesOf, ruleVerdict, ruleReason, type AgentRules } from './rules'
import { ageOf, carriesKey, claimOf, defaultBranchesOf, expiresOf, leaseOf, liveClaims, mayReach, ownedOf, readCommand, stillHeldOf } from './guard'
import type { Comment, Lease, Merge, Reading, Target } from './guard'
import { checkOne, checkShellWords, folderOf, ownPushOf, pushedFrom, reaches, reviewEventOf, shellState } from './resolve'
import type { ShellEnv } from './resolve'
import { QUESTION, adoptCheckout, askAtStart, askBefore, checkoutLine, contextBlock, hearAnswer, outsideCommand, promptNote, sweepCheckouts } from './checkout'
import type { Reach } from './checkout'
import { governanceNote } from './governance'
import { asRunner, briefNote, checkoutLines, claimNote, hearFolder, knownCheckouts, startNote, sweepComputer, workNote } from './local'
import { COMPUTER_USAGE, FOLDER_USAGE, FOLDERS_USAGE, computerCommand, folderCommand, foldersText } from './your-computer'
import {
  adopt,
  flushAsk,
  follow,
  loadFactories,
  refresh,
  refreshWatched,
  setLink,
  splitRun,
  startRequest,
  STORE_MODE_BEFORE,
  restoreSession,
  KEEP_SESSION_MS,
  takePollSoon,
  unfollow,
} from './factory'
import type { Status } from './factory'
import { backlogText, backlogUsage } from './backlog'
import { orderReport, type WorkOrderReport } from './work-order-report'
import { drawPane, PANE } from './pane'
import { type Completion, type MeterClaim, loopKey, startMeter, renewMeter, notePrompt, modelStep, takeClaimStep, noteRequestError, noteTool, completionMeter, completionRecorded, confirmedCompletion, beginStep, finishStep, checkpointMeter, sweepMeters, agentEstimate, spawningOwner, bindHelper, helperStep, detachHelper } from './monitoring'
import { recoverPrintWorker, recoverLegacy } from './resume-usage'
import { flushUsage, settleUsage, unverifiedConnector, usageStatus } from './native-usage'
import { refusalText, staleToolNote } from './stale'

// The pane's values, declared again here: the engine reads state only through atoms written in the same file.
// Keep each tag as factory.ts has it.
const active = atom({ plugin: 'codebook', key: 'active' } as const, null, { shape: 'active-1' })
const story = atom({ plugin: 'codebook', key: 'story' } as const, null, { shape: 'story-5' })
const factories = atom({ plugin: 'codebook', key: 'factories' } as const, null, { shape: 'factories-1' })
const picked = atom({ plugin: 'codebook', key: 'picked' } as const, null, { shape: 'factories-1' })
const link = atom({ plugin: 'codebook', key: 'link' } as const, { state: 'idle' } as CodebookLink, {
  shape: 'link-1',
})
const watched = atom({ plugin: 'codebook', key: 'watched' } as const, [] as CodebookWatch[], { shape: 'watched-1' })
const claims = atom({ plugin: 'codebook', key: 'claims' } as const, [] as CodebookClaim[], { shape: 'claims-1' })
// The version the session started on, and the last one it was told about (#147). Atoms outlive a hot reload of the
// hooks, which is what a mid-session `claude plugin update` does; the skills and agents stay as loaded at the start.
const startVersion = atom({ plugin: 'codebook', key: 'startVersion' } as const, null as string | null)
const noticedVersion = atom({ plugin: 'codebook', key: 'noticedVersion' } as const, null as string | null)

const POLL_MS = 4000
const QUIET_POLL_MS = 30000

// Module memory: rebuilt after a reload from the next poll.
let lastPoll = 0
let isPolling = false

async function tick($: EngineInterface): Promise<void> {
  await flushAsk($)
  if (isPolling) return
  const a = await read($, active)
  const others = await read($, watched)
  if (a === null && others.length === 0 && !await hasContinuation($)) return
  const s = await read($, story)
  const now = await $.clock.now()
  const isQuiet = (a === null || (s !== null && s.finished !== null)) && others.length === 0
  if (now - lastPoll < POLL_MS - 200) { await flushContinuation($); return }
  const isAsked = takePollSoon()
  if (isQuiet && !isAsked && now - lastPoll < QUIET_POLL_MS - 200) { await flushContinuation($); return }
  isPolling = true
  try {
    lastPoll = now
    if (a !== null) await refresh($)
    await refreshWatched($)
    const monitored = new Set(others.map(one => one.story))
    if (a) monitored.add(a.story)
    const observation = await pollContinuation($, monitored)
    if (observation) await setLink($, observation)
  } finally {
    isPolling = false
  }
  await flushAsk($)
  await flushContinuation($)
}

async function openPane($: EngineInterface): Promise<boolean> {
  const opened = await $.ui.open({ id: PANE, title: 'Factory' })
  return opened.isPlaced
}

/**
 * The one line for `/factory here`, `/factory cloud`, `/factory overnight` and `--cloud`: since 12 Dec 2026 CodeBook
 * runs no agent itself, so there is no other place for a station to run and nothing to choose. Nothing is changed.
 */
export const ONE_PLACE = 'Every agent station is worked by your session now (CodeBook runs no agent itself), so there is nothing to choose: /factory run starts a story and this session works its stations.'

const HELP = [
  '/factory — open the Factory pane (pick a factory, follow a story)',
  '/factory report <factory> <WO-7> — read a work order: milestones, deadline and open questions',
  '/factory run <factory> "<story title>" — start a story, follow it, and work its stations in this session',
  "/factory status — where the followed story is, and where each repository's code is on this computer",
  FOLDERS_USAGE,
  FOLDER_USAGE,
  COMPUTER_USAGE,
  manageUsage + ' — watch for authorized local work after the current order ends',
  backlogUsage + ' — list unplaced stories and pending proposals',
  '/factory list — the factories you can see',
  '/factory follow <story> [<factory>] — follow a story on the board or in the backlog (#57 needs the factory)',
  '/factory stop — stop following the story',
  '/factory outside | inside — in a factory\'s checkout: work outside the factory for this session (no "Use the factory for this?", no question before a push), or through it again (counts as Yes for the job at hand)',
  '/factory outside always | inside always — the same for this repository in every session on this computer (kept here only)',
].join('\n')

async function statusText($: EngineInterface): Promise<{ text: string; context?: string[] }> {
  // Where each repository's code is on this computer: the build folders kept here (local.ts), checked now.
  const known = await knownCheckouts($)
  const code = known.length > 0 ? ['The code on this computer (build folders kept here only):', ...(await checkoutLines($, known))].join('\n') : ''
  const followed = await storyText($)
  // Whether the folder this session is in is a factory's checkout (checkout.ts).
  const here = await checkoutLine($).catch(() => null)
  const manager = await workflowStatus($)
  // While the hooks run another version than the skills and agents were loaded from (#147).
  const versions = (await versionMismatch($).catch(() => null))?.line ?? ''
  return { ...followed, text: [versions, manager, followed.text, here ?? '', code].filter(Boolean).join('\n\n') }
}

/** The plugin's version as its files say now, from `.claude-plugin/plugin.json` (the engine names no version). */
async function versionNow($: EngineInterface): Promise<string | null> {
  try {
    const version = (JSON.parse(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`)) as { version?: unknown }).version
    return typeof version === 'string' && version.trim() !== '' ? version.trim() : null
  } catch {
    return null
  }
}

/**
 * When the running hooks are another version than the session started on (#147): both versions and the line that says
 * so. A session whose start version was never read (it started on a version without this code) takes the running one
 * as its start, and says nothing.
 */
async function versionMismatch($: EngineInterface): Promise<{ now: string; start: string; line: string } | null> {
  const now = await versionNow($)
  if (now === null) return null
  const start = await read($, startVersion)
  if (start === null) {
    await update($, startVersion, () => now)
    return null
  }
  if (start === now) return null
  return { now, start, line: `CodeBook plugin: this session's hooks are now version ${now}, but its skills and agents were loaded from version ${start}. Run /reload-plugins (or restart Claude Code) so they match.` }
}

async function storyText($: EngineInterface): Promise<{ text: string; context?: string[] }> {
  const a = await read($, active)
  if (a === null) return { text: 'No story is followed. Start one with /factory run <factory> "<title>".' }
  await refresh($)
  const s = await read($, story)
  const l = await read($, link)
  if (l.state === 'signin' || l.state === 'error') return { text: l.message }
  if (s === null) return { text: `Following ${a.reference} in ${a.factoryName}; no status yet.` }
  const lines = s.stations.map(one => `${one.isCurrent ? '▸' : ' '} ${one.name}: ${one.state.replace(/_/g, ' ')}`)
  const where = s.finished
    ? `finished (${s.finished})`
    : s.question !== null
      ? `waiting for your answer: "${s.question}" (Answer in the Factory pane, or in the chat)`
      : s.waitingOn === 'person'
        ? s.waitingOnYou
          ? 'waiting for you: Approve or Send back in the Factory pane'
          : 'waiting for a person'
        : s.waitingOn === 'outside_agent' || s.waitingOn === 'runner'
          ? s.waitingClaimedByYou
            ? 'being worked here'
            : 'waiting for an agent here'
          : s.inBacklog ? 'in the backlog' : 'moving'
  const text = [`${a.reference} "${a.title}" (${a.factoryName}) — ${where}`, ...lines, a.url ?? ''].join('\n').trim()
  return { text, context: [JSON.stringify({ codebook_story: a, stations: s.stations, waiting: s.waitingOn })] }
}

/** The plugin's own connector tools, as the permission check and tool.call name them. */
const OWN_TOOLS = 'mcp__plugin_codebook_codebook__'
/** The reads the pane makes by itself (following the story the person chose); writes go through the person. */
const OWN_READS = new Set(
  [
    'list_factories',
    'factory_board',
    'work_orders',
    'story_status',
    'list_my_work',
    'factory_guide',
    'story_trail',
    'factory_events',
    // Which of the person's factories work on the repository this session is in (checkout.ts): asked by the plugin itself.
    'checkout_factory',
  ].map(
    name => OWN_TOOLS + name,
  ),
)

/** Whether every repository a push reaches is a held run's, and the push is that run's own (ownPushOf). */
async function isOwnPush($: EngineInterface, held: CodebookClaim[], target: Target): Promise<boolean> {
  if (target.kind !== 'push' || held.length === 0) return false
  const found = await reaches($, target, (await shellState($)).env)
  if (!Array.isArray(found) || found.length === 0) return false
  for (const repo of found) if ((await ownPushOf($, held, target, repo)) === null) return false
  return true
}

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
  const what = target.kind === 'push' ? `git push to ${target.remote ?? 'the branch\'s default remote'}` : 'gh pr create'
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
  const what = target.kind === 'push' ? `git push to ${target.remote ?? 'the branch\'s default remote'}` : 'gh pr create'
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
const ONE_AT_A_TIME = 'The guard cannot read `for` or `while` loops, `$(…)` or backtick substitutions, subshells, or wrappers such as timeout and xargs: run each `gh pr merge --repo <owner/name> <n>`, each push and each pull request as its own command.'

/** How to post a review comment the guard can read (run 3240), said when a `gh api` call could not be read. */
const GH_API = /\bgh\b[^\n;&|]*\bapi\b/
const REVIEW_COMMENTS = 'Post a review comment as its own command, naming the repository in its endpoint: gh api repos/<owner/name>/pulls/<n>/comments -f body=… -f commit_id=… -f path=… -F line=…. A body with backticks or $(…) goes in a JSON file, sent with --input <file.json>.'

/** A worker's runs, with the branch and worktree each declared (#145): where its own pushes go through. */
function declaredOf(claims: CodebookClaim[]): string {
  return claims
    .map(one => one.branch && one.worktree
      ? `Run ${one.run}'s declared branch is ${one.branch} in ${one.worktree}.`
      : `Run ${one.run} has no declared ${one.worktree ? 'branch' : one.branch ? 'worktree' : 'branch or worktree'} yet: call declare_work with them.`)
    .join(' ')
}

/** The answers that carry a run's renewed lease (#143; run_tasks, the worker's plan as tasks, #421). */
const RENEWS = new Set(['heartbeat_work', 'run_note', 'run_artifact', 'run_tasks'])

/**
 * The claims whose lease has not run out, by the engine's clock; the ones that have are dropped from the list (#143), so a
 * lease that ran out, a run finished elsewhere or a stopped sub-agent no longer blocks pushes for the rest of the session.
 */
async function heldNow($: EngineInterface): Promise<{ held: CodebookClaim[]; now: number }> {
  const now = await nowOf($)
  const all = await readClaims($)
  const live = liveClaims(all, now)
  if (live.length !== all.length) await updateClaims($, list => liveClaims(list, now))
  return { held: live, now }
}

/** The engine's clock (a test sets it); this computer's when the engine has none to give. */
async function nowOf($: EngineInterface): Promise<number> {
  try { return await $.clock.now() } catch { return Date.now() }
}

/**
 * The runs THIS session holds, under the session's own id in the plugin's store (#146). The engine's atoms are the
 * host's for the process: shared by every session id the process goes on under (after a /clear or a resume) and gone
 * for a new process, so one session's runs blocked another's pushes and a `claude --resume` forgot its own. As
 * factory.ts keeps what a session follows: a session reads and writes only its own key, a resumed one (the same id)
 * finds its claims, and a session gone for KEEP_SESSION_MS is cleared by the next one to start.
 */
const STORE_CLAIMS = 'claims-1:'
type KeptClaims = { at: number; claims: CodebookClaim[] }

async function claimsKey($: EngineInterface): Promise<string> {
  // A host that cannot name the session (a test harness without one): one key for the process, as the atom was.
  let id = 'process'
  try { id = (await $.session.id()) || id } catch { /* the process's key */ }
  return `${STORE_CLAIMS}${id}`
}

async function readClaims($: EngineInterface): Promise<CodebookClaim[]> {
  const kept = (await $.store.get(await claimsKey($))) as Partial<KeptClaims> | undefined
  if (Array.isArray(kept?.claims)) return kept.claims.filter(one => typeof one?.run === 'number' && Array.isArray(one.repos))
  // Claims an earlier version kept in the process's atom: the first session to look adopts them, once.
  const before = await read($, claims)
  if (before.length === 0) return []
  await update($, claims, () => [])
  await writeClaims($, before)
  return before
}

async function writeClaims($: EngineInterface, list: CodebookClaim[]): Promise<void> {
  const key = await claimsKey($)
  if (list.length === 0) await $.store.delete(key)
  else await $.store.set(key, { at: await nowOf($), claims: list } satisfies KeptClaims)
}

async function updateClaims($: EngineInterface, change: (list: CodebookClaim[]) => CodebookClaim[]): Promise<void> {
  await writeClaims($, change(await readClaims($)))
}

/**
 * Asks CodeBook which of this session's held runs it still reports claimed by this person (#327), and drops the rest:
 * a run finished long ago, one gone back to waiting, one CodeBook does not know. A claim recorded without a lease time
 * (an older CodeBook, or a crash before complete_work) otherwise held for as long as the session went on. When CodeBook
 * cannot be asked, or its answer cannot be read, nothing changes (null). Never throws.
 */
async function confirmHeld($: EngineInterface): Promise<{ held: CodebookClaim[]; dropped: CodebookClaim[] } | null> {
  try {
    const all = await readClaims($)
    if (all.length === 0) return { held: [], dropped: [] }
    const got = await call<{ work?: unknown }>($, 'list_my_work', {})
    if (!got.ok) return null
    const read = stillHeldOf(all, got.data?.work)
    if (read === null) return null
    const gone = new Set(read.dropped.map(one => one.run))
    const renewed = new Map(read.held.map(one => [one.run, one.expiresAt]))
    // Against the list as it is now: a claim recorded while CodeBook answered is kept.
    await updateClaims($, list => list.filter(one => !gone.has(one.run)).map(one => {
      const at = renewed.get(one.run)
      return at !== undefined && (one.expiresAt === undefined || at > one.expiresAt) ? { ...one, expiresAt: at } : one
    }))
    return read
  } catch {
    return null
  }
}

/** The runs a confirmation dropped, as the note on a command it let through says them (#327). */
function droppedSaid(dropped: CodebookClaim[], now: number): string {
  return dropped.map(one => `run ${one.run}${one.key ? ` (story ${one.key})` : one.branch ? ` (branch ${one.branch})` : ''}${one.claimedAt !== undefined ? `, held here for ${ageOf(one.claimedAt, now)}` : ''}`).join('; ')
}

/** At session start: the claims of sessions not seen for KEEP_SESSION_MS (or kept in no shape this code reads) go. */
async function sweepClaims($: EngineInterface): Promise<void> {
  const now = await nowOf($)
  const own = await claimsKey($)
  for (const key of await $.store.keys()) {
    if (!key.startsWith(STORE_CLAIMS) || key === own) continue
    const other = (await $.store.get(key)) as Partial<KeptClaims> | undefined
    if (typeof other?.at !== 'number' || now - other.at > KEEP_SESSION_MS) await $.store.delete(key)
  }
}

/** A connector result as a tool call answers it: the structured payload, else its text as JSON. */
async function payloadOf($: EngineInterface, ran: { result?: unknown; text?: string }, boundary: boolean): Promise<unknown> {
  const structured = (ran.result as { structuredContent?: unknown } | undefined)?.structuredContent
  if (structured !== undefined) return structured
  try {
    return ran.text ? JSON.parse(ran.text) : null
  } catch {
    // A large claim may be replaced by a host note. Reuse the exact session
    // and tool-results path checks that already protect pane calls.
    const saved = boundary && ran.text && savedAnswer(ran.text)
    if (!saved) return null
    try {
      const owned = await ownSavedAnswer($, saved)
      return 'real' in owned ? JSON.parse(await $.fs.read(owned.real)) : null
    } catch { return null }
  }
}

/**
 * Why a worker's `gh pr merge` or `gh pr ready` falls under its station's rules (#327), or null when it does not: each
 * one is judged by the repository it reaches (its --repo, GH_REPO, else the folder's own, as gh decides it). In one of
 * the worker's runs' repositories, or where the guard cannot tell, the station's rule holds; in any other repository
 * (one no held run works on) it is not the station's business.
 */
async function stationRule($: EngineInterface, lease: Extract<Lease, { kind: 'worker' }>, reading: Reading, env: ShellEnv): Promise<string | null> {
  const all: Merge[] = [...reading.merges, ...reading.readies]
  for (const one of all) {
    const found = await reaches($, { kind: 'pr', cwd: one.cwd, repo: one.repo }, env)
    if (!Array.isArray(found)) return 'The guard cannot tell which repository it reaches; name it with --repo <owner/name>.'
    for (const repo of found) {
      if (repo === null) return 'The guard cannot tell which repository it reaches; name it with --repo <owner/name>.'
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
  if (!mayReach(lease, comment.repo)) {
    if (lease.kind === 'bystander') {
      const blocking = held.filter(one => ownedOf(one).includes(comment.repo))
      return `CodeBook: gh api ${comment.endpoint} posts ${what} on ${comment.repo}, which CodeBook run ${blocking.map(one => one.run).join(', ')} works on in this session. This loop holds no run of its own; only that run's worker posts there while it is held. Held: ${holdersOf(blocking, now)}.`
    }
    const may = lease.allowed.length > 0 ? lease.allowed.join(', ') : 'no repository (its brief names none)'
    return `CodeBook: gh api ${comment.endpoint} posts ${what} on ${comment.repo}. While CodeBook run ${runs} is worked here, review comments go only on the pull requests of ${may}.`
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
async function guardRefusal($: EngineInterface, command: string, agentId: string | undefined, held: CodebookClaim[], now: number): Promise<{ deny: string } | null> {
  const lease = leaseOf(held, agentId, now)
  if (lease.kind === 'free') return null
  const reading = readCommand(command)
  const runs = lease.runs.join(', ')
  if (reading === null) {
    return { deny: `CodeBook: the repository guard cannot tell where this command pushes or opens a pull request, so it was not run while CodeBook run ${runs} is worked here (${holdersOf(held, now)}). Run the push on its own, plainly: git -C <checkout> push <remote> <branch>, and open the pull request with gh pr create --repo <owner/name>.${GH_API.test(command) ? ` ${REVIEW_COMMENTS}` : ''} ${ONE_AT_A_TIME}` }
  }
  const say = (why: string) => ({ deny: `CodeBook: the repository guard did not run this while CodeBook run ${runs} is worked here: ${why}` })
  // The person's own shell aliases and functions (`gp` for `git push fork`), probed once every ten minutes.
  const shell = await shellState($)
  if (lease.kind === 'worker' && (reading.merges.length > 0 || reading.readies.length > 0)) {
    const kept = await stationRule($, lease, reading, shell.env)
    if (kept !== null) {
      const own = held.filter(one => lease.runs.includes(one.run))
      return say(`Station workers keep pull requests as drafts. The factory merges them at Done. ${kept} Held: ${holdersOf(own, now)}.`)
    }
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
    for (const repo of found) {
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
      const what = target.kind === 'push' ? `git push to ${target.remote ?? 'the branch\'s default remote'}` : 'gh pr create'
      const where = repo ?? 'a repository the guard could not tell'
      if (lease.kind === 'bystander') {
        const blocking = repo === null ? held : held.filter(one => ownedOf(one).includes(repo))
        return { deny: repo === null
          ? `CodeBook: ${what} reaches ${where}, and CodeBook run ${runs} is worked in this session on ${lease.held.join(', ')}, so the guard cannot tell it is not one of those. Push with a GitHub address or remote it can read, plainly: git -C <checkout> push <remote> <branch>. Held: ${holdersOf(blocking, now)}.`
          : `CodeBook: ${what} reaches ${where}, which CodeBook run ${blocking.map(one => one.run).join(', ')} works on in this session.${await branchSaid($, target)} This loop holds no run of its own. Only that run's worker (the agent that claimed it) pushes there while it is held; any other repository is not the guard's. Held: ${holdersOf(blocking, now)}. ${WAYS_OUT}` }
      }
      const may = lease.allowed.length > 0 ? lease.allowed.join(', ') : 'no repository (its brief names none)'
      const own = held.filter(one => lease.runs.includes(one.run))
      return { deny: `CodeBook: ${what} reaches ${where}. While CodeBook run ${runs} is worked here, the factory allows ${may}. ${declaredOf(own)}` }
    }
  }
  for (const comment of reading.comments) {
    const refused = await commentRefusal($, lease, held, comment, now)
    if (refused !== null) return { deny: refused }
  }
  return null
}

export const register: Register = on => {
  // During headless startup the private connector may have a name before a
  // session is bound. The first step and the timer both run after that point.
  let starting = false
  // The pane's own READS of the connector (listing factories, following the story the person chose): auto mode's
  // classifier judges the model's requests and has no verdict for a timer's read, so these are allowed here. Nothing
  // else is: writes are requests the person sends, and the model's calls keep the person's permission settings.
  //
  // Any other tool: a station agent's allow / ask / deny rules (hooks/rules.ts), on the tools of the agent loop holding its
  // claim. A deny is refused and an ask goes to the person, whatever else would allow it. CodeBook's own tools are left
  // to CodeBook, which enforces the same rules on them. An allow is not an approval: the call goes on to the person's
  // own settings.
  on('tool.check', async ($, e, next) => {
    if (!String(e.tool).startsWith(OWN_TOOLS)) {
      const { held } = await heldNow($)
      const loop = (e as { agentId?: string }).agentId || undefined
      const sets = held.filter(one => (one.agentId || undefined) === loop && one.rules).map(one => one.rules as AgentRules)
      const verdict = sets.length ? ruleVerdict(sets, String(e.tool), e.input) : undefined
      if (verdict?.decision === 'deny') return { decision: 'deny', reason: ruleReason(verdict) }
      if (verdict?.decision === 'ask') return { decision: 'ask', reason: ruleReason(verdict) }
      return next(e)
    }
    return next.origin.plugin === $.plugin.name && OWN_READS.has(e.tool)
      ? { decision: 'allow', reason: 'The CodeBook Factory pane following the story you chose (read only).' }
      : next(e)
  }).catch(($, e, next) => next(e))

  on('agent.spawn', async ($, e, next) => {
    const owner = await spawningOwner($, e.parentAgentId).catch(() => undefined)
    const started = await next(e)
    if (owner && started.agentId) {
      try { await bindHelper($, owner, started.agentId) } catch { /* optional meter */ }
    }
    return started
  })

  on('turn.step', async function* ($, e, next) {
    if (!e.agentId && starting) {
      starting = false
      await recoverLegacy($)
      await settleUsage($)
    }
    try { await beginStep($, await loopKey($, e.agentId)) } catch { /* optional meter */ }
    // A claim is known only after this step's tool executes. Bracket the
    // request now so the matching claim can include its issuing step once.
    const before = await agentEstimate($, e.agentId)
    try {
      const result = yield* next(e)
      try {
        const key = await loopKey($, e.agentId)
        const after = before === undefined ? undefined : await agentEstimate($, e.agentId)
        const estimate = before !== undefined && after !== undefined && after >= before ? after - before : undefined
        if (e.agentId) await helperStep($, key, e.turnId, e.index, result.usage, result.toolUses, estimate)
        modelStep(key, result.usage, e.turnId, (result as { stopReason?: string }).stopReason, result.toolUses, estimate)
        await finishStep($, key)
      } catch { /* optional meter */ }
      return result
    } catch (error) {
      try {
        const key = await loopKey($, e.agentId)
        noteRequestError(key)
        await finishStep($, key)
      } catch { /* preserve the request failure */ }
      throw error
    }
  })

  // Claude's calls of the connector (the requests the pane offered, the factory-worker's reports): the pane takes
  // up a started story and refreshes after the rest.
  on('tool.call', async ($, e, next) => {
    const generation = await continuationGeneration($)
    // A story is always worked here (local.ts): start_story and confirm_stories without run_location get "here", so
    // CodeBook makes this person the story's runner.
    let local: { args: Record<string, unknown> } | null = null
    if (String(e.tool).startsWith(OWN_TOOLS)) {
      try { local = asRunner(String(e.tool).slice(OWN_TOOLS.length), e as unknown as Record<string, unknown>) } catch { local = null }
    }
    if (e.tool === OWN_TOOLS + 'complete_work') {
      try {
        const args = e as unknown as Completion
        const meter = await completionMeter($, e.agentId, args)
        if (meter) {
          // CodeBook stores the station total separately from the TokenFox breakdown.
          const t = meter.activity.tokens
          const total = t && t.input + t.output + t.cache_read + t.cache_write
          local = { args: { ...meter, ...(args.model ? { model: args.model } : {}),
            tokens: total !== undefined && total <= 2000000000 ? total : undefined } }
        }
      } catch { /* completion is independent of the meter */ }
    }
    let claimStep
    if (e.tool === OWN_TOOLS + 'claim_work') {
      if (e.agentId) {
        try { await detachHelper($, await loopKey($, e.agentId)) } catch { /* optional meter */ }
      }
      try { claimStep = takeClaimStep(await loopKey($, e.agentId), (e as unknown as { run?: number }).run) } catch { /* optional meter */ }
    }
    let ran = await next(local ? ({ ...e, ...local.args } as typeof e) : e)
    try {
      const skill = e.tool === 'Skill' ? (e as { skill?: unknown }).skill : undefined
      noteTool(await loopKey($, e.agentId), String(e.tool), !!ran.isError, ran.deny !== undefined, skill)
    } catch { /* optional meter */ }
    const tool = String(e.tool)
    if (!tool.startsWith(OWN_TOOLS) || ran.deny !== undefined) {
      if (ran.deny === undefined && !ran.isError && /^mcp__.*codebook.*__claim_work$/i.test(tool)) unverifiedConnector()
      return ran
    }
    const name = tool.slice(OWN_TOOLS.length)
    const data = await payloadOf($, ran, !ran.isError && (name === 'claim_work' || name === 'complete_work')) as { run?: number; brief?: unknown; recorded?: boolean; lease?: unknown } | null
    if (!ran.isError && !['claim_work', 'complete_work', 'report_native_usage'].includes(name) && !OWN_READS.has(tool)) void flushUsage($)
    const guidance = proposalGuidance(name, data)
    if (ran.isError) {
      // A refusal for an argument sent as a string: the session's tool list is older than the server's (SD-392).
      let stale: string | null = null
      try { stale = next.origin.plugin === $.plugin.name ? null : staleToolNote(name, e, refusalText(ran)) } catch { /* the refusal stands as it is */ }
      const notes = stale ? [stale] : []
      if (name !== 'confirm_stories' || !guidance) return notes.length ? { ...ran, context: [...(ran.context ?? []), ...notes] } : ran
      await adopt($, name, { next: guidance }, generation)
      return { ...ran, context: [...(ran.context ?? []), guidance, ...notes] }
    }
    // What only this computer knows (local.ts): the person's settings for the factory and each repository's build
    // folder, put beside the answers the manager and its workers read (a missing or moved folder is asked for).
    const main = !e.agentId
    const notes: string[] = []
    try {
      const guidanceForHost = hostGuidance(name, data)
      if (guidanceForHost) notes.push(guidanceForHost)
      const governance = governanceNote(name, data, main)
      if (governance) notes.push(governance)
      const note = name === 'factory_guide' ? await briefNote($, data, main)
        : name === 'claim_work' ? await claimNote($, data, main)
          : name === 'list_my_work' ? await workNote($, data)
            : name === 'start_story' || name === 'confirm_stories' ? await startNote($, local?.args ?? (e as unknown as Record<string, unknown>), data)
              : null
      if (note) notes.push(note)
    } catch { /* the answer stands as it is */ }
    if (notes.length > 0) ran = { ...ran, context: [...(ran.context ?? []), ...notes] }
    // What CodeBook said about a repository's factory, or that the person's own switch for it changed (checkout.ts).
    try { await adoptCheckout($, name, e, data) } catch { /* the next prompt asks again */ }
    if (OWN_READS.has(tool)) return ran
    // The guard's list: a claim brings its brief's repositories and the loop that holds it (its lease is that loop's,
    // not the whole session's), a declaration its worktree and branch and moves the claim to the
    // loop that declares (#142: a claim recorded for the wrong loop, or with none, is adopted by the agent doing the
    // work), a report ends the claim. A declaration with no agentId (the main conversation) leaves the claim's loop as it is.
    if (name === 'claim_work' && typeof data?.run === 'number') {
      try {
        const reply = data as MeterClaim
        const request = e as unknown as { run?: number }
        if (request.run === data.run && (!reply.where || reply.where === 'here')) {
          await startMeter($, e.agentId, data.run, Number(reply.lease?.fence), reply, expiresOf(data.lease), claimStep)
        }
      } catch { /* the claim stands */ }
      const rules = rulesOf((data as { rules?: unknown }).rules)
      const claim: CodebookClaim = { ...claimOf(data.run, data.brief, e.agentId, data.lease), claimedAt: await nowOf($), ...(rules ? { rules } : {}) }
      await updateClaims($, list => [...list.filter(one => one.run !== claim.run), claim])
    }
    // A renewed lease (#143): a heartbeat_work, run_note, run_artifact or run_tasks answer that carries a later expires_at keeps
    // the claim in force that much longer. A missing or earlier one changes nothing.
    if (RENEWS.has(name) && typeof data?.run === 'number') {
      const run = data.run
      const expiresAt = expiresOf(data.lease)
      if (expiresAt !== undefined) {
        try {
          const key = await loopKey($, e.agentId)
          renewMeter(key, run, expiresAt)
          await checkpointMeter($, key)
        } catch { /* optional meter */ }
        await updateClaims($, list => list.map(one => (one.run === run && (one.expiresAt === undefined || expiresAt > one.expiresAt) ? { ...one, expiresAt } : one)))
      }
    }
    if (name === 'declare_work') {
      const asked = e as { run?: unknown; worktree?: unknown; branch?: unknown }
      const recorded = (data as { run?: unknown; recorded?: { worktree?: unknown; branch?: unknown } } | null)
      const run = typeof recorded?.run === 'number' ? recorded.run : Number(asked.run)
      const said = (one: unknown, other: unknown) => (typeof one === 'string' && one.trim() ? one.trim() : typeof other === 'string' && other.trim() ? other.trim() : undefined)
      const worktree = said(recorded?.recorded?.worktree, asked.worktree)
      const branch = said(recorded?.recorded?.branch, asked.branch)
      const loop = e.agentId || undefined
      if (Number.isSafeInteger(run)) await updateClaims($, list => list.map(one => (one.run === run ? { ...one, ...(worktree ? { worktree } : {}), ...(branch ? { branch } : {}), ...(loop ? { agentId: loop } : {}) } : one)))
    }
    if (name === 'complete_work' && typeof data?.run === 'number') {
      const run = data.run
      try {
        const args = e as unknown as Completion
        if (args.run === run && confirmedCompletion(args, data)) {
          await completionRecorded($, await loopKey($, e.agentId), run, args.fence)
        }
      } catch { /* always release the claim */ }
      await updateClaims($, list => list.filter(one => one.run !== run))
    }
    if (await continuationCurrent($, generation)) await adopt($, name, data, generation)
    return guidance ? { ...ran, context: [...(ran.context ?? []), guidance] } : ran
  }).catch(($, e, next) => next(e))

  // "Use the factory for this?" (checkout.ts): in a factory's checkout, the person's Yes or No to that exact question is
  // kept for this session and repository, the latest replacing the earlier, and the model reads the note for it with the
  // answer. "Build folder for <repo>?" (local.ts): the folder is saved on this computer. Any other question or answer, a
  // dismissed one, or another folder records nothing. Nothing is sent to CodeBook.
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError) return ran
    // Never act on a folder bundled with the routing question, even by an older client.
    const routing = e.questions.some(q => q.question === QUESTION)
    const note = routing ? await hearAnswer($, e, ran.result).catch(() => null) : await hearFolder($, e, ran.result).catch(() => null)
    return note === null ? ran : { ...ran, context: [...(ran.context ?? []), note] }
  }).catch(($, e, next) => next(e))

  // The repository guard (G5 decision 6), per run (P2): a run's lease is the agent loop's that claimed it. That loop
  // (the station's worker) pushes and opens pull requests only in the repositories its brief lists; any other loop of
  // the session reaches anything but the repositories held runs work on. With no run held it stands aside. It only
  // ever refuses.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const command = String(e.command ?? '')
    const { held, now } = await heldNow($)
    const first = await guardRefusal($, command, e.agentId, held, now)
    if (first === null) return next(e)
    // Before refusing (#327): ask CodeBook whether the runs held here are still claimed. A run it reports finished,
    // gone back to waiting or unknown is dropped, and the command is judged again without it.
    const confirmed = await confirmHeld($)
    if (confirmed === null || confirmed.dropped.length === 0) return first
    const again = await heldNow($)
    const second = await guardRefusal($, command, e.agentId, again.held, again.now)
    if (second !== null) return second
    const ran = await next(e)
    if (ran.deny !== undefined) return ran
    const note = `CodeBook: the repository guard dropped ${droppedSaid(confirmed.dropped, again.now)}: CodeBook no longer reports ${confirmed.dropped.length === 1 ? 'it' : 'them'} claimed here.`
    return { ...ran, context: [...((ran as { context?: string[] }).context ?? []), note] }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'CodeBook: the repository guard failed, so the push was not made. Try again.' }))

  // A checkout that knows its factory (checkout.ts). In a factory's checkout, outside a station's run, a push, a pull
  // request or a merge is put to the person: they allow it ("myself, this once") or refuse it and have the factory do the
  // work. It only ever asks, it never refuses, and in any other folder it does nothing. /factory outside turns it off
  // for the session. A failure here stands aside: the engine's own decision is the answer.
  on('tool.check', { tool: 'Bash' }, async ($, e, next) => {
    const command = String((e.input as { command?: unknown } | null)?.command ?? '')
    const below = await next(e)
    if (below.decision === 'deny' || !/\bpush\b|\bpr\s+(?:create|new|merge)\b/.test(command)) return below
    // While this loop holds a run, the repository guard decides: its pushes are the station's own. Another loop's push
    // is asked about as it would be with nothing held (and the guard still refuses it a held run's repository).
    const { held, now } = await heldNow($)
    if (leaseOf(held, (e as { agentId?: string }).agentId, now).kind === 'worker') return below
    const reading = readCommand(command)
    const reaches: Reach[] = []
    if (reading === null) reaches.push({ what: 'push', dir: await $.session.cwd() })
    else {
      for (const target of reading.targets) {
        // A held run's own push (#142) comes from that run, whichever loop makes it: not asked about.
        if (await isOwnPush($, held, target)) continue
        reaches.push({ what: target.kind, dir: await folderOf($, target.cwd) })
      }
      for (const merge of reading.merges) reaches.push({ what: 'merge', dir: await folderOf($, merge.cwd) })
    }
    if (reaches.length === 0) return below
    const why = await askBefore($, reaches, 2500)
    return why === null ? below : { decision: 'ask', reason: why }
  }).catch(($, e, next) => next(e))

  // The conversation's own context, at its first request and again after a compaction: in a factory's checkout, the
  // manager's instructions as CodeBook words them. In any other folder, nothing.
  on('prompt.context', async ($, e, next) => {
    let note: string | null = null
    try { note = await contextBlock($, 3000) } catch { note = null }
    return next(note === null ? e : { ...e, blocks: [...e.blocks.filter(block => block.name !== 'codebookFactory'), { name: 'codebookFactory', text: note }] })
  }).catch(($, e, next) => next(e))

  // Each prompt: when the session has come into a factory's checkout the model was not told about (the answer arrived
  // after the conversation began, or the session moved to another folder), the note rides with this prompt; one line
  // when it has left one. Nothing otherwise, and a slash command is left alone.
  on('prompt.submit', async ($, e, next) => {
    if (e.command) return next(e)
    if (!e.isMeta && (e.origin?.kind === 'composer' || e.origin?.kind === 'bridge')) {
      try { notePrompt(await loopKey($), (e as { text?: unknown }).text) } catch { /* optional meter */ }
    }
    let note: string | null = null
    try { note = await promptNote($, 2000) } catch { note = null }
    // A mid-session plugin update (#147): one line, on the first prompt after each change.
    let versions: string | null = null
    try {
      const mismatch = await versionMismatch($)
      if (mismatch !== null && (await read($, noticedVersion)) !== mismatch.now) {
        versions = mismatch.line
        await update($, noticedVersion, () => mismatch.now)
      }
    } catch { versions = null }
    const added = [note, versions].filter((one): one is string => one !== null)
    return next(added.length === 0 ? e : { ...e, context: [...(e.context ?? []), ...added] })
  }).catch(($, e, next) => next(e))

  // Where this session keeps its files (#293): the engine says it on its classic events, and a connector answer too
  // large to hand over is read only from that session's own tool-results folder (connector.ts). Nothing is changed.
  on('classic.SessionStart', async ($, e, next) => {
    sessionSaid(e)
    await recoverPrintWorker($, e)
    return next(e)
  }).catch(($, e, next) => next(e))
  on('classic.UserPromptSubmit', ($, e, next) => { sessionSaid(e); return next(e) }).catch(($, e, next) => next(e))

  on('session.start', async ($, e, next) => {
    const generation = await continuationGeneration($)
    await $.command.register({
      name: 'factory',
      description: 'CodeBook factories: open the Factory pane, start a story (run), or show its status',
      argumentHint: '[report <factory> <WO-7> | manage <factory> [--workflow <id>] | backlog <factory> | run <factory> "<story>" | status | follow <story> | folders | folder <repo> <path> | computer | stop | outside [always] | inside [always]]',
    })
    // Which factory works on this folder's repository, asked now so the first prompt need not wait (never awaited, never fatal).
    try { await sweepCheckouts($) } catch { /* next session */ }
    // What gone sessions left of the build-folder questions (local.ts).
    try { await sweepMeters($) } catch { /* the next session sweeps */ }
    starting = true
    if (e.isInteractive) $.clock.after(1000, () => { void flushUsage($) })
    $.clock.every(60000, async () => { await recoverLegacy($); await flushUsage($) })
    try { await sweepComputer($) } catch { /* the next session sweeps */ }
    // The claims of sessions gone for KEEP_SESSION_MS (#146).
    try { await sweepClaims($) } catch { /* the next session sweeps */ }
    // A resumed session's own holds that CodeBook no longer reports claimed (#327): never awaited, never fatal.
    void confirmHeld($)
    // The version this session's skills and agents load from now (#147); a later prompt compares the hooks' to it.
    const started = await versionNow($)
    await update($, startVersion, () => started)
    await update($, noticedVersion, () => null)
    void askAtStart($, e.cwd).catch(() => null)
    // The choice an older version kept of where stations run: there is one place now.
    try { await $.store.delete(STORE_MODE_BEFORE) } catch { /* the next session */ }
    await restoreSession($, generation)
    await restoreContinuation($, generation)
    const followed = await read($, active)
    if (followed) await watchContinuation($, followed.story, followed.reference, followed.factory, false, generation)
    for (const one of await read($, watched)) await watchContinuation($, one.story, one.reference, '', false, generation)
    $.clock.every(1000, () => {
      // A persisted result can be reported while a pane refresh or a runner recheck is still in flight.
      void flushContinuation($, 'completion')
      void tick($)
    })
    return next(e)
  })

  on('command.run', { command: 'factory' }, async ($, e) => {
    const [verb = '', ...rest] = words(e.args.trim())
    const lower = verb.toLowerCase()

    if (lower === '' || lower === 'open') {
      const isPlaced = await openPane($)
      if ((await read($, active)) === null && (await read($, factories)) === null) {
        const failed = await loadFactories($)
        if (failed) return { text: failed }
      } else {
        void refresh($)
      }
      return {
        text: isPlaced
          ? 'The Factory pane is open beside the chat.'
          : 'The Factory pane is ready; widen the window (or open the pane from the panes menu) to see it.',
      }
    }

    if (lower === 'help') return { text: HELP }

    if (lower === 'list') {
      const failed = await loadFactories($)
      if (failed) return { text: failed }
      const list = (await read($, factories)) ?? []
      if (list.length === 0) return { text: 'You have no factories yet. Make one on app.codebook.work.' }
      const lines = list.map(
        f => `${f.name}${f.workspace ? ` (${f.workspace})` : ''}${f.mayStart ? '' : ' · watch only'}${f.url ? ` ${f.url}` : ''}`,
      )
      return { text: lines.join('\n') }
    }

    // No cloud and no overnight cloud order (12 Dec 2026): one line, nothing changed. /factory manage keeps this
    // session working a workflow's stories while you are away.
    if (lower === 'here' || lower === 'cloud') return { text: ONE_PLACE }
    if (lower === 'overnight') return { text: `${ONE_PLACE} To keep this session taking a workflow's ready stories while you are away: ${manageUsage}.` }

    if (lower === 'run' || lower === 'start') {
      const usage = '/factory run <factory> "<story title>"'
      if (rest.includes('--cloud')) return { text: ONE_PLACE }
      // --here is what every story does now: accepted and dropped.
      const args = rest.filter(word => word !== '--here')
      if (args.length === 0) return { text: `Usage: ${usage}\n\n${HELP}` }
      const failed = await loadFactories($)
      if (failed) return { text: failed }
      const names = ((await read($, factories)) ?? []).map(f => f.name)
      const split = splitRun(args, names, (await read($, picked))?.name ?? null)
      if (split !== null && !split.title) {
        return { text: `What should ${split.factory} make? Usage: ${usage}` }
      }
      if (split === null) {
        return {
          text: `Which factory? Start with one of yours: ${names.map(name => `"${name}"`).join(', ')}.\nUsage: ${usage}`,
        }
      }
      const request = startRequest(split.factory, split.title)
      const filled = await $.prompt.fill({ text: request, mode: 'replace' })
      await openPane($)
      return {
        text: filled.isFilled
          ? 'The request is in your prompt box: press Enter. Claude, as the factory manager, will write the stories, ask "proceed?", then run the stations here.'
          : `Send this in the chat to start the story: ${request}`,
      }
    }

    if (lower === 'manage') return { text: await watchWorkflow($, rest) }
    if (lower === 'backlog') return { text: await backlogText($, rest) }

    if (lower === 'report') {
      const order = rest.at(-1) ?? '', factory = rest.slice(0, -1).join(' ')
      if (!factory || !/^wo-?[1-9]\d*$/i.test(order)) return { text: 'Usage: /factory report <factory> <WO-7>' }
      const got = await call<WorkOrderReport>($, 'work_orders', { factory, order })
      if (!got.ok) return { text: got.message }
      return { text: orderReport(got.data) }
    }
    if (lower === 'status') {
      void flushUsage($)
      const status = await statusText($)
      return { ...status, text: [status.text, ...await usageStatus($)].join('\n') }
    }

    if (lower === 'follow') {
      const generation = await continuationGeneration($)
      const [storyRef = '', ...factoryWords] = rest
      const factory = factoryWords.join(' ')
      if (!storyRef) return { text: 'Usage: /factory follow <story> [<factory>]' }
      const args: Record<string, unknown> = { story: storyRef }
      if (factory) args.factory = factory
      const got = await call<Status>($, 'story_status', { ...args, limit: 1 })
      await setLink($, got)
      if (!got.ok) return { text: got.message }
      const s = got.data
      if (!await follow($, {
        story: s.story.story,
        factory: s.factory.factory,
        factoryName: s.factory.name,
        workflow: s.workflow?.workflow ?? null,
        reference: s.story.reference,
        title: s.story.title,
        url: s.url ?? null,
      }, generation)) return { text: 'Following was cancelled by /factory stop.' }
      await openPane($)
      return { text: `Following ${s.story.reference} "${s.story.title}" in ${s.factory.name}.` }
    }

    if (lower === 'outside' || lower === 'inside') {
      const always = rest[0]?.toLowerCase() === 'always'
      if (rest.length > (always ? 1 : 0)) return { text: `Usage: /factory ${lower} [always]` }
      return { text: await outsideCommand($, lower === 'outside', always) }
    }

    if (lower === 'folders') return { text: await foldersText($) }
    if (lower === 'folder') return { text: await folderCommand($, rest) }
    if (lower === 'computer') {
      return { text: await computerCommand($, rest, async word => {
        if (await loadFactories($)) return null
        const list = (await read($, factories)) ?? []
        const found = list.find(one => one.factory === word || one.name.toLowerCase() === word.toLowerCase())
        return found ? { factory: found.factory, name: found.name } : null
      }) }
    }

    if (lower === 'stop') {
      await unfollow($)
      return { text: 'Stopped following the story and watching for workflow readiness. The board keeps moving on app.codebook.work.' }
    }

    return { text: `I don't know "/factory ${verb}".\n\n${HELP}` }
  })

  on('ui.render', { component: 'Pane', requestId: 'codebook-factory' }, async ($, e) => drawPane($, e))
}
