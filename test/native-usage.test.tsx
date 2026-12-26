import { estimateRequest } from '../hooks/usage/usage-prices'
import type { EngineInterface } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import { resumedReading } from '../hooks/usage/resume-usage'
import { bindHelper, helperStep, spawningOwner, beginStep, confirmedCompletion, finishStep, completionMeter, endMeter, loopKey, modelStep, startMeter, noteRequest, noteTool, checkpointTool, checkpointMeter } from '../hooks/usage/monitoring'
import { saveUsage, flushUsage, usageStatus } from '../hooks/usage/native-usage'

const tool = 'mcp__plugin_codebook_codebook__'
const now = 1797328800000
const usage = { input_tokens: 4, output_tokens: 3, cache_read_input_tokens: 10, cache_creation_input_tokens: 6, model: 'model' }
const monitored = { run: 4, where: 'here', agent_monitoring: true, reporting_version: 2, native_usage_version: 1, lease: { fence: 7, expires_at: now + 300000 } }
const tokens = { input: 4, output: 3, cache_read: 10, cache_write: 6 }
const agent = 'claude_code'

type Entry = { at: number; thread: string }
type Report = { activity: { agent?: string; cost_usd?: number; cost_source?: string; request_log?: Entry[]; connections?: unknown }; run: number; fence: number; measured_at: number; usage: { total_tokens: number } }
function engine(send: (report: Report) => unknown) {
  const store = new Map<string, unknown>()
  let time = now
  const $ = {
    session: { id: async () => 'private-id' },
    clock: { now: async () => time, sleep: () => new Promise(() => {}) },
    store: {
      get: async (key: string) => store.get(key),
      keys: async () => [...store.keys()],
      set: async (key: string, value: unknown) => store.set(key, JSON.parse(JSON.stringify(value))),
      delete: async (key: string) => store.delete(key),
    },
    mcp: {
      connect: async () => ({ isConnected: true, server: 'plugin:codebook:codebook' }),
      call: async (server: string, name: string, args: Report) => {
        if (server !== 'plugin:codebook:codebook' || name !== 'report_native_usage') throw new Error('untrusted')
        const data = await send(args)
        return { content: [], isError: !data, structuredContent: data ?? { error: { code: 'UNAVAILABLE' } } }
      },
    },
  } as unknown as EngineInterface
  return { $, advance: (ms: number) => { time += ms } }
}

test('the native host replays exactly the confirmed reading and keeps the store private', async () => {
  const attempts: unknown[] = []
  const { $ } = engine(args => { attempts.push({ tool: 'report_native_usage', args }); return { recorded: true, run: 4 } })
  await startMeter($, undefined, 4, 7, monitored, now + 300000)
  const key = await loopKey($)
  noteRequest(key, usage, 'private-turn')
  await checkpointMeter($, key)
  await checkpointMeter($, key, true)
  endMeter(key, 4)
  const stored = (await $.store.keys()).filter(k => k.startsWith('codebook-native'))
  expect(stored.length).toBe(1)
  expect(JSON.stringify(await $.store.get(stored[0]!)).includes('private')).toBe(false)
  expect((await completionMeter($, undefined, { run: 4, fence: 7 }))?.activity.tokens).toEqual(tokens)
  await flushUsage($)
  await flushUsage($)
  expect(await usageStatus($)).toEqual([])
  endMeter(key, 4)
  expect(attempts).toEqual([{ tool: 'report_native_usage', args: {
    run: 4, fence: 7, measured_at: now,
    usage: { input_tokens: 20, cached_tokens: 10, output_tokens: 3, total_tokens: 23 },
    activity: { agent, model: 'model', requests: { count: 1 }, tokens },
  } }])
})

test('an interrupted native tool result survives restart without another request or a repeated count', async () => {
  const reports: Report[] = []
  const { $ } = engine(r => { reports.push(r); return { recorded: true, run: 4 } })
  await startMeter($, undefined, 4, 7, monitored, now + 300000)
  const key = await loopKey($)
  noteRequest(key, usage, 'turn')
  await checkpointMeter($, key)
  await flushUsage($)
  noteTool(key, 'Read', false, false)
  noteTool(key, 'Bash', true, false)
  noteTool(key, 'Bash', false, true)
  noteTool(key, 'sk-' + 'x'.repeat(32), false, false)
  await checkpointTool($, key)
  endMeter(key, 4)
  const expected = [{ name: 'Read', calls: 1, failures: 0, denied: 0 }, { name: 'Bash', calls: 2, failures: 1, denied: 1 }]
  expect((await completionMeter($, undefined, { run: 4, fence: 7 }))?.activity.tools).toEqual(expected)
  await checkpointMeter($, key)
  await flushUsage($)
  await flushUsage($)
  expect(reports.length).toBe(2)
  expect(reports[1]?.usage).toEqual(reports[0]?.usage)
  expect(reports[1]?.activity).toEqual({ agent, model: 'model', requests: { count: 1 }, tokens, tools: expected })
  endMeter(key, 4)
})

