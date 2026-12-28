import type { EngineInterface, On } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'
import { checkpointMeter, finishMeter, endMeter, loopKey, notePrompt, noteRequest, noteRequestError, renewMeter, noteTool, startMeter } from '../hooks/usage/monitoring'
import type { Reading } from '../hooks/usage/native-usage'

const own = 'mcp__plugin_codebook_codebook__'
const now = 1760000000000
const monitored = { where: 'here', agent_monitoring: true, reporting_version: 2, native_usage_version: 1 }

/** A plugin store without a connection: what CodeBook is to be told waits in it. */
function offline(id: string) {
  const kept = new Map<string, unknown>()
  const clock = { time: now }
  const $ = { session: { id: async () => id }, clock: { now: async () => clock.time, sleep: () => new Promise(() => {}) }, store: {
    get: async (k: string) => kept.get(k),
    keys: async () => [...kept.keys()],
    set: async (k: string, value: unknown) => kept.set(k, JSON.parse(JSON.stringify(value))),
    delete: async (k: string) => kept.delete(k),
  } } as unknown as EngineInterface
  /** The reading that waits for one claim. */
  const waiting = (run: number) => [...kept].find(([key]) => key.startsWith(`codebook-native-v1:${run}:`))?.[1] as Reading | undefined
  /** The claim's last reading, as its recorded completion leaves it. */
  async function completed(run: number, agentId?: string) {
    await finishMeter($, await loopKey($, agentId), run, true)
    return waiting(run)
  }
  return { $, clock, waiting, completed }
}

type Report = { run: number; activity: { tokens: unknown; cost_usd?: number; cost_source?: string; requests: { count: number } } & Record<string, unknown> }
/** A CodeBook that takes every reading. */
function receiver(on: On) {
  const reports: Report[] = []
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'plugin:codebook:codebook' } }))
  on('mcp.call', (_, e) => {
    const args = e.args as Report
    reports.push(args)
    return { value: { content: [], isError: false, structuredContent: { recorded: true, run: args.run } } }
  })
  return { reports, last: (run: number) => reports.filter(report => report.run === run).at(-1)?.activity }
}

test('only a monitored claim is measured, with no session-wide totals or raw content', async () => {
  const { $, waiting, completed } = offline('unit')
  const step = { model: 'test-model', input_tokens: 4, output_tokens: 2, cache_read_input_tokens: 6, cache_creation_input_tokens: 1 }
  const key = await loopKey($)
  for (const claim of [{}, { ...monitored, agent_monitoring: false }, { ...monitored, where: 'cloud' }, { ...monitored, native_usage_version: undefined }]) {
    await startMeter($, undefined, 8, 2, claim, now + 1000)
    noteRequest(key, step, 'turn')
    expect(await completed(8)).toBe(undefined)
  }
  await startMeter($, undefined, 8, 2, monitored, now + 1000)
  noteRequest(key, step, 'turn')
  notePrompt(key)
  noteTool(key, 'Skill', false, false, 'review')
  noteTool(key, 'mcp__codebook__run_note', false, false)
  noteTool(key, 'Bash', true, false)
  noteTool(key, 'Bash', false, true)
  noteTool(key, 'not a tool name', true, false)
  noteTool(await loopKey($, 'different'), 'Read', false, false)
  await finishMeter($, key, 9, true) // another run
  expect(waiting(9)).toBe(undefined)
  expect(await completed(8)).toMatchObject({
    run: 8, fence: 2, model: 'test-model', requests: 1, tokens: { input: 4, output: 2, cache_read: 6, cache_write: 1 },
    tools: [
      { name: 'Skill', calls: 1, failures: 0, denied: 0 },
      { name: 'mcp__codebook__run_note', calls: 1, failures: 0, denied: 0 },
      { name: 'Bash', calls: 2, failures: 1, denied: 1 },
    ],
    once: { turns: 1, prompts: 1, skills: [{ name: 'review', uses: 1 }], mcp_servers: [{ name: 'codebook', calls: 1 }] },
  })
})

