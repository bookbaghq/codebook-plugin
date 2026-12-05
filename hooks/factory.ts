// The Factory's values and the actions on them, shared by the hooks module and the pane.
// Every CodeBook call goes through the connector (connector.ts).

import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type {
  CodebookActive,
  CodebookEvent,
  CodebookFactory,
  CodebookLink,
  CodebookMode,
  CodebookStation,
  CodebookStory,
  CodebookTrail,
  CodebookWatch,
} from '../types'
import { call } from './connector'
import { adoptContinuation, continuationCurrent, continuationGeneration, observeContinuation, stopContinuation, watchContinuation } from './continuation'

// Change a tag when that value's fields change: it declines what an earlier version stored.
export const mode = atom({ plugin: 'codebook', key: 'mode' } as const, 'here' as CodebookMode)
export const active = atom({ plugin: 'codebook', key: 'active' } as const, null, { shape: 'active-1' })
export const story = atom({ plugin: 'codebook', key: 'story' } as const, null, { shape: 'story-4' })
export const events = atom({ plugin: 'codebook', key: 'events' } as const, [], { shape: 'events-1' })
export const factories = atom({ plugin: 'codebook', key: 'factories' } as const, null, { shape: 'factories-1' })
export const picked = atom({ plugin: 'codebook', key: 'picked' } as const, null, { shape: 'factories-1' })
export const link = atom({ plugin: 'codebook', key: 'link' } as const, { state: 'idle' } as CodebookLink, {
  shape: 'link-1',
})
export const busy = atom({ plugin: 'codebook', key: 'busy' } as const, null as string | null)
export const sendingBack = atom({ plugin: 'codebook', key: 'sendingBack' } as const, false)
export const trail = atom({ plugin: 'codebook', key: 'trail' } as const, null as CodebookTrail | null, { shape: 'trail-1' })
export const notice = atom({ plugin: 'codebook', key: 'notice' } as const, null as string | null)
/** The other stories a confirm_stories created (or the one followed before): polled only for what waits on you. */
export const watched = atom({ plugin: 'codebook', key: 'watched' } as const, [] as CodebookWatch[], { shape: 'watched-1' })

export const STORE_MODE = 'mode'
/**
 * What THIS session follows, under its own key. `$.store` is one file for the plugin, across every session and folder, so
 * a story kept there under one shared key was followed by every session that started afterwards: each polled it, each woke
 * itself to ask the person, each took the manager's part (found live: a session opened to remove a password spawned seven
 * factory workers for stories it never started). A new session, and a fork, has its own id and so follows nothing until it
 * starts a story or the person runs /factory there. A resumed session has the same id and carries on.
 */
export const STORE_SESSION = 'session-1:'
/** The keys every session used to share, before 0.14.0. */
const STORE_SHARED_BEFORE = ['active-1', 'watched-1']
/** A session not seen for this long has gone: its key is removed by the next session to start. */
export const KEEP_SESSION_MS = 30 * 24 * 3600 * 1000

type KeptSession = { at: number; active: CodebookActive | null; watched: CodebookWatch[] }

// Stop invalidates the generation before waiting for older ownership writes to finish. Its final clear
// therefore follows even a store write already in flight; an old adoption cannot repopulate resume state.
let ownershipChanges = Promise.resolve()
let stopping = 0
async function changeOwnership<T>($: EngineInterface, generation: number, change: () => Promise<T>): Promise<T | undefined> {
  const pending = ownershipChanges.catch(() => {}).then(async () => {
    if (!await continuationCurrent($, generation)) return
    return change()
  })
  ownershipChanges = pending.then(() => {}, () => {})
  return pending
}

/** Saves what this session follows, under its own key; nothing followed removes the key. */
async function keep($: EngineInterface): Promise<void> {
  const key = `${STORE_SESSION}${await $.session.id()}`
  const a = await read($, active)
  const list = await read($, watched)
  if (a === null && list.length === 0) await $.store.delete(key)
  else await $.store.set(key, { at: await $.clock.now(), active: a, watched: list } satisfies KeptSession)
}

/** At session start: what THIS session followed, if it is being resumed. Also clears the old shared keys and gone sessions. */
export async function restoreSession($: EngineInterface, generation: number): Promise<void> {
  for (const key of STORE_SHARED_BEFORE) await $.store.delete(key)
  const now = await $.clock.now()
  const own = `${STORE_SESSION}${await $.session.id()}`
  for (const key of await $.store.keys()) {
    if (!key.startsWith(STORE_SESSION) || key === own) continue
    const other = (await $.store.get(key)) as Partial<KeptSession> | undefined
    if (typeof other?.at !== 'number' || now - other.at > KEEP_SESSION_MS) await $.store.delete(key)
  }
  const kept = (await $.store.get(own)) as Partial<KeptSession> | undefined
  await changeOwnership($, generation, async () => {
    if (kept?.active && typeof kept.active.story === 'string' && (await read($, active)) === null) await update($, active, () => kept.active as CodebookActive)
    if (Array.isArray(kept?.watched) && (await read($, watched)).length === 0) await update($, watched, () => (kept.watched as CodebookWatch[]).filter(one => typeof one?.story === 'string'))
  })
}

