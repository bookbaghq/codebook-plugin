// The plugin store outlives both a loop and its lease. A queued reading authorizes only
// report_native_usage. Keep this separate from the live loop's private checkpoint.
import type { EngineInterface } from 'claude-code'
import { call } from '../connector/connector'

export type Counts = { input: number; output: number; cache_read: number; cache_write: number }
export type Price = { usd: number; source: 'provider' | 'metered' | 'estimated' }
export const amount = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1e6
export function price(usd: unknown, source: unknown): Price | undefined {
  if (!amount(usd) || (source !== 'estimated' && source !== 'metered' && source !== 'provider')) return undefined
  const rounded = Number(usd.toFixed(12))
  return usd && !rounded ? undefined : { usd: rounded, source }
}

// One confirmed model request. `thread` is main, or the id of the helper that made it.
export type Request = Counts & { at: number; thread: string; model?: string; cost_usd?: number }
export type ToolCount = { name: string; calls: number; failures: number; denied: number }
/** What CodeBook adds up by itself, so only a claim's last reading carries it. Names and counts, in the connector's words. */
export type Once = {
  turns?: number; prompts?: number; errors?: number; model_refusals?: number; prompt_scans?: string[][]
  skills?: { name: string; uses: number }[]; mcp_servers?: { name: string; calls: number }[]
  connections?: { name: string; success: boolean; tools: number }[]
}
export type Reading = {
  run: number; fence: number; measured_at: number; tokens: Counts; requests: number; model?: string; price?: Price
  request_log?: Request[]; tools?: ToolCount[]; once?: Once
}
type Queued = Reading & { created: number; retry: number; attempts: number }
const prefix = 'codebook-native-v1:'
const group = (run: number, fence: number) => prefix + run + ':' + fence + ':'
const keyOf = (r: Reading) => group(r.run, r.fence) + r.measured_at
const watermark = 'codebook-usage-received:'
const expired = 'codebook-usage-expired'
const lifetime = 31 * 86400000
const count = (n: number) => Number.isSafeInteger(n) && n >= 0 && n <= 1e9
const positive = (n: number) => Number.isSafeInteger(n) && n > 0
const modelId = (s: unknown): s is string => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,99}$/.test(s)
export const plainName = (s: unknown): s is string => typeof s === 'string' && /^[a-zA-Z0-9_:.@/-]{1,100}$/.test(s)

// All of a log or none of it. TokenFox adds one row per entry, so a log with a bad
// entry, or longer than one report can carry, is never sent with a hole in it.
export function requestLog(log?: Request[]): Request[] | undefined {
  if (!Array.isArray(log) || log.length > 500) return
  let last = 0
  const kept: Request[] = []
  for (const { at, thread, model, input, output, cache_read, cache_write, cost_usd } of log) {
    if (!positive(at) || at <= last || !/^[a-zA-Z0-9_:.@-]{1,100}$/.test(thread) || ![input, output, cache_read, cache_write].every(count)) return
    last = at
    kept.push({ at, thread, ...(modelId(model) && { model }), input, output, cache_read, cache_write, ...(amount(cost_usd) && { cost_usd }) })
  }
  return kept
}

// Persist only tool counters for monitored native claims. Project a reloaded
// entry again so unknown fields cannot enter the connector request.
export function toolCounts(value?: ToolCount[]): ToolCount[] {
  const kept: ToolCount[] = []
  if (!Array.isArray(value)) return kept
  for (const t of value.slice(0, 32)) {
    if (!t || typeof t.name !== 'string' || !/^[a-zA-Z0-9_.-]{1,100}$/.test(t.name) ||
        /(?:evb_|fmc_|sk-|gh[pousr]_)[A-Za-z0-9_-]{12,}/i.test(t.name) ||
        !positive(t.calls) || !count(t.failures) || !count(t.denied) || t.failures + t.denied > t.calls ||
        kept.some(other => other.name === t.name)) continue
    kept.push({ name: t.name, calls: t.calls, failures: t.failures, denied: t.denied })
  }
  return kept
}

