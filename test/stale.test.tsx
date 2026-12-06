import { expect, test } from 'claude-code/testing'

import { staleToolNote } from '../hooks/stale'

const OWN = 'mcp__plugin_codebook_codebook__'

type Refusal = { code: string; message: string } | null

/** A connector that refuses with `refusal` (or answers when it is null), as the CodeBook server words a refusal. */
function connector(on: Parameters<Parameters<typeof test>[1]>[1], refusal: () => Refusal) {
  on('tool.call', () => {
    const error = refusal()
    const payload = error ? { error } : { recorded: true }
    return { result: { structuredContent: payload, content: [{ type: 'text', text: JSON.stringify(payload) }] }, text: JSON.stringify(payload), isError: error !== null } as never
  })
}

const contextOf = (ran: unknown) => ((ran as { context?: string[] }).context ?? [])

test('stale schema refusal names the reconnect step', async ($, on) => {
  connector(on, () => ({ code: 'INVALID_INPUT', message: 'proposed_action is { tool, args }.' }))
  const ran = await $.tool.call({
    tool: OWN + 'ask_person',
    factory: 'Shop',
    question: 'May I change the merge rule?',
    proposed_action: JSON.stringify({ tool: 'change_factory_setting', args: { factory: 'Shop' } }),
  } as never)
  expect((ran as { isError?: boolean }).isError).toBe(true)
  const notes = contextOf(ran)
  expect(notes.length).toBe(1)
  const note = notes[0] ?? ''
  expect(note.includes('\n')).toBe(false)
  expect(note).toContain('ask_person')
  expect(note).toContain('proposed_action arrived as a string')
  expect(note).toContain('tool list is older than the server')
  expect(note).toContain('answer_question')
  expect(note).toContain('approve')
  expect(note).toContain('new app process')
  expect(note).toContain('Never ask the person to click')
  // A fork does not refresh the list, so the note names none (only to say not to start one).
  expect(note).not.toContain('start_session')
  expect(note).not.toContain('fork of this conversation')
  expect(note).toContain('do not start a fork')
  // The argument's value never reaches the note, only its name.
  expect(note).not.toContain('change_factory_setting')
})

test('a boolean sent as a string gets the same note', async ($, on) => {
  connector(on, () => ({ code: 'INVALID_INPUT', message: 'approve is true or false.' }))
  const ran = await $.tool.call({ tool: OWN + 'answer_question', factory: 'Shop', question: 'q12', answer: 'yes', approve: 'true' } as never)
  const notes = contextOf(ran)
  expect(notes.length).toBe(1)
  expect(notes[0]).toContain('answer_question: approve arrived as a string')
  // A plain string argument (answer) is not named: only the one the server refused.
  expect(notes[0]).not.toContain('answer,')
})

test('other refusals and real objects get no stale note', async ($, on) => {
  let refusal: Refusal = { code: 'INVALID_INPUT', message: 'proposed_action is { tool, args }.' }
  connector(on, () => refusal)
  // The server refused a real object for another reason: the tool list is not the problem.
  const real = await $.tool.call({ tool: OWN + 'ask_person', factory: 'Shop', question: 'q', proposed_action: { tool: 'x', args: {} } } as never)
  expect(contextOf(real)).toEqual([])
  // A refusal that is not about a type, with a stringified object present, is left alone.
  refusal = { code: 'CONFLICT', message: 'The lease ran out; the run is waiting again.' }
  const conflict = await $.tool.call({ tool: OWN + 'ask_person', factory: 'Shop', proposed_action: '{"tool":"x","args":{}}' } as never)
  expect(contextOf(conflict)).toEqual([])
  refusal = { code: 'FORBIDDEN', message: 'Another person\'s run.' }
  expect(contextOf(await $.tool.call({ tool: OWN + 'answer_question', approve: 'false' } as never))).toEqual([])
  // An answer is not a refusal.
  refusal = null
  expect(contextOf(await $.tool.call({ tool: OWN + 'answer_question', approve: 'true' } as never))).toEqual([])
  // Another server's tool is not CodeBook's.
  refusal = { code: 'INVALID_INPUT', message: 'approve is true or false.' }
  expect(contextOf(await $.tool.call({ tool: 'mcp__other__answer_question', approve: 'true' } as never))).toEqual([])
})

test('the note is a pure function of the refusal', () => {
  expect(staleToolNote('ask_person', { proposed_action: '{"tool":"a","args":{}}' }, 'proposed_action is { tool, args }.')).toContain('proposed_action arrived as a string')
  expect(staleToolNote('ask_person', { proposed_action: 'not json' }, 'proposed_action is { tool, args }.')).toBeNull()
  expect(staleToolNote('ask_person', { proposed_action: '{"tool":"a"}' }, 'Something else went wrong.')).toBeNull()
  expect(staleToolNote('answer_question', { approve: false }, 'approve is true or false.')).toBeNull()
  expect(staleToolNote('answer_question', null, 'approve is true or false.')).toBeNull()
})