// Wire shapes of the connector (docs/MCP-CONNECTOR.md in codebook-app), as far as the pane reads them.
type Worker = { type?: string; name?: string; person?: { name?: string; is_you?: boolean } | null }
type BoardStation = { station: string; name: string; ends_work?: string | null; worker?: Worker | null }
type Board = {
  factory: string
  name: string
  url?: string
  workflow?: { workflow: string; name: string } | null
  stations: BoardStation[]
}
type StatusStation = { station: string; name: string; run?: number; state?: string; summary?: string | null }
type WireEvent = {
  id: number
  kind: string
  occurred_at: string
  station?: string | null
  to_station?: string | null
  subject?: string | null
  detail?: string | null
  outcome?: string | null
  run?: number | null
  actor?: string | null
  card?: { reference?: number | string | null } | null
  who?: {
    agent?: { name?: string; role?: string | null } | null
    person?: { name?: string; is_you?: boolean } | null
    via?: string | null
  } | null
  where?: 'here' | 'cloud' | 'outside' | null
}
/** A question as CodeBook sends it: its text, or an object carrying the text (and maybe likely answers). */
type WireQuestion =
  | string
  | { delivery?: string; text?: string; question?: string | number; asked?: string; tools?: string[]; choices?: string[] | null; on_you?: boolean; run?: number | null; for?: string; decided_by?: string }
  | null
type Lease = { fence: number; expires_at?: string; expired?: boolean }
type RunLocation = {
  where: 'here' | 'cloud'
  execution_source?: {kind: string; connection_id: number} | null
  person?: { name?: string; is_you?: boolean } | null
  changeable?: boolean
  stations?: { station: string; name: string; runs: string }[]
}
export type Status = {
  story: { story: string; reference: string; title: string }
  factory: { factory: string; name: string }
  workflow?: { workflow: string; name: string } | null
  station: { station: string; name: string; worker?: Worker } | null
  in_backlog: boolean
  finished: string | null
  run: { run: number; state: string; where?: string } | null
  run_location?: RunLocation | null
  waiting:
    | null
    | {
        on: 'person' | 'outside_agent' | 'runner' | 'review'
        run: number
        on_you?: boolean
        delivery?: string
        tools?: string[]
        claimed?: boolean
        claimed_by_you?: boolean
        lease?: Lease | null
        pull_requests?: { pull_request_id: number; head_sha: string; number?: number; html_url?: string }[]
        on_approve?: { merge?: string; sentence?: string } | null
        /** A request_person wait: the agent's question (phase 1 contract item 6). */
        asked_at?: string
        question?: WireQuestion
      }
  /** A question for a person on the story (ask_person, an escalation): phase 1 contract items 4 and 6. */
  question?: WireQuestion
  done?: { needs_person?: boolean; sentence?: string } | null
  stations: StatusStation[]
  events: WireEvent[]
  last_event: number | null
  url?: string
}
type Started = {
  story: { story: string; reference: string; title: string }
  factory: { factory: string; name: string }
  workflow?: { workflow: string; name: string } | null
  station?: { station: string; name: string } | null
  run?: { run: number; state: string } | null
  run_location?: RunLocation | null
  url?: string
  next?: string
}
type FactoryList = {
  factories: {
    factory: string
    name: string
    workspace?: { name?: string }
    organization?: { name?: string } | null
    may_start_stories?: boolean
    url?: string
  }[]
}

// Module memory: rebuilt after a reload from the next poll.
let board: { key: string; stations: BoardStation[]; url: string | null } | null = null

function boardKey(a: CodebookActive): string {
  return `${a.factory}/${a.workflow ?? ''}`
}

export async function setLink($: EngineInterface, result: { ok: boolean; isSignIn?: boolean; message?: string }) {
  const next: CodebookLink = result.ok
    ? { state: 'ok' }
    : result.isSignIn
      ? { state: 'signin', message: result.message ?? '' }
      : { state: 'error', message: result.message ?? '' }
  await update($, link, () => next)
}

export async function loadFactories($: EngineInterface): Promise<string | null> {
  const listed = await call<FactoryList>($, 'list_factories', {})
  await setLink($, listed)
  if (!listed.ok) return listed.message
  const rows: CodebookFactory[] = listed.data.factories.map(f => ({
    factory: f.factory,
    name: f.name,
    workspace: f.workspace?.name ?? '',
    organization: f.organization?.name ?? null,
    mayStart: f.may_start_stories !== false,
    url: f.url ?? null,
  }))
  await update($, factories, () => rows)
  return null
}

async function loadBoard($: EngineInterface, a: CodebookActive): Promise<void> {
  if (board?.key === boardKey(a)) return
  const args: Record<string, unknown> = { factory: a.factory }
  if (a.workflow) args.workflow = a.workflow
  const got = await call<Board>($, 'factory_board', args)
  if (got.ok) board = { key: boardKey(a), stations: got.data.stations, url: got.data.url ?? null }
}

