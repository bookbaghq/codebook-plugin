import { expect, mock, test } from 'claude-code/testing'
import { CONTINUATION_STORE } from '../hooks/pane/continuation'
import { DATA_NOW, STORE_DATA } from '../hooks/pane/factory'
import { register } from '../hooks/register'
import type { EngineInterface } from 'claude-code'
import type { Status } from '../hooks/pane/factory'
import type { CodebookContinuation } from '../types'

const typed = (args: string) => ({
  command: 'factory', args, origin: { kind: 'composer' as const }, presentation: { isFullscreen: true, columns: 100 },
})

test('local workflow manager resumes ready work after its last order and stays quiet on unchanged holds', async ($, on) => {
  const session = 'local-manager', key = CONTINUATION_STORE + session, store = new Map<string, unknown>()
  const factory = { factory: 'payments', name: 'Payments' }, workflow = { workflow: 'wf12', name: 'Delivery' }
  const pendingRun: Status = {
    story: { story: 'my-card', reference: '#17', title: 'Export' }, factory, workflow, station: null,
    in_backlog: false, finished: null, run: { run: 819, state: 'with_outside_agent', where: 'here' },
    waiting: { on: 'runner', run: 819, on_you: true, claimed: false }, stations: [], events: [], last_event: 98,
  }
  const clock = mock.clock(on, { now: 1_000_000 })
  let event = 100, ready = false, reject = true, claimed = true
  const calls: string[] = [], submitted: string[] = [], delivered: string[] = []
  // Restoring the previous manager process also restores its last owned order.
  store.set(key, { at: 999000, value: { generation: 0, stories: {}, orders: { wo1: { factory: 'payments', reference: 'WO-1', passes: [] } },
    feeds: {}, pending: {}, nextFactory: 0, nextOrder: 0, checkedAt: 0 } })
  on('session.id', () => ({ value: session }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: { command: 'factory' } }))
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.keys', () => ({ value: [...store.keys()] }))
  on('store.set', (_, e) => { store.set(e.key, e.value); return { value: undefined } })
  on('store.delete', (_, e) => { store.delete(e.key); return { value: undefined } })
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'plugin:codebook:codebook' } }))
  on('mcp.call', (_, e) => {
    calls.push(e.tool)
    let data: unknown
    if (e.tool === 'work_orders') data = { work_order: { reference: 'WO-1', status: 'done' }, milestones: [] }
    else if (e.tool === 'factory_events') data = { events: [], last_event: event }
    else if (e.tool === 'story_status') data = { ...pendingRun, waiting: { ...pendingRun.waiting!, claimed } }
    else if (e.tool === 'factory_board') data = { ...factory, workflow, stations: [] }
    else if (e.tool === 'story_trail') data = { comments: [], artifacts: [] }
    else if (e.tool === 'factory_guide') data = { factory, workflow, you: { may_run_here: true }, backlog: e.args.backlog_offset === 1
      ? { next_offset: null, stories: [{ story: 'independent', workflow: 'Delivery', ready, start_with: ready ? 'confirm_stories' : null }] }
      : { next_offset: 1, stories: [{ story: 'person-parked', workflow: 'Delivery', ready: false }, { story: 'elsewhere', workflow: 'Different', ready: true, start_with: 'confirm_stories' }] } }
    else throw Error('Unexpected connector request: ' + e.tool)
    return { value: { structuredContent: data, content: [] } } as never
  })
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)
    if (reject) throw Error('Host session disconnected')
    delivered.push(e.text)
    return { text: e.text, context: e.context } as never
  })
  const start = () => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const checkpoint = () => (store.get(key) as { value: CodebookContinuation }).value

  await start()
  expect((await $.command.run(typed('manage Payments --workflow wf12'))).text).toContain('Watching Delivery')
  await clock.advance(65000)
  expect(Object.keys(checkpoint().orders)).toEqual([])
  expect(checkpoint().manager?.workflow).toBe('wf12')
  expect(submitted).toEqual([])
  const briefCount = calls.filter(name => name === 'factory_guide').length
  await clock.advance(65000)
  expect(calls.filter(name => name === 'factory_guide').length).toBe(briefCount)

  ready = true
  event++
  await clock.advance(61000)
  expect(submitted.length).toBe(1)
  expect(checkpoint().pending['workflow:independent']).toContain('Independent backlog work')
  expect(checkpoint().deliveryFailures).toBe(1)

  reject = false
  await start()
  await clock.advance(65000)
  expect(delivered.length).toBe(1)
  expect(delivered[0]).toContain('Use Run here only')
  expect(delivered[0]).toContain("Leave other sessions' work alone")
  expect(Object.keys(checkpoint().pending)).toEqual([])
  event++
  await clock.advance(65000)
  expect(delivered.length).toBe(1)

  // Only a locally owned, currently unclaimed station qualifies, including a newly released run.
  expect((await $.command.run(typed('follow my-card Payments'))).text).toContain('Following #17')
  await clock.advance(5000)
  expect(delivered.length).toBe(1)
  claimed = false
  await clock.advance(5000)
  expect(delivered[1]).toContain('#17 has local run 819')
  await clock.advance(5000)
  expect(delivered.length).toBe(2)

  await $.command.run(typed('stop'))
  expect(store.has(key)).toBe(false)
  const afterStop = calls.length
  await clock.advance(65000)
  expect(calls.length).toBe(afterStop)
  expect(delivered.length).toBe(2)
})