// The same for what goes once: only names and counts leave the store, whatever is in it.
function onceOf(value?: Once): Once | undefined {
  if (!value) return
  const kept: Once = {}
  for (const key of ['turns', 'prompts', 'errors', 'model_refusals'] as const) if (count(value[key] ?? -1)) kept[key] = value[key]
  if (Array.isArray(value.prompt_scans)) kept.prompt_scans = value.prompt_scans.slice(0, 64).map(kinds => kinds.filter(kind => /^[a-z_]{1,40}$/.test(kind)).slice(0, 12))
  const skills = (value.skills ?? []).slice(0, 32).filter(one => plainName(one.name) && positive(one.uses)).map(({ name, uses }) => ({ name, uses }))
  const servers = (value.mcp_servers ?? []).slice(0, 32).filter(one => plainName(one.name) && positive(one.calls)).map(({ name, calls }) => ({ name, calls }))
  const connections = (value.connections ?? []).slice(0, 64).filter(one => plainName(one.name) && count(one.tools)).map(({ name, success, tools }) => ({ name, success: success === true, tools }))
  return { ...kept, ...(skills.length && { skills }), ...(servers.length && { mcp_servers: servers }), ...(connections.length && { connections }) }
}

function reading(r?: Reading): Reading | undefined {
  if (!r?.tokens || !positive(r.run) || !positive(r.fence) || !positive(r.measured_at) || !positive(r.requests)) return
  const { input, output, cache_read, cache_write } = r.tokens
  if (![input, output, cache_read, cache_write].every(count) || input + output + cache_read + cache_write > 2147483647) return
  const model = modelId(r.model) ? r.model : undefined
  const cost = price(r.price?.usd, r.price?.source)
  const log = requestLog(r.request_log)
  const tools = toolCounts(r.tools)
  const once = onceOf(r.once)
  return { run: r.run, fence: r.fence, measured_at: r.measured_at, requests: r.requests,
    tokens: { input, output, cache_read, cache_write }, ...(model && { model }), ...(cost && { price: cost }),
    ...(tools.length && { tools }), ...(log?.length && { request_log: log }), ...(once && { once }) }
}

// Every request logged up to this time was in a reading CodeBook acknowledged.
export async function receivedUntil($: EngineInterface, run: number, fence: number) {
  try { return Number(await $.store.get(watermark + group(run, fence))) || 0 } catch { return 0 }
}

/** Puts a reading in the queue. `notBefore`: when it may be sent, instead of when the reading it replaces could be. */
export async function saveUsage($: EngineInterface, value: Reading, notBefore?: number) {
  const r = reading(value)
  if (!r) return
  // Every key is written once. No delayed write or delete of an old
  // receipt can erase a newer one, even from a second process sharing this store.
  const id = group(r.run, r.fence)
  const acknowledged = await $.store.get(watermark + id)
  if (typeof acknowledged === 'number' && acknowledged >= r.measured_at) return
  const older = (await entries($)).filter(key => key.startsWith(id))
  let prior: Queued | undefined
  for (const key of older) {
    const held = await $.store.get(key) as Queued | undefined
    if (!held) continue
    if (held.measured_at >= r.measured_at || held.requests > r.requests ||
        (Object.keys(r.tokens) as (keyof Counts)[]).some(k => held.tokens[k] > r.tokens[k])) return
    if (!prior || prior.measured_at < held.measured_at) prior = held
  }
  const queued: Queued = { ...r, created: prior?.created ?? r.measured_at, retry: notBefore ?? prior?.retry ?? 0, attempts: prior?.attempts ?? 0 }
  await $.store.set(keyOf(r), queued)
  for (const key of older) await $.store.delete(key)
}

export async function discardUsage($: EngineInterface, run: number, fence: number, measured: number) {
  await $.store.delete(group(run, fence) + measured)
}

async function entries($: EngineInterface) {
  return (await $.store.keys()).filter(key => key.startsWith(prefix))
}

