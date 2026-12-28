// The skills and agents this package brings: each can be loaded, points only at what exists, and names nothing CodeBook
// removed. What they say about CodeBook itself is in CodeBook's own chapters and tested there.
//
//   node --test test/skills.mjs
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { QUESTION, WORKFLOW_QUESTION } from '../hooks/shared/asking.mjs'
import { LOADS } from '../hooks/shared/calls.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = path => readFileSync(join(root, path), 'utf8')
const files = (...dirs) => dirs.flatMap(dir => readdirSync(join(root, dir), { recursive: true }).map(name => join(dir, String(name))))
const skills = readdirSync(join(root, 'skills')), manager = read('skills/factory-manager/SKILL.md')

/** The lines on top, as the open format has them (https://agentskills.io/specification): six fields, each a text, and
 * `metadata` with a text for each name. Written so that every YAML reader reads the same. */
function top(text) {
  const [, lines] = /^---\n([\s\S]+?)\n---\n/.exec(text) ?? []
  const fields = {}
  let into = fields
  for (const line of lines.split('\n')) {
    const [, inside, field, value] = /^( {2})?([a-z][a-z-]*):(?: (.+))?$/.exec(line) ?? assert.fail(`cannot read: ${line}`)
    if (!inside) into = value ? fields : (fields[field] = {})
    if (value) into[field] = value.startsWith('"') ? JSON.parse(value) : value
    assert.ok(!value || value.startsWith('"') || !/: |[[\]{}#&*!|>'%@`]|^(?:[\d.]+|true|false|null)$/.test(value), `needs quotes: ${line}`)
  }
  return fields
}

test('every skill is in the open format, has the name of its folder and leaves room to be read', () => {
  assert.deepEqual(skills.sort(), ['change-factory', 'factory-manager', 'plan-story', 'resume-work', 'review-lessons', 'setup', 'verify-delivery'])
  for (const name of skills) {
    const text = read(`skills/${name}/SKILL.md`), fields = top(text)
    assert.deepEqual(Object.keys(fields), ['name', 'description', 'license', 'compatibility', 'metadata'])
    assert.equal(fields.name, name)
    assert.match(name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    assert.ok(fields.description.length <= 1024, `${name}: ${fields.description.length} characters`)
    assert.ok(fields.compatibility.length <= 500, `${name}: ${fields.compatibility.length} characters`)
    assert.equal(fields.license, JSON.parse(read('.claude-plugin/plugin.json')).license)
    assert.ok(text.length < 8000, `${name} is ${text.length} characters: what CodeBook does belongs in a chapter of CodeBook`)
  }
})

test('Codex onboarding offers a single explicit hook decision in chat', () => {
  const manifest = JSON.parse(read('.codex-plugin/plugin.json'))
  assert.equal(manifest.onboardingSkill, './skills/setup/SKILL.md')
  assert.ok(manifest.interface.defaultPrompt.includes('Set up my CodeBook hooks'))
  const setup = read('skills/setup/SKILL.md')
  assert.match(setup, /codex_hooks\.py[\s\S]*Should I set up these CodeBook hooks[\s\S]*explicit yes[\s\S]*--approve REVIEW_ID[\s\S]*fresh check/)
  assert.match(setup, /no or later ends setup without writing/)
  assert.match(manager, /offer the Codex hook setup once/)
})

test('the manager asks the two questions, looks again with every story, and opens the chapters', () => {
  for (const words of [QUESTION, WORKFLOW_QUESTION, ...LOADS, 'codebook_skill', '`since`', 'answer_question', 'codebook:factory-worker', 'start_helper']) assert.ok(manager.includes(words), words)
  for (const chapter of ['stories', 'work', 'review', 'memory', 'events', 'plugins', 'change']) assert.ok(manager.includes(`| \`${chapter}\` |`), chapter)
  // A tool list that is too old is no reason to send the person anywhere (SD-392).
  assert.match(manager, /Never ask the person to click or to reconnect/)
  assert.match(read('skills/change-factory/SKILL.md'), /codebook_skill \{ chapter: "change" \}/)
})

test('a worker obeys the live response to a decision request', () => {
  const shared = ['brief.factory_decisions', 'asked: false', 'decided_by: "manager"', 'Only a confirmed personal wait', 'story_status', 'needs_you']
  const worker = [...shared, 'brief.run_here', 'lease fence', 'in chat', 'Ticks never prove a criterion']
  for (const [path, required] of [['agents/factory-worker.md', worker], ['scripts/codex-manager.py', shared]]) {
    const text = read(path)
    for (const words of required) assert.ok(text.includes(words), `${path} lacks ${words}`)
  }
})

test('the second reviewer only reads and reports on one commit', () => {
  const agent = read('agents/governance-reviewer.md')
  assert.match(agent, /^tools: Read, Glob, Grep$/m)
  assert.match(agent, /applies to this commit alone/)
  assert.match(agent, /cannot satisfy a human approval/)
})

/** What CodeBook no longer has. The changelog and the tests may name it, to say so. */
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
  'decide_memory', 'propose_fix_story', 'delegation.learning',
  'factory_notes', 'save_factory_note', 'set_factory_notes', 'delete_factory_note', 'list_knowledge_gaps', 'read_knowledge_gap', 'report_knowledge_gap', 'resolve_knowledge_gap', 'read_verified_lessons',
  'manager_chats', 'read_manager_chat', 'search_manager_chats', 'message_manager_chat', 'open_sub_manager',
  'stop_manager_chat', 'archive_manager_chat', 'raise_manager_ceiling', 'delete_manager_chat', 'ask_agent',
  'read_agent_conversations', 'set_station_cloud', 'set_station_model', 'plan_work_order', 'connect_factory_harness',
  // Warehouses and factories (19 Dec 2026): renamed, or gone with the workspace level.
  'manager_brief', 'manager_memory', 'save_manager_memory', 'set_manager_memory', 'delete_manager_memory', 'list_workspaces',
  'list_workspace_flows', 'set_workspace_flow']

test('shipped files contain valid local links and no removed CodeBook names', () => {
  const shipped = files('hooks', 'skills', 'agents', 'scripts', 'docs', 'types', 'codex', '.agentsmith-plugin', '.codex-plugin')
    .filter(path => /\.(?:tsx?|md|py|m?js|json|sh)$/.test(path)).concat(['README.md', '.claude-plugin/plugin.json'])
  assert.ok(shipped.length > 30, 'the scan found the shipped files')
  const patterns = REMOVED.map(gone => [gone, new RegExp(`(?<![A-Za-z_])${gone.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z])`)])
  const named = []
  for (const path of shipped) {
    const text = read(path)
    for (const [gone, pattern] of patterns) {
      if (text.includes(gone) && pattern.test(text)) named.push(`${path}: ${gone}`)
    }
    if (path !== 'README.md' && !/^(?:skills|agents|docs)[\\/].*\.md$/.test(path)) continue
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(?:[a-z]+:|#)/i.test(target)) continue
      assert.ok(existsSync(resolve(root, dirname(path), target.split('#')[0])), `${path}: ${target}`)
    }
  }
  assert.deepEqual(named, [])
})

test('a release carries one version in every host and a changelog entry', () => {
  const { version } = JSON.parse(read('.claude-plugin/plugin.json'))
  assert.match(version, /^\d+\.\d+\.\d+$/)
  assert.equal(JSON.parse(read('.codex-plugin/plugin.json')).version, version)
  assert.ok(new RegExp(`^## ${version.replaceAll('.', '\\.')} \\(`, 'm').test(read('CHANGELOG.md')), `CHANGELOG.md has a ${version} section`)
})
