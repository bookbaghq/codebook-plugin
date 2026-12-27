import type { EngineInterface } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import { checkpointMeter, finishMeter, completionMeter, endMeter, loopKey, notePrompt, noteRequest, noteRequestError, renewMeter, noteTool, startMeter } from '../hooks/usage/monitoring'

test('only a monitored claim receives its own usage, with no session-wide totals or raw content', async () => {
  const $ = { session: { id: async () => 'unit' } } as unknown as EngineInterface
  await startMeter($, undefined, 8, 2, {})
  expect(await completionMeter($, undefined, { run: 8, fence: 2 })).toBe(null)
  await startMeter($, undefined, 8, 2, { agent_monitoring: true })
  const key = await loopKey($)
  noteRequest(key, { model: 'test-model', input_tokens: 4, output_tokens: 2, cache_read_input_tokens: 6, cache_creation_input_tokens: 1 }, 'turn')
  notePrompt(key)
  noteTool(key, 'Skill', false, false, 'review')
  noteTool(key, 'mcp__codebook__run_note', false, false)
  noteTool(key, 'Bash', true, false)
  noteTool(key, 'Bash', false, true)
  noteTool(key, 'not a tool name', true, false)
  noteTool(await loopKey($, 'different'), 'Read', false, false)
  expect(await completionMeter($, undefined, { run: 8, fence: 1 })).toBe(null)
  expect(await completionMeter($, undefined, { run: 9, fence: 2 })).toBe(null)
  expect(await completionMeter($, undefined, { run: 8, fence: 2 })).toEqual({
    model: 'test-model',
    activity: {
      agent: 'claude_code', turns: 1, prompts: 1, skills: [{ name: 'review', uses: 1 }], tokens: { input: 4, output: 2, cache_read: 6, cache_write: 1 },
      requests: { count: 1 }, tools: [
        { name: 'Skill', calls: 1, failures: 0, denied: 0 },
        { name: 'mcp__codebook__run_note', calls: 1, failures: 0, denied: 0 },
        { name: 'Bash', calls: 2, failures: 1, denied: 1 },
      ], mcp_servers: [{ name: 'codebook', calls: 1 }],
    },
  })
  endMeter(key, 8)
  expect(await completionMeter($, undefined, { run: 8, fence: 2 })).toBe(null)
})

test('the hook adds tool measurements only to the monitored claim and stops at completion', async ($, on) => {
  const own = 'mcp__plugin_codebook_codebook__'
  mock.store(on)
  mock.clock(on, { now: 1760000000000 })
  on('session.id', () => ({ value: 'tools' }))
  const completions: unknown[] = []
  const totals: unknown[] = []
  on('tool.call', (_, e) => {
    const tool = String(e.tool)
    if (tool === own + 'complete_work') totals.push((e as unknown as { tokens?: number }).tokens)
    if (tool === own + 'complete_work') completions.push((e as unknown as { activity?: unknown }).activity)
    const data = tool === own + 'claim_work'
      ? { run: 12, where: 'here', lease: { fence: 2 }, agent_monitoring: true, brief: {} }
      : { run: 12, recorded: true }
    return { result: { structuredContent: data } as never, text: JSON.stringify(data) }
  })
  on('turn.step', async function* () {
    return { turnId: 'turn', index: 0, answer: '', toolUses: [], stopReason: 'end_turn' as const,
      usage: { model: 'test-model', input_tokens: 20, output_tokens: 10, cache_read_input_tokens: 18, cache_creation_input_tokens: 7 } }
  })
  await $.tool.call({ tool: own + 'claim_work', run: 12 } as never)
  const step = $.turn.step({ turnId: 'turn', index: 0, model: 'test-model', messageCount: 1 })
  while (!(await step.next()).done) { /* drain the simulated model response */ }
  await $.tool.call({ tool: 'Read', file_path: 'private' } as never)
  const complete = () => $.tool.call({ tool: own + 'complete_work', run: 12, fence: 2 } as never)
  await complete()
  await complete()
  expect(totals).toEqual([55, undefined])
  expect(completions).toEqual([{ agent: 'claude_code', turns: 1, requests: { count: 1 },
    tokens: { input: 20, output: 10, cache_read: 18, cache_write: 7 }, tools: [{ name: 'Read', calls: 1, failures: 0, denied: 0 }], mcp_servers: [] }, undefined])
})