function workerOf(w: Worker | null | undefined): { type: string; name: string; isYou: boolean } {
  return {
    type: w?.type ?? 'none',
    name: w?.person?.name ?? w?.name ?? '',
    isYou: w?.person?.is_you === true,
  }
}

function eventText(e: WireEvent): string {
  const said = e.subject ?? e.outcome ?? e.detail
  if (said) return said
  switch (e.kind) {
    case 'card.created':
      return 'story added'
    case 'card.moved':
      return e.to_station ? `moved to ${e.to_station}` : 'moved'
    case 'run.queued':
      return 'queued'
    case 'run.started':
      return 'started'
    case 'run.external_sent':
      return 'waiting for an agent to take it'
    case 'run.passed':
      return 'passed'
    case 'run.failed':
      return 'failed'
    case 'run.blocked':
      return 'blocked'
    case 'human.approved':
      return `approved${e.actor ? ` by ${e.actor}` : ''}`
    case 'human.rejected':
      return `sent back${e.actor ? ` by ${e.actor}` : ''}`
    case 'card.finished':
      return 'story finished'
    default:
      return e.kind.replace(/[._]/g, ' ')
  }
}

function agentOf(e: WireEvent): string | null {
  const agent = e.who?.agent
  if (!agent?.name) return null
  return agent.role ? `${agent.name} (${agent.role})` : agent.name
}

/**
 * A station that waits on this person gets asked in the chat. A line in the transcript starts no turn, so with Claude
 * idle a story sat at Human review for 81 minutes until the person went to app.codebook.work and dragged it to Done
 * (found live, 2 Nov 2026). Once per waiting run (or question), a prompt wakes the session; the manager skill then
 * shows the work and asks "Approve, or send back?", or asks the question, and only the person's answer decides.
 */
export function waitingPrompt(
  reference: string,
  station: string | null,
  on: string | null,
  question: { text: string; choices: string[] } | null = null,
): string {
  const at = station ? ` at ${station}` : ''
  if (question !== null) {
    const likely = question.choices.length > 0 ? ` (likely answers: ${question.choices.join(' / ')})` : ''
    return (
      `CodeBook: ${reference} has a question for you${at}: "${question.text}"${likely}. Use the ` +
      `codebook:factory-manager skill: ask me this here, with its likely answers, then call answer_question with my ` +
      `words. Never call approve_station in place of an answer.`
    )
  }
  const what = on === 'review' ? 'a review' : 'approval'
  return (
    `CodeBook: ${reference} is waiting for your ${what}${at}. Use the codebook:factory-manager skill: show me what to ` +
    `look at (what was done, QA's verdict, the pull request) and what approving does, then ask me to approve or send ` +
    `it back. Call approve_station or send_back only after I answer.`
  )
}

/** A question's text and likely answers, from a string or an object carrying it; null when there is none. */
function questionOf(q: WireQuestion | undefined, personalWait: boolean): { text: string; choices: string[]; onYou: boolean } | null {
  if (q == null) return null
  if (typeof q === 'string') return q.trim() ? { text: q.trim(), choices: [], onYou: personalWait } : null
  const text = [q.text, q.asked, q.question].find((value): value is string => typeof value === 'string' && value.trim() !== '')?.trim()
  if (!text) return null
  const choices = Array.isArray(q.choices) ? q.choices.filter(c => typeof c === 'string' && c.trim() !== '') : []
  const onYou = (q.on_you ?? personalWait) && q.for !== 'manager' && q.decided_by !== 'manager'
  return { text, choices, onYou }
}

/**
 * What on this story waits for this person: one key (asked once per key), the prompt that asks it, and the question's
 * text when it is one. A question (a request_person wait's `waiting.question`, or `question` from ask_person or an
 * escalation) comes before an approval or a review. Null when nothing waits on this person.
 */
export function waitOf(s: Status, includeBoardOnly = false): { key: string; prompt: string; question: string | null } | null {
  const w = s.waiting
  const station = s.station?.name ?? null
  const personalWait = w?.on_you === true && (w.on === 'person' || w.on === 'review')
  const nestedBoard = w?.delivery === 'board_only' || (typeof w?.question === 'object' && w.question?.delivery === 'board_only')
  const topBoard = typeof s.question === 'object' && s.question?.delivery === 'board_only'
  const nested = (includeBoardOnly || !nestedBoard) ? questionOf(w?.question, personalWait) : null
  const top = (includeBoardOnly || !topBoard) ? questionOf(s.question, false) : null
  const fromRun = personalWait && nested?.onYou === true
  const q = fromRun ? nested : top
  if (q?.onYou) {
    const topId = s.question && typeof s.question === 'object' ? s.question.question : null
    const key = fromRun ? `question|${w.run}|${w.asked_at ?? q.text}`
      : typeof topId === 'number' ? `decision|${topId}` : `question||${q.text}`
    return {
      key,
      prompt: waitingPrompt(s.story.reference, station, w?.on ?? null, q),
      question: q.text,
    }
  }
  if (!personalWait || nested || (!includeBoardOnly && nestedBoard)) return null
  return { key: `${w.on}|${w.run}`, prompt: waitingPrompt(s.story.reference, station, w.on), question: null }
}

