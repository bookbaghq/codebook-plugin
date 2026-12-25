// Which factory works on the code in this folder (phase 3, docs/ARCHITECTURE.md).
//
// A folder whose git origin is a repository of one of the person's CodeBook factories belongs to that factory:
// `checkout_factory` says so, with the workflows that repository is in and the manager's instructions, in the words
// ChatGPT and Codex get too.
//
// It never slows or fails a session. Every git call and every call to CodeBook is bounded; a session that is signed out
// or offline learns nothing and asks again a few minutes later; and what CodeBook last said is kept, so the next session
// in that folder knows at once and asks again behind it. CodeBook is sent the repository's host and "owner/name", never
// the address as git holds it, which may carry a user name or a token, and never the folder.

import type { EngineInterface } from 'claude-code'

import { call } from '../connector/connector'

/** What `checkout_factory` answers, as far as this module reads it. */
export type CheckoutAnswer = {
  repository?: { name?: string; host?: string | null }
  factory_work?: boolean
  factories?: { factory?: string; name?: string; workflows?: { workflow?: string; name?: string }[] }[]
  instructions?: string | null
  message?: string
}

/** One factory that works on a repository, with its workflows that repository is in. */
export type Place = { factory: string; name: string; workflows: { workflow: string; name: string }[] }

/** What CodeBook last said about one repository. */
export type Known = {
  key: string
  at: number
  repository: string
  factoryWork: boolean
  factories: Place[]
  instructions: string | null
}

/** A folder that is a git checkout with an origin on a host. */
export type Checkout = { top: string; host: string; name: string; key: string }

const STORE = 'repository-1:'
const FRESH_MS = 60 * 1000
const REFRESH_WAIT_MS = 1000
/** What nobody came back to for a month is cleared. */
export const KEEP_MS = 30 * 24 * 3600 * 1000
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

/** For tests: forget what this process learned. */
export function forgetRepositories(): void {
  folders.clear()
  pending.clear()
  failed.clear()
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
  const text = (one: unknown): one is string => typeof one === 'string' && one !== ''
  const factories = (data.factories ?? []).flatMap(({ factory, name, workflows }) => text(factory) && text(name)
    ? [{ factory, name, workflows: (workflows ?? []).flatMap(one => text(one.workflow) && text(one.name) ? [{ workflow: one.workflow, name: one.name }] : []) }]
    : [])
  return {
    key,
    at,
    repository: data.repository?.name ?? key,
    factoryWork: data.factory_work,
    factories,
    instructions: typeof data.instructions === 'string' && data.instructions !== '' ? data.instructions : null,
  }
}

export async function stored($: EngineInterface, key: string): Promise<Known | null> {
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
 * What CodeBook says about a checkout's repository. An answer kept within the last minute is used as it is. One
 * kept longer is asked again, waited for one second at most, and used as kept when CodeBook does not answer in time: so
 * a repository that joined or left a factory is seen within a minute, and a session offline keeps what it knew. With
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
 * started after a repository joined or left a factory then knows by its first prompt.
 */
export async function askAtStart($: EngineInterface, dir: string): Promise<void> {
  const checkout = await checkoutOf($, dir)
  if (checkout === null) return
  const now = await $.clock.now()
  if (now - (failed.get(checkout.key) ?? 0) < RETRY_MS) return
  void lookup($, checkout)
}

/** A connector answer the model itself asked for: kept, so the session need not ask again. */
export async function adoptRepository($: EngineInterface, tool: string, args: unknown, data: unknown): Promise<void> {
  if (tool !== 'checkout_factory') return
  const asked = args as { repository?: unknown; host?: unknown } | null
  const answered = data as CheckoutAnswer | null
  const named = typeof asked?.repository === 'string' ? asked.repository : ''
  const remote = remoteOf(named) ?? (typeof asked?.host === 'string' && /^[^/\s]+\/[^\s]+$/.test(named) ? { host: asked.host.toLowerCase(), name: named.replace(/\.git$/i, '') } : null)
  if (remote === null || answered === null) return
  const key = `${remote.host}/${remote.name}`.toLowerCase()
  const known = knownOf(key, await $.clock.now(), answered)
  if (known !== null) await $.store.set(STORE + key, known)
}

/** At session start: repositories nobody came back to for a month are forgotten. */
export async function sweepRepositories($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  for (const key of await $.store.keys()) {
    if (!key.startsWith(STORE)) continue
    const kept = (await $.store.get(key)) as { at?: unknown } | undefined
    if (typeof kept?.at !== 'number' || now - kept.at > KEEP_MS) await $.store.delete(key)
  }
}

/** The factories of a repository, by name, for a sentence. */
export const namesOf = (known: Known): string => [...new Set(known.factories.map(one => `"${one.name}"`))].join(', ') || 'a CodeBook factory'
