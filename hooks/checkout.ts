// A checkout that knows its factory (0.20.0; codebook-app docs/MCP-CONNECTOR.md §30).
//
// When a session works in a folder whose git origin is a repository one of the person's CodeBook factories works on,
// this module finds that out by itself. At the start of each new coding job there the model asks the person "Use the
// factory for this?" (SD-402): after Yes the session is that factory's manager for the job, with the manager's
// instructions as CodeBook words them (`checkout_factory`, the same text ChatGPT and Codex are given); after No the job
// works as usual. The latest answer is kept per session and repository. The module also tells register.tsx when a
// `git push`, `gh pr create` or `gh pr merge` should be put to the person first (not while the latest answer is No).
// In any other folder it adds nothing and asks nothing.
//
// It never slows or fails a session: every git call and every call to CodeBook is bounded, a session that is signed
// out or offline simply learns nothing (and is asked again in a few minutes, not on every prompt), and what CodeBook
// last answered for a repository is kept, so the next session in that folder knows at once and asks again behind it.
//
// What is sent to CodeBook: the repository's host and "owner/name", never the address as git holds it (which may
// carry a user name or a token) and never the folder.
//
// What is kept on this computer only (local.ts): the build folder of each repository, asked for beside "Use the
// factory for this?" when none is saved or it has moved, and "I always work outside the factory in this repository"
// (/factory outside always), which CodeBook no longer keeps.

import type { EngineInterface } from 'claude-code'

import { call } from './connector'
import { FOLDER_HEADER, folderAsk, folderNeed, folderQuestion, isOutsideAlways, noteAsked, repoKey, setOutsideAlways } from './local'

/** What `checkout_factory` answers, as far as this module reads it. */
export type CheckoutAnswer = {
  repository?: { name?: string; host?: string | null }
  factory_work?: boolean
  outside?: boolean
  factories?: { factory?: string; name?: string; outside?: boolean; standing_decisions?: number | null; merge?: { at_done?: boolean; person_station?: string | null; who?: string | null } | null }[]
  instructions?: string | null
  message?: string
}

/** What CodeBook last said about one repository. */
export type Known = {
  key: string
  at: number
  repository: string
  factoryWork: boolean
  outside: boolean
  factories: string[]
  instructions: string | null
  /** The ids of the factories working here, when CodeBook said. */
  factoryIds?: string[]
  /** How many standing decisions the factory has, when CodeBook said. */
  standing?: number | null
  /** True only when every factory working here says CodeBook merges at Done and keeps no person's station. */
  mergesAtDone?: boolean
  /** Who merges, in one sentence, when it is not CodeBook alone; null when CodeBook did not say. */
  mergeWho?: string | null
}

/** A folder that is a git checkout with an origin on a host. */
export type Checkout = { top: string; host: string; name: string; key: string }

const STORE = 'checkout-1:'
const STORE_OUTSIDE = 'checkout-outside-1:'
const STORE_ANSWER = 'checkout-answer-1:'
const FRESH_MS = 60 * 1000
const REFRESH_WAIT_MS = 1000
const KEEP_MS = 30 * 24 * 3600 * 1000
const RETRY_MS = 5 * 60 * 1000
const GIT_MS = 3000
const FOLDER_MS = 60 * 1000

/** `{ host, name }` from an origin in any spelling; null for a folder, a bundle or anything that is not a host's repository. */
export function remoteOf(origin: string): { host: string; name: string } | null {
  const text = origin.trim()
  if (text === '' || /\s/.test(text)) return null
  let host = ''
  let path = ''
  const url = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(text)
  const scp = url ? null : /^(?:[^@/:]+@)?([A-Za-z0-9.-]+):(?!\/)(.+)$/.exec(text)
  if (url) {
    if (!/^(?:https?|ssh|git|git\+ssh):/i.test(text)) return null
    host = url[1] ?? ''
    path = url[2] ?? ''
  } else if (scp) {
    host = scp[1] ?? ''
    path = scp[2] ?? ''
  } else return null
  const segments = path.replace(/\/+$/, '').replace(/\.git$/i, '').split('/').filter(part => part !== '')
  if (segments.length < 2 || segments.some(part => !/^[A-Za-z0-9._~-]+$/.test(part))) return null
  host = host.toLowerCase().replace(/^www\./, '')
  if (host === 'ssh.github.com') host = 'github.com'
  return { host, name: segments.join('/') }
}

