// complete_work goes out as the model wrote it, so auto mode has reviewed the call that runs. What the plugin measured
// goes to CodeBook on its own call, with everything that is counted once in the claim's last reading.
import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

const own = 'mcp__plugin_codebook_codebook__'
const now = 1797328800000
const claimed = { run: 4, where: 'here', agent_monitoring: true, reporting_version: 2, native_usage_version: 1, request_log: true,
  activity_cost_source: true, verification_contract: { harness: true }, lease: { fence: 7, expires_at: now + 900000 }, brief: {} }
const usage = { model: 'claude-opus-5-6', input_tokens: 4, output_tokens: 3, cache_read_input_tokens: 10, cache_creation_input_tokens: 6 }
type Activity = Record<string, unknown> & { request_log?: { at: number }[]; tools?: { name: string; calls: number }[] }
type Report = { run: number; fence: number; measured_at: number; usage: { total_tokens: number }; activity: Activity }

/** A session with a stand-in CodeBook. `answer`: what complete_work gets; `during`: runs while CodeBook works on it. */
function world(host: Engine, on: On, options: { answer?: (nth: number) => unknown; isOnline?: () => boolean; during?: () => Promise<void> } = {}) {
  mock.store(on)
  const clock = mock.clock(on, { now })
  on('session.id', () => ({ value: 'as-written' }))
  const reports: Report[] = []
  const completions: Record<string, unknown>[] = []
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'plugin:codebook:codebook' } }))
  on('mcp.call', (_, e) => {
    if (e.tool !== 'report_native_usage') return { value: { content: [], isError: true, structuredContent: {} } }
    if (options.isOnline?.() === false) return { value: { content: [], isError: true, structuredContent: { error: { code: 'UNAVAILABLE' } } } }
    reports.push(JSON.parse(JSON.stringify(e.args)) as Report)
    return { value: { content: [], isError: false, structuredContent: { recorded: true, run: 4 } } }
  })
  on('agent.list', () => ({ value: [] }))
  on('tool.list', () => ({ value: ['Read', 'mcp__docs__a', 'mcp__docs__b'].map(name => ({ name, description: '', mcp: name !== 'Read' })) }))
  on('tool.call', async (_, e) => {
    let data: unknown = { run: 4, recorded: true, where: 'here' }
    if (e.tool === own + 'claim_work') data = claimed
    if (e.tool === own + 'complete_work') {
      const { tool, tool_use_id, agentId, ...args } = e as unknown as Record<string, unknown>
      completions.push(args)
      await options.during?.()
      data = options.answer?.(completions.length) ?? data
    }
    const isError = !!(data as { error?: unknown }).error
    return { result: { structuredContent: data } as never, text: JSON.stringify(data), ...(isError && { isError }) }
  })
  let calls: { name: string; input: unknown }[] = []
  let inStep: (() => Promise<unknown>) | null = null
  on('turn.step', async function* (_, e) {
    await inStep?.()
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: calls, stopReason: 'tool_use' as const, usage }
  })
  let index = 0
  /** One request of the model that makes one call. `inside`: the call is answered before the request's usage is known. */
  async function step(name: string, input: Record<string, unknown>, { agentId, inside = false }: { agentId?: string; inside?: boolean } = {}) {
    calls = [{ name, input }]
    const run = () => host.tool.call({ tool: name, ...input, ...(agentId && { agentId }) } as never)
    inStep = inside ? run : null
    const stream = host.turn.step({ turnId: 'turn', index: index++, model: 'm', messageCount: 1, ...(agentId && { agentId }) })
    while (!(await stream.next()).done) { /* drain */ }
    if (!inside) await run()
  }
  return { reports, completions, clock, step }
}

const written = { run: 4, fence: 7, outcome: 'pass', summary: 'Done.', model: 'claude-opus-5-6',
  verification: { commit_sha: 'a'.repeat(40), checks: [{ type: 'tests', status: 'passed' }], harness: 'agentsmith' } }