test('a resumed worker replays the exact cumulative price and keeps tokens after a price source change', async () => {
  const attempts: Report[] = []
  const { $, advance } = engine(report => {
    attempts.push(report)
    return attempts.length === 1 ? undefined : { recorded: true, run: 4 }
  })
  await startMeter($, 'priced', 4, 7, { ...monitored, activity_cost_source: true }, now + 300000)
  const key = await loopKey($, 'priced')
  const paid = { ...usage, billed_cost_usd: 0.25 }
  noteRequest(key, paid, 'turn')
  await checkpointMeter($, key)
  await checkpointMeter($, key, true)
  endMeter(key, 4)
  await flushUsage($)
  advance(60000)
  await flushUsage($)
  expect(attempts[1]).toEqual(attempts[0])
  noteRequest(await loopKey($, 'priced'), paid, 'turn')
  await checkpointMeter($, key)
  const completion = await completionMeter($, 'priced', { run: 4, fence: 7 })
  expect(completion?.activity.cost_usd).toBe(0.5)
  await flushUsage($)
  noteRequest(key, usage, 'turn', 'tool_use', 0.25)
  await checkpointMeter($, key)
  await flushUsage($)
  expect(attempts.map(r => [r.usage.total_tokens, r.activity.cost_usd, r.activity.cost_source])).toEqual([
    [23, 0.25, 'provider'], [23, 0.25, 'provider'], [46, 0.5, 'provider'], [69, undefined, undefined],
  ])
  endMeter(key, 4)
})

test('the dispatch of both boundary tools can precede the final step reading', async (host, on) => {
  mock.store(on)
  mock.clock(on, { now })
  on('session.id', () => ({ value: 'ordering' }))
  const reports: unknown[] = []
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'plugin:codebook:codebook' } }))
  on('mcp.call', (_, e) => {
    if (e.tool === 'report_native_usage') reports.push(e.args)
    return { value: { content: [], isError: false, structuredContent: { recorded: true, run: 4 } } }
  })
  on('tool.call', async ($, e) => {
    const data = String(e.tool) === tool + 'claim_work' ? monitored : { run: 4, recorded: true, where: 'here' }
    return { result: { structuredContent: data } as never, text: JSON.stringify(data) }
  })
  on('turn.step', async function* (_, e) {
    const name = tool + (e.index === 0 ? 'claim_work' : 'complete_work')
    const input = e.index === 0 ? { run: 4 } : { run: 4, fence: 7 }
    if (e.index !== 1) await host.tool.call({ tool: name, ...input } as never)
    return { turnId: 'turn', index: e.index, answer: '', toolUses: e.index === 1 ? [] : [{ name, input }],
      stopReason: 'tool_use' as const, usage }
  })
  for (const index of [0, 1, 2]) {
    const step = host.turn.step({ turnId: 'turn', index, model: 'model', messageCount: 1 })
    while (!(await step.next()).done) { /* drain the native generator */ }
  }
  expect(reports.at(-1)).toEqual({
    run: 4, fence: 7, measured_at: now + 2,
    usage: { input_tokens: 60, cached_tokens: 30, output_tokens: 9, total_tokens: 69 },
    activity: { agent, model: 'model', tools: [{ name: tool + 'complete_work', calls: 1, failures: 0, denied: 0 }], requests: { count: 3 }, tokens: { input: 12, output: 9, cache_read: 30, cache_write: 18 } },
  })
})