// Module memory: rebuilt after a reload from the store and the next prompt.
const folders = new Map<string, { at: number; checkout: Checkout | null }>()
const pending = new Map<string, Promise<Known | null>>()
const failed = new Map<string, number>()
/** Per session: the repository whose note the model has been given, for which answer, and when. */
const told = new Map<string, { key: string; at: number; answer: Answer | null }>()

/** For tests: forget what this process learned. */
export function forgetCheckouts(): void {
  folders.clear()
  pending.clear()
  failed.clear()
  told.clear()
}

/** `work`, or null when it has not settled within `ms` (or failed). The wait is the engine's clock: a module has no timer of its own. */
async function within<T>($: EngineInterface, work: Promise<T>, ms: number): Promise<T | null> {
  const late = $.clock.sleep(ms).then(() => null, () => null)
  return Promise.race([work.catch(() => null), late])
}

async function git($: EngineInterface, dir: string, args: string[]): Promise<string | null> {
  try {
    const got = await $.process.run(['git', '-C', dir, ...args], { timeoutMs: GIT_MS })
    return got.exitCode === 0 ? got.stdout.trim() : null
  } catch {
    return null
  }
}

/** The checkout a folder is in, or null: not a git checkout, no origin, or an origin that is not on a host. */
export async function checkoutOf($: EngineInterface, dir: string): Promise<Checkout | null> {
  const now = await $.clock.now()
  const seen = folders.get(dir)
  if (seen && now - seen.at < FOLDER_MS) return seen.checkout
  let checkout: Checkout | null = null
  const origin = await git($, dir, ['remote', 'get-url', 'origin'])
  const remote = origin === null ? null : remoteOf(origin.split('\n')[0] ?? '')
  if (remote !== null) {
    const top = (await git($, dir, ['rev-parse', '--show-toplevel'])) ?? dir
    checkout = { top, host: remote.host, name: remote.name, key: `${remote.host}/${remote.name}`.toLowerCase() }
  }
  folders.set(dir, { at: now, checkout })
  return checkout
}

function knownOf(key: string, at: number, data: CheckoutAnswer | null): Known | null {
  if (data === null || typeof data.factory_work !== 'boolean') return null
  const factories = (data.factories ?? []).map(one => one.name).filter((name): name is string => typeof name === 'string' && name !== '')
  const factoryIds = (data.factories ?? []).map(one => one.factory).filter((id): id is string => typeof id === 'string' && id !== '')
  const active = (data.factories ?? []).filter(one => one.outside !== true)
  const mergesAtDone = active.length > 0 && active.every(one => one.merge?.at_done === true && !one.merge.person_station)
  const keeper = active.find(one => one.merge && !(one.merge.at_done === true && !one.merge.person_station))
  const mergeWho = keeper?.merge ? (typeof keeper.merge.who === 'string' && keeper.merge.who !== '' ? keeper.merge.who
    : keeper.merge.person_station ? `a person at the station "${keeper.merge.person_station}"` : 'a person') : null
  return {
    key,
    at,
    mergesAtDone,
    standing: (data.factories ?? []).reduce<number | null>((sum, one) => (typeof one.standing_decisions === 'number' && one.standing_decisions >= 0 ? (sum ?? 0) + one.standing_decisions : sum), null),
    mergeWho,
    repository: data.repository?.name ?? key,
    factoryWork: data.factory_work,
    outside: data.outside === true,
    factories: [...new Set(factories)],
    instructions: typeof data.instructions === 'string' && data.instructions !== '' ? data.instructions : null,
    factoryIds: [...new Set(factoryIds)],
  }
}

