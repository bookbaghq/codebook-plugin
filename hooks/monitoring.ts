// Counts exist only between a successful, monitoring-enabled CodeBook claim and its completion.
// Never read the transcript, tool payloads, or the session-wide cost ledger.
import type { EngineInterface, TurnUsage } from 'claude-code'

type Counts = { input: number; output: number; cache_read: number; cache_write: number }
type Tool = { name: string; calls: number; failures: number; denied: number }
type Meter = {
  run: number; fence: number; expiresAt?: number; tokens: Counts; requests: number; errors: number; tools: Tool[]
  usd?: number; model?: string; turns: number; lastTurn?: string; prompts: number
  skills: Map<string, number>
}
const active = new Map<string, Meter>()
const empty = (): Counts => ({ input: 0, output: 0, cache_read: 0, cache_write: 0 })

export async function loopKey($: EngineInterface, agent?: string): Promise<string> {
  const key = JSON.stringify([await $.session.id(), agent || null])
  const meter = active.get(key)
  if (meter?.expiresAt !== undefined && meter.expiresAt <= await $.clock.now()) active.delete(key)
  return key
}

async function cost($: EngineInterface, id?: string): Promise<number | undefined> {
  if (!id) return undefined
  try {
    const ledger = (await $.agent.list()).find(a => a.id === id)?.cost
    return ledger && !ledger.hasUnknownPrice ? ledger.usd : undefined
  } catch { return undefined }
}

export async function startMeter($: EngineInterface, id: string | undefined, run: number, fence: number, enabled: boolean, expiresAt?: number) {
  const key = await loopKey($, id)
  active.delete(key)
  if (!enabled || !Number.isSafeInteger(fence) || fence < 1) return
  if (active.size >= 64) active.delete(active.keys().next().value!)
  active.set(key, { run, fence, ...(expiresAt !== undefined ? { expiresAt } : {}), usd: await cost($, id), tokens: empty(), requests: 0, errors: 0, tools: [], turns: 0, prompts: 0, skills: new Map() })
}

export function renewMeter(key: string, run: number, expiresAt: number) {
  const m = active.get(key)
  if (m?.run === run && expiresAt > (m.expiresAt ?? 0)) m.expiresAt = expiresAt
}

export function noteRequestError(key: string) {
  const m = active.get(key)
  if (m) m.errors++
}

export function notePrompt(key: string) {
  const m = active.get(key)
  if (m) m.prompts++
}

export function noteRequest(key: string, usage: TurnUsage | null, turnId: string) {
  const m = active.get(key)
  if (!m || !usage) return
  m.requests++
  if (m.lastTurn !== turnId) {
    m.turns++
    m.lastTurn = turnId
  }
  m.model = usage.model
  m.tokens.input += usage.input_tokens
  m.tokens.output += usage.output_tokens
  m.tokens.cache_read += usage.cache_read_input_tokens
  m.tokens.cache_write += usage.cache_creation_input_tokens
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

export async function completionMeter($: EngineInterface, id: string | undefined, run: number, fence: number) {
  const m = active.get(await loopKey($, id))
  if (!m || m.run !== run || m.fence !== fence) return null
  const usd = await cost($, id)
  const servers = new Map<string, number>()
  for (const t of m.tools) {
    const server = /^mcp__(.+?)__/.exec(t.name)?.[1]
    if (server) servers.set(server, (servers.get(server) ?? 0) + t.calls)
  }
  return {
    ...(m.model ? { model: m.model } : {}),
    activity: {
      agent: 'claude_code',
      ...(m.prompts ? { prompts: m.prompts } : {}),
      ...(m.skills.size ? { skills: [...m.skills].map(([name, uses]) => ({ name, uses })) } : {}),
      ...(m.requests ? { turns: m.turns, tokens: { ...m.tokens } } : {}),
      ...(m.requests || m.errors ? { requests: { count: m.requests + m.errors, ...(m.errors ? { errors: m.errors } : {}) } } : {}),
      ...(usd !== undefined && m.usd !== undefined && usd >= m.usd ? { cost_usd: usd - m.usd } : {}),
      tools: m.tools.map(t => ({ ...t })),
      mcp_servers: [...servers].map(([name, calls]) => ({ name, calls })),
    },
  }
}

export function endMeter(key: string, run: number) {
  if (active.get(key)?.run === run) active.delete(key)
}
