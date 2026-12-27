// The runs this session holds: which agent claimed which, until when, and on which repositories.
//
// The repository guard (judge.ts) reads them before a push, and phases/work.ts writes them from what CodeBook answers.

import type { EngineInterface } from 'claude-code'

import type { CodebookClaim } from '../../types'
import { call } from '../connector/connector'
import { KEEP_SESSION_MS } from '../pane/factory'
import { ageOf, liveClaims, stillHeldOf } from './guard'

/**
 * The claims whose lease has not run out, by the engine's clock; the ones that have are dropped from the list (#143), so a
 * lease that ran out, a run finished elsewhere or a stopped sub-agent no longer blocks pushes for the rest of the session.
 */
export async function heldNow($: EngineInterface): Promise<{ held: CodebookClaim[]; now: number }> {
  const now = await nowOf($)
  const all = await readClaims($)
  const live = liveClaims(all, now)
  if (live.length !== all.length) await updateClaims($, list => liveClaims(list, now))
  return { held: live, now }
}

/** The engine's clock (a test sets it); this computer's when the engine has none to give. */
export async function nowOf($: EngineInterface): Promise<number> {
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

export async function claimsKey($: EngineInterface): Promise<string> {
  // A host that cannot name the session (a test harness without one): one key for the process, as the atom was.
  let id = 'process'
  try { id = (await $.session.id()) || id } catch { /* the process's key */ }
  return `${STORE_CLAIMS}${id}`
}

async function readClaims($: EngineInterface): Promise<CodebookClaim[]> {
  const kept = (await $.store.get(await claimsKey($))) as Partial<KeptClaims> | undefined
  return Array.isArray(kept?.claims) ? kept.claims.filter(one => typeof one?.run === 'number' && Array.isArray(one.repos)) : []
}

async function writeClaims($: EngineInterface, list: CodebookClaim[]): Promise<void> {
  const key = await claimsKey($)
  if (list.length === 0) await $.store.delete(key)
  else await $.store.set(key, { at: await nowOf($), claims: list } satisfies KeptClaims)
}

export async function updateClaims($: EngineInterface, change: (list: CodebookClaim[]) => CodebookClaim[]): Promise<void> {
  await writeClaims($, change(await readClaims($)))
}

/**
 * Asks CodeBook which of this session's held runs it still reports claimed by this person (#327), and drops the rest:
 * a run finished long ago, one gone back to waiting, one CodeBook does not know. A claim left by a
 * crash before complete_work otherwise held for as long as the session went on. When CodeBook
 * cannot be asked, or its answer cannot be read, nothing changes (null). Never throws.
 */
export async function confirmHeld($: EngineInterface): Promise<{ held: CodebookClaim[]; dropped: CodebookClaim[] } | null> {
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
export function droppedSaid(dropped: CodebookClaim[], now: number): string {
  return dropped.map(one => `run ${one.run}${one.key ? ` (story ${one.key})` : one.branch ? ` (branch ${one.branch})` : ''}${one.claimedAt !== undefined ? `, held here for ${ageOf(one.claimedAt, now)}` : ''}`).join('; ')
}

/** At session start: the claims of sessions not seen for KEEP_SESSION_MS (or kept in no shape this code reads) go. */
export async function sweepClaims($: EngineInterface): Promise<void> {
  const now = await nowOf($)
  const own = await claimsKey($)
  for (const key of await $.store.keys()) {
    if (!key.startsWith(STORE_CLAIMS) || key === own) continue
    const other = (await $.store.get(key)) as Partial<KeptClaims> | undefined
    if (typeof other?.at !== 'number' || now - other.at > KEEP_SESSION_MS) await $.store.delete(key)
  }
}
