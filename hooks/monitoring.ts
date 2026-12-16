// Only successful, monitoring-enabled CodeBook claims can report counters.
// Never read the transcript, tool payloads, or the session-wide cost ledger.
import type { EngineInterface, TurnUsage } from 'claude-code'

type Counts = { input: number; output: number; cache_read: number; cache_write: number }
type Tool = { name: string; calls: number; failures: number; denied: number }
type Meter = {
  run: number; fence: number; expiresAt?: number; tokens?: Counts; requests: number; errors: number; tools: Tool[]
  supportsHarness: boolean
  usd?: number; model?: string; turns: number; lastTurn?: string; prompts: number
  scans?: string[][]; refusals?: number
  skills: Map<string, number>
}
const active = new Map<string, Meter>()
// Claude finishes a model step before dispatching its tool. Hold only the
// counters of a single-purpose claim request until its own receipt arrives.
// A different step, refusal, loop or run must never inherit this measurement.
type ClaimStep = { run: number; turnId: string; usage: TurnUsage | null }
const pending = new Map<string, ClaimStep>()
export function modelStep(key: string, usage: TurnUsage | null, turnId: string, stopReason: unknown,
    tools: readonly { name: string; input: unknown }[]) {
  pending.delete(key)
  if (active.has(key)) {
    noteRequest(key, usage, turnId, stopReason)
    return
  }
  const call = tools.length === 1 ? tools[0] : undefined
  if (call?.name !== 'mcp__plugin_codebook_codebook__claim_work') return
  const run = (call.input as { run?: number } | null)?.run
  if (!run || !Number.isSafeInteger(run) || run < 1) return
  if (pending.size >= 64) pending.delete(pending.keys().next().value!)
  pending.set(key, { run, turnId, usage })
}

export function takeClaimStep(key: string, run: unknown) {
  const step = pending.get(key)
  pending.delete(key)
  return step && step.run === run ? step : undefined
}

const empty = (): Counts => ({ input: 0, output: 0, cache_read: 0, cache_write: 0 })

const PREFIX = 'codebook-meter-v1:'
const checked = new Set<string>()
function evictMeter() {
  const key = active.keys().next().value!
  active.delete(key)
  checked.delete(key)
}
const count = (n: number) => Number.isSafeInteger(n) && n >= 0

// Only the owning loop may reopen a live lease. Persist a small allowlist of
// counters. Tool or skill names, prompt scans and pricing stay in memory.
async function restoreMeter($: EngineInterface, key: string) {
  if (active.has(key) || checked.has(key)) return
  if (checked.size >= 128) checked.delete(checked.values().next().value!)
  checked.add(key)
  try {
    const data = await $.store.get(PREFIX + key) as Pick<Meter, 'run' | 'fence' | 'expiresAt' | 'tokens' |
      'turns' | 'requests' | 'errors' | 'supportsHarness' | 'lastTurn' | 'model'> & { v2: boolean } | undefined
    if (!data || active.has(key)) return
    const { run, fence, expiresAt, turns, requests, errors, supportsHarness, v2, model, lastTurn } = data
    if (!count(run) || !run || !count(fence) || !fence || !expiresAt || !count(expiresAt) ||
        ![turns, requests, errors].every(count) || turns > requests || expiresAt <= await $.clock.now()) {
      await $.store.delete(PREFIX + key)
      return
    }
    const t = data.tokens
    const tokens = t && [t.input, t.output, t.cache_read, t.cache_write].every(count)
      ? { input: t.input, output: t.output, cache_read: t.cache_read, cache_write: t.cache_write } : undefined
    if (active.size >= 64) evictMeter()
    active.set(key, { run, fence, expiresAt, turns, requests, errors, tokens, supportsHarness: supportsHarness === true,
      ...(v2 === true ? { scans: [] } : {}), model: typeof model === 'string' ? model : undefined,
      lastTurn: typeof lastTurn === 'string' ? lastTurn : undefined, tools: [], prompts: 0, skills: new Map() })
  } catch { /* Host storage is optional. */ }
}

