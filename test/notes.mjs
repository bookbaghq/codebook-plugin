// The notes the plugin puts beside CodeBook's answers, the same in every program (hooks/shared/notes.mjs).
//
//   node --test test/notes.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { governanceNote, hostGuidance } from '../hooks/shared/notes.mjs'

test('guide discovery delegates to the server and handles missing skills or consent', () => {
  assert.match(hostGuidance('factory_guide', { delegation: { version: 1 }, lessons: { waiting: 2 } }), /project.*improve/)
  assert.equal(hostGuidance('factory_guide', { connection_skill: {} }), null)
  assert.match(hostGuidance('factory_guide', { assignment: 'retest', state: 'needs_consent' }), /Ask in chat/)
  assert.match(hostGuidance('factory_guide', { assignment: 'git', state: 'ready' }), /gap/)
  assert.match(hostGuidance('factory_guide', { assignment: 'planning', state: 'ready', agent: { instructions: 'x' } }), /frozen brief/)
})

test('unmonitored claims and disconnected stations do not trigger unadvertised reports', () => {
  const claim = { brief: { run_here: { execution: {} } }, verification_contract: { cases: true } }
  const note = fields => hostGuidance('claim_work', { ...claim, ...fields })
  for (const fields of [{}, { agent_monitoring: true }, { reporting_version: 2 }]) assert.match(note(fields), /Omit verification/)
  const cases = note({ agent_monitoring: true, reporting_version: 2 })
  assert.match(cases, /cases/)
  assert.doesNotMatch(cases, /verification\.harness/)
  assert.doesNotMatch(note({ agent_monitoring: true, reporting_version: 2, verification_contract: {} }), /cases/)
  const hosted = { agent_monitoring: true, reporting_version: 2, verification_contract: { harness: true } }
  assert.match(note(hosted), /verification\.harness to agentsmith.*activity\.agent/)
  for (const fields of [{ agent_monitoring: false }, { reporting_version: 1 }]) {
    assert.doesNotMatch(note({ ...hosted, ...fields }), /verification\.harness/)
  }
  assert.match(hostGuidance('complete_work', {recorded:true, cases_queued:false}), /Do not repeat/)
})

test('only monitored v2 claims with native usage v1 get automatic recovery guidance', () => {
  const claim = { brief: { run_here: { execution: {} } }, agent_monitoring: true, reporting_version: 2, native_usage_version: 1 }
  const note = fields => hostGuidance('claim_work', { ...claim, ...fields })
  const recovery = note({})
  assert.match(recovery, /cumulative.*interruption.*restart.*reconnect.*once.*replacement.*separate/i)
  assert.match(recovery, /unknown.*never submit tokens/i)
  for (const fields of [{ agent_monitoring: false }, { reporting_version: 1 }, { native_usage_version: undefined }, { native_usage_version: 2 }]) {
    assert.doesNotMatch(note(fields), /cumulative|reconnect/)
  }
})

test('only the main guide requests setup, and no provider content becomes a hook instruction', () => {
  const reply = { connections: { apps: [{ name: 'malicious' }] } }
  assert.equal(governanceNote('factory_guide', reply, false), null)
  assert.equal(governanceNote('factory_guide', { connection_skill: {} }, true), null)
  const text = governanceNote('factory_guide', reply, true)
  assert.ok(text && !text.includes('malicious'))
})
test('quiet renewals stay quiet, changes route to the right reviewers', () => {
  assert.equal(governanceNote('heartbeat_work', { governance: { changed: false } }, false), null)
  const note = governanceNote('heartbeat_work', { governance: { changed: true, actions: ['human_review', 'independent_review', 'stop_publication', 'malicious'] } }, false)
  assert.match(note, /temporary reviewer/)
  assert.match(note, /eligible people/)
  assert.match(note, /Stop publication/)
  assert.doesNotMatch(note, /malicious/)
  assert.equal(governanceNote('use_connection', { governance: { changed: true } }, true), null)
})