// Older story_status replies identify a question but only advertise whether the viewer can
// answer it. needs_you supplies its actual owner, including for pre-delegation questions.
async function confirmedStatus($: EngineInterface, s: Status): Promise<Status | null> {
  const w = s.waiting
  const question = typeof s.question === 'object' ? s.question : null
  const decision = typeof question?.question === 'number' && typeof question.asked === 'string' ? question : null
  const run = w?.on === 'person' && w.on_you && typeof w.question === 'string' && Array.isArray(w.tools) ? w : null
  if (!decision && !run) return s
  const needsOwner = run?.tools?.includes('answer_question') || decision?.tools?.includes('answer_question')
  type Item = { delivery?: string; kind?: string; answer_args?: { story?: string; kind?: string; question?: number }; for?: string; on_you?: boolean; story?: {story?: string}; question_id?: number; run?: number | null; question?: string }
  const result = needsOwner ? await call<{items?: Item[]}>($, 'needs_you', {factory: s.factory.factory, view: 'person'}) : null
  if (needsOwner && !result?.ok) {
    if (pendingAsks.has(s.story.story)) pendingAsks.set(s.story.story, null)
    return null
  }
  const items = result?.ok ? result.data.items ?? [] : []
  const mine = (id: string | number | undefined, runId: number | null, text: string | undefined) =>
    items.find(i => i.for === 'person' && i.on_you === true && i.story?.story === s.story.story &&
      i.question_id === id && (i.run ?? null) === runId && i.question === text &&
      (i.answer_args ? i.answer_args.story === s.story.story && i.answer_args.question === id &&
        i.answer_args.kind === (runId === null ? 'escalation' : 'run') : i.kind === 'question'))
  const latestDelivery = (item?: Item | null) => item?.delivery === 'chat' || item?.delivery === 'board_only' ? {delivery:item.delivery} : {}
  const runItem = run && mine(run.run, run.run, run.question as string)
  const decisionItem = decision && mine(decision.question, null, decision.asked)
  return {
    ...s,
    ...(run && {waiting: {...run, ...latestDelivery(runItem), on_you: !!runItem && Boolean(run.tools?.includes('answer_question'))}}),
    ...(decision && {question: {...decision, ...latestDelivery(decisionItem), on_you: !!decisionItem && decision.on_you !== false && Boolean(decision.tools?.includes('answer_question'))}}),
  }
}

// Asks wait here until the next timer tick sends them: a refresh also runs inside the tool.call hook of Claude's own
// CodeBook calls, where submitting would wait on the turn that hook holds. Never submit from a tool.call hook.
// null parks an undelivered prompt until its owner can be confirmed again.
const pendingAsks = new Map<string, string | null>()
let sendingAsks = false
let retryAsksAfter = 0

function askOnce(storyId: string, beforeKey: string | null, wait: { key: string; prompt: string } | null): void {
  if (wait === null) pendingAsks.delete(storyId)
  else if (wait.key !== beforeKey || pendingAsks.has(storyId)) pendingAsks.set(storyId, wait.key)
}

/** A queued question may have been answered or moved to board-only delivery before the next timer tick. */
export async function flushAsk($: EngineInterface): Promise<void> {
  if (stopping || sendingAsks || !pendingAsks.size) return
  sendingAsks = true
  try {
    const now = await $.clock.now()
    if (retryAsksAfter > now) return
    const ready: string[] = []
    const generation = await continuationGeneration($)
    const candidates = [...pendingAsks].filter(([, key]) => key !== null).slice(0, 2)
    for (const [story, key] of candidates) {
      const got = await call<Status>($, 'story_status', {story, limit: 1})
      if (!got.ok) {
        if (pendingAsks.get(story) === key) { pendingAsks.delete(story); pendingAsks.set(story, key) }
        retryAsksAfter = now + 4000
        continue
      }
      if (got.data.story.story !== story) { pendingAsks.delete(story); continue }
      const current = await confirmedStatus($, got.data)
      if (!await continuationCurrent($, generation)) return
      if (!current || pendingAsks.get(story) !== key) continue
      const wait = waitOf(current)
      pendingAsks.delete(story)
      if (wait?.key === key) ready.push(wait.prompt)
    }
    if (ready.length && !stopping) await $.prompt.submit({ text: ready.join('\n\n') })
  } finally { sendingAsks = false }
}