async function stored($: EngineInterface, key: string): Promise<Known | null> {
  const kept = (await $.store.get(STORE + key)) as Partial<Known> | undefined
  return kept && typeof kept.at === 'number' && typeof kept.factoryWork === 'boolean' && Array.isArray(kept.factories) ? (kept as Known) : null
}

async function ask($: EngineInterface, checkout: Checkout): Promise<Known | null> {
  const got = await call<CheckoutAnswer>($, 'checkout_factory', { repository: checkout.name, host: checkout.host })
  const now = await $.clock.now()
  const known = got.ok ? knownOf(checkout.key, now, got.data) : null
  if (known === null) {
    failed.set(checkout.key, now)
    return null
  }
  failed.delete(checkout.key)
  await $.store.set(STORE + checkout.key, known)
  return known
}

function lookup($: EngineInterface, checkout: Checkout): Promise<Known | null> {
  const running = pending.get(checkout.key)
  if (running) return running
  const work = ask($, checkout)
    .catch(() => null)
    .finally(() => pending.delete(checkout.key))
  pending.set(checkout.key, work)
  return work
}

/**
 * What CodeBook says about a checkout's repository. An answer kept within the last minute is used as it is. An older
 * one is asked again, waited for one second at most, and used as kept when CodeBook does not answer in time: so a
 * switch the person flipped on the website is seen within a minute, and a session offline keeps what it knew. With
 * nothing kept, CodeBook is asked and waited for at most `waitMs`. Null when nothing is known in time.
 */
export async function knownFor($: EngineInterface, checkout: Checkout, waitMs: number): Promise<Known | null> {
  const now = await $.clock.now()
  const kept = await stored($, checkout.key)
  const recentlyFailed = now - (failed.get(checkout.key) ?? 0) < RETRY_MS
  if (kept !== null) {
    // A question already on its way (a session that has just started asks again) is worth the same short wait.
    const running = pending.get(checkout.key)
    if (running === undefined && (now - kept.at <= FRESH_MS || recentlyFailed)) return kept
    const again = running ?? lookup($, checkout)
    return waitMs > 0 ? ((await within($, again, Math.min(waitMs, REFRESH_WAIT_MS))) ?? kept) : kept
  }
  if (recentlyFailed) return null
  const work = lookup($, checkout)
  return waitMs > 0 ? within($, work, waitMs) : null
}

/**
 * At session start: ask CodeBook about the folder's repository again, whatever is kept, without waiting. A session
 * started after the person flipped their switch on the website, or after a repository joined or left a factory, then
 * knows by its first prompt.
 */
export async function askAtStart($: EngineInterface, dir: string): Promise<void> {
  const checkout = await checkoutOf($, dir)
  if (checkout === null) return
  const now = await $.clock.now()
  if (now - (failed.get(checkout.key) ?? 0) < RETRY_MS) return
  void lookup($, checkout)
}

/** A connector answer the model itself asked for: kept, so the session need not ask again. */
export async function adoptCheckout($: EngineInterface, tool: string, args: unknown, data: unknown): Promise<void> {
  if (tool !== 'checkout_factory') return
  const asked = args as { repository?: unknown; host?: unknown } | null
  const answered = data as (CheckoutAnswer & { repository?: unknown; outside?: boolean }) | null
  const named = typeof asked?.repository === 'string' ? asked.repository : ''
  const remote = remoteOf(named) ?? (typeof asked?.host === 'string' && /^[^/\s]+\/[^\s]+$/.test(named) ? { host: asked.host.toLowerCase(), name: named.replace(/\.git$/i, '') } : null)
  if (remote === null || answered === null) return
  const key = `${remote.host}/${remote.name}`.toLowerCase()
  const known = knownOf(key, await $.clock.now(), answered)
  if (known !== null) await $.store.set(STORE + key, known)
}

// ── "myself, in this session" ───────────────────────────────────────────────

type KeptOutside = { at: number; keys: string[] }