test('a restarted manager reconciles each undelivered story, stays quiet and fences a stopped scan', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 }), store = new Map<string, unknown>()
  const submitted: string[] = [], writes: string[] = []
  let cursor = 1, a = false, b = true, reject = false
  let blockedRead: { entered: () => void; wait: Promise<void> } | undefined
  const session = 'resumed-manager', key = CONTINUATION_STORE + session
  on('ui.toast', () => ({ value: undefined } as never))
  on('session.id', () => ({ value: session }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: { command: 'factory' } }))
  on('store.keys', () => ({ value: [...store.keys()] }))
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', (_, e) => { if (e.key === key) writes.push('set'); store.set(e.key, e.value); return { value: undefined } })
  on('store.delete', (_, e) => { if (e.key === key) writes.push('delete'); store.delete(e.key); return { value: undefined } })
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'plugin:codebook:codebook' } }))
  on('mcp.call', async (_, e) => {
    if (e.tool === 'factory_events') return { value: { structuredContent: { events: [], last_event: cursor }, content: [] } } as never
    if (e.tool !== 'factory_guide') throw Error('Unexpected connector request: ' + e.tool)
    if (blockedRead) { blockedRead.entered(); await blockedRead.wait }
    const group = { factory: { factory: 'pay' }, workflow: { name: 'Ship', workflow: 'wf1' }, you: { may_run_here: true }, backlog: { stories: [
      { story: 'a', reference: '#1', workflow: 'Ship', ready: a, start_with: 'confirm_stories' },
      { story: 'b', reference: '#2', workflow: 'Ship', ready: b, start_with: 'confirm_stories' },
    ] } }
    return { value: { structuredContent: group, content: [] } } as never
  })
  on('prompt.submit', (_, e) => {
    submitted.push(e.text)
    if (reject) throw Error('Disconnected')
    return { text: e.text, context: e.context } as never
  })

  const start = () => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await start()
  await $.command.run(typed('manage pay --workflow wf1'))
  await clock.advance(65000)
  expect(submitted.length).toBe(1)
  expect(submitted[0]).toContain('#2')
  a = true; reject = true; cursor++
  // Stop at the first rejected submission, before even one delivery retry.
  for (let i = 0; i < 10 && submitted.length < 2; i++) await clock.advance(5000)
  expect(submitted.length).toBe(2)
  expect(submitted[1]).toContain('#1')

  a = false; reject = false
  await start()
  await clock.advance(65000)
  expect(submitted.length).toBe(2)

  b = false; cursor++
  await clock.advance(65000)
  const settled = writes.length
  for (let i = 0; i < 2; i++) await clock.advance(305000)
  expect(writes.length).toBe(settled)

  let entered!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  blockedRead = { entered, wait: new Promise<void>(resolve => { release = resolve }) }
  a = true; cursor++
  const unfinished = clock.advance(65000)
  await started
  await $.command.run(typed('stop'))
  const stopped = writes.length
  release()
  await unfinished
  await clock.advance(65000)
  expect(writes.length).toBe(stopped)
  expect(submitted.length).toBe(2)
})