export async function checkpointMeter($: EngineInterface, key: string, inFlight = false) {
  const m = active.get(key)
  if (!m?.expiresAt) return
  const { run, fence, expiresAt, turns, requests, errors, tokens, model, lastTurn, supportsHarness } = m
  try {
    // If the process dies during a step, restoring the previous partial
    // total as complete would undercount. Only a finished step can restore it.
    await $.store.set(PREFIX + key, { run, fence, expiresAt, turns, requests, errors, supportsHarness,
      v2: !!m.scans, ...(model && { model }), ...(lastTurn && { lastTurn }), ...(!inFlight && tokens && { tokens: { ...tokens } }) })
  } catch {
    try { await $.store.delete(PREFIX + key) } catch { /* preserve the in-memory reading */ }
  }
}

export async function sweepMeters($: EngineInterface) {
  const now = await $.clock.now()
  for (const key of await $.store.keys()) {
    if (!key.startsWith(PREFIX)) continue
    const data = await $.store.get(key) as { expiresAt?: number } | undefined
    if (!data?.expiresAt || data.expiresAt <= now) await $.store.delete(key)
  }
}

export async function loopKey($: EngineInterface, agent?: string): Promise<string> {
  const key = JSON.stringify([await $.session.id(), agent || null])
  await restoreMeter($, key)
  const meter = active.get(key)
  if (meter?.expiresAt !== undefined && meter.expiresAt <= await $.clock.now()) await finishMeter($, key, meter.run)
  return key
}

async function cost($: EngineInterface, id?: string): Promise<number | undefined> {
  if (!id) return undefined
  try {
    const ledger = (await $.agent.list()).find(a => a.id === id)?.cost
    return ledger && !ledger.hasUnknownPrice ? ledger.usd : undefined
  } catch { return undefined }
}

export type MeterClaim = { agent_monitoring?: boolean; reporting_version?: number; verification_contract?: { harness?: boolean }; lease?: { fence?: number } }

export async function startMeter($: EngineInterface, id: string | undefined, run: number, fence: number, claim: MeterClaim, expiresAt?: number, step?: ClaimStep) {
  const key = await loopKey($, id)
  pending.delete(key)
  const prior = active.get(key)
  if (prior?.expiresAt && prior.run === run && prior.fence === fence && claim.agent_monitoring === true) {
    if (expiresAt) renewMeter(key, run, expiresAt)
    await checkpointMeter($, key)
    return
  }
  if (prior) await finishMeter($, key, prior.run)
  if (claim.agent_monitoring !== true || !Number.isSafeInteger(fence) || fence < 1) return
  if (active.size >= 64) evictMeter()
  const reportingV2 = claim.reporting_version === 2
  active.set(key, {
    run, fence, expiresAt, ...(reportingV2 ? { scans: [] } : {}),
    supportsHarness: reportingV2 && claim.verification_contract?.harness === true,
    usd: await cost($, id), tokens: prior?.expiresAt ? undefined : empty(), requests: 0, errors: 0, tools: [], turns: 0, prompts: 0, skills: new Map(),
  })
  if (reportingV2 && step?.run === run) noteRequest(key, step.usage, step.turnId, 'tool_use')
  await checkpointMeter($, key)
}

export function renewMeter(key: string, run: number, expiresAt: number) {
  const m = active.get(key)
  if (m?.run === run && expiresAt > (m.expiresAt ?? 0)) m.expiresAt = expiresAt
}

export function noteRequestError(key: string) {
  const m = active.get(key)
  if (m) m.errors++
}

// Only category names survive the prompt callback. Checks run in memory
// for the monitored loop, even when the remote factory retains no text.
const patterns: Record<string, RegExp> = {
  aws_access_key: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  github_token: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{22,255})\b/g,
  private_key: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/g,
  slack_token: /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g,
  stripe_live_key: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/g,
  api_key: /\bsk-(?:proj-|ant-[a-z0-9]+-)?[A-Za-z0-9_-]{20,}/g,
}

export function notePrompt(key: string, text?: unknown) {
  const m = active.get(key)
  if (!m) return
  m.prompts++
  if (!m.scans || m.scans.length >= 64 || typeof text !== 'string') return
  const kinds: string[] = []
  for (const [kind, pattern] of Object.entries(patterns)) {
    for (const _ of text.matchAll(pattern)) {
      kinds.push(kind)
      if (kinds.length >= 12) break
    }
    if (kinds.length >= 12) break
  }
  m.scans.push(kinds)
}