test('subagent dollars and request errors stay within the renewed lease', async () => {
  let time = 10
  let usd = 2
  const engine = { session: { id: async () => 'lease' }, clock: { now: async () => time },
    agent: { list: async () => [{ id: 'child', cost: { usd } }] } } as unknown as EngineInterface
  await startMeter(engine, 'child', 8, 2, { agent_monitoring: true }, 15)
  const key = await loopKey(engine, 'child')
  noteRequestError(key)
  renewMeter(key, 8, 22)
  time = 18
  usd = 2.5
  const billed = await completionMeter(engine, 'child', { run: 8, fence: 2 })
  expect(billed?.activity.cost_usd).toBe(0.5)
  expect(billed?.activity.requests).toEqual({ count: 1, errors: 1 })
  time = 22
  expect(await completionMeter(engine, 'child', { run: 8, fence: 2 })).toBe(null)
})

test('local scans transmit categories only and a model refusal requires an explicit reason', async () => {
  const $ = { session: { id: async () => 'security' } } as unknown as EngineInterface
  await startMeter($, undefined, 8, 3, { agent_monitoring: true, reporting_version: 2 })
  const key = await loopKey($)
  const value = 'ghp_' + 'x'.repeat(36)
  notePrompt(key, value)
  notePrompt(key, 'safe')
  noteRequest(key, null, 'before', 'refusal')
  const partial = await completionMeter($, undefined, { run: 8, fence: 3 })
  expect(partial?.activity.model_refusals).toBe(1)
  expect(partial?.activity.tokens).toBe(undefined)
  noteRequest(key, { model: 'test', input_tokens: 5, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, 't', 'end_turn')
  noteRequest(key, null, 'after')
  const reading = await completionMeter($, undefined, { run: 8, fence: 3 })
  expect(reading?.activity.tokens).toBe(undefined)
  expect(reading?.model).toBe('test')
  expect(reading?.activity.requests).toEqual({ count: 2 })
  expect(reading?.activity.prompt_scans).toEqual([['github_token'], []])
  expect(reading?.activity.model_refusals).toBe(1)
  expect(JSON.stringify(reading).includes(value)).toBe(false)
  endMeter(key, 8)
})

test('an incomplete Claude step leaves the total unknown, a measured zero stays zero', async () => {
  const $ = { session: { id: async () => 'partial' } } as unknown as EngineInterface
  const meter = { run: 22, fence: 3 }
  const zero = { model: 'test', input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  const key = await loopKey($)
  for (const missing of [null, { ...zero, input_tokens: NaN }, { ...zero, cache_creation_input_tokens: -1 }]) {
    await startMeter($, undefined, 22, 3, { agent_monitoring: true })
    noteRequest(key, { ...zero, input_tokens: 8 }, 't')
    noteRequest(key, missing, 't', 'end_turn')
    noteRequest(key, zero, 'u')
    const result = await completionMeter($, undefined, meter)
    expect(result?.activity.tokens).toBe(undefined)
    expect(result?.activity.requests).toEqual({ count: 3 })
    expect(result?.activity.turns).toBe(2)
    expect(result?.model).toBe('test')
  }
  await startMeter($, undefined, 22, 3, { agent_monitoring: true })
  noteRequest(key, zero, 't')
  expect((await completionMeter($, undefined, meter))?.activity.tokens)
    .toEqual({ input: 0, output: 0, cache_read: 0, cache_write: 0 })
  endMeter(key, 22)
})

test('Claude completion separates the negotiated test harness from native usage', async ($, on) => {
  const own = 'mcp__plugin_codebook_codebook__'
  mock.store(on)
  mock.clock(on, { now: 1760000000000 })
  on('session.id', () => ({ value: 'hosted' }))
  const sent: Array<{ run: number; model: string; activity: { agent: string; tokens: unknown }; verification: unknown }> = []
  on('tool.call', (_, e) => {
    const { run } = e as unknown as { run: number }
    if (e.tool === own + 'complete_work') sent.push(e as unknown as typeof sent[number])
    const data = e.tool === own + 'claim_work'
      ? { run, where: 'here', lease: { fence: 2 }, agent_monitoring: true, reporting_version: 2,
          verification_contract: run === 3 ? { cases: true } : { cases: true, harness: true }, brief: {} }
      : { run, recorded: true, verification_queued: true, cases_queued: true }
    return { result: { structuredContent: data } as never, text: JSON.stringify(data) }
  })
  on('turn.step', async function* () {
    return { turnId: 'turn', index: 0, answer: '', toolUses: [], stopReason: 'end_turn' as const,
      usage: { model: 'test-model', input_tokens: 4, output_tokens: 3, cache_read_input_tokens: 8, cache_creation_input_tokens: 1 } }
  })
  const verification = { commit_sha: 'a'.repeat(40), where_ran: 'hosted', tester: 'tester', plan: 'sample',
    checks: [{ type: 'tests', status: 'passed', exit_code: 0 }], cases: [{ name: 'subtotal', status: 'passed' }] }
  for (const run of [1, 2, 3]) {
    await $.tool.call({ tool: own + 'claim_work', run } as never)
    const step = $.turn.step({ turnId: 'turn', index: 0, model: 'test-model', messageCount: 1 })
    while (!(await step.next()).done) { /* drain the simulated model response */ }
    await $.tool.call({ tool: own + 'complete_work', run, fence: 2,
      verification: run === 1 ? verification : { ...verification, harness: 'agentsmith' },
      ...(run === 1 ? { activity: { agent: 'agentsmith' } } : {}) } as never)
  }
  expect(sent.length).toBe(3)
  for (const result of sent) {
    expect(result.verification).toEqual(result.run === 3 ? verification : { ...verification, harness: 'agentsmith' })
    expect(result.model).toBe('test-model')
    expect(result.activity.agent).toBe('claude_code')
    expect(result.activity.tokens).toEqual({ input: 4, output: 3, cache_read: 8, cache_write: 1 })
  }
})

test('only the matching monitored claim includes its own issuing step once', async ($, on) => {
  const own = 'mcp__plugin_codebook_codebook__'
  mock.store(on)
  mock.clock(on, { now: 1760000000000 })
  on('session.id', () => ({ value: 'claim-step' }))
  const sent: unknown[] = []
  on('tool.call', (_, e) => {
    const run = (e as unknown as { run: number }).run
    if (e.tool === own + 'complete_work') sent.push((e as unknown as { activity?: { tokens?: unknown } }).activity?.tokens)
    const data = e.tool === own + 'claim_work'
      ? { run, where: 'here', lease: { fence: 2 }, agent_monitoring: run !== 3, reporting_version: 2, brief: {} }
      : { run, recorded: true }
    return { result: { structuredContent: data } as never, text: JSON.stringify(data) }
  })
  let proposed = 0
  on('turn.step', async function* () {
    const name = own + (proposed ? 'claim_work' : 'complete_work')
    return { turnId: 'turn', index: 0, answer: '', toolUses: [{ name, input: { run: proposed } }], stopReason: 'tool_use' as const,
      usage: { model: 'test-model', input_tokens: 4, output_tokens: 2, cache_read_input_tokens: 6, cache_creation_input_tokens: 1 } }
  })
  async function step(run: number) {
    proposed = run
    const stream = $.turn.step({ turnId: 'turn', index: 0, model: 'test-model', messageCount: 1 })
    while (!(await stream.next()).done) { /* drain */ }
  }
  for (const run of [1, 2, 3]) {
    await step(run === 2 ? 99 : run)
    await $.tool.call({ tool: own + 'claim_work', run } as never)
    await step(0)
    await $.tool.call({ tool: own + 'complete_work', run, fence: 2 } as never)
  }
  expect(sent).toEqual([{ input: 8, output: 4, cache_read: 12, cache_write: 2 },
    { input: 4, output: 2, cache_read: 6, cache_write: 1 }, undefined])
})

function reloadEngine(id: string) {
  const kept = new Map<string, unknown>()
  return { session: { id: async () => id }, clock: { now: async () => 1760000000000 }, store: {
    get: async (k: string) => kept.get(k),
    set: async (k: string, value: unknown) => kept.set(k, JSON.parse(JSON.stringify(value))),
    delete: async (k: string) => kept.delete(k),
  } } as unknown as EngineInterface
}

test('native claim and completion steps contribute only their own explicit cost or isolated agent estimate', async ($, on) => {
  const own = 'mcp__plugin_codebook_codebook__'
  mock.store(on)
  mock.clock(on, { now: 1760000000000 })
  on('session.id', () => ({ value: 'cost-steps' }))
  let run = 1
  let claiming = true
  let ledger = 10
  const sent: { cost_usd?: number; cost_source?: string; requests?: { count: number } }[] = []
  on('agent.list', () => ({ value: [{ id: 'other', cost: { usd: ledger * 10 } },
    { id: 'mine', cost: { usd: ledger, ...(run === 5 && { hasUnknownPrice: true }) } }] as never }))
  on('tool.call', (_, e) => {
    if (e.tool === own + 'complete_work') sent.push((e as unknown as { activity: typeof sent[number] }).activity)
    const data = e.tool === own + 'claim_work'
      ? { run, where: 'here', lease: { fence: 2 }, agent_monitoring: true, reporting_version: 2, activity_cost_source: run !== 6, brief: {} }
      : { run, recorded: true }
    return { result: { structuredContent: data } as never, text: JSON.stringify(data) }
  })
  on('turn.step', async function* () {
    const name = own + (claiming ? 'claim_work' : 'complete_work')
    ledger += run === 4 && !claiming ? -1 : claiming ? 0.125 : 0.25
    const price = run === 1 || run === 6 ? { billed_cost_usd: 0.000000001234 }
      : run === 3 ? { cost_usd: 0.01, cost_source: 'metered' } : {}
    return { turnId: 'turn', index: 0, answer: '', toolUses: [{ name, input: { run } }], stopReason: 'tool_use' as const,
      usage: { model: 'test-model', input_tokens: 4, output_tokens: 2, cache_read_input_tokens: 6, cache_creation_input_tokens: 1, ...price } }
  })
  for (run = 1; run <= 7; run++) {
    const agent = run === 1 || run >= 6 ? {} : { agentId: 'mine' }
    for (claiming of [true, false]) {
      ledger += 3 // Outside a request, so never part of the reported amount.
      const stream = $.turn.step({ ...agent, turnId: 'turn', index: 0, model: 'test-model', messageCount: 1 })
      while (!(await stream.next()).done) { /* drain */ }
      await $.tool.call({ ...agent, run, ...(claiming ? { tool: own + 'claim_work' }
        : { tool: own + 'complete_work', fence: 2, activity: { cost_usd: 99, cost_source: 'provider' } }) } as never)
    }
  }
  expect(sent.map(a => [a.cost_usd, a.cost_source])).toEqual([
    [0.000000002468, 'provider'], [0.375, 'estimated'], [0.02, 'metered'],
    [undefined, undefined], [undefined, undefined], [undefined, undefined], [undefined, undefined],
  ])
  expect(sent.every(a => a.requests?.count === 2)).toBe(true)
})

test('a typed step price survives reload only for a complete and unmixed interval', async () => {
  const $ = reloadEngine('typed-cost')
  const base = { model: 'test', input_tokens: 6, output_tokens: 1, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 }
  const free = { ...base, cost_usd: 0, cost_source: 'provider' }
  const claim = { agent_monitoring: true, reporting_version: 2, activity_cost_source: true }
  let run = 20
  for (const step of [free, base, { ...free, cost_source: 'metered' }, { ...free, cost_source: 'unknown' },
    ...[-1, 1000001, NaN, Infinity, '1', true].map(cost_usd => ({ ...free, cost_usd }))]) {
    await startMeter($, undefined, run, 1, claim, 1760000010000)
    const key = await loopKey($)
    noteRequest(key, free, 'first')
    await checkpointMeter($, key)
    endMeter(key, run)
    noteRequest(await loopKey($), step, 'second')
    const result = await completionMeter($, undefined, { run, fence: 1 })
    expect(result?.activity.cost_usd).toBe(step === free ? 0 : undefined)
    expect(result?.activity.cost_source).toBe(step === free ? 'provider' : undefined)
    expect(result?.activity.tokens?.input).toBe(12)
    await checkpointMeter($, key, true)
    endMeter(key, run)
    noteRequest(await loopKey($), free, 'third')
    expect((await completionMeter($, undefined, { run, fence: 1 }))?.activity.cost_usd).toBe(undefined)
    await finishMeter($, key, run++)
  }
})

test('a live monitored lease resumes only its own counters across reloads and forgets them on completion', async () => {
  const $ = reloadEngine('reloaded-lease')
  const claim = { run: 90, fence: 3 }
  const step = { model: 'test', input_tokens: 6, output_tokens: 1, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 }
  await startMeter($, 'a', 90, 3, { agent_monitoring: true, reporting_version: 2 }, 1760000010000)
  const key = await loopKey($, 'a')
  noteRequest(key, step, 'first')
  noteTool(key, 'private-name', false, false)
  await checkpointMeter($, key)
  endMeter(key, 90) // discard process memory only
  expect(await completionMeter($, 'b', claim)).toBe(null)
  expect(await completionMeter($, 'a', { run: 90, fence: 4 })).toBe(null)
  noteRequest(await loopKey($, 'a'), step, 'second')
  const result = await completionMeter($, 'a', claim)
  expect(result?.activity.tokens).toEqual({ input: 12, output: 2, cache_read: 6, cache_write: 0 })
  expect(result?.activity.requests?.count).toBe(2)
  expect(result?.activity.tools).toEqual([])
  await checkpointMeter($, key, true)
  endMeter(key, 90)
  expect((await completionMeter($, 'a', claim))?.activity.tokens).toBe(undefined)
  await finishMeter($, key, 90)
  expect(await completionMeter($, 'a', claim)).toBe(null)
})

test('overlapping monitored leases cannot inherit an earlier loop total', async () => {
  const $ = reloadEngine('overlap-lease')
  const key = await loopKey($)
  const step = { model: 'test', input_tokens: 6, output_tokens: 1, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 }
  await startMeter($, undefined, 111, 1, { agent_monitoring: true }, 1760000010000)
  noteRequest(key, step, 'first')
  await startMeter($, undefined, 111, 1, { agent_monitoring: true }, 1760000020000)
  expect((await completionMeter($, undefined, { run: 111, fence: 1 }))?.activity.tokens?.input).toBe(6)
  await startMeter($, undefined, 112, 1, { agent_monitoring: true }, 1760000020000)
  noteRequest(key, step, 'second')
  expect((await completionMeter($, undefined, { run: 112, fence: 1 }))?.activity.tokens).toBe(undefined)
  await finishMeter($, key, 112)
})

test('a second live station needs a separate Claude worker until the first one completes', async ($, on) => {
  const own = 'mcp__plugin_codebook_codebook__'
  mock.store(on)
  mock.clock(on, { now: 1760000000000 })
  on('session.id', () => ({ value: 'independent-claims' }))
  const claims: number[] = []
  on('tool.call', (_, e) => {
    const run = (e as unknown as {run: number}).run
    if (e.tool === own + 'claim_work') claims.push(run)
    const data = e.tool === own + 'claim_work'
      ? { run, where: 'here', lease: { fence: 1, expires_at: new Date(1760000900000).toISOString() }, agent_monitoring: true, brief: {} }
      : { run, recorded: true, status: 'completed', where: 'here' }
    return { result: { structuredContent: data } as never, text: JSON.stringify(data) }
  })
  const claim = (run: number, agentId?: string) => $.tool.call({ tool: own+'claim_work', run, agentId } as never)
  await claim(72)
  const refused = await claim(73)
  expect(String(refused.deny ?? refused.text)).toContain('separate worker')
  await claim(73, 'other')
  await $.tool.call({ tool: own+'complete_work', run: 72, fence: 1 } as never)
  await claim(90)
  expect(claims).toEqual([72,73,90])
})

test('new files need a recorded reason and a confirmed wait releases its exact lease', async ($, on) => {
  const own = 'mcp__plugin_codebook_codebook__'
  mock.store(on)
  mock.clock(on, { now: 1760000000000 })
  on('session.id', () => ({ value: 'handoff' }))
  on('session.cwd', () => ({ value: '/app' }))
  on('fs.exists', () => ({ value: false }))
  on('tool.call', (_, e) => {
    const tool = String(e.tool)
    const data = tool === own+'claim_work'
      ? { run:12, where:'here', lease:{fence:2,expires_at:'2029-01-01T00:00:00Z'}, brief:{run_here:{may_change_code:true}} }
      : tool === own+'request_person' ? {run:12,asked:true,status:'waiting_human',state:'waiting_for_manager'}
      : {run:12,comment:{id:7}}
    return { result:{structuredContent:data} as never,text:JSON.stringify(data) }
  })
  const send = (name: string, fence=2) => $.tool.call({tool:own+name,run:12,fence,text:'New file: payer.ts | Send only the intended receipt.'} as never)
  const write = (name: string) => $.tool.call({tool:'Write',file_path:'/app/'+name,content:'x'} as never)
  await send('claim_work')
  expect(Boolean((await write('payer.ts')).deny)).toBe(true)
  await send('run_note')
  expect((await write('payer.ts')).deny).toBe(undefined)
  await send('request_person',1)
  expect(Boolean((await write('other.ts')).deny)).toBe(true)
  await send('request_person')
  expect((await write('other.ts')).deny).toBe(undefined)
})
