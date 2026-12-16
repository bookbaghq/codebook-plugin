import assert from 'node:assert/strict'

// Exercise the payloads printed in the plugin. The plugin gives instructions,
// so refusal and recovery guidance is checked as text, without a live model.
function example(guide, key) {
  const snippets = guide.matchAll(/`(\{"[^`]+\})`/g)
  for (const [, json] of snippets) {
    const fields = JSON.parse(json)
    if (Object.hasOwn(fields, key)) return fields
  }
  assert.fail(`missing ${key} example`)
}

export function registerTaskCardTests(test, worker, manager) {
  const [helper, lead] = worker.split('Station lead.')
  const tools = manager.split('## 10. Tasks and swimlanes')[1]

  test('the lead sends run_tasks batches for its own plan, with richer fields only when supported', () => {
    assert.ok(!helper.includes('run_tasks'))
    for (const text of ['run_tasks', 'run and fence', 'If absent, continue without it', 'reuse unchanged titles',
      'other authors’ tasks and acceptance criteria untouched', 'Ticks never prove a criterion',
      'only `plan` and `done`', 'lack or explicitly reject these fields', 'Never fall back on a lease or permission refusal',
      'read back the task card before retrying']) assert.ok(lead.includes(text), text)

    const task = 'Check export'
    const plan = { run: 1, fence: 2, plan: ['Read the exporter', task, 'Report results'] }
    const finish = { run: 1, fence: 2, done: [task] }
    const start = { ...plan, ...example(lead, 'describe'), ...example(lead, 'status') }
    const end = { ...finish, ...example(lead, 'note') }
    // Stand in for the modern and plan-only connector schemas. Refuse
    // unsupported fields before applying any part of a batch.
    const runTasks = (rows, call, rich) => {
      const keys = ['run', 'fence', 'plan', 'done']
      if (rich) keys.push('status', 'describe', 'note')
      if (Object.keys(call).some(k => !keys.includes(k))) return 'unsupported'
      if (call.run !== 1 || call.fence !== 2) return 'refused'
      for (const title of call.plan ?? []) rows[title] ??= { status: 'todo' }
      for (const { task, status } of call.status ?? []) rows[task].status = status
      for (const { task, description } of call.describe ?? []) rows[task].description = description
      for (const { task, text } of call.note ?? []) rows[task].note = text
      for (const title of call.done ?? []) rows[title].status = 'done'
      return 'ok'
    }
    for (const rich of [true, false]) {
      const rows = {}
      for (const call of [start, end]) {
        const { describe, status, note, ...basic } = call
        const result = runTasks(rows, call, rich)
        assert.equal(result, rich ? 'ok' : 'unsupported')
        if (result === 'unsupported') assert.equal(runTasks(rows, basic, rich), 'ok')
        if (call === start) assert.equal(rows[task].status, rich ? 'inprogress' : 'todo')
      }
      assert.deepEqual(rows[task], rich
        ? { status: 'done', description: 'Verify the CSV headers', note: 'The CSV headers match' }
        : { status: 'done' })
      assert.equal(runTasks(rows, { ...plan, fence: 3 }, rich), 'refused')
    }
  })

  test('the manager distinguishes unavailable reads and gates deletion on exact title and owner approval', () => {
    for (const text of ['factory_board', 'story_status', 'story_tasks', 'card_template', 'on_stories', 'on_tasks',
      'successful empty task list', 'update_tasks', 'ask_person', 'proposed_action', 'owner’s approval',
      'Never replay it', 'On refusal stop']) assert.ok(tools.includes(text), text)
    const row = { id: 17, title: 'Check export', status: 'todo' }
    const change = example(tools, 'update')
    assert.deepEqual(change, { update: [{ task: row.id, status: 'inprogress' }] })
    const removal = example(tools, 'remove')
    const authorize = (current, approved) => {
      const [item] = removal.remove
      if (item.task !== current.id || item.confirm_title !== current.title) return 'stale'
      return approved ? 'approved' : 'OWNER_APPROVAL_REQUIRED'
    }
    assert.equal(authorize(row, false), 'OWNER_APPROVAL_REQUIRED')
    assert.equal(authorize({ ...row, title: 'Check exports' }, true), 'stale')
    assert.equal(authorize(row, true), 'approved')
  })

  test('preview and save are scoped board operations with no station or run mutations', () => {
    for (const part of ['board_swimlanes', 'set_board_swimlanes', 'current write authority',
      'stations and run status stayed unchanged', 'Grouping never moves a story or starts a run']) {
      assert.ok(tools.includes(part), part)
    }
    const scope = { factory: 'fixture', workflow: 'wf2' }
    const board = { mode: 'none', station: 'Development', run: { id: 9, status: 'running' } }
    const preview = { ...scope, ...example(tools, 'group_by') }
    const save = { ...scope, ...example(tools, 'mode') }
    const before = structuredClone(board)
    const read = ({ group_by } = {}) => group_by ?? board.mode
    const write = ({ mode }, authorized) => {
      if (authorized) board.mode = mode
    }
    assert.deepEqual(preview, { ...scope, group_by: 'priority' })
    assert.deepEqual(save, { ...scope, mode: read(preview) })
    write(save, false)
    assert.deepEqual(board, before)
    write(save, true)
    assert.equal(read(), 'priority')
    assert.deepEqual(board, { ...before, mode: 'priority' })
  })
}