async function outsideKeys($: EngineInterface): Promise<string[]> {
  const kept = (await $.store.get(STORE_OUTSIDE + (await $.session.id()))) as Partial<KeptOutside> | undefined
  return Array.isArray(kept?.keys) ? kept.keys.filter((key): key is string => typeof key === 'string') : []
}

/** Turn the factory off (or back on) for this session in one repository. */
export async function setSessionOutside($: EngineInterface, key: string, outside: boolean): Promise<void> {
  const own = STORE_OUTSIDE + (await $.session.id())
  const keys = (await outsideKeys($)).filter(one => one !== key)
  if (outside) keys.push(key)
  if (keys.length === 0) await $.store.delete(own)
  else await $.store.set(own, { at: await $.clock.now(), keys } satisfies KeptOutside)
}

// ── "Use the factory for this?" ─────────────────────────────────────────────

/** The question asked at the start of each new coding job in a factory's checkout, word for word. */
export const QUESTION = 'Use the factory for this?'

/** The person's latest answer to QUESTION in this session, for one repository. */
export type Answer = 'yes' | 'no'

type KeptAnswers = { at: number; answers: Record<string, Answer> }

async function keptAnswers($: EngineInterface): Promise<Record<string, Answer>> {
  const kept = (await $.store.get(STORE_ANSWER + (await $.session.id()))) as Partial<KeptAnswers> | undefined
  const answers: Record<string, Answer> = {}
  for (const [key, value] of Object.entries(kept?.answers ?? {})) if (value === 'yes' || value === 'no') answers[key] = value
  return answers
}

/** This session's latest answer for one repository, or null when the question has not been answered yet. */
export async function answerFor($: EngineInterface, key: string): Promise<Answer | null> {
  return (await keptAnswers($))[key] ?? null
}

/** Keep the latest answer for one repository in this session: it replaces the earlier one. */
export async function setAnswer($: EngineInterface, key: string, answer: Answer): Promise<void> {
  const answers = { ...(await keptAnswers($)), [key]: answer }
  await $.store.set(STORE_ANSWER + (await $.session.id()), { at: await $.clock.now(), answers } satisfies KeptAnswers)
}

/**
 * An AskUserQuestion call that has been answered: when the session is in a factory's checkout, the question is exactly
 * QUESTION and the answer exactly "Yes" or "No", the answer is kept and the note for it is returned, for the model to
 * read with the tool's result. Anything else (an answer typed under Other, a dismissed question, another question,
 * another folder) records nothing and returns null.
 */
export async function hearAnswer($: EngineInterface, input: unknown, result: unknown): Promise<string | null> {
  const asked = (input as { questions?: unknown } | null)?.questions
  if (!Array.isArray(asked) || !asked.some(one => (one as { question?: unknown } | null)?.question === QUESTION)) return null
  const given = (result as { answers?: unknown } | null)?.answers ?? (input as { answers?: unknown } | null)?.answers
  const said = given !== null && typeof given === 'object' ? (given as Record<string, unknown>)[QUESTION] : undefined
  if (said !== 'Yes' && said !== 'No') return null
  const here = await factoryHere($, await $.session.cwd(), 1000)
  if (here === null) return null
  const answer: Answer = said === 'Yes' ? 'yes' : 'no'
  await setAnswer($, here.checkout.key, answer)
  told.set(await $.session.id(), { key: here.checkout.key, at: await $.clock.now(), answer })
  return contextText(here.checkout, here.known, answer, await folderNote($, here.checkout, here.known, answer).catch(() => null))
}

/** At session start: sessions that have gone leave nothing behind, and neither do repositories not seen for a month. */
export async function sweepCheckouts($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  const session = await $.session.id()
  const own = [STORE_OUTSIDE + session, STORE_ANSWER + session]
  for (const key of await $.store.keys()) {
    if (own.includes(key) || !(key.startsWith(STORE_OUTSIDE) || key.startsWith(STORE_ANSWER) || key.startsWith(STORE))) continue
    const kept = (await $.store.get(key)) as { at?: unknown } | undefined
    if (typeof kept?.at !== 'number' || now - kept.at > KEEP_MS) await $.store.delete(key)
  }
}