test('outage, late acknowledgement, completion and a replacement preserve both cumulative totals', async () => {
  const attempts: Report[] = []
  const ledger = new Map<number, number>()
  // Stand-in for the receiver. Completion, old and new readings all share this accounting.
  const record = (fence: number, total: number) => ledger.set(fence, Math.max(ledger.get(fence) ?? 0, total))
  const base = { run: 9, fence: 1, tokens, measured_at: now, requests: 1 }
  const { $, advance } = engine(async report => {
    attempts.push(report)
    if (attempts.length === 1) return
    if (attempts.length === 2) {
      await saveUsage($, { ...base, tokens: { ...tokens, output: 6 }, measured_at: now + 60000, requests: 2 })
    }
    record(report.fence, report.usage.total_tokens)
    return { recorded: true, run: report.run }
  })
  await saveUsage($, base)
  await flushUsage($)
  await flushUsage($)
  expect(attempts.length).toBe(1)
  advance(60000)
  await flushUsage($)
  expect(attempts[1]).toEqual(attempts[0])
  record(1, 26)
  await saveUsage($, { ...base, fence: 2 })
  await flushUsage($)
  await saveUsage($, base)
  await flushUsage($)
  expect(attempts.map(a => a.usage.total_tokens)).toEqual([23, 23, 26, 23])
  expect([...ledger.values()]).toEqual([26, 23])
})

test('one run handed from Claude Code to Codex to a replacement counts three distinct attempts', async () => {
  const ledger = new Map<string, Report>()
  const receive = (report: Report) => {
    const id = report.run + ':' + report.fence
    const previous = ledger.get(id)
    if (!previous || report.measured_at > previous.measured_at) ledger.set(id, report)
  }
  const sent: Report[] = []
  const { $, advance } = engine(report => {
    sent.push(report)
    receive(report)
    if (sent.length > 1) return { recorded: true, run: report.run } // first reply lost
  })

  await startMeter($, 'original', 4, 4, { ...monitored, lease: { fence: 4 } }, monitored.lease.expires_at)
  const key = await loopKey($, 'original')
  noteRequest(key, usage, 'turn')
  await checkpointMeter($, key)
  await flushUsage($)
  await beginStep($, key)
  modelStep(key, null, 'turn', undefined, []) // no response between confirmed requests
  await finishStep($, key)
  noteRequest(key, usage, 'turn')
  await checkpointMeter($, key)
  await beginStep($, key)
  endMeter(key, 4)
  await finishStep($, key)

  // Exact sync payloads from test_interrupted_codex_handoff_retries_then_sends_its_latest_total.
  const tools = [{ name: 'mcp__codex_apps__codebook.claim_work', calls: 1, failures: 0, denied: 0 },
    { name: 'shell', calls: 1, failures: 1, denied: 0 }]
  const codex = { run: 4, fence: 5, measured_at: 1797296523001,
    usage: { input_tokens: 16, cached_tokens: 12, output_tokens: 4, total_tokens: 20 },
    activity: { agent: 'codex', model: 'example-model', turns: 1, tools, requests: { count: 2 }, tokens: { reasoning: 2 } } }
  const latest = { run: 4, fence: 5, measured_at: 1797296524000,
    usage: { input_tokens: 24, cached_tokens: 18, output_tokens: 6, total_tokens: 30 },
    activity: { agent: 'codex', model: 'example-model', turns: 1, tools, requests: { count: 3 }, tokens: { reasoning: 3 } } }
  receive(codex)
  receive(codex)

  await startMeter($, 'replacement', 4, 6, { ...monitored, lease: { fence: 6 } }, monitored.lease.expires_at)
  const replacement = await loopKey($, 'replacement')
  for (let i = 0; i < 3; i++) noteRequest(replacement, usage, 'turn')
  await checkpointMeter($, replacement)
  expect(sent.map(r => [r.run, r.fence, r.usage.total_tokens])).toEqual([[4, 4, 23]])
  receive(latest)
  receive(codex) // stale delivery after takeover
  advance(60000)
  await flushUsage($)
  await flushUsage($)
  expect((await completionMeter($, 'replacement', { run: 4, fence: 6 }))?.activity.requests?.count).toBe(3)
  endMeter(replacement, 4)

  const byAttempt = sent.sort((a, b) => a.fence - b.fence)
  expect(byAttempt.map(r => [r.run, r.fence, r.activity.agent, r.usage.total_tokens])).toEqual([
    [4, 4, agent, 23], [4, 4, agent, 46], [4, 6, agent, 69],
  ])
  expect(await usageStatus($)).toEqual([])
  const totals = Object.fromEntries([...ledger].map(([id, r]) => [id, r.usage.total_tokens]))
  expect(totals).toEqual({ '4:4': 46, '4:5': 30, '4:6': 69 })
  expect(Object.values(totals).reduce((sum, total) => sum + total, 0)).toBe(145)
})

