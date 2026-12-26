// Only successful, monitoring-enabled CodeBook claims can report counters.
// Never read the transcript, tool payloads, or the session-wide cost ledger.
import type { EngineInterface, TurnUsage } from 'claude-code'

import { estimateRequest } from './usage-prices'
import { toolCounts, type Counts, type Price, type Request, price, amount, plainName, requestLog, receivedUntil, saveUsage, discardUsage, settleUsage } from './native-usage'
type Tool = { name: string; calls: number; failures: number; denied: number }
type Meter = {
  run: number; fence: number; expiresAt?: number; tokens?: Counts; requests: number; errors: number; tools: Tool[]
  savedCalls?: number; supportsHarness: boolean; native?: boolean; measured?: number; confirmed?: number
  supportsCost: boolean; price?: Price; incompleteCost?: boolean
  usd?: number; model?: string; turns: number; lastTurn?: string; prompts: number
  scans?: string[][]; refusals?: number
  helpers?: Map<string, { turn?: string; index?: number }>
  skills: Map<string, number>
  // The requests CodeBook has not acknowledged. Once undefined, it stays off for this claim.
  // `logged` is the time every later request comes after.
  supportsLog?: boolean; log?: Request[]; logged?: number
}
const active = new Map<string, Meter>()
// Tool dispatch and the step's final reading can arrive in either order.
// Hold only a single-purpose claim request until its own receipt arrives.
// A different step, refusal, loop or run must never inherit this measurement.
type ClaimStep = { run: number; turnId: string; usage: TurnUsage | null; estimate?: number; at?: number }
const pending = new Map<string, ClaimStep>()
const steps = new Map<string, { closing?: number; owner?: Meter }>()
export async function beginStep($: EngineInterface, key: string) {
  pending.delete(key)
  steps.set(key, { owner: active.get(key) })
  await checkpointMeter($, key, true)
}

export async function finishStep($: EngineInterface, key: string) {
  const step = steps.get(key)
  await checkpointMeter($, key)
  steps.delete(key)
  if (step?.closing) await finishMeter($, key, step.closing)
}

export async function completionRecorded($: EngineInterface, key: string, run: number, fence: number) {
  const m = active.get(key)
  if (m?.run !== run || m.fence !== fence) return
  const step = steps.get(key)
  // If the tool returned before turn.step, its confirmed usage is still coming.
  if (step?.owner === m && m.native) step.closing = run
  else await finishMeter($, key, run)
}