// ── what the session is told ────────────────────────────────────────────────

/** The factory's checkout this session is in and works inside of, with the session's latest answer there, or null. */
export async function factoryHere($: EngineInterface, dir: string, waitMs: number): Promise<{ checkout: Checkout; known: Known; answer: Answer | null } | null> {
  const checkout = await checkoutOf($, dir)
  if (checkout === null) return null
  const known = await knownFor($, checkout, waitMs)
  if (known === null || !known.factoryWork || known.outside) return null
  if ((await outsideKeys($)).includes(checkout.key)) return null
  if (await isOutsideAlways($, checkout.name)) return null
  return { checkout, known, answer: await answerFor($, checkout.key) }
}

const names = (known: Known): string => known.factories.map(name => `"${name}"`).join(', ') || 'a CodeBook factory'

/** The one line about the factory's standing decisions: how many, when CodeBook said, and where they are. */
export function standingLine(known: Known): string {
  const count = typeof known.standing === 'number' ? `The factory has ${known.standing} standing decision${known.standing === 1 ? '' : 's'}; ` : ''
  return `Standing decisions: ${count}manager_brief carries them in manager_brief.memory. Read it before anything else.`
}

/** The line that keeps the question asked at each new job, after an answer. */
const askAgain = `At the next new coding job, ask "${QUESTION}" again.`

/**
 * What the model reads when the session is in a factory's checkout: CodeBook's own words, then what only Claude Code
 * adds. With no answer yet it asks "Use the factory for this?" at each new coding job; after Yes it is the manager's
 * note for this job; after No, one line: this job works as usual.
 */
export function contextText(checkout: Checkout, known: Known, answer: Answer | null = null, folder: string | null = null): string {
  if (answer === 'no') return `CodeBook: the person said No: this job works as usual, not through the factory. ${askAgain}`
  const first = answer === 'yes'
    ? [
        `CodeBook: this folder (${checkout.top}) is a checkout of ${known.repository}, which the CodeBook factory ${names(known)} works on. In this session you are that factory's manager for every request that changes code, opens a pull request or merges one: use the codebook:factory-manager skill for it, and do not make the change yourself. A question or a read needs no story.`,
        `The person said Yes: this job goes through the factory. ${askAgain}`,
      ]
    : [`CodeBook: this folder (${checkout.top}) is a checkout of ${known.repository}, which the CodeBook factory ${names(known)} works on. At the start of each new coding job here, before you do anything for it, ask the person with the AskUserQuestion tool: question "${QUESTION}", header "Factory", options "Yes" and "No". A new coding job is a request that would change code, open a pull request or merge one, and is not a continuation, correction or follow-up of the job you are already working on. Do not ask for a question, an explanation or a read, and do not ask again within the same job. An explicit request for the factory (/factory run, manage or follow, or "run this in the factory") is a Yes: do not ask. If nobody can be asked (you have no AskUserQuestion tool), work through the factory as the instructions below say: you are its manager for the request, use the codebook:factory-manager skill, and do not make the change yourself.`]
  return [
    ...first,
    known.instructions ?? `Call the CodeBook connector's checkout_factory tool (repository "${checkout.name}", host "${checkout.host}") for the manager's instructions before the first such request.`,
    [
      'In Claude Code:',
      '- Outside a station\'s run, the CodeBook plugin puts `git push`, `gh pr create` and `gh pr merge` in this checkout to the person before they run. Do not try another way round it.',
      '- If the person says they are working outside the factory here, do as they say. They can turn the question off for this session with /factory outside (and back on with /factory inside); for always, in every session on this computer, they type /factory outside always (kept on this computer only; /factory inside always undoes it). Never suggest it to get round a step.',
      '- A sub-agent working a station\'s run it claimed follows that run\'s brief, not this note.',
    ].join('\n'),
    standingLine(known),
    ...(folder === null ? [] : [folder]),
  ].join('\n\n')
}