test('a long outage retains more than 64 attempts, bounded by time, and preserves measured zero', async () => {
  const reports: Report[] = []
  const { $, advance } = engine(report => { reports.push(report); return { recorded: true, run: report.run } })
  const zero = { input: 0, output: 0, cache_read: 0, cache_write: 0 }
  for (let run = 1; run <= 68; run++) await saveUsage($, { run, fence: 1, tokens: zero, measured_at: now, requests: 1 })
  advance(30 * 86400000)
  for (let i = 0; i < 9; i++) await flushUsage($)
  expect(reports.length).toBe(68)
  expect(reports[0]?.usage.total_tokens).toBe(0)
  await saveUsage($, { run: 69, fence: 1, tokens, measured_at: now, requests: 1 })
  advance(2 * 86400000)
  await flushUsage($)
  expect(reports.length).toBe(68)
  expect((await usageStatus($))[0]).toContain('expired')
})

test('unknown readings withdraw undelivered totals and unmonitored or incompatible claims never queue', async () => {
  const reports: Report[] = []
  const { $ } = engine(report => { reports.push(report) })
  for (const claim of [monitored, { ...monitored, agent_monitoring: false }, { ...monitored, native_usage_version: undefined }]) {
    const id = 'child-' + String(claim.native_usage_version) + String(claim.agent_monitoring)
    await startMeter($, id, 4, 7, claim, now + 300000)
    const key = await loopKey($, id)
    noteRequest(key, usage, 'turn')
    await checkpointMeter($, key)
    if (claim === monitored) {
      noteRequest(key, null, 'turn', 'end_turn')
      await checkpointMeter($, key)
    }
    await flushUsage($)
    endMeter(key, 4)
  }
  expect(reports).toEqual([])
})

test('a multi-tool claim step is excluded, another worker cannot inherit it and expiry freezes the last reading', async () => {
  const reports: Report[] = []
  const { $, advance } = engine(report => { reports.push(report); return { run: report.run, recorded: true } })
  const key = await loopKey($, 'worker')
  await beginStep($, key)
  await startMeter($, 'worker', 4, 7, monitored, now + 1000)
  modelStep(key, usage, 'turn', 'tool_use', [{ name: tool + 'claim_work', input: { run: 4 } }, { name: 'Read', input: {} }])
  await finishStep($, key)
  await flushUsage($)
  expect(reports).toEqual([])
  modelStep(key, usage, 'turn', 'tool_use', [{ name: 'Read', input: {} }, { name: 'Read', input: {} }])
  await checkpointMeter($, key)
  noteRequest(await loopKey($, 'other'), usage, 'turn')
  advance(2000)
  noteRequest(await loopKey($, 'worker'), usage, 'expired')
  await flushUsage($)
  expect(reports.map(a => a.usage.total_tokens)).toEqual([23])
})

test('resuming a print worker needs the original session and both successful private connector receipts', () => {
  const row = { sessionId: 'worker', isSidechain: false, timestamp: new Date(now).toISOString() }
  const step = (id: string, name: string, input: unknown, modelUsage: unknown = usage) => ({ ...row, type: 'assistant',
    requestId: 'request-' + id, message: { id, role: 'assistant', model: 'model', stop_reason: 'tool_use',
      usage: modelUsage, content: [{ type: 'tool_use', id, name, input }] } })
  const result = (id: string, data: unknown) => ({ ...row, type: 'user', message: { role: 'user',
    content: [{ type: 'tool_result', tool_use_id: id, content: JSON.stringify(data) }] } })
  const start = step('a', tool + 'claim_work', { run: 4 })
  const middle = step('b', 'Read', { file: 'private' })
  const extra = { ...middle, message: { ...middle.message, content: [{ type: 'text', text: 'private' }] } }
  const end = step('c', tool + 'complete_work', { run: 4, fence: 7 })
  const reply = result('c', { run: 4, where: 'here', recorded: true, status: 'completed' })
  const rows = [start, result('a', monitored), middle, extra, end, reply]
  const read = (values: unknown[], session = 'worker') =>
    resumedReading(values.map(v => JSON.stringify(v)).join('\n'), session)
  expect(read(rows)?.requests).toBe(3)
  expect(read(rows)?.tokens.output).toBe(9)
  expect(read(rows, 'other')).toBe(undefined)
  expect(read(rows.slice(0, -1))).toBe(undefined)
  expect(read([...rows, reply])).toBe(undefined)
  expect(read([step('a', 'mcp__foreign__claim_work', { run: 4 }), ...rows.slice(1)])).toBe(undefined)
  expect(read([start, result('a', { ...monitored, agent_monitoring: false }), ...rows.slice(2)])).toBe(undefined)
  expect(read([...rows.slice(0, 2), step('b', 'Read', {}, null), end, reply])).toBe(undefined)
  expect(read([...rows.slice(0, 4), step('c', tool + 'complete_work', { run: 4, fence: 8 }), reply])).toBe(undefined)
})