export function modelStep(key: string, usage: TurnUsage | null, turnId: string, stopReason: unknown,
    tools: readonly { name: string; input: unknown }[], estimate?: number, at?: number) {
  pending.delete(key)
  const meter = active.get(key)
  if (meter) {
    const step = steps.get(key)
    if (step && step.owner !== meter && (tools.length !== 1 ||
        tools[0]?.name !== 'mcp__plugin_codebook_codebook__claim_work' ||
        (tools[0]?.input as { run?: unknown } | null)?.run !== meter.run)) return
    if (meter.native && meter.lastTurn && meter.lastTurn !== turnId && !tools.some(call => {
      const args = call.input as { run?: number; fence?: number } | null
      return /^mcp__plugin_codebook_codebook__(heartbeat_work|run_tasks|run_note|run_artifact|declare_work|complete_work)$/.test(call.name) &&
        args?.run === meter.run && args.fence === meter.fence
    })) return // A resumed conversation needs a station boundary of its own.
    if (meter.native && !usage && !stopReason) return // interrupted in flight, no response
    noteRequest(key, usage, turnId, stopReason, estimate, at)
    return
  }
  const call = tools.length === 1 ? tools[0] : undefined
  if (call?.name !== 'mcp__plugin_codebook_codebook__claim_work') return
  const run = (call.input as { run?: number } | null)?.run
  if (!run || !Number.isSafeInteger(run) || run < 1) return
  if (pending.size >= 64) pending.delete(pending.keys().next().value!)
  pending.set(key, { run, turnId, usage, estimate, at })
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

// TurnUsage currently contains token counters only. Accept an explicit native
// price when present, never a cost from the model's complete_work arguments.
function stepPrice(usage: TurnUsage | null, estimate?: number): Price | undefined {
  if (!usage) return undefined
  if ('billed_cost_usd' in usage) {
    if ('cost_usd' in usage || 'cost_source' in usage) return undefined
    return price(usage.billed_cost_usd, 'provider')
  }
  if ('cost_usd' in usage || 'cost_source' in usage) {
    return 'cost_usd' in usage && 'cost_source' in usage ? price(usage.cost_usd, usage.cost_source) : undefined
  }
  return price(estimateRequest(usage) ?? estimate, 'estimated')
}

// Only the owning loop may reopen a live lease. Persist a small allowlist of
// counters. Tool or skill names, prompt scans and agent ledger readings stay in memory.
async function restoreMeter($: EngineInterface, key: string) {
  if (active.has(key) || checked.has(key)) return
  if (checked.size >= 128) checked.delete(checked.values().next().value!)
  checked.add(key)
  try {
    const data = await $.store.get(PREFIX + key) as Pick<Meter, 'run' | 'fence' | 'expiresAt' | 'tokens' |
      'native' | 'measured' | 'confirmed' | 'tools' |
      'turns' | 'requests' | 'errors' | 'supportsHarness' | 'lastTurn' | 'model' | 'supportsCost' |
      'price' | 'incompleteCost' | 'supportsLog' | 'log' | 'logged'> & { v2: boolean; helpers?: [string, { turn?: string; index?: number }][] } | undefined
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
    const saved = price(data.price?.usd, data.price?.source)
    const tools = data.native === true ? toolCounts(data.tools) : []
    active.set(key, { run, fence, expiresAt, turns, requests, errors, tokens,
      helpers: new Map(data.helpers), native: data.native === true, measured: data.measured, confirmed: data.confirmed, supportsHarness: supportsHarness === true,
      supportsCost: data.supportsCost === true, price: saved,
      incompleteCost: data.incompleteCost === true || errors > 0 || (requests > 0 && !saved),
      supportsLog: data.supportsLog === true, log: requestLog(data.log), logged: data.logged,
      ...(v2 === true ? { scans: [] } : {}), model: typeof model === 'string' ? model : undefined,
      lastTurn: typeof lastTurn === 'string' ? lastTurn : undefined, tools, savedCalls: tools.reduce((n, t) => n + t.calls, 0), prompts: 0, skills: new Map() })
  } catch { /* Host storage is optional. */ }
}

// Entries leave once CodeBook acknowledged them. The log follows the token total: a
// request without usage, or more waiting than one report carries, ends it for this claim.
async function trimLog($: EngineInterface, m: Meter) {
  if (!m.log) return
  const received = await receivedUntil($, m.run, m.fence)
  m.log = m.tokens && requestLog(m.log?.filter(e => e.at > received))
}

// Sibling agent loops share one cumulative receipt. Serialize writes so an
// earlier, slower store operation cannot overwrite a later child's counters.
const writes = new Map<string, Promise<void>>()
export async function checkpointMeter($: EngineInterface, key: string, inFlight = false) {
  const owner = active.get(key)
  if (!owner) return
  const write = (writes.get(key) ?? Promise.resolve()).then(async () => {
    if (owner === active.get(key)) await writeMeter($, key, inFlight)
  })
  writes.set(key, write)
  try { await write } finally { if (writes.get(key) === write) writes.delete(key) }
}

async function writeMeter($: EngineInterface, key: string, inFlight: boolean) {
  const m = active.get(key)
  if (!m?.expiresAt) return
  const { run, fence, expiresAt, turns, requests, errors, model, lastTurn, supportsHarness } = m
  const tokens = m.tokens && { ...m.tokens }
  const helpers = m.helpers?.size ? [...m.helpers] : undefined
  const { incompleteCost, price: cost } = m
  try {
    if (m.native && inFlight) return // Never erase the last confirmed request on an interrupt.
    const tools = m.native ? toolCounts(m.tools) : []
    const calls = tools.reduce((n, t) => n + t.calls, 0)
    if (m.native && requests && (requests !== m.confirmed || calls > (m.savedCalls ?? 0))) {
      if (tokens) {
        await trimLog($, m)
        const time = await $.clock.now()
        // No await until the log is copied: its receipt covers every request logged up to `measured`.
        const measured = Math.max(time, (m.measured ?? 0) + 1, m.logged ?? 0)
        const log = m.log && [...m.log]
        if (log) m.logged = measured
        await saveUsage($, { run, fence, requests, measured_at: measured, model, tokens, tools, ...(log && { request_log: log }),
          ...(m.supportsCost && !incompleteCost && cost && { price: cost }) })
        m.measured = measured
      } else if (m.measured) await discardUsage($, run, fence, m.measured)
      m.confirmed = requests
      m.savedCalls = calls
    }
    await $.store.set(PREFIX + key, { run, fence, expiresAt, turns, requests, errors, supportsHarness,
      ...(m.native && { native: true, measured: m.measured, confirmed: m.confirmed, ...(tools.length && { tools }), ...(helpers && { helpers }) }),
      ...(m.supportsLog && { supportsLog: true, logged: m.logged, ...(m.log && { log: m.log }) }),
      ...(m.supportsCost && { supportsCost: true, ...(inFlight || incompleteCost ? { incompleteCost: true } : { price: cost }) }),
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

// A helper never receives the lead's authority. Its host-issued spawn ID
// routes only usage, and only while this exact monitored claim is live.
async function ownerOf($: EngineInterface, loop: string) {
  const direct = active.get(loop)
  if (direct) return direct.native ? loop : undefined
  const [session] = JSON.parse(loop)
  const prefix = '[' + JSON.stringify(session) + ','
  const find = () => [...active].find(([key, m]) => key.startsWith(prefix) && m.native && m.helpers?.has(loop))?.[0]
  let key = find()
  if (!key) {
    for (const id of await $.store.keys()) {
      if (id.startsWith(PREFIX + prefix)) await restoreMeter($, id.slice(PREFIX.length))
    }
    key = find()
  }
  if (key && (active.get(key)?.expiresAt ?? 0) > await $.clock.now()) return key
}

export async function spawningOwner($: EngineInterface, parent?: string) {
  const key = await ownerOf($, await loopKey($, parent))
  const meter = key && active.get(key)
  if (key && meter) return { key, run: meter.run, fence: meter.fence }
}

export async function bindHelper($: EngineInterface, owner: { key: string; run: number; fence: number }, agent: string) {
  const child = await loopKey($, agent)
  const m = active.get(owner.key)
  if (!m?.native || m.run !== owner.run || m.fence !== owner.fence || active.has(child)) return
  m.helpers ??= new Map()
  if (m.helpers.has(child)) return
  m.helpers.set(child, {})
  await checkpointMeter($, owner.key)
}

export async function detachHelper($: EngineInterface, child: string) {
  const key = await ownerOf($, child)
  if (key && key !== child && active.get(key)?.helpers?.delete(child)) await checkpointMeter($, key)
}

export async function helperStep($: EngineInterface, child: string, turn: string, index: number,
    usage: TurnUsage | null, tools: readonly { name: string }[], estimate?: number, at?: number) {
  if (active.has(child)) return
  const key = await ownerOf($, child)
  if (!key || key === child) return
  const m = active.get(key)
  const prior = m?.helpers?.get(child)
  if (!m?.helpers || !prior) return
  if (tools.some(t => t.name.endsWith('__claim_work'))) {
    await detachHelper($, child)
    return
  }
  if (!usage || (prior.turn === turn && (prior.index ?? -1) >= index)) return
  if (![usage.input_tokens, usage.output_tokens, usage.cache_creation_input_tokens,
        usage.cache_read_input_tokens].every(count)) return
  m.helpers.set(child, { turn, index })
  // Never move the parent loop's resumption boundary to a helper's turn
  // or price one helper at its parent's rate.
  const { model, lastTurn, turns } = m
  noteRequest(key, usage, turn, undefined, estimate, at, JSON.parse(child)[1])
  m.model = model
  m.lastTurn = lastTurn
  m.turns = turns + Number(prior.turn !== turn)
  await checkpointMeter($, key)
}

export async function agentEstimate($: EngineInterface, id?: string): Promise<number | undefined> {
  if (!id) return undefined
  try {
    const ledger = (await $.agent.list()).find(a => a.id === id)?.cost
    return ledger && !ledger.hasUnknownPrice && amount(ledger.usd) ? ledger.usd : undefined
  } catch { return undefined }
}

export type MeterClaim = { native_usage_version?: number; request_log?: boolean; where?: string; agent_monitoring?: boolean; reporting_version?: number; activity_cost_source?: boolean; verification_contract?: { harness?: boolean }; lease?: { fence?: number } }

export async function startMeter($: EngineInterface, id: string | undefined, run: number, fence: number, claim: MeterClaim, expiresAt?: number, step?: ClaimStep) {
  const key = await loopKey($, id)
  step ??= takeClaimStep(key, run)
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
  const supportsCost = reportingV2 && claim.activity_cost_source === true
  const usd = supportsCost || prior?.expiresAt ? undefined : await agentEstimate($, id)
  step ??= takeClaimStep(key, run)
  const native = reportingV2 && claim.native_usage_version === 1 && claim.where === 'here' && !!expiresAt
  const supportsLog = native && claim.request_log === true
  active.set(key, {
    run, fence, expiresAt, native, supportsLog, log: supportsLog ? [] : undefined,
    ...(reportingV2 ? { scans: [] } : {}),
    supportsHarness: reportingV2 && claim.verification_contract?.harness === true,
    supportsCost, incompleteCost: !!prior?.expiresAt,
    usd,
    tokens: prior?.expiresAt ? undefined : empty(), requests: 0, errors: 0, tools: [], turns: 0, prompts: 0, skills: new Map(),
  })
  if (reportingV2 && step?.run === run) noteRequest(key, step.usage, step.turnId, 'tool_use', step.estimate, step.at)
  await checkpointMeter($, key)
}

export function renewMeter(key: string, run: number, expiresAt: number) {
  const m = active.get(key)
  if (m?.run === run && expiresAt > (m.expiresAt ?? 0)) m.expiresAt = expiresAt
}

export function noteRequestError(key: string) {
  const m = active.get(key)
  if (m) {
    m.errors++
    m.incompleteCost = true
  }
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

export function noteRequest(key: string, usage: TurnUsage | null, turnId: string, stopReason?: unknown, estimate?: number,
    at?: number, thread = 'main') {
  const m = active.get(key)
  if (!m) return
  const step = stepPrice(usage, estimate)
  if (m.supportsCost && !m.incompleteCost) {
    const total = step && (!m.price || step.source === m.price.source)
      ? price((m.price?.usd ?? 0) + step.usd, step.source) : undefined
    if (total) m.price = total
    else m.incompleteCost = true
  }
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
  if (!at) m.log = undefined
  if (!at || !m.log) return
  // Two loops can finish in the same millisecond. Every entry gets a time of its own.
  m.logged = Math.max(at, (m.logged ?? 0) + 1)
  m.log.push({ at: m.logged, thread, model: usage.model, ...counts, cost_usd: step?.usd })
}

// When dispatch follows the model step, the host may stop before another
// request. Dispatch inside a step is covered by finishStep instead.
export async function checkpointTool($: EngineInterface, key: string) {
  if (active.get(key)?.native && !steps.has(key)) await checkpointMeter($, key)
}

export function noteTool(key: string, name: string, failed: boolean, denied: boolean, skill?: unknown) {
  const m = active.get(key)
  if (!m || !plainName(name)) return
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

export type Completion = { run: number; fence: number; model?: string; format?: string; outcome?: string; activity?: { agent?: string }; verification?: Record<string, unknown> }

export function confirmedCompletion(args: Completion, data: {
  recorded?: boolean; where?: string; story?: string; status?: string; outcome?: string
  detail?: { tool?: string; arguments?: { story?: string; id?: number; kind?: string } }
}) {
  if (data.recorded !== undefined || data.where !== undefined) return data.recorded === true && (!data.where || data.where === 'here')
  const ref = data.detail?.arguments
  const status = args.outcome === 'pass' ? 'completed' : args.outcome === 'fail' ? 'failed' : 'blocked'
  return args.format === 'compact' && !!args.outcome && args.outcome === data.outcome && data.status === status &&
    !!data.story && data.detail?.tool === 'station_detail' && ref?.story === data.story && ref.id === args.run && ref.kind === 'completion'
}

const serverOf = (tool: string) => /^mcp__(.+?)__/.exec(tool)?.[1]

// How many tools each connected MCP server offers this session. Names and counts only.
async function mcpServers($: EngineInterface) {
  const servers = new Map<string, number>()
  try {
    for (const { name } of await $.tool.list()) {
      const server = serverOf(name)
      if (plainName(server)) servers.set(server, (servers.get(server) ?? 0) + 1)
    }
  } catch { /* the claim completes without them */ }
  return [...servers].slice(0, 64).map(([name, tools]) => ({ name, success: true, tools }))
}

export async function completionMeter($: EngineInterface, id: string | undefined, { run, fence, activity, verification: report }: Completion) {
  const m = active.get(await loopKey($, id))
  if (!m || m.run !== run || m.fence !== fence) return null
  const usd = m.usd === undefined ? undefined : await agentEstimate($, id)
  const measured = m.supportsCost && !m.incompleteCost && m.requests && m.price
  const servers = new Map<string, number>()
  for (const t of m.tools) {
    const server = serverOf(t.name)
    if (server) servers.set(server, (servers.get(server) ?? 0) + t.calls)
  }
  const connections = m.supportsLog ? await mcpServers($) : []
  await trimLog($, m)
  // AgentSmith may name itself in activity. Keep the model session attributed
  // to Claude and record the test host on its own.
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
      ...(measured ? { cost_usd: measured.usd, cost_source: measured.source } : {}),
      tools: m.tools.map(t => ({ ...t })),
      mcp_servers: [...servers].map(([name, calls]) => ({ name, calls })),
      ...(connections.length ? { connections } : {}),
      ...(m.log?.length ? { request_log: [...m.log] } : {}),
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
  const owner = active.get(key)
  const native = owner?.native
  await writes.get(key)
  if (active.get(key) !== owner) return
  endMeter(key, run)
  // A streaming host can enter its next step while delivery is still in progress.
  // Do not reopen the just-finished lease from its live checkpoint.
  checked.add(key)
  try { await $.store.delete(PREFIX + key) } catch { /* removed on expiry */ }
  if (native) await settleUsage($)
}