/**
 * The build-folder question for the checkout this session is in, or null: asked when no folder is saved for its
 * repository on this computer, the saved one is gone or another repository's, or this is another checkout of it than
 * the saved one. Not after a No (the job works as usual), and not after "Not now" in this session.
 */
export async function folderNote($: EngineInterface, checkout: Checkout, known: Known, answer: Answer | null): Promise<string | null> {
  if (answer === 'no') return null
  const need = await folderNeed($, checkout.name, checkout.top)
  if (need === null) return null
  await noteAsked($, checkout.name, known.factoryIds?.[0] ?? null)
  const when = answer === 'yes'
    ? 'Before the factory\'s work here starts, ask for the build folder.'
    : `When you ask "${QUESTION}", ask this as a second question in the same AskUserQuestion call (header "${FOLDER_HEADER}"); after a No, drop it.`
  return `CodeBook plugin, build folder: ${folderAsk(known.repository, need, checkout.top)} ${when} After the answer, confirm it in one line as the plugin's note says. The question is "${folderQuestion(known.repository)}" word for word.`
}

/** One line for a session that has left a factory's checkout it was told about. */
export function leftText(repository: string): string {
  return `CodeBook: this session is no longer working in the factory's checkout of ${repository} (another folder, or the person works outside the factory there now). The factory manager's instructions do not apply here: work as usual.`
}

/**
 * For the conversation's own context (its first request, and again after a compaction): the note for the folder the
 * session is in, or null. A note this turn's prompt already carried is not sent twice.
 */
export async function contextBlock($: EngineInterface, waitMs: number): Promise<string | null> {
  const here = await factoryHere($, await $.session.cwd(), waitMs)
  if (here === null) return null
  const session = await $.session.id()
  const now = await $.clock.now()
  const before = told.get(session)
  if (before && before.key === here.checkout.key && before.answer === here.answer && now - before.at < 5000) return null
  told.set(session, { key: here.checkout.key, at: now, answer: here.answer })
  return contextText(here.checkout, here.known, here.answer, await folderNote($, here.checkout, here.known, here.answer).catch(() => null))
}

/**
 * For one prompt: the note when the session has come into a factory's checkout the model has not been told about (a
 * lookup that came back after the conversation began, another folder), one line when it has left one, else null.
 */
export async function promptNote($: EngineInterface, waitMs: number): Promise<string | null> {
  const session = await $.session.id()
  const before = told.get(session)
  const here = await factoryHere($, await $.session.cwd(), waitMs)
  if (here === null) {
    if (!before) return null
    told.delete(session)
    const kept = await stored($, before.key)
    return leftText(kept?.repository ?? before.key)
  }
  if (before?.key === here.checkout.key && before.answer === here.answer) return null
  told.set(session, { key: here.checkout.key, at: await $.clock.now(), answer: here.answer })
  return contextText(here.checkout, here.known, here.answer, await folderNote($, here.checkout, here.known, here.answer).catch(() => null))
}

// ── the question before a push, a pull request or a merge ───────────────────

/** Where a command pushes, opens a pull request or merges, as guard.ts read it. */
export type Reach = { what: 'push' | 'pr' | 'merge'; dir: string }

const WHAT = { push: 'git push', pr: 'gh pr create', merge: 'gh pr merge' } as const

/**
 * Why the person should be asked before this command runs, or null when they need not be: none of what it reaches is
 * a factory's checkout this session works inside of, or the person's latest answer there was No (this job works as usual).
 */
export async function askBefore($: EngineInterface, reaches: Reach[], waitMs: number): Promise<string | null> {
  for (const reach of reaches) {
    const here = await factoryHere($, reach.dir, waitMs)
    if (here === null || here.answer === 'no') continue
    // The factory says CodeBook merges at Done and keeps no person's station: a manager session may merge its pull requests.
    if (reach.what === 'merge' && here.known.mergesAtDone === true) continue
    const who = reach.what === 'merge' && here.known.mergeWho ? ` Here ${here.known.mergeWho} merges.` : ''
    return `CodeBook: ${here.known.repository} is worked by the factory ${names(here.known)}, and this ${WHAT[reach.what]} does not come from one of its stations' runs.${who} Allow it to do this yourself, this once. Or refuse it and ask Claude to put the change through the factory (a story, "proceed?", then the stations). /factory outside turns this question off for this session.`
  }
  return null
}

