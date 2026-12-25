// A pre-upgrade print worker can have a valid, completed claim but no surviving
// checkpoint. Reconcile only that worker on an exact resume. Never search for files,
// follow a tool-provided path, use session costs or trust a chat message as a receipt.
import type { EngineInterface } from 'claude-code'
import { type Counts, type Reading, saveUsage } from './native-usage'
import { expiresOf } from '../guard/guard'

const own = 'mcp__plugin_codebook_codebook__'
const worker = 'codebook:factory-worker'
type Use = { type: 'tool_use'; name: string; id: string; input: { run?: number; fence?: number } }
type Result = { type: 'tool_result'; tool_use_id: string; is_error?: boolean; content?: string }
type Row = {
  sessionId: string; isSidechain: boolean; agentId?: string; requestId?: string; timestamp: string
  type: string; isApiErrorMessage?: boolean
  message: {
    role: string; id?: string; model?: string; stop_reason?: string; content: (Use | Result | { type: 'text' })[]
    usage?: { input_tokens: number; output_tokens: number; cache_creation_input_tokens: number; cache_read_input_tokens: number }
  }
}
type Step = { at: number; model: string; calls: Use[]; tokens?: Counts }
const valid = (n?: number): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0

function requests(text: string, session: string) {
  const steps = new Map<string, Step>()
  const answers = new Map<string, Result>()
  const ids = new Map<string, string>()
  const calls = new Set<string>()
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const row = JSON.parse(line) as Row
    if (row.type !== 'assistant' && row.type !== 'user') continue
    if (row.sessionId !== session || row.isSidechain !== false || row.agentId || row.isApiErrorMessage) return
    const m = row.message
    if (m.role !== row.type) return
    if (row.type === 'user') {
      if (Array.isArray(m.content)) for (const block of m.content) {
        if (block.type !== 'tool_result' || !calls.has(block.tool_use_id)) continue
        if (answers.has(block.tool_use_id)) return
        answers.set(block.tool_use_id, block)
      }
      continue
    }
    const at = Date.parse(row.timestamp)
    if (!valid(at) || !row.requestId || !m.id || !m.model || !Array.isArray(m.content)) return
    if (ids.has(m.id) && ids.get(m.id) !== row.requestId) return
    ids.set(m.id, row.requestId)
    const id = JSON.stringify([row.requestId, m.id])
    const step: Step = steps.get(id) ?? { at, model: m.model, calls: [] }
    if (step.model !== m.model) return
    for (const block of m.content) {
      if (block.type !== 'tool_use') continue
      if (!block.id || calls.has(block.id)) return
      calls.add(block.id)
      step.calls.push(block)
    }
    // One API response can span multiple assistant records. Only its final usage
    // is billable. Earlier streaming estimates must never be summed into it.
    if (m.stop_reason && m.usage) {
      const t = m.usage
      const tokens = { input: t.input_tokens, output: t.output_tokens,
        cache_read: t.cache_read_input_tokens, cache_write: t.cache_creation_input_tokens }
      if (!Object.values(tokens).every(n => Number.isSafeInteger(n) && n >= 0)) return
      if (step.tokens && JSON.stringify(step.tokens) !== JSON.stringify(tokens)) return
      step.tokens = tokens
      step.at = at
    }
    steps.set(id, step)
  }
  return { steps: [...steps.values()], answers }
}

export function resumedReading(text: string, session: string): Reading | undefined {
  const rows = requests(text, session)
  if (!rows) return
  const claims = rows.steps.filter(s => s.calls.some(c => c.name.endsWith('__claim_work')))
  if (claims.length !== 1) return
  const first = claims[0]!
  const claim = first.calls[0]!
  if (first.calls.length !== 1 || claim.name !== own + 'claim_work') return
  function receipt(use: Use) {
    const result = rows?.answers.get(use.id)
    if (result?.is_error || typeof result?.content !== 'string') return
    const data = JSON.parse(result.content)
    if (data && !data.error && !data.isError && data.run === use.input.run) return data
  }
  const start = receipt(claim)
  const run = start?.run, fence = start?.lease?.fence
  let expiry = expiresOf(start?.lease)
  if (!valid(run) || !valid(fence) || !expiry || start.lease.expired || start.where !== 'here' ||
      start.agent_monitoring !== true || start.reporting_version !== 2 ||
      start.native_usage_version !== 1) return
  let count = 0
  const tokens = { input: 0, output: 0, cache_read: 0, cache_write: 0 }
  for (const step of rows.steps.slice(rows.steps.indexOf(first))) {
    if (!step.tokens || step.at > expiry || step.at < first.at || step.model !== first.model) return
    for (const key of Object.keys(tokens) as (keyof Counts)[]) tokens[key] += step.tokens[key]
    count++
    for (const call of step.calls) {
      if (!call.name.startsWith(own)) continue
      const name = call.name.slice(own.length)
      if (!['complete_work', 'heartbeat_work', 'run_tasks', 'run_note', 'run_artifact'].includes(name)) continue
      if (call.input.run !== run || call.input.fence !== fence) return
      const reply = receipt(call)
      if (name === 'complete_work') {
        if (reply?.recorded !== true || reply.where !== 'here' || !['completed', 'failed', 'blocked'].includes(reply.status)) return
        return { run, fence, tokens, measured_at: step.at, model: step.model, requests: count }
      }
      if (reply?.lease?.fence === fence) expiry = Math.max(expiry, expiresOf(reply.lease) ?? expiry)
    }
  }
}

export async function recoverPrintWorker($: EngineInterface, e: {
  source: string; agent_type?: string; agent_id?: string; session_id: string; transcript_path: string
}) {
  if (e.source !== 'resume' || e.agent_id) return
  try {
    const session = await $.session.id()
    if (!/^[a-f0-9-]{36}$/i.test(session) || e.session_id !== session) return
    const info = await $.session.info()
    if ((e.agent_type ?? info.agentType) !== worker || info.transcriptPath !== e.transcript_path) return
    const path = info.transcriptPath
    if (!path.replace(/\\/g, '/').endsWith('/' + session + '.jsonl')) return
    const file = await $.fs.stat(path, { resolve: true })
    if (file.kind !== 'file' || file.isLink || file.realPath !== path || file.size > 4 * 1024 * 1024) return
    const text = await $.fs.read(path)
    const reading = resumedReading(text, session)
    if (!reading || reading.measured_at < await $.clock.now() - 31 * 86400000) return
    await saveUsage($, reading)
  } catch { /* Missing, clipped, ambiguous or unsupported host records stay unknown. */ }
}
