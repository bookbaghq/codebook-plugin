// Test the host boundary. Workflow choices are exercised by CodeBook's HTTP tests.
import { hostGuidance } from '../skills/factory-manager/scripts/host-guidance.mjs'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { proposalGuidance } from '../skills/factory-manager/scripts/proposal-guidance.mjs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerKnowledgeContractTests } from './knowledge-contract.mjs'
import { registerTaskCardTests } from './task-cards.mjs'
import { registerConnectorToolTests } from './connector-tools.mjs'
import { passingTestFile } from './support/passing-test-file.mjs'

const cases = []
const test = (name, run) => cases.push({ name, run })
registerKnowledgeContractTests(test)
registerConnectorToolTests(test)

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
/** A file as one line of plain words: line breaks, list markers and Markdown emphasis do not count. */
const plain = (text) => text.replace(/\r\n/g, '\n').replace(/\*\*/g, '').replace(/\n\s*(?:[-*]|\d+\.)\s+/g, ' ').replace(/\s+/g, ' ')
// Check the published guidance including its linked, on-demand references. This is
// validation only: agents read a reference when its condition applies, not eagerly.
const read = (path) => {
  const seen = new Set()
  const visit = (file) => {
    const absolute = resolve(root, file)
    assert.ok(!relative(root, absolute).startsWith('..'), `reference leaves the plugin: ${file}`)
    if (seen.has(absolute)) return ''
    seen.add(absolute)
    const text = readFileSync(absolute, 'utf8')
    const references = [...text.matchAll(/\[[^\]]+\]\(([^)#]+\.md)(?:#[^)]*)?\)/g)]
      .map((match) => match[1]).filter((target) => !/^[a-z]+:/i.test(target))
      .map((target) => visit(relative(root, resolve(dirname(absolute), target))))
    return [text, ...references].join('\n')
  }
  return plain(visit(path))
}
const skill = read('skills/factory-manager/SKILL.md'), worker = read('agents/factory-worker.md'), readme = read('README.md')

registerTaskCardTests(test, plain(readFileSync(join(root, 'agents/factory-worker.md'), 'utf8')), skill)

const OLD_QUESTION_PATH = [/\breview_[a-z_]+/, /\bapproval cards?\b/i, /\bconfirmation cards?\b/i, /\bevalbook_consent\b/,
  /settings\.decision_mode|(?<!\()decision_mode=/,
  /In `(?:off|ask|delegated)` mode/]
const oldPathIn = (text) => OLD_QUESTION_PATH.filter((pattern) => pattern.test(text)).map(String)

test('factory-manager skill describes one question path and mentions no review_ tools', () => {
  const entry = plain(readFileSync(join(root, 'skills/factory-manager/SKILL.md'), 'utf8'))
  for (const step of ['One owner question path.', 'ask_person { question, proposed_action }', 'OWNER_APPROVAL_REQUIRED',
    'answer_question { approve }', '`approve: true` for a yes, `approve: false` for a no', 'Never answer for the owner.',
    'On a yes CodeBook runs the proposed action as the owner', 'do not retry that action']) {
    assert.ok(entry.includes(step), `the manager skill does not say: ${step}`)
  }
  assert.deepEqual(oldPathIn(entry), [], 'the manager skill still names the old question path')
  // The person's own decisions stay theirs.
  for (const kept of ['`approve_station` or `send_back`']) assert.ok(entry.includes(kept), kept)
})

test('factory-manager references mention no review_evalbook_permission, review_factory_change or review_command_request', () => {
  const folder = join(root, 'skills/factory-manager/references')
  const files = readdirSync(folder).filter((name) => name.endsWith('.md')).map((name) => join(folder, name))
  files.push(join(root, 'docs/codex-local-manager.md'))
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    for (const tool of ['review_evalbook_permission', 'review_factory_change', 'review_command_request']) {
      assert.ok(!text.includes(tool), `${relative(root, file)} still names ${tool}`)
    }
    assert.deepEqual(oldPathIn(text), [], `${relative(root, file)} still names the old question path`)
  }
  const policy = plain(readFileSync(join(folder, 'operating-policy.md'), 'utf8'))
  for (const step of ['ask_person with its proposed_action', 'answer_question { approve }', 'that action is not retried']) {
    assert.ok(policy.includes(step), `the operating policy does not say: ${step}`)
  }
  const codex = plain(readFileSync(join(root, 'docs/codex-local-manager.md'), 'utf8'))
  for (const step of ['ask_person { question, proposed_action }', 'answer_question { approve }', 'without retrying that action']) {
    assert.ok(codex.includes(step), `the Codex manager guide does not say: ${step}`)
  }
})

const REMOVED = ['preview_criterion_signoff', 'approve_criterion_signoff', 'settle_criterion_signoff', 'reserved: "sign_off"',
  'check_cannot_run', 'milestone_reruns', 'agent_approval_delivery', 'merge_outside_pull_requests', 'board_only',
  'manager_recovery', 'expected_policy', 'planner_autonomy', 'approved_order', 'low_risk', 'reduce_autonomy', 'autonomy level',
  'Agent approval requests in chat', 'human sign-off', 'owner step',
  // Proofs out (7 Dec 2026): CodeBook has no proof runs, recipes, proof hosts, focused checks or milestone checks.
  'request_proof', 'proof_result', 'proof_checks', 'local_proofs', 'claim_proof', 'approve_proof_definition',
  'preview_proof_definition', 'authorize_proof_host', 'request_proof_device_approval', 'run_recipe_change',
  'withdraw_recipe_change', 'set_station_proof_required', 'request_hosted_http_criterion',
  'request_milestone_browser_proof', 'link_milestone_browser_receipt', 'decide_milestone_check',
  'proof_hosts', 'proof_container_', '/factory prove',
  // One place for lessons (23 Dec 2026): lessons and decide_lesson.
  'decide_memory', 'propose_fix_story', 'delegation.learning']
test('no shipped file names a tool, input or setting CodeBook removed', () => {
  const shipped = (dir) => readdirSync(join(root, dir), { recursive: true }).map(String)
    .filter((name) => /\.(md|ts|tsx|mjs|py|json)$/.test(name)).map((name) => join(dir, name))
  for (const file of ['README.md', 'AGENTS.md', ...shipped('skills'), ...shipped('agents'), ...shipped('hooks'), ...shipped('scripts'), ...shipped('docs'), ...shipped('types')]) {
    const text = readFileSync(join(root, file), 'utf8')
    for (const gone of REMOVED) assert.ok(!text.includes(gone), `${file} still names ${gone}`)
  }
})


test('guide discovery delegates to the server and handles missing skills or consent', () => {
  assert.match(hostGuidance('factory_guide', { delegation: { version: 1 }, lessons: { waiting: 2 } }), /project.*improve/)
  assert.equal(hostGuidance('factory_guide', { connection_skill: {} }), null)
  assert.match(hostGuidance('factory_guide', { assignment: 'retest', state: 'needs_consent' }), /Ask in chat/)
  assert.match(hostGuidance('factory_guide', { assignment: 'git', state: 'ready' }), /gap/)
  assert.match(hostGuidance('factory_guide', { assignment: 'planning', state: 'ready', agent: { instructions: 'x' } }), /frozen brief/)
  for (const role of ['project', 'planning', 'git', 'verification', 'retest', 'improve']) assert.ok(skill.includes('`'+role+'`') || skill.includes('"'+role+'"'), role)
  assert.ok(worker.includes('brief.run_here') && worker.includes('lease fence'))
  assert.ok(skill.includes('Use the factory for this?') && skill.includes('With No'))
  assert.ok(!skill.includes('git worktree add') && !worker.includes('git worktree add'))
})

test('unmonitored claims and disconnected stations do not trigger unadvertised reports', () => {
  const claim = { brief: { run_here: { execution: {} } }, verification_contract: { cases: true } }
  const note = fields => hostGuidance('claim_work', { ...claim, ...fields })
  for (const fields of [{}, { agent_monitoring: true }, { reporting_version: 2 }]) assert.match(note(fields), /Omit verification/)
  assert.match(note({ agent_monitoring: true, reporting_version: 2 }), /cases/)
  assert.doesNotMatch(note({ agent_monitoring: true, reporting_version: 2, verification_contract: {} }), /cases/)
  const hosted = { agent_monitoring: true, reporting_version: 2, verification_contract: { harness: true } }
  assert.match(note(hosted), /verification\.harness to agentsmith.*activity\.agent/)
  for (const fields of [{ agent_monitoring: false }, { reporting_version: 1 }, { verification_contract: { cases: true } }]) {
    assert.doesNotMatch(note({ ...hosted, ...fields }), /verification\.harness/)
  }
  assert.match(hostGuidance('complete_work', {recorded:true, cases_queued:false}), /Do not repeat/)
})

test('Token reports explain recovery on both hosts and preserve report filters and price sources', () => {
  const tools = plain(readFileSync(join(root, 'skills/factory-manager/references/factory-tools.md'), 'utf8'))
  assert.match(tools, /native_usage_version: 1.*Codex.*Claude Code.*cumulative.*report_native_usage/)
  assert.match(tools, /interruption.*reconnect.*once.*replacement.*separate/i)
  assert.match(tools, /missing readings unknown.*never submit tokens/)
  for (const field of ['completed_work', 'work', 'q', 'days', 'coverage', 'next_offset', 'offset', 'item']) {
    assert.ok(tools.includes('`' + field + '`'), field)
  }
  assert.match(tools, /provider charges, metered costs and host estimates/)
  assert.doesNotMatch(tools + readme, /send a final fenced receipt|turn's final token receipt/)
})

test('only monitored v2 claims with native usage v1 get automatic recovery guidance', () => {
  const claim = { brief: { run_here: { execution: {} } }, agent_monitoring: true, reporting_version: 2, native_usage_version: 1 }
  const note = fields => hostGuidance('claim_work', { ...claim, ...fields })
  assert.match(note({}), /cumulative.*interruption.*restart.*reconnect.*once.*replacement.*separate/i)
  assert.match(note({}), /unknown.*never submit tokens/i)
  for (const fields of [{ agent_monitoring: false }, { reporting_version: 1 }, { native_usage_version: undefined }, { native_usage_version: 2 }]) {
    assert.doesNotMatch(note(fields), /cumulative|reconnect/)
  }
})

const proposed = (route) => ({
  proposal: { proposal: 'wo7' }, stories: [{ item: 1, title: 'Export', criteria: [{ text: 'Export opens' }] }],
  goes_alone: route,
})
// Claude's tool hook imports the selector. The shared skill also exposes it to the Codex CLI on stdin.
const guidanceFor = (tool, reply) => {
  const fromHook = proposalGuidance(tool, reply)
  const fromCli = execFileSync(process.execPath, [join(root, 'skills/factory-manager/scripts/read-proposal-guidance.mjs'), tool],
    { input: JSON.stringify(reply), encoding: 'utf8' }).trim()
  assert.equal(fromCli, fromHook ?? '')
  return fromCli
}

test('delegated pause selects wait guidance in Claude and Codex', () => {
  const route = { next_action: 'wait_for_resume', decision_owner: 'manager', factory_paused: true, may_confirm_yourself: false }
  const wait = guidanceFor('propose_stories', proposed(route))
  assert.match(wait, /factory is paused.*manager can confirm.*after it resumes/i)
  assert.match(wait, /re-read this proposal’s current approval route and readiness/)
  assert.doesNotMatch(wait, /proceed|confirm_stories|ask the person/i)
  assert.equal(guidanceFor('confirm_stories', { error: { code: 'CONFLICT', goes_alone: route } }), wait)
  assert.equal(guidanceFor('confirm_stories', { error: { code: 'FORBIDDEN', goes_alone: route } }), '')
  assert.match(guidanceFor('propose_stories', proposed({ next_action: 'confirm', decision_owner: 'manager', factory_paused: false })), /decided_by: "manager"/)
})

test('person-owned decisions select owner approval guidance', () => {
  for (const paused of [true, false]) {
    const guidance = guidanceFor('propose_stories', proposed({ next_action: 'ask_person', decision_owner: 'person', factory_paused: paused, may_confirm_yourself: true }))
    assert.match(guidance, /each proposed story and its recorded acceptance criteria.*Proceed.*wait for the person’s yes before calling confirm_stories/s)
    assert.doesNotMatch(guidance, /decided_by: "manager"/)
    if (paused) assert.match(guidance, /wait for the factory to resume before placing/)
  }
  assert.match(guidanceFor('confirm_stories', { error: { code: 'FORBIDDEN', goes_alone: { next_action: 'ask_person' } } }), /wait for the person’s yes/)
})

test('a proposal answer with no next action is asked first', () => {
  for (const route of [{ may_confirm_yourself: true }, { may_confirm_yourself: false }, {}, undefined, { level: 'full', alone: true }, { may_confirm_yourself: 'true' }]) {
    assert.match(guidanceFor('propose_stories', proposed(route)), /wait for the person’s yes/)
  }
  assert.match(guidanceFor('propose_stories', proposed({ next_action: 'unknown', may_confirm_yourself: true })), /Leave this proposal pending/)
  assert.equal(guidanceFor('propose_stories', { proposal: { proposal: 'wo7' }, stories: [], already_there: [{}] }), '')
})

const mixedRoute = { next_action: 'split', decision_owner: 'mixed', manager_items: [5, 9], person_items: [12, 3], factory_paused: false }
const mixedProposal = {
  proposal: { proposal: 'wo7' },
  stories: [12, 5, 3, 9].map(item => ({ item, title: `Story ${item}`, criteria: [{ text: `Criterion ${item}` }] })),
  goes_alone: mixedRoute,
}

function checkItemSelections(guidance, paused) {
  assert.match(guidance, /titles and recorded criteria for person items \[12, 3\] and ask for approval only for those IDs/)
  assert.match(guidance, /stories: \[12, 3\], decided_by: "person". For partial approval, pass only the IDs they approved/)
  const selections = [...guidance.matchAll(/stories: (\[[^\]]*\]), decided_by: "(manager|person)"/g)]
    .map(([, ids, owner]) => [owner, JSON.parse(ids)])
  if (paused) {
    assert.deepEqual(selections, [['person', [12, 3]]])
    assert.match(guidance, /Manager items \[5, 9\] are waiting.*re-read their current route and readiness after resume/)
    assert.match(guidance, /After their yes and factory resume, recheck the route/)
  } else {
    assert.deepEqual(selections, [['manager', [5, 9]], ['person', [12, 3]]])
    assert.match(guidance, /independently of the person’s answer/)
  }
  assert.doesNotMatch(guidance, /each proposed story|ask “Proceed\?”/i)
}

test('mixed proposals route numeric items to their decision owners', () => {
  for (const paused of [false, true]) {
    checkItemSelections(guidanceFor('propose_stories', { ...mixedProposal, goes_alone: { ...mixedRoute, factory_paused: paused } }), paused)
  }
  for (const overrides of [{ decision_owner: 'person' }, { manager_items: [] }, { person_items: ['12', 3] },
    { manager_items: [5, 5] }, { person_items: [12, 5] }, { manager_items: [5, 77] }, { person_items: [12] },
    { next_action: undefined, may_confirm_yourself: true }, { factory_paused: null }]) {
    const text = guidanceFor('propose_stories', { ...mixedProposal, goes_alone: { ...mixedRoute, ...overrides } })
    assert.match(text, /pending and refresh/)
    assert.doesNotMatch(text, /confirm_stories|Proceed\?/)
  }
})

test('mixed confirmation refusals restrict retries to the routed items', () => {
  for (const code of ['FORBIDDEN', 'CONFLICT']) {
    for (const paused of [true, false]) {
      const error = { code, goes_alone: { ...mixedRoute, factory_paused: paused } }
      // The refusal's current selection supersedes the earlier proposal response.
      const text = guidanceFor('confirm_stories', { ...proposed({ next_action: 'confirm' }), error })
      assert.match(text, /refused confirmation applied no items/)
      checkItemSelections(text, paused)
    }
  }
  for (const route of [{ ...mixedRoute, person_items: undefined }, { ...mixedRoute, manager_items: [5, 12] }]) {
    const text = guidanceFor('confirm_stories', { error: { code: 'FORBIDDEN', goes_alone: route } })
    assert.match(text, /pending and refresh/)
    assert.doesNotMatch(text, /confirm_stories|Proceed\?/)
  }
})

test('local workers obey the live response to a decision request', () => {
  for (const path of ['agents/factory-worker.md', 'scripts/codex-manager.py']) {
    const guidance = readFileSync(join(root, path), 'utf8')
    for (const required of ['brief.factory_decisions', 'asked: false', 'decided_by: "manager"', 'continue', 'Only a confirmed personal wait', 'story_status', 'needs_you', 'reserved', 'criterion']) {
      assert.ok(guidance.includes(required), path + ' lacks ' + required)
    }
  }
})

test('local manager and worker guidance ask every approval request in chat', () => {
  for (const relative of ['agents/factory-worker.md','skills/factory-manager/references/review-and-recovery.md']) {
    assert.ok(readFileSync(join(root,relative),'utf8').includes('in chat'),relative)
  }
})

// SD-392: a call refused because an object or boolean arrived as a string means the session's tool list is old. An owner
// approval goes through the guard's own question (answer_question with approve); the manager never forks or sends a click.
test('factory-manager skill describes refreshing a stale tool list without asking the person', () => {
  const raw = readFileSync(join(root, 'skills/factory-manager/SKILL.md'), 'utf8')
  const start = raw.indexOf('## 4c. A call refused for a stale tool list')
  assert.ok(start > -1, 'the skill has no section for a stale tool list')
  const end = raw.indexOf('\n## ', start + 1)
  const section = plain(raw.slice(start, end === -1 ? undefined : end))
  for (const words of ['tool list is older than the server', 'answer_question', 'approve', 'OWNER_APPROVAL_REQUIRED', 'new app process']) {
    assert.ok(section.includes(words), `the stale tool list section does not say: ${words}`)
  }
  assert.ok(section.toLowerCase().includes('never ask the person to click'), 'the section does not forbid asking the person to click')
  // A fork is named only to say it does not help.
  assert.ok(section.includes('A fork of this conversation does not refresh it') && section.includes('do not start a fork'), 'the section does not rule out a fork')
  assert.ok(!/\b(?:repeat|retry|run)\b[^.]*\bfrom a fork\b/i.test(section) && !/start_session/.test(section), 'the section tells the manager to fork')
  assert.ok(!/(?<!never )\b(?:ask|tell) the person to (?:run \/mcp|reconnect|click)/i.test(section), 'the section sends the person to reconnect by hand')
})

// Bring your own agent (12 Dec 2026): CodeBook runs no agent, so these tools are gone from the server or going in its
// next stage. Nothing the plugin ships (hooks, skill and references, agents, scripts, docs, types, README, manifest)
// may name one; the CHANGELOG and the tests may, to say they are gone.
const REMOVED_TOOLS = ['factory_notes', 'save_factory_note', 'set_factory_notes', 'delete_factory_note', 'list_knowledge_gaps', 'read_knowledge_gap', 'report_knowledge_gap', 'resolve_knowledge_gap', 'read_verified_lessons',
  'manager_chats', 'read_manager_chat', 'search_manager_chats', 'message_manager_chat', 'open_sub_manager',
  'stop_manager_chat', 'archive_manager_chat', 'raise_manager_ceiling', 'delete_manager_chat', 'ask_agent',
  'read_agent_conversations', 'set_station_cloud', 'set_station_model', 'plan_work_order', 'connect_factory_harness',
  // Warehouses and factories (19 Dec 2026): renamed, or gone with the workspace level.
  'manager_brief', 'manager_memory', 'save_manager_memory', 'set_manager_memory', 'delete_manager_memory', 'list_workspaces',
  'list_workspace_flows', 'set_workspace_flow']

test('no hook, skill, reference, agent, script or doc names a removed tool', () => {
  const shipped = ['hooks', 'skills', 'agents', 'scripts', 'docs', 'types']
    .flatMap(dir => readdirSync(join(root, dir), { recursive: true }).map(name => join(dir, String(name))))
    .filter(path => /\.(?:ts|tsx|md|py|mjs|js|json|sh)$/.test(path))
    .concat(['README.md', '.claude-plugin/plugin.json'])
  assert.ok(shipped.length > 30, 'the scan found the shipped files')
  const named = []
  for (const path of shipped) {
    const text = readFileSync(join(root, path), 'utf8')
    for (const tool of REMOVED_TOOLS) if (new RegExp(`\\b${tool}\\b`).test(text)) named.push(`${path}: ${tool}`)
  }
  assert.deepEqual(named, [], 'removed tools are still named')
})

test('the release carries one version everywhere and a changelog entry', () => {
  const manifest = JSON.parse(readFileSync(join(root, '.claude-plugin', 'plugin.json'), 'utf8'))
  const marketplace = JSON.parse(readFileSync(join(root, '.claude-plugin', 'marketplace.json'), 'utf8'))
  const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/)
  // The marketplace entry and any package.json must not carry another version than the manifest.
  for (const entry of marketplace.plugins) assert.ok(entry.version === undefined || entry.version === manifest.version, 'marketplace entry')
  try {
    assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version, manifest.version, 'package.json')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  assert.ok(new RegExp(`^## ${manifest.version.replace(/\./g, '\\.')} \\(`, 'm').test(changelog), `CHANGELOG.md has a ${manifest.version} section`)
})

passingTestFile('test/rule-texts.mjs', cases)