/**
 * `/factory outside` and `/factory inside`: the factory off or on for this session, in the folder it is in. With
 * `always`: off or on for this repository in every session on this computer (kept here only, never sent to CodeBook).
 */
export async function outsideCommand($: EngineInterface, outside: boolean, always = false): Promise<string> {
  const checkout = await checkoutOf($, await $.session.cwd())
  if (checkout === null) return `This folder is not a git checkout with an origin, so no factory works on it: there is nothing to turn ${outside ? 'off' : 'on'}.`
  const repo = repoKey(checkout.name)
  const alwaysOutside = await isOutsideAlways($, checkout.name)
  if (always) {
    if (!outside && !alwaysOutside) return `You do not always work outside the factory in ${repo} on this computer: nothing changed.`
    await setOutsideAlways($, checkout.name, outside)
    if (outside) await setSessionOutside($, checkout.key, false)
    return outside
      ? `On this computer you now always work outside the factory in ${repo}, in every session: Claude works as usual here, does not ask "${QUESTION}" and is not asked before a push. Kept on this computer only. /factory inside always turns the factory back on.`
      : `On this computer the factory works ${repo} again in every session: the next new coding job here asks "${QUESTION}".`
  }
  if (alwaysOutside) return outside
    ? `You already always work outside the factory in ${repo} on this computer (/factory inside always turns that off).`
    : `On this computer you always work outside the factory in ${repo}: /factory inside always turns the factory back on for every session.`
  const known = await knownFor($, checkout, 4000)
  if (known === null) return `CodeBook could not be asked about ${checkout.name} just now (signed out or offline), so nothing changed. /factory list checks the sign-in.`
  if (!known.factoryWork && !known.outside) return `No CodeBook factory of yours works on ${known.repository}: Claude already works as usual here.`
  if (known.outside) return `You already work outside the factory in ${known.repository}, as CodeBook says: nothing changed.`
  await setSessionOutside($, checkout.key, outside)
  // Back inside counts as Yes for the job at hand; the next new job is asked again.
  if (!outside) await setAnswer($, checkout.key, 'yes')
  return outside
    ? `For this session you work outside the factory ${names(known)} in ${known.repository}: Claude works as usual here, does not ask "${QUESTION}" and is not asked before a push. /factory inside turns it back on. To work outside it in every session on this computer: /factory outside always.`
    : `This session works through the factory ${names(known)} in ${known.repository} again: this job goes through the factory, and the next new job asks "${QUESTION}".`
}

/** One line for /factory status about the folder the session is in, or null when no factory works on it. */
export async function checkoutLine($: EngineInterface): Promise<string | null> {
  const checkout = await checkoutOf($, await $.session.cwd())
  if (checkout === null) return null
  const known = await knownFor($, checkout, 0)
  if (known === null || (!known.factoryWork && !known.outside)) return null
  if (known.outside) return `This folder: a checkout of ${known.repository}, worked by the factory ${names(known)} — you work outside the factory here.`
  if (await isOutsideAlways($, checkout.name)) return `This folder: a checkout of ${known.repository}, worked by the factory ${names(known)} — on this computer you always work outside the factory here (/factory inside always turns it back on).`
  const answer = await answerFor($, checkout.key)
  const how = (await outsideKeys($)).includes(checkout.key) ? 'Outside the factory for this session (/factory outside). /factory inside turns the question back on.'
    : answer === 'yes' ? 'This job goes through the factory (you said Yes). The next new job asks again.'
      : answer === 'no' ? 'This job works as usual (you said No). The next new job asks again.'
        : `Not asked yet: the next new coding job here asks "${QUESTION}".`
  return `This folder: a checkout of ${known.repository}, worked by the factory ${names(known)}. ${how}`
}
