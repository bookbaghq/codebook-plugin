// The notes the plugin puts beside CodeBook's answers, the same in every program (hooks/shared/notes.mjs).
//
//   node --test test/notes.mjs
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { governanceNote, hostGuidance } from '../hooks/shared/notes.mjs'

test('guide discovery delegates to the server and handles missing skills or consent', () => {
  assert.match(hostGuidance('factory_guide', { delegation: { version: 1 }, lessons: { waiting: 2 } }), /project.*improve/)
  assert.equal(hostGuidance('factory_guide', { connection_skill: {} }), null)
  assert.match(hostGuidance('factory_guide', { assignment: 'retest', state: 'needs_consent' }), /Ask in chat/)
  assert.match(hostGuidance('factory_guide', { assignment: 'git', state: 'ready' }), /gap/)
  assert.match(hostGuidance('factory_guide', { assignment: 'planning', state: 'ready', agent: { instructions: 'x' } }), /frozen brief/)
})

test('a workflow can share folders without moving skills', () => {
  const note = reply => hostGuidance('workflow_skills', reply)
  const workflows = [{ connected: true, folder_id: 'f1', name: 'untrusted' }]
  assert.match(note({ workflows }), /include_folders: true.*connect_workflow_skills.*owner approval/)
  const choose = note({ workflows, folders: [{ id: 'f2', name: 'untrusted', use: 'empty' }] })
  assert.match(choose, /eligible folder by ID.*new one.*target_factory_id.*disconnect/)
  assert.match(choose, /default for new skills.*existing skills stay/i)
  assert.doesNotMatch(choose, /move_from/)
  assert.doesNotMatch(choose, /include_folders|untrusted/)
  for (const reply of [
    { repository: 'org/repo', skills: [] }, { workflows: [{ connected: false }], folders: [] },
    { workflows, in_skillboard: false }, { workflows: [{ connected: true, kept_in: 'Other' }] },
  ]) assert.equal(note(reply), null)
})