test('the tools of a monitored claim are measured until its completion, and nothing after it', async ($, on) => {
  mock.store(on)
  mock.clock(on, { now })
  on('session.id', () => ({ value: 'tools' }))
  const { reports } = receiver(on)
  on('tool.call', (_, e) => {
    const data = String(e.tool) === own + 'claim_work'
      ? { ...monitored, run: 12, lease: { fence: 2, expires_at: now + 900000 }, brief: {} }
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
  const sent = reports.length
  await complete()
  expect(reports.length).toBe(sent)
  expect(reports.at(-1)?.activity).toEqual({ agent: 'claude_code', model: 'test-model', turns: 1, model_refusals: 0, requests: { count: 1 },
    tokens: { input: 20, output: 10, cache_read: 18, cache_write: 7 }, mcp_servers: [{ name: 'plugin_codebook_codebook', calls: 1 }],
    tools: ['Read', own + 'complete_work'].map(name => ({ name, calls: 1, failures: 0, denied: 0 })) })
})

test('request errors are counted within the renewed lease', async () => {
  const step = { model: 'test', input_tokens: 5, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  for (const [time, errors] of [[now + 8, 1], [now + 12, undefined]] as const) {
    const { $, clock, completed } = offline('lease-' + time)
    await startMeter($, 'child', 8, 2, monitored, now + 5)
    const key = await loopKey($, 'child')
    noteRequest(key, step, 'turn')
    noteRequestError(key)
    renewMeter(key, 8, now + 12)
    clock.time = time
    expect((await completed(8, 'child'))?.once?.errors).toBe(errors)
  }
})

test('local scans transmit categories only and a model refusal requires an explicit reason', async () => {
  const { $, completed } = offline('security')
  await startMeter($, undefined, 8, 3, monitored, now + 1000)
  const key = await loopKey($)
  const value = 'ghp_' + 'x'.repeat(36)
  const step = { model: 'test', input_tokens: 5, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  notePrompt(key, value)
  notePrompt(key, 'safe')
  notePrompt(key, 'use glpat-' + 'x'.repeat(20))
  noteRequest(key, step, 'before', 'refusal')
  noteRequest(key, step, 't', 'end_turn')
  const reading = await completed(8)
  expect(reading?.once?.prompt_scans).toEqual([['github_token'], [], ['api_key']])
  expect(reading?.once?.model_refusals).toBe(1)
  expect(JSON.stringify(reading).includes(value)).toBe(false)
})

test('an incomplete Claude step leaves the total unknown, so no reading is made of it, and a measured zero stays zero', async () => {
  const zero = { model: 'test', input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
  const { $, waiting, completed } = offline('partial')
  const key = await loopKey($)
  for (const missing of [null, { ...zero, input_tokens: NaN }, { ...zero, cache_creation_input_tokens: -1 }]) {
    await startMeter($, undefined, 22, 3, monitored, now + 1000)
    noteRequest(key, { ...zero, input_tokens: 8 }, 't')
    await checkpointMeter($, key)
    expect(waiting(22)?.tokens.input).toBe(8)
    noteRequest(key, missing, 't', 'end_turn')
    noteRequest(key, zero, 'u')
    expect(await completed(22)).toBe(undefined)
  }
  await startMeter($, undefined, 22, 3, monitored, now + 1000)
  noteRequest(key, zero, 't')
  expect((await completed(22))?.tokens).toEqual({ input: 0, output: 0, cache_read: 0, cache_write: 0 })
})

test('only the matching monitored claim includes its own issuing step once', async ($, on) => {
  mock.store(on)
  mock.clock(on, { now })
  on('session.id', () => ({ value: 'claim-step' }))
  const { last } = receiver(on)
  on('tool.call', (_, e) => {
    const run = (e as unknown as { run: number }).run
    const data = e.tool === own + 'claim_work'
      ? { ...monitored, run, lease: { fence: 2, expires_at: now + 900000 }, agent_monitoring: run !== 3, brief: {} }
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
  expect([1, 2, 3].map(run => last(run)?.tokens)).toEqual([{ input: 8, output: 4, cache_read: 12, cache_write: 2 },
    { input: 4, output: 2, cache_read: 6, cache_write: 1 }, undefined])
})

test('native claim and completion steps contribute only their own explicit cost or isolated agent estimate', async ($, on) => {
  mock.store(on)
  mock.clock(on, { now })
  on('session.id', () => ({ value: 'cost-steps' }))
  let run = 1
  let claiming = true
  let ledger = 10
  const { last } = receiver(on)
  on('agent.list', () => ({ value: [{ id: 'other', cost: { usd: ledger * 10 } },
    { id: 'mine', cost: { usd: ledger, ...(run === 5 && { hasUnknownPrice: true }) } }] as never }))
  on('tool.call', (_, e) => {
    const data = e.tool === own + 'claim_work'
      ? { ...monitored, run, lease: { fence: 2, expires_at: now + 900000 }, activity_cost_source: run !== 6, brief: {} }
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
  const sent = [1, 2, 3, 4, 5, 6, 7].map(last)
  expect(sent.map(a => [a?.cost_usd, a?.cost_source])).toEqual([
    [0.000000002468, 'provider'], [0.375, 'estimated'], [0.02, 'metered'],
    [undefined, undefined], [undefined, undefined], [undefined, undefined], [undefined, undefined],
  ])
  expect(sent.every(a => a?.requests.count === 2)).toBe(true)
})

test('a typed step price survives reload only for a complete and unmixed interval', async () => {
  const { $, waiting } = offline('typed-cost')
  const base = { model: 'test', input_tokens: 6, output_tokens: 1, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 }
  const free = { ...base, cost_usd: 0, cost_source: 'provider' }
  const claim = { ...monitored, activity_cost_source: true }
  let run = 20
  for (const step of [free, base, { ...free, cost_source: 'metered' }, { ...free, cost_source: 'unknown' },
    ...[-1, 1000001, NaN, Infinity, '1', true].map(cost_usd => ({ ...free, cost_usd }))]) {
    await startMeter($, undefined, run, 1, claim, now + 10000)
    const key = await loopKey($)
    noteRequest(key, free, 'first')
    await checkpointMeter($, key)
    expect(waiting(run)?.price).toEqual({ usd: 0, source: 'provider' })
    endMeter(key, run)
    noteRequest(await loopKey($), step, 'second')
    await checkpointMeter($, key)
    expect(waiting(run)?.price).toEqual(step === free ? { usd: 0, source: 'provider' } : undefined)
    expect(waiting(run)?.tokens.input).toBe(12)
    endMeter(key, run)
    noteRequest(await loopKey($), free, 'third')
    await checkpointMeter($, key)
    expect(waiting(run)?.price).toEqual(step === free ? { usd: 0, source: 'provider' } : undefined)
    await finishMeter($, key, run++)
  }
})

test('a live monitored lease resumes only its own counters across reloads and forgets them on completion', async () => {
  const { $, waiting, completed } = offline('reloaded-lease')
  const step = { model: 'test', input_tokens: 6, output_tokens: 1, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 }
  await startMeter($, 'a', 90, 3, monitored, now + 10000)
  const key = await loopKey($, 'a')
  noteRequest(key, step, 'first')
  await checkpointMeter($, key)
  endMeter(key, 90) // discard process memory only
  expect((await completed(90, 'b'))?.requests).toBe(1) // another loop closes nothing
  noteRequest(await loopKey($, 'a'), step, 'second')
  const reading = await completed(90, 'a')
  expect(reading?.tokens).toEqual({ input: 12, output: 2, cache_read: 6, cache_write: 0 })
  expect(reading?.requests).toBe(2)
  noteRequest(await loopKey($, 'a'), step, 'third')
  await checkpointMeter($, key)
  expect(waiting(90)).toEqual(reading)
})

test('overlapping monitored leases cannot inherit an earlier loop total', async () => {
  const { $, waiting, completed } = offline('overlap-lease')
  const key = await loopKey($)
  const step = { model: 'test', input_tokens: 6, output_tokens: 1, cache_read_input_tokens: 3, cache_creation_input_tokens: 0 }
  await startMeter($, undefined, 111, 1, monitored, now + 10000)
  noteRequest(key, step, 'first')
  await startMeter($, undefined, 111, 1, monitored, now + 20000)
  expect(waiting(111)?.tokens.input).toBe(6)
  await startMeter($, undefined, 112, 1, monitored, now + 20000)
  noteRequest(key, step, 'second')
  expect(await completed(112)).toBe(undefined)
})

test('a second live station needs a separate Claude worker until the first one completes', async ($, on) => {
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