test('compact completion closes only on the same successful disposition', () => {
  const request = { run: 4, fence: 7, format: 'compact', outcome: 'pass' }
  const receipt = { story: 'story', status: 'completed', outcome: 'pass',
    detail: { tool: 'station_detail', arguments: { story: 'story', id: 4, kind: 'completion' } } }
  expect(confirmedCompletion(request, receipt)).toBe(true)
  expect(confirmedCompletion(request, { ...receipt, recorded: false })).toBe(false)
  expect(confirmedCompletion({ ...request, run: 6 }, receipt)).toBe(false)
  expect(confirmedCompletion(request, { ...receipt, story: 'other' })).toBe(false)
})

for (const request_log of [undefined, true]) test('native helper and nested helper have one priced claim, including the dispatch and final requests' +
    (request_log ? ', with a request log' : ''), async (host, on) => {
  mock.store(on)
  mock.clock(on, { now })
  on('session.id', () => ({ value: 'private-family' }))
  const reports: Report[] = []
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'plugin:codebook:codebook' } }))
  on('mcp.call', (_, e) => {
    if (e.tool === 'report_native_usage') reports.push(e.args as Report)
    return { value: { content: [], isError: false, structuredContent: { recorded: true, run: 4 } } }
  })
  on('agent.list', () => ({ value: [] }))
  on('tool.list', () => ({ value: ['Read', 'mcp__docs__a', 'mcp__docs__b', 'mcp__not a name__c', 'mcp__mail__send'].map(name =>
    ({ name, description: 'PRIVATE', mcp: name !== 'Read' })) }))
  on('agent.spawn', (_, e) => ({ agentId: e.parentAgentId ? 'nested' : 'helper', model: 'claude-sonnet-5-5' }))
  const completions: Report['activity'][] = []
  on('tool.call', (_, e) => {
    if (e.tool === tool + 'complete_work') completions.push((e as unknown as Report).activity)
    const data = e.tool === tool + 'claim_work' ? { ...monitored, activity_cost_source: true, ...(request_log && { request_log }) }
      : { run: 4, recorded: true, where: 'here' }
    return { result: { structuredContent: data } as never, text: JSON.stringify(data) }
  })
  on('turn.step', async function* (_, e) {
    const name = tool + (e.index === 0 ? 'claim_work' : 'complete_work')
    const input = e.index === 0 ? { run: 4 } : { run: 4, fence: 7 }
    if (!e.agentId) await host.tool.call({ tool: name, ...input } as never)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: e.agentId ? [] : [{ name, input }],
      stopReason: 'tool_use' as const, usage: { ...usage, model: e.agentId ? 'claude-sonnet-5-5' : 'claude-opus-5-5' } }
  })
  async function step(index: number, agentId?: string) {
    const it = host.turn.step({ turnId: agentId ?? 'turn', agentId, index, model: 'model', messageCount: 1 })
    while (!(await it.next()).done) { /* drain */ }
  }
  await step(0)
  await host.agent.spawn({ prompt: 'PRIVATE' } as never)
  await host.agent.spawn({ parentAgentId: 'helper', prompt: 'PRIVATE' } as never)
  await step(0, 'helper')
  await step(0, 'helper') // duplicate index
  await step(0, 'nested')
  await step(0, 'unrelated')
  await step(1)
  const last = reports.at(-1)
  const lead = { model: 'claude-opus-5-5', ...tokens, cost_usd: .000108 }
  const helper = { model: 'claude-sonnet-5-5', ...tokens, cost_usd: .000054 }
  const log = ['main', 'helper', 'nested', 'main'].map((thread, i) => ({ at: now + i, thread, ...(thread === 'main' ? lead : helper) }))
  expect(completions[0]?.request_log).toEqual(request_log && log.slice(0, 3))
  expect(completions[0]?.connections).toEqual(request_log && [{ name: 'docs', success: true, tools: 2 }, { name: 'mail', success: true, tools: 1 }])
  expect(JSON.stringify([completions, reports]).includes('PRIVATE')).toBe(false)
  expect(last).toEqual({
    run: 4, fence: 7, measured_at: now + 3,
    usage: { input_tokens: 80, cached_tokens: 40, output_tokens: 12, total_tokens: 92 },
    activity: { agent, model: 'claude-opus-5-5', tools: [{ name: tool + 'complete_work', calls: 1, failures: 0, denied: 0 }], requests: { count: 4 },
      tokens: { input: 16, output: 12, cache_read: 40, cache_write: 24 }, cost_usd: .000324, cost_source: 'estimated', ...(request_log && { request_log: log }) },
  })
  await step(1, 'nested')
  expect(reports.at(-1)).toEqual(last)
})