/** The chat line for an event of the followed story (G5b's who/where), or null for one not worth a line. */
export function narration(e: WireEvent, reference: string): string | null {
  const who = agentOf(e)
  const person = e.who?.person?.is_you ? 'you' : (e.who?.person?.name ?? e.actor ?? 'someone')
  const at = e.station ? ` at ${e.station}` : ''
  switch (e.kind) {
    case 'card.moved':
      return e.to_station ? `▸ ${reference} moved to ${e.to_station}.` : null
    case 'agent.assigned':
      // Also fired with no card when a station is given an agent: only a claim on a card is someone working.
      return e.card && e.where === 'here' ? `${who ?? 'An agent'} is working ${reference}${at}, here.` : null
    case 'run.started':
      return e.where === 'here' ? null : `${who ?? 'An agent'} started ${reference}${at} in ${e.where === 'outside' ? 'an outside runtime' : 'CodeBook'}.`
    case 'run.passed':
      return `✓ ${e.station ?? 'The station'} passed on ${reference}.`
    case 'run.failed':
      return `✗ ${e.station ?? 'The station'} failed on ${reference}${e.detail ? `: ${e.detail}` : '.'}`
    case 'run.blocked':
      return `${e.station ?? 'The station'} is blocked on ${reference}${e.detail ? `: ${e.detail}` : '.'}`
    case 'run.claim_expired':
      return `The claim on ${reference}${at} lapsed; it is waiting again.`
    case 'run.overlap':
      return `${e.detail ?? `${reference} touches the same files as another card.`} Neither was stopped: a person decides whether one waits.`
    case 'pr.linked':
      return `Pull request ${e.subject ?? ''} linked to ${reference}.`.replace('  ', ' ')
    case 'human.review_requested':
      return `${reference}${at} is waiting for a person's review.`
    case 'supervisor.escalated':
      return `The manager has a question on ${reference}.`
    case 'human.approved':
      return `${e.station ?? 'The station'} approved by ${person} on ${reference}.`
    case 'human.rejected':
      return `${e.station ?? 'The station'} sent back by ${person} on ${reference}.`
    case 'card.finished':
      return `${reference} is done.`
    default:
      return null
  }
}

/** Asks story_status for the followed story and folds it into the pane's values. */
export async function refresh($: EngineInterface, generation?: number): Promise<void> {
  generation ??= await continuationGeneration($)
  if (stopping || !await continuationCurrent($, generation)) return
  const a = await read($, active)
  if (a === null) return
  await loadBoard($, a)
  if (!await continuationCurrent($, generation)) return
  const before = await read($, story)
  const args: Record<string, unknown> = { story: a.story, limit: 50 }
  if (a.factory) args.factory = a.factory
  if (a.workflow) args.workflow = a.workflow
  if (before?.lastEvent != null) args.after = before.lastEvent
  const got = await call<Status>($, 'story_status', args)
  if (!await continuationCurrent($, generation)) return
  await setLink($, got)
  if (!got.ok) return
  const s = await confirmedStatus($, got.data)
  if (!s) return
  await observeContinuation($, a.story, s, generation)
  if (!await continuationCurrent($, generation)) return
  const byStation = new Map(s.stations.map(one => [one.station, one]))
  const runsAt = new Map((s.run_location?.stations ?? []).map(one => [one.station, one.runs]))
  const fromBoard: BoardStation[] = board?.stations ?? s.stations.map(one => ({ station: one.station, name: one.name }))
  const listed = fromBoard.filter(one => one.ends_work == null)
  const stations: CodebookStation[] = listed.map(one => {
    const ran = byStation.get(one.station)
    const isCurrent = s.station?.station === one.station
    const worker = workerOf(one.worker)
    const state = isCurrent && s.run ? s.run.state : (ran?.state ?? 'idle')
    return {
      station: one.station,
      name: one.name,
      workerType: worker.type,
      workerName: worker.name,
      isYou: worker.isYou,
      state,
      run: isCurrent && s.run ? s.run.run : (ran?.run ?? null),
      summary: ran?.summary ?? null,
      runs: runsAt.get(one.station) ?? null,
      isCurrent,
    }
  })
  const w = s.waiting
  const wait = waitOf(s)
  const next: CodebookStory = {
    stations,
    finished: s.finished,
    inBacklog: s.in_backlog,
    runHere: s.run_location ? s.run_location.where === 'here' : null,
    canMove: s.run_location?.changeable !== false,
    waitingOn: w?.on ?? null,
    waitingRun: w?.run ?? null,
    waitingOnYou: w?.on_you === true,
    waitingClaimed: w?.claimed === true,
    waitingClaimedByYou: w?.claimed_by_you === true,
    waitingFence: w?.lease?.fence ?? null,
    leaseExpired: w?.lease?.expired === true,
    pullRequests: (w?.pull_requests ?? []).map(pr => ({
      pull_request_id: pr.pull_request_id,
      head_sha: pr.head_sha,
      number: pr.number ?? null,
      html_url: pr.html_url ?? null,
    })),
    onApprove: typeof w?.on_approve?.sentence === 'string' ? w.on_approve.sentence : null,
    leftForPerson: s.done?.needs_person === true && typeof s.done.sentence === 'string' ? s.done.sentence : null,
    question: waitOf(s, true)?.question ?? null,
    waitKey: wait?.key ?? null,
    lastEvent: s.last_event ?? before?.lastEvent ?? null,
    checkedAt: await $.clock.now(),
  }
  await changeOwnership($, generation, async () => {
    await update($, story, () => next)
    if (!await continuationCurrent($, generation)) return
    // A line in the chat for each new event; the first look at a story only fills the pane.
    if (before !== null) {
      for (const e of s.events) {
        if (e.id <= (before.lastEvent ?? 0)) continue
        const line = narration(e, s.story.reference)
        if (line) $.ui.log(`CodeBook: ${line}`)
      }
      if (next.leftForPerson && !before.leftForPerson) $.ui.log(`CodeBook: ${s.story.reference} is done, but ${next.leftForPerson}`)
      if (next.question !== null && next.waitKey !== null && next.waitKey !== before.waitKey) {
        $.ui.log(`CodeBook: ${s.story.reference} asks you: "${next.question}"`)
      }
    }
    askOnce(a.story, before?.waitKey ?? null, wait)
  })
  if (!await continuationCurrent($, generation)) return
  if (before === null || (s.last_event ?? null) !== (before.lastEvent ?? null)) await loadTrail($, s.story.story, generation)
  if (!await continuationCurrent($, generation)) return
  if (s.events.length > 0) {
    const rows: CodebookEvent[] = s.events.map(e => ({
      id: e.id,
      kind: e.kind,
      station: e.station ?? null,
      text: eventText(e),
      at: e.occurred_at,
    }))
    await changeOwnership($, generation, () => update($, events, list => {
      const seen = new Set(list.map(one => one.id))
      return [...list, ...rows.filter(one => !seen.has(one.id))].slice(-40)
    }))
  }
  // A story followed by its id alone (from confirm_stories) learns its factory here.
  const known: CodebookActive = {
    ...a,
    factory: a.factory || s.factory.factory,
    factoryName: a.factoryName || s.factory.name,
    workflow: a.workflow ?? s.workflow?.workflow ?? null,
    reference: a.reference || s.story.reference,
    title: a.title || s.story.title,
    url: s.url ?? a.url,
  }
  if (JSON.stringify(known) !== JSON.stringify(a)) await changeOwnership($, generation, () => update($, active, () => known))
}