test('a moving page, a held followed card and a newly claimed local run do not wake the manager', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 }), session = 'changing-readiness', key = CONTINUATION_STORE + session
  const saved = new Map<string, unknown>(), delivered: string[] = [], rejected: string[] = []
  const factory = { factory: 'pay', name: 'Payments' }, workflow = { workflow: 'wf1', name: 'Ship' }
  let writes = 0, cursor = 1, firstReads = 0, reject = false, claimed = false, localReads = 0
  on('session.id', () => ({ value: session }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: { command: 'factory' } }))
  on('store.keys', () => ({ value: [...saved.keys()] }))
  on('store.get', (_, e) => ({ value: saved.get(e.key) }))
  on('store.set', (_, e) => { if (e.key === key) writes++; saved.set(e.key, e.value); return { value: undefined } })
  on('store.delete', (_, e) => { if (e.key === key) writes++; saved.delete(e.key); return { value: undefined } })
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'plugin:codebook:codebook' } }))
  on('mcp.call', (_, e) => {
    let data: unknown
    if (e.tool === 'factory_events') data = { events: [], last_event: cursor }
    else if (e.tool === 'factory_guide') {
      const first = !e.args.backlog_offset
      data = { factory, workflow, you: { may_run_here: true }, backlog: { next_offset: first ? 1 : null, stories: [
        { story: first ? 'parked' : 'ready', reference: first ? '#900' : '#901', ready: first ? cursor === 1 : true,
          workflow: 'Ship', start_with: 'confirm_stories' },
      ] } }
      // The server moved the first-page story after returning that page; the next feed read sees the new cursor.
      if (first && ++firstReads === 2) cursor++
    } else if (e.tool === 'story_status') {
      const local = e.args.story === 'local'
      if (local) localReads++
      data = { story: { story: local ? 'local' : 'held', reference: local ? '#17' : '#18', title: 'Work' }, factory, workflow,
        in_backlog: false, finished: null, station: null, stations: [], events: [], last_event: 43,
        run: { run: local ? 819 : 820, state: 'with_outside_agent', where: 'here' },
        waiting: local ? { on: 'runner', run: 819, on_you: true, claimed } : { on: 'person', run: 820, on_you: false } }
    } else if (e.tool === 'factory_board') data = { ...factory, workflow, stations: [] }
    else if (e.tool === 'story_trail') data = { comments: [], artifacts: [] }
    else throw Error('Unexpected connector request: ' + e.tool)
    return { value: { structuredContent: data, content: [] } } as never
  })
  on('prompt.submit', (_, e) => {
    if (reject) { rejected.push(e.text); throw Error('Disconnected') }
    delivered.push(e.text)
    return { text: e.text, context: e.context } as never
  })
  const start = () => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await start()
  await $.command.run(typed('manage pay --workflow wf1'))
  await clock.advance(155000)
  expect(delivered.length).toBe(1)
  expect(delivered[0]).toContain('#901')
  expect(delivered[0]).not.toContain('#900')

  await $.command.run(typed('follow held pay'))
  await clock.advance(65000)
  const idle = writes
  await clock.advance(20000)
  expect(writes).toBe(idle)
  expect(delivered.length).toBe(1)

  reject = true
  await $.command.run(typed('follow local pay'))
  await $.command.run(typed('follow held pay'))
  for (let i = 0; i < 10 && !rejected.length; i++) await clock.advance(5000)
  expect(rejected.length).toBe(1)
  expect(rejected[0]).toContain('local run 819')
  const oldReads = localReads
  claimed = true; reject = false
  await start()
  await clock.advance(65000)
  expect(localReads).toBeGreaterThan(oldReads)
  expect(delivered.length).toBe(1)

  // The previous story is still explicitly owned although the pane remains on the human-held story.
  // There is no pending notice to revalidate: the manager must discover the new release itself.
  const readsWhileClaimed = localReads
  claimed = false
  await start()
  await clock.advance(305000)
  expect(localReads).toBeGreaterThan(readsWhileClaimed)
  expect(delivered.length).toBe(2)
  expect(delivered[1]).toContain('#17 has local run 819')
  await clock.advance(65000)
  expect(delivered.length).toBe(2)
  await $.command.run(typed('stop'))
})

