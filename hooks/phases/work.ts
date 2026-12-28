// A call of CodeBook's connector, from the model's words to its answer (phase 6, docs/ARCHITECTURE.md).
//
// Before it goes: what this computer knows and the model need not write (who works the story, what the station used, the
// workflow and the revision the conversation holds). After it: who holds which run, and the notes that stand beside the
// answer. A failure here never touches the call: CodeBook's answer stands as it is.

import type { EngineInterface } from 'claude-code'

import type { CodebookClaim } from '../../types'
import { asRunner, briefNote, claimNote, startNote, workNote } from '../computer/local'
import { ownSavedAnswer, savedAnswer } from '../connector/connector'
import { explainedPaths, fileReason } from '../shared/new-files.mjs'
import { heldNow } from '../guard/claims'
import { governanceNote } from '../shared/notes.mjs'
import { claimOf, expiresOf } from '../guard/guard'
import { nowOf, updateClaims } from '../guard/claims'
import { checkpointMeter, completionMeter, completionRecorded, confirmedCompletion, detachHelper, loopKey, renewMeter, startMeter, takeClaimStep } from '../usage/monitoring'
import type { Completion, MeterClaim } from '../usage/monitoring'
import { loadArgs, loaded } from './load'
import { hostGuidance } from '../shared/notes.mjs'
import { adoptRepository } from './repository'

/** The plugin's own connector tools, as the permission check and tool.call name them. */
export const OWN_TOOLS = 'mcp__plugin_codebook_codebook__'

type Args = Record<string, unknown>
type Answer = { run?: number; brief?: unknown; recorded?: boolean; lease?: unknown } | null

/** One call of the connector as its hook sees it. `agentId`: the sub-agent that makes it, or undefined for the main conversation. */
export type Call = { tool: string; args: Args; agentId?: string }

/** The answers that carry a run's renewed lease (#143; run_tasks, the worker's plan as tasks, #421). */
const RENEWS = new Set(['heartbeat_work', 'run_note', 'run_artifact', 'run_tasks'])

/** What the usage meter must know before a claim is made: the step that makes it. */
export async function beforeClaim($: EngineInterface, { args, agentId }: Call) {
  if (agentId) {
    try { await detachHelper($, await loopKey($, agentId)) } catch { /* optional meter */ }
  }
  try { return takeClaimStep(await loopKey($, agentId), (args as { run?: number }).run) } catch { return undefined }
}

/** What complete_work is sent beside the model's words: the station's own count, when CodeBook asked for one. */
async function measured($: EngineInterface, { args, agentId }: Call): Promise<Args | null> {
  const said = args as unknown as Completion
  const meter = await completionMeter($, agentId, said)
  if (!meter) return null
  // CodeBook stores the station total separately from the TokenFox breakdown.
  const t = meter.activity.tokens
  const total = t && t.input + t.output + t.cache_read + t.cache_write
  return { ...meter, ...(said.model ? { model: said.model } : {}), tokens: total !== undefined && total <= 2000000000 ? total : undefined }
}

/** The arguments a call goes with. A sub-agent's calls carry its run's own words: only what is not the factory's is added. */
export async function argsFor($: EngineInterface, call: Call): Promise<Args> {
  let args = call.args
  const add = (more: Args | null): void => { if (more !== null) args = { ...args, ...more } }
  try { add(asRunner(call.tool, args)?.args ?? null) } catch { /* as it was written */ }
  if (call.tool === 'complete_work') {
    try { add(await measured($, call)) } catch { /* completion is independent of the meter */ }
  }
  if (!call.agentId) {
    try { add(await loadArgs($, call.tool, args)) } catch { /* the guide answers in full */ }
  }
  return args
}

/** A connector result as a tool call answers it: the structured payload, else its text as JSON. */
export async function payloadOf($: EngineInterface, ran: { result?: unknown; text?: string }, mayBeSaved: boolean): Promise<unknown> {
  const structured = (ran.result as { structuredContent?: unknown } | undefined)?.structuredContent
  if (structured !== undefined) return structured
  try {
    return ran.text ? JSON.parse(ran.text) : null
  } catch {
    // Claude Code saves a large answer and hands over a note that names the file. Reuse the
    // exact session and tool-results path checks that already protect pane calls.
    const saved = mayBeSaved && ran.text && savedAnswer(ran.text)
    if (!saved) return null
    try {
      const owned = await ownSavedAnswer($, saved)
      return 'real' in owned ? JSON.parse(await $.fs.read(owned.real)) : null
    } catch { return null }
  }
}

/** The notes that stand beside an answer: what the factory changed, what CodeBook decided, what only this computer knows. */
export async function notesFor($: EngineInterface, { tool, args, agentId }: Call, data: unknown): Promise<string[]> {
  const main = !agentId
  const notes: (string | null)[] = []
  try {
    if (main) notes.push(await loaded($, tool, args, data))
    notes.push(hostGuidance(tool, data), governanceNote(tool, data, main))
    if (tool === 'factory_guide') notes.push(await briefNote($, data, main))
    if (tool === 'claim_work') notes.push(await claimNote($, data, main))
    if (tool === 'list_my_work') notes.push(await workNote($, data))
    if (tool === 'start_story' || tool === 'confirm_stories') notes.push(await startNote($, args, data))
  } catch { /* the answer stands as it is */ }
  return notes.filter((one): one is string => !!one)
}