/**
 * Polls the other stories this session follows (every story a confirm_stories created, not only the one the pane
 * shows) and queues the ask for whatever starts waiting on this person there. A finished story stops being polled.
 *
 * ONE story per tick, in turn: the connector allows 120 requests a minute per person, and its workers and the manager need
 * most of that. Polling every followed story on every tick went over it at seven stories, and a sign-in over the limit drops
 * the connector. A story waiting on the person is told at most (stories × the tick) later.
 */
let nextWatched = 0

export async function refreshWatched($: EngineInterface): Promise<void> {
  if (stopping) return
  const generation = await continuationGeneration($)
  const list = await read($, watched)
  if (list.length === 0) return
  const one = list[nextWatched % list.length]!
  nextWatched = (nextWatched + 1) % Math.max(1, list.length)
  const got = await call<Status>($, 'story_status', { story: one.story, limit: 1 })
  if (!got.ok || !await continuationCurrent($, generation)) return
  const s = await confirmedStatus($, got.data)
  if (!s) return
  await observeContinuation($, one.story, s, generation)
  if (!await continuationCurrent($, generation)) return
  const wait = waitOf(s)
  // Against the list as it is now: a story the person or Claude added while this poll ran stays.
  await changeOwnership($, generation, async () => {
    askOnce(one.story, one.waitKey, wait)
    await update($, watched, now =>
      s.finished !== null
        ? now.filter(n => n.story !== one.story)
        : now.map(n => (n.story === one.story ? { ...n, reference: s.story.reference || n.reference, waitKey: wait?.key ?? null, question: wait?.question ?? null } : n)),
    )
    await keep($)
  })
}

/** Offers the person's answer to the question waiting on the followed story: "Answer #57: " in their prompt box. */
export async function answer($: EngineInterface): Promise<void> {
  const a = await read($, active)
  if (a === null) return
  const filled = await $.prompt.fill({ text: `Answer ${a.reference}: `, mode: 'replace' })
  await update($, notice, () =>
    filled.isFilled ? 'Type your answer after "Answer" in your prompt box and press Enter.' : `Answer in the chat: "Answer ${a.reference}: …"`,
  )
}

type Trail = {
  comments?: { id: number; author: string; text: string; at: string }[]
  artifacts?: { id: number; kind: string; title: string; url?: string | null }[]
  pull_requests?: { number: number; title?: string; state?: string; repository?: string; url?: string }[]
}

/** The card's trail for the pane (G5b story_trail): pull requests, the latest comments, the artifacts. */
async function loadTrail($: EngineInterface, storyId: string, generation: number): Promise<void> {
  const got = await call<Trail>($, 'story_trail', { story: storyId })
  if (!got.ok) return
  const t = got.data
  const next: CodebookTrail = {
    pullRequests: (t.pull_requests ?? []).map(pr => ({
      label: `${pr.repository ?? ''}#${pr.number}${pr.title ? ` ${pr.title}` : ''}`.trim(),
      url: pr.url ?? null,
      state: pr.state ?? null,
    })),
    comments: (t.comments ?? []).slice(-3).map(c => ({ id: c.id, author: c.author, text: c.text.split('\n')[0]?.slice(0, 160) ?? '' })),
    artifacts: (t.artifacts ?? []).length,
  }
  await changeOwnership($, generation, () => update($, trail, () => next))
}