test('parallel helpers survive reload, detach on a separate claim and never gain the lead fence', async () => {
  const attempts: Report[] = []
  const { $, advance } = engine(report => { attempts.push(report); return { recorded: true, run: report.run } })
  const lead = await loopKey($, 'lead')
  const sibling = await loopKey($, 'sibling')
  const first = await loopKey($, 'first')
  const second = await loopKey($, 'second')
  const priced = { ...monitored, activity_cost_source: true }
  const u = { ...usage, model: 'claude-opus-5-5' }
  await startMeter($, 'lead', 20, 1, priced, now + 5000)
  await startMeter($, 'sibling', 21, 3, priced, now + 5000)
  const owner = (await spawningOwner($, 'lead'))!
  await Promise.all(['first', 'second'].map(id => bindHelper($, owner, id)))
  expect(await completionMeter($, 'first', { run: 20, fence: 1 })).toBe(null)
  noteRequest(lead, u, 'main')
  await Promise.all([checkpointMeter($, lead), helperStep($, first, 'a', 0, u, []), helperStep($, second, 'b', 0, u, [])])
  endMeter(lead, 20)
  await helperStep($, first, 'a', 0, u, [])
  await helperStep($, second, 'b', 1, u, [{ name: tool + 'claim_work' }])
  await helperStep($, second, 'b', 2, u, [])
  await helperStep($, first, 'a', 1, u, [])
  const result = (await completionMeter($, 'lead', { run: 20, fence: 1 }))!
  expect(result.activity.cost_usd).toBe(.000432)
  expect(result.activity.requests?.count).toBe(4)
  expect((await completionMeter($, 'sibling', { run: 21, fence: 3 }))?.activity.tokens).toBe(undefined)
  advance(6000)
  await helperStep($, first, 'a', 2, u, [])
  await flushUsage($)
  expect(attempts.map(a => [a.run, a.usage.total_tokens, a.activity.cost_usd])).toEqual([[20, 92, .000432]])
  endMeter(lead, 20)
  endMeter(sibling, 21)
})

test('the request log carries every unacknowledged request through an outage and a restart, once each', async () => {
  const attempts: Report[] = []
  let online = false
  const { $, advance } = engine(report => {
    attempts.push(report)
    return online ? { recorded: true, run: report.run } : undefined
  })
  const logged = { ...monitored, activity_cost_source: true, request_log: true }
  const u = { ...usage, model: 'claude-opus-5-6' }
  const lead = await loopKey($, 'lead')
  const helper = await loopKey($, 'helper')
  await startMeter($, 'lead', 4, 7, logged, now + 3600000)
  await bindHelper($, (await spawningOwner($, 'lead'))!, 'helper')
  // Both loops finish in the same millisecond. Neither request may hide behind the other.
  noteRequest(lead, u, 'a', 'tool_use', undefined, now)
  await Promise.all([checkpointMeter($, lead), helperStep($, helper, 'b', 0, u, [], undefined, now)])
  await flushUsage($)
  endMeter(lead, 4) // the process restarts, the store stays
  advance(60000)
  noteRequest(await loopKey($, 'lead'), u, 'a', 'tool_use', undefined, now + 60000)
  await checkpointMeter($, lead)
  const entry = { model: 'claude-opus-5-6', ...tokens, cost_usd: .000108 }
  online = true
  await flushUsage($)
  expect(attempts.map(a => a.activity.request_log?.length)).toEqual([2, 3])
  expect(attempts[1]!.activity.request_log).toEqual([{ at: now, thread: 'main', ...entry },
    { at: expect.any(Number), thread: 'helper', ...entry }, { at: now + 60000, thread: 'main', ...entry }])
  // Acknowledged entries left the log. The completion and the last reading carry only what is new.
  advance(1000)
  await helperStep($, helper, 'b', 1, u, [], undefined, now + 60000)
  const completion = await completionMeter($, 'lead', { run: 4, fence: 7 })
  expect(completion?.activity.request_log?.map(e => e.thread)).toEqual(['helper'])
  expect(completion?.activity.requests?.count).toBe(4)
  noteRequest(lead, u, 'a', 'tool_use', undefined, now + 61000)
  await checkpointMeter($, lead)
  await flushUsage($)
  const last = attempts.at(-1)!
  expect(last.activity.request_log?.map(e => e.thread)).toEqual(['helper', 'main'])
  const all = attempts.slice(1).flatMap(a => a.activity.request_log!.map(e => e.at))
  expect(new Set(all).size).toBe(5)
  expect([...all].sort((a, b) => a - b)).toEqual(all)
  expect(JSON.stringify(attempts).includes('private')).toBe(false)
  endMeter(lead, 4)
})