for (const inside of [false, true]) for (const agentId of [undefined, 'worker']) {
  test(`complete_work goes out as written ${agentId ? 'from a sub-agent' : 'from the main conversation'}, answered ${inside ? 'before' : 'after'} its request's usage is known`, async (host, on) => {
    const w = world(host, on)
    await w.step(own + 'claim_work', { run: 4 }, { agentId, inside })
    await w.step('Skill', { skill: 'review' }, { agentId, inside })
    await w.step('mcp__docs__a', {}, { agentId, inside })
    await w.step(own + 'complete_work', written, { agentId, inside })
    expect(w.completions).toEqual([written])
    // Everything measured arrives by itself: the request that made the completion is in it.
    const last = w.reports.at(-1)!
    expect([last.run, last.fence, last.usage.total_tokens]).toEqual([4, 7, 4 * 23])
    expect(last.activity).toEqual({
      agent: 'claude_code', model: 'claude-opus-5-6', turns: 1, requests: { count: 4 },
      tokens: { input: 16, output: 12, cache_read: 40, cache_write: 24 }, cost_usd: .000432, cost_source: 'estimated',
      model_refusals: 0, skills: [{ name: 'review', uses: 1 }],
      mcp_servers: [{ name: 'docs', calls: 1 }, { name: 'plugin_codebook_codebook', calls: 1 }],
      connections: [{ name: 'docs', success: true, tools: 2 }],
      tools: ['Skill', 'mcp__docs__a', own + 'complete_work'].map(name => ({ name, calls: 1, failures: 0, denied: 0 })),
      request_log: last.activity.request_log,
    })
    // Every request once over all readings, and what is added up once only in the last one.
    const log = w.reports.flatMap(report => report.activity.request_log ?? []).map(entry => entry.at)
    expect([log.length, new Set(log).size]).toEqual([4, 4])
    for (const earlier of w.reports.slice(0, -1)) expect([earlier.activity.turns, earlier.activity.skills, earlier.activity.mcp_servers]).toEqual([undefined, undefined, undefined])
  })
}

test('another call that sends what waits, while CodeBook answers the completion, does not send the last reading without its counts', async (host, on) => {
  const w = world(host, on, { during: async () => {
    await host.tool.call({ tool: own + 'story_comment', story: 's', agentId: 'other' } as never)
    await w.clock.advance(1)
  } })
  await w.step(own + 'claim_work', { run: 4 })
  await w.step('Skill', { skill: 'review' })
  await w.step(own + 'complete_work', written)
  const totals = w.reports.map(report => report.usage.total_tokens)
  expect(totals.filter(total => total === 3 * 23).length).toBe(1)
  expect(w.reports.at(-1)!.activity.skills).toEqual([{ name: 'review', uses: 1 }])
})

test('a refused completion loses nothing: what it measured is sent later, and what is counted once goes with the completion that is recorded', async (host, on) => {
  const w = world(host, on, { answer: nth => (nth === 1 ? { error: { code: 'INVALID_INPUT', message: 'A summary is required.' } } : undefined) })
  await w.step(own + 'claim_work', { run: 4 })
  await w.step('Skill', { skill: 'review' })
  await w.step(own + 'complete_work', written)
  await w.clock.advance(120000)
  await w.step(own + 'heartbeat_work', { run: 4, fence: 7 })
  await w.clock.advance(1)
  expect(w.reports.at(-1)!.usage.total_tokens).toBe(4 * 23)
  expect(w.reports.at(-1)!.activity.skills).toBe(undefined)
  await w.step(own + 'complete_work', written)
  expect(w.completions).toEqual([written, written])
  expect(w.reports.filter(report => report.activity.skills !== undefined).length).toBe(1)
  expect(w.reports.at(-1)!.usage.total_tokens).toBe(5 * 23)
  expect(w.reports.at(-1)!.activity.turns).toBe(1)
})

test('the last reading waits out an outage with its counts, and is the same when it is sent again', async (host, on) => {
  let isOnline = true
  const w = world(host, on, { isOnline: () => isOnline })
  await w.step(own + 'claim_work', { run: 4 })
  await w.step('Skill', { skill: 'review' })
  isOnline = false
  await w.step(own + 'complete_work', written)
  isOnline = true
  await w.clock.advance(120000)
  await host.tool.call({ tool: own + 'story_comment', story: 's' } as never)
  await w.clock.advance(1)
  const last = w.reports.at(-1)!
  expect(last.usage.total_tokens).toBe(3 * 23)
  expect(last.activity.skills).toEqual([{ name: 'review', uses: 1 }])
  expect(last.activity.turns).toBe(1)
})