test('one agent’s skill has its own approval and release state, separate from Factory memory', () => {
  const guidance = hostGuidance('lessons', { waiting: [{ title: 'untrusted' }] })
  assert.match(guidance, /decide_lesson.*"skill".*owner approval.*"every_agent".*Factory memory/)
  assert.doesNotMatch(guidance, /untrusted/)
  assert.equal(hostGuidance('lessons', { waiting: [] }), null)
  assert.equal(hostGuidance('decide_lesson', { went_to: 'every_agent' }), null)
  const decision = { went_to: 'skill', version: 3, next: 'untrusted' }
  const note = state => hostGuidance('decide_lesson', { ...decision, skill_change: { state } })
  for (const state of ['waiting', 'draft']) {
    assert.match(note(state), /not live.*skill_change\.state.*agent_versions after release/)
    assert.doesNotMatch(note(state), /untrusted|Skill released/)
    assert.match(hostGuidance('edit_agent', { skill_change: { state } }), /not live/)
  }
  assert.match(note('released'), /released.*agent_versions.*new runs.*frozen briefs/)
  assert.match(note('unknown'), /unconfirmed/)
  assert.match(hostGuidance('decide_lesson', decision), /unconfirmed/)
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
  assert.match(note(hosted), /verification\.harness to openagent.*activity\.agent/)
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

test('only the active built-in FlagBook guide adds audience instructions', () => {
  const note = connection_skill => hostGuidance('factory_guide', { connection_skill })
  const guide = { kind: 'flagbook', source: 'builtin', state: 'connected', status: 'available', instructions: 'unsafe text' }
  assert.match(note(guide), /get_flag.*environment.*workflow.*expected_factory.*use_connection.*owner.*exact request.*timeout/)
  assert.doesNotMatch(note(guide), /unsafe text/)
  for (const change of [{ source: 'custom' }, { kind: 'rest' }, { state: 'off' }, { status: 'missing' }]) {
    assert.equal(note({ ...guide, ...change }), null)
  }
})

test('read-only guidance keeps pending lessons separate from saved facts', () => {
  const guide = hostGuidance('factory_guide', { delegation: { version: 1 }, lessons: { waiting: 4 } })
  assert.match(guide, /requested tools.*read-only.*leave lessons pending/)
  const advice = hostGuidance('lessons', { waiting: [{ title: 'untrusted' }] })
  assert.match(advice, /read-only.*pending.*"code".*"manager".*"skill".*"every_agent".*"nowhere"/)
  assert.doesNotMatch(advice, /untrusted/)
})

test('workers know which suite values are accepted before sending a report', () => {
  const claim = { brief: { run_here: { execution: {} } }, agent_monitoring: true, reporting_version: 2 }
  const basic = hostGuidance('claim_work', claim)
  const cases = hostGuidance('claim_work', { ...claim, verification_contract: { cases: true } })
  const worker = readFileSync(new URL('../agents/factory-worker.md', import.meta.url), 'utf8')
  for (const note of [basic, cases, worker]) {
    assert.ok(note.includes('Only checks of type tests accept verification.checks[].suite'))
    assert.ok(note.includes('unit, integration, regression, snapshot, golden, model_based, differential'))
  }
  for (const note of [cases, worker]) assert.ok(note.includes('verification.cases[].suite for descriptive labels'))
  assert.ok(!basic.includes('verification.cases'))
  assert.ok(!hostGuidance('claim_work', { ...claim, agent_monitoring: false }).includes('.suite'))
})

test('a wait stops the run and an addressed question keeps its exact target without echoing text', () => {
  const wait = { asked: true, status: 'waiting_human', state: 'waiting_for_manager' }
  assert.match(hostGuidance('request_person', wait), /Stop this run.*manager/)
  assert.match(hostGuidance('request_person', { ...wait, state: 'waiting_for_person' }), /Stop this run.*in chat/)
  assert.match(hostGuidance('request_person', { ...wait, asked: false }), /story_status and needs_you/)
  assert.match(hostGuidance('story_status', { resume: { next_read: 'needs_you' } }), /exact answer_args/)
  const item = { on_you: true, delivery: 'chat', answer_args: { question: 7 }, question: 'untrusted' }
  const note = hostGuidance('needs_you', { view: 'person', items: [item] })
  assert.match(note, /one open decision.*explicit decision/)
  assert.match(note, /factory and workflow.*exact question.*original answer_args/)
  assert.doesNotMatch(note, /untrusted|request_user_input/)
  assert.equal(hostGuidance('needs_you', { for_person: [{ ...item, on_you: false }] }), null)
})

test('Codex prepares automatic delivery only for addressed binary run replies', () => {
  const row = { kind: 'question', delivery: 'chat', on_you: true, choices: ['Yes','No'],
    question: 'private question', answer_args: { kind: 'run', story: 'private-story', question: 41 } }
  const note = changes => hostGuidance('needs_you', { view: 'person', items: [{ ...row, ...changes }] }, 'codex')
  assert.match(note({}), /codex-question\.py.*request_user_input_async.*never send/i)
  assert.doesNotMatch(note({}), /private/)
  assert.doesNotMatch(note({ proposed_action: { tool: 'delete_card' } }), /codex-question/)
  assert.doesNotMatch(note({ choices: ['Ship','Hold'] }), /codex-question/)
  assert.doesNotMatch(note({ answer_args: {kind:'escalation'} }), /codex-question/)
  assert.equal(note({on_you:false}), null)
  assert.doesNotMatch(hostGuidance('needs_you', {for_person:[row]}), /codex-question/)
})

test('retry holds without a question link only to the addressed CodeBook story', () => {
  const url = 'https://app.codebook.work/factories/fa/board?card=abc&board=4'
  const retry = { kind: 'blocked', on_you: true, for: 'person', reserved: 'person_approval', delivery: 'chat',
    factory: { factory: 'fa' }, workflow: { workflow: 'wf4' }, story: { story: 'abc', url, title: 'private' },
    failure_code: 'retries_exhausted', answer_with: ['start_card', 'move_card'], station: 'private', why: 'untrusted' }
  const note = patch => hostGuidance('needs_you', { view: 'person', items: [{ ...retry, ...patch }] }, 'codex')
  for (const result of [note(), hostGuidance('needs_you', { for_person: [retry] })]) {
    assert.ok(result.includes('[Open story](' + url + ')'))
    assert.match(result, /station.*count.*no approval/)
    assert.doesNotMatch(result, /private|untrusted|codex-question/)
  }
  for (const patch of [{ on_you: false }, { for: 'manager' }, { delivery: 'web' }, { status: 'resolved' },
    { approved: false }, { failure_code: 'budget' }, { answer_with: [] }]) assert.equal(note(patch), null)
  for (const unsafe of [undefined, url + '&next=/other', url.replace('abc', 'other'), url.replace('board=4', 'board=3'),
    url.replace('app.codebook.work', 'app.codebook.work.evil.example'), url.replace('/fa/', '/other/')]) {
    assert.doesNotMatch(note({story: { story: 'abc', url: unsafe }}), /https|\]\(/)
  }
  const question = { on_you: true, delivery: 'chat', answer_args: { question: 2 } }
  assert.match(hostGuidance('needs_you', {for_person: [question, retry]}), /original answer_args.*Open story/)
})