async function claimed($: EngineInterface, { args, agentId }: Call, data: Answer & object, step: Awaited<ReturnType<typeof beforeClaim>>): Promise<void> {
  const run = data.run!
  try {
    const reply = data as MeterClaim
    if (args.run === run && (!reply.where || reply.where === 'here')) {
      await startMeter($, agentId, run, Number(reply.lease?.fence), reply, expiresOf(data.lease), step)
    }
  } catch { /* the claim stands */ }
  const claim: CodebookClaim = { ...claimOf(run, data.brief, agentId, data.lease), fence: (data as MeterClaim).lease?.fence, claimedAt: await nowOf($) }
  await updateClaims($, list => [...list.filter(one => one.run !== run), claim])
}

/** A renewed lease (#143) keeps the claim in force that much longer. A missing or earlier end changes nothing. */
async function renewed($: EngineInterface, { agentId }: Call, data: Answer & object): Promise<void> {
  const run = data.run!, expiresAt = expiresOf(data.lease)
  if (expiresAt === undefined) return
  try {
    const key = await loopKey($, agentId)
    renewMeter(key, run, expiresAt)
    await checkpointMeter($, key)
  } catch { /* optional meter */ }
  await updateClaims($, list => list.map(one => (one.run === run && (one.expiresAt === undefined || expiresAt > one.expiresAt) ? { ...one, expiresAt } : one)))
}

/**
 * A declaration brings the claim its worktree and branch, and moves it to the loop that declares (#142: a claim recorded
 * for the wrong loop, or with none, is adopted by the agent doing the work). Declared by the main conversation, it stays
 * with the loop it has.
 */
async function declared($: EngineInterface, { args, agentId }: Call, data: Answer): Promise<void> {
  const recorded = data as { run?: unknown; recorded?: { worktree?: unknown; branch?: unknown } } | null
  const run = typeof recorded?.run === 'number' ? recorded.run : Number(args.run)
  if (!Number.isSafeInteger(run)) return
  const said = (...words: unknown[]): string | undefined => words.map(one => (typeof one === 'string' ? one.trim() : '')).find(Boolean)
  const worktree = said(recorded?.recorded?.worktree, args.worktree)
  const branch = said(recorded?.recorded?.branch, args.branch)
  await updateClaims($, list => list.map(one => (one.run === run ? { ...one, ...(worktree ? { worktree } : {}), ...(branch ? { branch } : {}), ...(agentId ? { agentId } : {}) } : one)))
}

async function completed($: EngineInterface, { args, agentId }: Call, data: Answer & object): Promise<void> {
  const run = data.run!
  try {
    const said = args as unknown as Completion
    if (said.run === run && confirmedCompletion(said, data)) await completionRecorded($, await loopKey($, agentId), run, said.fence)
  } catch { /* always release the claim */ }
  if (data.recorded === false || (args.format === 'compact' && !confirmedCompletion(args as unknown as Completion, data))) return
  await updateClaims($, list => list.filter(one => one.run !== run ||
    (one.fence !== undefined && one.fence !== args.fence)))
}

function fileAt(path: string, root: string) {
  const name = path.replaceAll('\\', '/').replace(/^\.\//, '')
  return /^(?:[A-Za-z]:)?\//.test(name) ? name : root.replaceAll('\\', '/').replace(/\/$/, '') + '/' + name
}

export async function newFileCheck($: EngineInterface, agentId: string | undefined, path: string) {
  const { held } = await heldNow($).catch(() => ({ held: [] as CodebookClaim[] }))
  const claim = held.find(one => one.agentId === agentId && one.writesCode === true && one.fence)
  if (!claim) return
  const target = fileAt(path, await $.session.cwd())
  if (!claim.explainedFiles?.includes(target) && !await $.fs.exists(target)) return fileReason(claim.run)
}

async function noteOrWait($: EngineInterface, {args, agentId, tool}: Call, answer: NonNullable<Answer>) {
  if (args.run !== answer.run || typeof args.fence !== 'number') return
  const fence = args.fence
  const same = (c: CodebookClaim) => c.run === args.run && c.fence === fence && c.agentId === agentId
  if (tool === 'run_note') {
    const paths = explainedPaths(args.text, answer)
    if (!paths.length) return
    const root = await $.session.cwd()
    const files = paths.map(path => fileAt(path, root))
    await updateClaims($, list => list.map(c => same(c) ? { ...c,
      explainedFiles: [...new Set([...(c.explainedFiles ?? []), ...files])].slice(-256) } : c))
  } else {
    const wait = answer as { asked?: boolean; status?: string; state?: string }
    if (wait.asked !== true || wait.status !== 'waiting_human' ||
        !['waiting_for_person', 'waiting_for_manager'].includes(wait.state ?? '')) return
    await updateClaims($, list => list.filter(c => !same(c)))
    await completionRecorded($, await loopKey($, agentId), Number(args.run), fence)
  }
}

/** What an answer changes in what this session holds: the repository's factory, and its claims, for the repository guard. */
export async function keepAnswer($: EngineInterface, call: Call, data: unknown, step?: Awaited<ReturnType<typeof beforeClaim>>): Promise<void> {
  try { await adoptRepository($, call.tool, call.args, data) } catch { /* the next prompt asks again */ }
  const answer = data as Answer
  if (call.tool === 'declare_work') return declared($, call, answer)
  if (typeof answer?.run !== 'number') return
  if (call.tool === 'claim_work') return claimed($, call, answer, step)
  if (call.tool === 'request_person' || call.tool === 'run_note') await noteOrWait($, call, answer)
  if (RENEWS.has(call.tool)) return renewed($, call, answer)
  if (call.tool === 'complete_work') return completed($, call, answer)
}