test('a request without usage or more than 500 waiting entries ends the log for good', async () => {
  const attempts: Report[] = []
  const { $, advance } = engine(report => { attempts.push(report); return { recorded: true, run: report.run } })
  const claim = { ...monitored, request_log: true }
  const log = async (id: string) => (await completionMeter($, id, { run: 4, fence: 7 }))?.activity.request_log?.length
  const start = async (id: string) => { await startMeter($, id, 4, 7, claim, now + 3600000); return loopKey($, id) }
  const missing = await start('missing')
  noteRequest(missing, usage, 'a', 'tool_use', undefined, now)
  expect(await log('missing')).toBe(1)
  noteRequest(missing, null, 'a', 'end_turn', undefined, now)
  noteRequest(missing, usage, 'a', 'tool_use', undefined, now)
  expect(await log('missing')).toBe(undefined)
  endMeter(missing, 4)
  const long = await start('long')
  for (let i = 0; i < 500; i++) noteRequest(long, usage, 'a', 'tool_use', undefined, now)
  await checkpointMeter($, long)
  await flushUsage($)
  expect(attempts.at(-1)?.activity.request_log?.length).toBe(500)
  for (let i = 0; i < 501; i++) noteRequest(long, usage, 'a', 'tool_use', undefined, now)
  await checkpointMeter($, long)
  endMeter(long, 4)
  advance(1000)
  noteRequest(await loopKey($, 'long'), usage, 'a', 'tool_use', undefined, now + 1000)
  await checkpointMeter($, long)
  await flushUsage($)
  expect(attempts.at(-1)?.activity.request_log).toBe(undefined)
  expect(attempts.at(-1)?.usage.total_tokens).toBe(1002 * 23)
  endMeter(long, 4)
})

test('subscription prices distinguish cache lifetimes and context tiers, and never guess a model', () => {
  const opus = { ...usage, model: 'claude-opus-5-5' }
  expect(estimateRequest(opus)).toBe(.000108)
  expect(estimateRequest({ ...opus, model: 'claude-opus-5-6' })).toBe(.000108)
  expect(estimateRequest({ ...opus, model: 'claude-opus-5-6', ephemeral_1h_input_tokens: 6 })).toBe(.000126)
  expect(estimateRequest({ ...opus, model: 'claude-sonnet-5-6' })).toBe(.000054)
  expect(estimateRequest({ ...opus, model: 'claude-sonnet-5-6', ephemeral_1h_input_tokens: 6 })).toBe(.000063)
  expect(estimateRequest({ ...opus, ephemeral_5m_input_tokens: 4, ephemeral_1h_input_tokens: 2 })).toBe(.000114)
  expect(estimateRequest({ ...opus, ephemeral_1h_input_tokens: 7 })).toBe(undefined)
  expect(estimateRequest({ ...opus, model: 'claude-opus-5-5-unrecognized' })).toBe(undefined)
  const haiku = { ...usage, input_tokens: 100000, model: 'claude-haiku-5-5', cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 0 }
  expect(estimateRequest(haiku)).toBe(.01)
  expect(estimateRequest({ ...haiku, input_tokens: 100001 })).toBe(.0500005)
})