export function noteRequest(key: string, usage: TurnUsage | null, turnId: string, stopReason?: unknown) {
  const m = active.get(key)
  if (!m) return
  if (m.scans && typeof stopReason === 'string') {
    m.refusals = Math.min(64, (m.refusals ?? 0) + (stopReason === 'refusal' ? 1 : 0))
  }
  // A response can lack usage. Once a step is missing, no partial sum is a station total.
  if (!usage) m.tokens = undefined
  if (!usage && typeof stopReason !== 'string') return
  m.requests++
  if (m.lastTurn !== turnId) {
    m.turns++
    m.lastTurn = turnId
  }
  if (usage?.model) m.model = usage.model
  if (!usage || !m.tokens) return
  const counts = { input: usage.input_tokens, output: usage.output_tokens,
    cache_read: usage.cache_read_input_tokens, cache_write: usage.cache_creation_input_tokens }
  for (const key of Object.keys(counts) as (keyof Counts)[]) {
    const n = counts[key]
    if (!Number.isSafeInteger(n) || n < 0 || !Number.isSafeInteger(m.tokens[key] + n)) {
      m.tokens = undefined
      return
    }
    m.tokens[key] += n
  }
}

export function noteTool(key: string, name: string, failed: boolean, denied: boolean, skill?: unknown) {
  const m = active.get(key)
  if (!m || !/^[a-zA-Z0-9_:.@/-]{1,100}$/.test(name)) return
  if (name === 'Skill' && !denied && typeof skill === 'string' && /^[a-zA-Z0-9:_.-]{1,100}$/.test(skill)
      && (m.skills.has(skill) || m.skills.size < 32)) m.skills.set(skill, (m.skills.get(skill) ?? 0) + 1)
  let t = m.tools.find(t => t.name === name)
  if (!t) {
    if (m.tools.length >= 32) return
    t = { name, calls: 0, failures: 0, denied: 0 }
    m.tools.push(t)
  }
  t.calls++
  if (denied) t.denied++
  else if (failed) t.failures++
}

export type Completion = { run: number; fence: number; model?: string; activity?: { agent?: string }; verification?: Record<string, unknown> }

export async function completionMeter($: EngineInterface, id: string | undefined, { run, fence, activity, verification: report }: Completion) {
  const m = active.get(await loopKey($, id))
  if (!m || m.run !== run || m.fence !== fence) return null
  const usd = await cost($, id)
  const servers = new Map<string, number>()
  for (const t of m.tools) {
    const server = /^mcp__(.+?)__/.exec(t.name)?.[1]
    if (server) servers.set(server, (servers.get(server) ?? 0) + t.calls)
  }
  // Older AgentSmith responses name the executor in activity. Keep the model
  // session attributed to Claude and negotiate the test host independently.
  const verification = report && { ...report }
  if (verification) {
    if (!m.supportsHarness) delete verification.harness
    else if (activity?.agent === 'agentsmith') verification.harness ??= 'agentsmith'
  }
  return {
    ...(verification ? { verification } : {}),
    ...(m.model ? { model: m.model } : {}),
    activity: {
      agent: 'claude_code',
      ...(m.scans?.length ? { prompt_scans: m.scans } : {}),
      ...(m.refusals !== undefined ? { model_refusals: m.refusals } : {}),
      ...(m.prompts ? { prompts: m.prompts } : {}),
      ...(m.skills.size ? { skills: [...m.skills].map(([name, uses]) => ({ name, uses })) } : {}),
      ...(m.requests ? { turns: m.turns } : {}),
      ...(m.requests && m.tokens ? { tokens: { ...m.tokens } } : {}),
      ...(m.requests || m.errors ? { requests: { count: m.requests + m.errors, ...(m.errors ? { errors: m.errors } : {}) } } : {}),
      ...(usd !== undefined && m.usd !== undefined && usd >= m.usd ? { cost_usd: usd - m.usd } : {}),
      tools: m.tools.map(t => ({ ...t })),
      mcp_servers: [...servers].map(([name, calls]) => ({ name, calls })),
    },
  }
}

export function endMeter(key: string, run: number) {
  if (active.get(key)?.run === run) {
    active.delete(key)
    checked.delete(key)
  }
}

export async function finishMeter($: EngineInterface, key: string, run: number) {
  if (active.get(key)?.run !== run) return
  endMeter(key, run)
  try { await $.store.delete(PREFIX + key) } catch { /* removed on expiry */ }
}