/** Starts following a story, in this session: the pane and the timer read it, and it is kept for this session's resume. */
export async function follow($: EngineInterface, a: CodebookActive, generation: number): Promise<boolean> {
  if (stopping || !await continuationCurrent($, generation)) return false
  await watchContinuation($, a.story, a.reference, a.factory, false, generation)
  await changeOwnership($, generation, async () => {
    board = null
    await update($, active, () => a)
    await update($, story, () => null)
    await update($, events, () => [])
    await update($, trail, () => null)
    await update($, sendingBack, () => false)
    await keep($)
  })
  if (stopping || !await continuationCurrent($, generation)) return false
  await refresh($, generation)
  return !stopping && await continuationCurrent($, generation)
}

export async function unfollow($: EngineInterface): Promise<void> {
  stopping++
  pendingAsks.clear()
  retryAsksAfter = 0
  try {
    await stopContinuation($)
    await changeOwnership($, await continuationGeneration($), async () => {
      pendingAsks.clear()
      board = null
      await update($, watched, () => [])
      await update($, active, () => null)
      await update($, story, () => null)
      await update($, events, () => [])
      await update($, trail, () => null)
      await update($, notice, () => null)
      await keep($)
    })
  } finally { stopping-- }
}

/** Sets where the next stories run and, when a story is followed, moves that story there too (set_run_location). */
// Writes go through the person and Claude, never straight from the pane: the desktop's auto mode judges each write
// against the request that asked for it, and a button press is no request. So a press puts the request, in plain
// words, into the person's prompt box; they send it with Enter, Claude makes the call, and adopt() below folds the
// answer back into the pane. Where the box cannot take it, the words are copied for them to paste.

/** Offers the person's request in their prompt box (or on the clipboard); the person sends it. */
async function offer($: EngineInterface, text: string, what: string): Promise<void> {
  const filled = await $.prompt.fill({ text, mode: 'replace' })
  if (filled.isFilled) {
    await update($, notice, () => `${what} is in your prompt box: press Enter to send it.`)
    return
  }
  const copied = await $.ui.copy({ text })
  await update($, notice, () =>
    copied.isCopied ? `${what} is copied: paste it into the chat and send it.` : `Send this in the chat: ${text}`,
  )
}

function storyRef(a: CodebookActive): string {
  return `CodeBook story ${a.reference} "${a.title}" (story id ${a.story}, factory ${a.factoryName}, factory id ${a.factory}${a.workflow ? `, workflow ${a.workflow}` : ''})`
}

/** Sets where the next stories run and, when a story is followed, offers the request that moves it too. */
export async function setMode($: EngineInterface, to: CodebookMode): Promise<string | null> {
  await update($, mode, () => to)
  await $.store.set(STORE_MODE, to)
  const a = await read($, active)
  const s = await read($, story)
  const next =
    to === 'here'
      ? 'Agent stations run here, with your Claude, in this checkout.'
      : "Agent stations run in CodeBook's cloud."
  if (a === null || s === null || s.finished !== null || s.runHere === (to === 'here')) {
    await update($, notice, () => next)
    return null
  }
  if (!s.canMove) {
    const said = 'A station of this story is being worked here right now; it can move once that run is reported.'
    await update($, notice, () => said)
    return said
  }
  await offer(
    $,
    `Move the agent stations of ${storyRef(a)} to ${to === 'here' ? 'run here, on my computer (set_run_location "here")' : 'run in CodeBook\'s cloud (set_run_location "cloud")'}.`,
    'The request to move the story',
  )
  return null
}

/**
 * Splits `/factory run`'s words into a factory and the request: the longest run of leading words that names one of the
 * person's factories (any case; "Bug fix factory" may be typed unquoted), else the factory picked in the pane, else the
 * only factory. Null when none of those holds, so a request's first word is never taken for a factory ("we have…").
 */
export function splitRun(args: string[], names: string[], pickedName: string | null): { factory: string; title: string } | null {
  for (let n = args.length; n >= 1; n--) {
    const said = args.slice(0, n).join(' ').toLowerCase()
    const name = names.find(candidate => candidate.toLowerCase() === said)
    if (name) return { factory: name, title: args.slice(n).join(' ') }
  }
  const fallback = pickedName ?? (names.length === 1 ? names[0] : null)
  return fallback && args.length > 0 ? { factory: fallback, title: args.join(' ') } : null
}

/** The words that start work: Run here hands the request to the factory-manager skill (stories, "proceed?", then
 * every station here); Run in CodeBook starts one story in CodeBook's cloud. */