test('the workflow watch registers nothing with CodeBook, even for a brief that still offers a harness connection', async ($, on) => {
  // 12 Dec 2026: CodeBook runs no agent and selects no connection, so the watch never checks the Claude sign-in or calls
  // connect_factory_harness, and a run waiting for this person is announced without waiting for any selection.
  const clock = mock.clock(on, { now: 1_000_000 })
  const factory = {factory: 'pay'}, workflow = {workflow: 'wf1', name: 'Ship'}
  const store = new Map<string, unknown>(), submitted: string[] = [], called: string[] = [], processes: string[] = []
  on('session.id', () => ({value:'paired-fixture'}))
  on('session.start', (_, e) => ({cwd:e.cwd}))
  on('ui.open', () => ({value:{isPlaced:true}}))
  on('command.register', () => ({value:{command:'factory'}}))
  on('store.keys', () => ({value:[...store.keys()]}))
  on('store.get', (_, e) => ({value:store.get(e.key)}))
  on('store.set', (_, e) => { store.set(e.key, e.value); return {value:undefined} })
  on('store.delete', (_, e) => { store.delete(e.key); return {value:undefined} })
  on('mcp.connect', () => ({value:{isConnected:true,server:'plugin:codebook:codebook'}}))
  on('process.run', (_, e) => {
    processes.push(e.argv.join(' '))
    return {value:{exitCode:1, stdout:'', stderr:'', isStdoutTruncated:false,isStderrTruncated:false}}
  })
  on('mcp.call', (_, e) => {
    called.push(e.tool)
    let data: unknown
    if (e.tool === 'factory_guide') data = {factory, workflow, you:{may_run_here:true, local_harness:{version:1,register:'connect_factory_harness'}}, backlog:{stories:[]}}
    else if (e.tool === 'factory_events') data = {events:[],last_event:1}
    else if (e.tool === 'story_status') data = {story:{story:e.args.story, reference:'#7'},factory,workflow,station:null, in_backlog:false,finished:null,
      run_location:{where:'here',person:{name:'Tom',is_you:true}}, run:{run:77,state:'with_outside_agent',where:'here'},
      waiting:{on:'runner',run:77,on_you:true,claimed:false},stations:[],events:[],last_event:1}
    else if (e.tool === 'factory_board') data = {factory:'pay', name:'Pay', workflow, stations:[]}
    else if (e.tool === 'story_trail') data = {comments:[], artifacts:[], pull_requests:[]}
    else throw Error('Unexpected connector call: '+e.tool)
    return {value:{structuredContent:data,content:[]}} as never
  })
  on('prompt.submit', (_, e) => { submitted.push(e.text); return {text:e.text, context:e.context} as never })
  await $.session.start({cwd:'/',surface:'desktop',isInteractive:true})
  await $.command.run(typed('manage pay --workflow wf1'))
  await $.command.run(typed('follow chosen pay'))
  await clock.advance(65000)
  await clock.advance(65000)
  expect(called).not.toContain('connect_factory_harness')
  expect(processes.filter(one => one.startsWith('claude auth'))).toEqual([])
  expect(called).toContain('factory_events')
  expect(submitted.length).toBe(1)
  expect(submitted[0]).toContain('#7 has local run 77')
  const status = await $.command.run(typed('status'))
  expect(status.text).not.toContain('Waiting for a selected')
  await $.command.run(typed('stop'))
})

test('a split story announces its checks once, together', async ($, on) => {
  const { clock, store, pending } = completionSession(on, 'split-story', {
    pending: {},
    stories: { split: { factory: 'pay', reference: '#91', state: 'moving', event: 1, order: null } },
    manager: { factory: 'pay', workflow: 'wf1', name: 'Ship', cursor: 0, scannedAt: 0, offset: 0, ready: [], seen: [] },
  })
  store.set('session-1:split-story', { at: 999000, watched: [{ story: 'split', reference: '#91', title: 'Split', url: null, waitKey: null, question: null }] })
  const claimed = new Set<number>(), prompts: string[] = []
  const check = (run: number, name: string) => ({ station: 'col' + run, name, outcome: null, run: { run, state: 'with_outside_agent', where: 'here' },
    waiting: { on: 'runner', run, on_you: true, claimed: claimed.has(run) } })
  on('mcp.call', (_, e) => {
    let data: unknown
    if (e.tool === 'story_status') data = { story: { story: 'split', reference: '#91', title: 'Split' }, factory: { factory: 'pay' }, workflow: { workflow: 'wf1', name: 'Ship' },
      finished: null, in_backlog: false, run: null, waiting: { on: 'checks', on_you: true, checks: [check(40, 'Review'), check(41, 'QA')] }, stations: [], events: [] }
    else if (e.tool === 'factory_guide') data = { factory: { factory: 'pay' }, workflow: { workflow: 'wf1', name: 'Ship' }, backlog: { stories: [] } }
    else if (e.tool === 'factory_events') data = { events: [] }
    else throw Error('Unexpected call: ' + e.tool)
    return { value: { structuredContent: data, content: [] } } as never
  })
  on('prompt.submit', (_, e) => { prompts.push(e.text); return { text: e.text } as never })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(65000)
  await clock.advance(65000)
  expect(prompts.length).toBe(1)
  expect(prompts[0]).toContain('#91 is split: local runs 40 (Review) and 41 (QA) wait for their owner. Start them together')
  // One of them is taken: the other was announced already.
  claimed.add(40)
  await clock.advance(130000)
  expect(prompts.length).toBe(1)
  expect(pending()).toEqual({})
})