const delays = [60000, 300000, 900000]
const permanent = new Set(['INVALID_INPUT', 'INVALID_ARGUMENT', 'VALIDATION', 'NOT_FOUND', 'FORBIDDEN', 'METHOD_NOT_FOUND', 'UNKNOWN_TOOL'])
let draining: Promise<void> | undefined
let signedOut = false
let shadow = false
export function unverifiedConnector() { shadow = true }

export async function flushUsage($: EngineInterface) {
  if (!draining) draining = drain($).finally(() => { draining = undefined })
  await draining
}

// A short-lived print session can exit as soon as its last tool returns. A bounded
// opportunity to deliver now, with the durable receipt already in place on timeout.
export async function settleUsage($: EngineInterface) {
  const send = async () => {
    if (draining) await draining
    await flushUsage($)
  }
  try { await Promise.race([send(), $.clock.sleep(1200)]) } catch { /* retry later */ }
}

async function drain($: EngineInterface) {
  try {
    const now = await $.clock.now()
    const keys = await $.store.keys()
    for (const key of keys.filter(k => k.startsWith(watermark))) {
      const held = await $.store.get(key)
      if (typeof held !== 'number' || held < now - lifetime) await $.store.delete(key)
    }
    let sent = 0, dropped = 0
    for (const key of keys.filter(k => k.startsWith(prefix))) {
      const q = await $.store.get(key) as Queued | undefined
      if (!q) continue
      const r = reading(q)
      if (!r || key !== keyOf(r) || !positive(q.created) || !count(q.attempts) ||
          q.created < now - lifetime) {
        await $.store.delete(key)
        dropped++
        continue
      }
      if (q.retry > now || sent >= 8) continue
      sent++
      const { run, fence, measured_at, tokens, requests, model } = r
      const { errors = 0, ...once } = r.once ?? {}
      const input = tokens.input + tokens.cache_write + tokens.cache_read
      const result = await call<{ run?: number; recorded?: boolean }>($, 'report_native_usage', {
        run, fence, measured_at,
        usage: { input_tokens: input, cached_tokens: tokens.cache_read, output_tokens: tokens.output, total_tokens: input + tokens.output },
        activity: { agent: 'claude_code', ...(model && { model }), requests: { count: requests + errors, ...(errors && { errors }) }, tokens, ...once,
          ...(r.tools?.length && { tools: r.tools }),
          ...(r.price && { cost_usd: r.price.usd, cost_source: r.price.source }),
          ...(r.request_log && { request_log: r.request_log }) },
      })
      signedOut = !result.ok && result.isSignIn
      // A slow acknowledgement can only release the exact reading it acknowledged.
      if (result.ok ? result.data?.run === run && result.data.recorded === true : permanent.has(result.code)) {
        if (!result.ok) dropped++
        else await $.store.set(watermark + group(run, fence), measured_at)
        await $.store.delete(key)
      } else if (await $.store.get(key)) {
        await $.store.set(key, { ...r, created: q.created, attempts: q.attempts + 1,
          retry: now + (delays[q.attempts] ?? 3600000) })
      }
    }
    if (dropped) await $.store.set(expired, Number(await $.store.get(expired) ?? 0) + dropped)
  } catch { /* Keep the original measurement for the next successful connection. */ }
}

export async function usageStatus($: EngineInterface) {
  const lines: string[] = []
  try {
    const keys = await entries($)
    if (keys.length) {
      const now = await $.clock.now()
      let first = now
      for (const key of keys) first = Math.min(first, (await $.store.get(key) as Queued | undefined)?.created ?? now)
      const age = Math.max(0, Math.floor((now - first) / 60000))
      lines.push(`Usage waiting to send: ${keys.length} (oldest ${age} min). ${signedOut ? 'Sign in to CodeBook to send it.' : 'It sends automatically when CodeBook is reachable.'}`)
    }
    const dropped = await $.store.get(expired)
    if (dropped) {
      lines.push(`Usage measurements expired or refused: ${dropped}. Their totals may be incomplete.`)
      await $.store.delete(expired)
    }
    if (shadow) {
      lines.push('A claim used another connector. Use the private CodeBook plugin connector to measure station usage.')
      shadow = false
    }
  } catch { /* Optional diagnostics. */ }
  return lines
}
