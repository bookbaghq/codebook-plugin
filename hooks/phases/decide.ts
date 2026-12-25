// Whether a job goes through the factory (phase 2, docs/ARCHITECTURE.md).
//
// In a factory's checkout the model asks "Use the factory for this?" once for each new coding job. The latest answer
// holds for this session and repository, and for the follow-ups of that job. A push, a pull request or a merge that does
// not come from a station's run is put to the person first, unless the latest answer is No. `/factory outside` turns both
// off, for the session or for always on this computer. CodeBook is told none of this.

import type { EngineInterface } from 'claude-code'

import { isOutsideAlways, repoKey, setOutsideAlways } from '../computer/local'
import { KEEP_MS, checkoutOf, knownFor, namesOf } from './repository'
import type { Checkout, Known } from './repository'

const STORE_OUTSIDE = 'outside-1:'
const STORE_ANSWER = 'answer-1:'

/** The question, word for word: only this one is heard as the person's choice. */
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
 * The person's answer in an AskUserQuestion result: 'yes' or 'no' when the question was exactly QUESTION and the answer
 * exactly "Yes" or "No"; null for anything else (typed under Other, dismissed, another question).
 */
export function answerIn(input: unknown, result: unknown): Answer | null {
  const asked = (input as { questions?: unknown } | null)?.questions
  if (!Array.isArray(asked) || !asked.some(one => (one as { question?: unknown } | null)?.question === QUESTION)) return null
  const given = (result as { answers?: unknown } | null)?.answers ?? (input as { answers?: unknown } | null)?.answers
  const said = given !== null && typeof given === 'object' ? (given as Record<string, unknown>)[QUESTION] : undefined
  return said === 'Yes' ? 'yes' : said === 'No' ? 'no' : null
}

// ── outside the factory ─────────────────────────────────────────────────────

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

/** The factory's checkout this session is in and works inside of, with the session's latest answer there, or null. */
export async function factoryHere($: EngineInterface, dir: string, waitMs: number): Promise<{ checkout: Checkout; known: Known; answer: Answer | null } | null> {
  const checkout = await checkoutOf($, dir)
  if (checkout === null) return null
  const known = await knownFor($, checkout, waitMs)
  if (known === null || !known.factoryWork) return null
  if ((await outsideKeys($)).includes(checkout.key)) return null
  if (await isOutsideAlways($, checkout.name)) return null
  return { checkout, known, answer: await answerFor($, checkout.key) }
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
    return `CodeBook: ${here.known.repository} is worked by the factory ${namesOf(here.known)}, and this ${WHAT[reach.what]} does not come from one of its stations' runs. Allow it to do this yourself, this once. Or refuse it and ask Claude to put the change through the factory (a story, then the stations). /factory outside turns this question off for this session.`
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
  if (!known.factoryWork) return `No CodeBook factory of yours works on ${known.repository}: Claude already works as usual here.`
  await setSessionOutside($, checkout.key, outside)
  // Back inside counts as Yes for the job at hand; the next new job is asked again.
  if (!outside) await setAnswer($, checkout.key, 'yes')
  return outside
    ? `For this session you work outside the factory ${namesOf(known)} in ${known.repository}: Claude works as usual here, does not ask "${QUESTION}" and is not asked before a push. /factory inside turns it back on. To work outside it in every session on this computer: /factory outside always.`
    : `This session works through the factory ${namesOf(known)} in ${known.repository} again: this job goes through the factory, and the next new job asks "${QUESTION}".`
}

/** One line for /factory status about the folder the session is in, or null when no factory works on it. */
export async function checkoutLine($: EngineInterface): Promise<string | null> {
  const checkout = await checkoutOf($, await $.session.cwd())
  if (checkout === null) return null
  const known = await knownFor($, checkout, 0)
  if (known === null || !known.factoryWork) return null
  if (await isOutsideAlways($, checkout.name)) return `This folder: a checkout of ${known.repository}, worked by the factory ${namesOf(known)} — on this computer you always work outside the factory here (/factory inside always turns it back on).`
  const answer = await answerFor($, checkout.key)
  const how = (await outsideKeys($)).includes(checkout.key) ? 'Outside the factory for this session (/factory outside). /factory inside turns the question back on.'
    : answer === 'yes' ? 'This job goes through the factory (you said Yes). The next new job asks again.'
      : answer === 'no' ? 'This job works as usual (you said No). The next new job asks again.'
        : `Not asked yet: the next new coding job here asks "${QUESTION}".`
  return `This folder: a checkout of ${known.repository}, worked by the factory ${namesOf(known)}. ${how}`
}

/** At session start: sessions that have gone leave nothing behind. */
export async function sweepDecisions($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  const session = await $.session.id()
  for (const key of await $.store.keys()) {
    if (!(key.startsWith(STORE_OUTSIDE) || key.startsWith(STORE_ANSWER)) || key.endsWith(`:${session}`)) continue
    const kept = (await $.store.get(key)) as { at?: unknown } | undefined
    if (typeof kept?.at !== 'number' || now - kept.at > KEEP_MS) await $.store.delete(key)
  }
}