function completionSession(on: import('claude-code').On, session: string, state: Partial<CodebookContinuation>) {
  const key = CONTINUATION_STORE + session
  const store = new Map<string, unknown>([[STORE_DATA, DATA_NOW], [key, { at: 999000, value: {
    generation: 0, stories: {}, orders: {}, feeds: {}, nextFactory: 0, nextOrder: 0, checkedAt: 0, ...state,
  } }]])
  const clock = mock.clock(on, { now: 1_000_000 })
  on('session.id', () => ({ value: session }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'factory' } }))
  on('store.keys', () => ({ value: [...store.keys()] }))
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.set', (_, e) => { store.set(e.key, e.value); return { value: undefined } })
  on('store.delete', (_, e) => { store.delete(e.key); return { value: undefined } })
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'plugin:codebook:codebook' } }))
  const pending = () => (store.get(key) as { value: CodebookContinuation } | undefined)?.value.pending ?? {}
  return { clock, store, pending }
}

test('a finished story is reported while an unrelated refresh is pending', async ($, on) => {
  const session = 'slow-independent-refresh'
  // Resume a failed host submission. Its retry becomes eligible while the watched card is still loading.
  const { clock, store, pending } = completionSession(on, session, {
    pending: { 'runner:dependent': '#90 has local run 30 waiting for its owner.', 'completion:done': '#89 finished.' },
    completionRetryAt: 1_002_000,
    stories: { dependent: { factory: 'pay', reference: '#90', state: 'moving', event: 1, order: null, waitingRuns: [30] } },
    manager: { factory: 'pay', workflow: 'wf1', name: 'Ship', cursor: 0, scannedAt: 0, offset: 0, ready: [], seen: [] },
  })
  store.set('session-1:' + session, { at: 999000, watched: [{ story: 'dependent', reference: '#90', title: 'Dependent', url: null, waitKey: null, question: null }] })
  let entered!: () => void, release!: () => void
  const started = new Promise<void>(resolve => { entered = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  const prompts: string[] = [], calls: string[] = []
  on('mcp.call', async (_, e) => {
    calls.push(e.tool)
    let data: unknown
    if (e.tool === 'story_status') {
      entered()
      await held
      data = { story: { story: 'dependent', reference: '#90', title: 'Dependent' }, factory: { factory: 'pay' },
        workflow: { workflow: 'wf1', name: 'Ship' }, finished: null, in_backlog: false, run: null, waiting: null, stations: [], events: [] }
    } else if (e.tool === 'factory_guide') data = { factory: { factory: 'pay' }, workflow: { workflow: 'wf1', name: 'Ship' }, backlog: { stories: [] } }
    else if (e.tool === 'factory_events') data = { events: [] }
    else throw Error('Unexpected call: ' + e.tool)
    return { value: { structuredContent: data, content: [] } } as never
  })
  on('prompt.submit', (_, e) => { prompts.push(e.text); return { text: e.text } as never })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const firstTick = clock.advance(1000)
  await started
  try {
    await clock.advance(3000)
    expect(prompts.length).toBe(1)
    expect(prompts[0]).toContain('#89 finished.')
    expect(prompts[0]).not.toContain('#90')
    expect(pending()['runner:dependent']).toContain('#90')
  } finally {
    release()
    await firstTick
  }
  await clock.advance(65000)
  expect(prompts.length).toBe(1)
  expect(calls.every(tool => ['story_status', 'factory_guide', 'factory_events'].includes(tool))).toBe(true)
})

test('completion overflow is retained until delivered', async ($, on) => {
  const notices = Object.fromEntries(Array.from({ length: 19 }, (_, i) => [`completion:done-${i}`, `#${100 + i} finished.`]))
  const { clock, pending } = completionSession(on, 'completion-overflow', { pending: notices })
  const attempts: string[][] = [], accepted: string[][] = []
  on('prompt.submit', (_, e) => {
    const identities = e.text.match(/#\d+ finished\./g) ?? []
    attempts.push(identities)
    if (attempts.length === 1) throw Error('Host unavailable')
    accepted.push(identities)
    return { text: e.text } as never
  })
  const start = () => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await start()
  await clock.advance(1000)
  expect(attempts.length).toBe(1)
  expect(pending()).toEqual(notices)
  await start()
  await clock.advance(29000)
  expect(accepted.length).toBe(0)
  await clock.advance(65000)
  expect(accepted.map(batch => batch.length)).toEqual([8, 8, 3])
  expect(accepted.flat()).toEqual(Object.values(notices))
  expect(attempts[0]).toEqual(accepted[0])
  expect(pending()).toEqual({})
})