export function startRequest(factory: string, title: string, where: CodebookMode): string {
  const said = title.replace(/"/g, "'")
  return where === 'here'
    ? `Use the codebook:factory-manager skill to run this here, in the CodeBook factory "${factory}": ${said}`
    : `Start a story in the CodeBook factory "${factory}" titled "${said}", with its agent stations run in CodeBook's cloud (start_story with run_location "cloud").`
}

/** Offers the start request from the pane. */
export async function startStory($: EngineInterface, factory: string, title: string, where: CodebookMode): Promise<void> {
  await offer($, startRequest(factory, title, where), 'The request to start the story')
}

// A call Claude made changed something, so the next tick polls even when the story looks quiet.
let pollSoon = false

/** Whether a call asked for a poll since the last one. Reading it clears it. */
export function takePollSoon(): boolean {
  const asked = pollSoon
  pollSoon = false
  return asked
}

/** Folds the answer of a connector call Claude made back into the pane: a started story is followed, others ask the timer to poll. */
export async function adopt($: EngineInterface, tool: string, data: unknown, generation: number): Promise<void> {
  if (stopping || !await continuationCurrent($, generation)) return
  if (tool === 'start_story') {
    const s = data as Started | null
    if (!s?.story?.story) return
    await watchContinuation($, s.story.story, s.story.reference, s.factory.factory, true, generation)
    if (!await follow($, {
      story: s.story.story,
      factory: s.factory.factory,
      factoryName: s.factory.name,
      workflow: s.workflow?.workflow ?? null,
      reference: s.story.reference,
      title: s.story.title,
      url: s.url ?? null,
    }, generation)) return
    await changeOwnership($, generation, () => update($, notice, () => (s.next ? s.next : `Following ${s.story.reference}.`)))
    return
  }
  if (tool === 'confirm_stories') {
    await adoptContinuation($, data, generation)
    if (stopping || !await continuationCurrent($, generation)) return
    type Created = { story: string; reference: string; title: string; url?: string }
    const created = (data as { created?: Created[] } | null)?.created ?? []
    const first = created[0]
    if (first) {
      const a = await read($, active)
      const s = await read($, story)
      // Every story created is followed: the pane shows the first; the rest (and a story the pane showed before, still
      // moving) are polled for whatever waits on this person.
      const others: CodebookWatch[] = created.slice(1).map(c => ({ story: c.story, reference: c.reference, title: c.title, url: c.url ?? null, waitKey: null, question: null }))
      if (a !== null && a.story !== first.story && !created.some(c => c.story === a.story) && s?.finished == null) {
        others.push({ story: a.story, reference: a.reference, title: a.title, url: a.url, waitKey: s?.waitKey ?? null, question: s?.question ?? null })
      }
      const isNew = a === null || a.story !== first.story
      if (!await follow($, {
        story: first.story,
        factory: '',
        factoryName: '',
        workflow: null,
        reference: first.reference,
        title: first.title,
        url: first.url ?? null,
      }, generation)) return
      await changeOwnership($, generation, async () => {
        const list = await update($, watched, now => [...now.filter(n => n.story !== first.story && !others.some(o => o.story === n.story)), ...others])
        await keep($)
        if (isNew && await continuationCurrent($, generation)) {
          const also = list.map(one => one.reference)
          await update($, notice, () =>
            also.length > 0 ? `Following ${first.reference}; also following ${also.join(', ')} for anything that needs you.` : `Following ${first.reference}.`,
          )
        }
      })
      return
    }
  }
  const said = (data as { next?: unknown } | null)?.next
  if (!await continuationCurrent($, generation)) return
  if (typeof said === 'string') await changeOwnership($, generation, () => update($, notice, () => said))
  // Never a poll per call: with eight workers side by side that was over half the connector's 120 requests a minute,
  // and the workers' own calls were refused. The pane catches up on the next tick, within POLL_MS.
  pollSoon = true
}

export async function approve($: EngineInterface): Promise<void> {
  const a = await read($, active)
  const s = await read($, story)
  if (a === null || s === null) return
  const station = s.stations.find(one => one.isCurrent)?.name ?? 'current'
  const heads = s.pullRequests.map(pr => ({ pull_request_id: pr.pull_request_id, head_sha: pr.head_sha }))
  await offer(
    $,
    `Approve the ${station} station of ${storyRef(a)} with approve_station` +
      (heads.length > 0 ? `, binding the pull request heads ${JSON.stringify(heads)}.` : '.') +
      (s.onApprove !== null
        ? ` (CodeBook says: ${s.onApprove})`
        : heads.length > 0
          ? ' (Approving may merge the pull request: this factory can merge on approval.)'
          : ''),
    'The approval',
  )
}

export async function sendBack($: EngineInterface, reason: string): Promise<void> {
  const a = await read($, active)
  const s = await read($, story)
  if (a === null || reason.trim() === '') return
  const station = s?.stations.find(one => one.isCurrent)?.name ?? 'current'
  await update($, sendingBack, () => false)
  await offer(
    $,
    `Send the ${station} station of ${storyRef(a)} back with send_back, reason: "${reason.trim().replace(/"/g, "'")}".`,
    'The send-back',
  )
}
