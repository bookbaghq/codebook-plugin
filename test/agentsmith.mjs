// The AgentSmith part (.agentsmith-plugin), as AgentSmith runs it: an event in, an answer out, one memory for a run.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { beforeEach, test } from 'node:test'
import afterCall from '../.agentsmith-plugin/after-call.mjs'
import beforeCall from '../.agentsmith-plugin/before-call.mjs'
import beforeCommand from '../.agentsmith-plugin/before-command.mjs'
import beforeEnd from '../.agentsmith-plugin/before-end.mjs'
import onShorter from '../.agentsmith-plugin/on-shorter.mjs'
import { claims, guides, helpers, pending, since, together, stations } from '../.agentsmith-plugin/runs.mjs'

const at = path => new URL(`../${path}`, import.meta.url)
const json = path => JSON.parse(readFileSync(at(path), 'utf8'))

const activity = (count, more = {}) => ({
  agent: 'agentsmith', model: 'claude-opus-5-6', turns: count, requests: { count, errors: 0 },
  tokens: { input: count * 100, output: count * 10 }, cost_usd: count, cost_source: 'metered',
  tools: [{ name: 'codebook__claim_work', calls: count }], ...more,
})
const lead = (count = 1, more = {}) => ({ id: 'ra_1', helper: null, activity: activity(count), ...more })
const helper = (count = 1, id = 'ra_1_h1') => ({ id, helper: 'codebook:factory-worker', activity: activity(count) })
const inMinutes = minutes => new Date(Date.now() + minutes * 60_000).toISOString()

const answered = (tool, input, answer, run) => afterCall({
  tool_name: `codebook__${tool}`, tool_input: input, tool_use_id: 'call-' + input.run, tool_response: { content: JSON.stringify(answer), is_error: false, structured: answer }, run,
})?.hookSpecificOutput.additionalContext ?? null
const claim = (run, { id = 12, name = 'acme/payments', url = `https://github.com/${name}`, minutes = 30, ...more } = {}) => answered('claim_work', { run: id }, {
  run: id, lease: { fence: 3, expires_at: inMinutes(minutes) }, agent_monitoring: true, reporting_version: 2, native_usage_version: 1,
  brief: { run_here: { execution: {}, may_change_code: true, repository: { name, url, default_branch: 'main' }, card_reference: { key: 'SD-7' } } }, ...more,
}, run)
const command = (text, run) => beforeCommand({ tool_name: 'computer_run', tool_input: { command: text }, run })?.hookSpecificOutput.permissionDecisionReason ?? null
const complete = (run, input = {}) => beforeCall({ tool_name: 'codebook__complete_work', tool_input: { run: 12, fence: 3, outcome: 'pass', summary: 'Done.', ...input }, run })?.hookSpecificOutput.updatedInput

beforeEach(() => { claims.length = 0; pending.clear(); helpers.clear(); stations.clear(); guides.clear() })

test('the manifest names files, skills and tools that exist', () => {
  const manifest = json('.agentsmith-plugin/plugin.json')
  const known = json('test/fixtures/connector-tools.json')
  assert.equal(manifest.defaultTools, undefined, 'the tools are the ones CodeBook lists, all of them')
  for (const skill of manifest.alwaysSkills) assert.ok(existsSync(at(`skills/${skill}/SKILL.md`)))
  assert.ok(existsSync(at(manifest.instructions)))
  for (const groups of Object.values(json('.agentsmith-plugin/hooks.json').hooks)) for (const { hooks } of groups) for (const { module } of hooks) assert.ok(existsSync(at(module)), module)
  // Every tool the host note tells an agent to use is one CodeBook has.
  for (const [, tool] of readFileSync(at('.agentsmith-plugin/host.md'), 'utf8').matchAll(/`codebook__([a-z_]+)`/g)) assert.ok(known[tool], tool)
})

test('a story starts here, and a place that was given is kept', () => {
  const start = input => beforeCall({ tool_name: 'codebook__start_story', tool_input: input, run: lead() })
  assert.deepEqual(start({ title: 'Fix' }).hookSpecificOutput.updatedInput, { title: 'Fix', run_location: 'here', since: 'none' })
  assert.equal(start({ title: 'Fix', run_location: 'here', since: 'r1' }), null)
})

test('the workflow this agent was given goes with its calls, and each new story brings only what changed', () => {
  const factory = { id: 'f1', name: 'Shop', workflow: { id: 'b2', name: 'Bugs' } }
  const sent = (tool, input, { run = lead(), given = factory } = {}) => beforeCall({ tool_name: `codebook__${tool}`, tool_input: input, run, factory: given })?.hookSpecificOutput.updatedInput ?? input
  const guide = (revision, more = {}) => ({ factory: { factory: 'f1' }, workflow: { workflow: 'b2' }, revision, ...more })
  assert.deepEqual(sent('factory_guide', { factory: 'f1' }), { factory: 'f1', workflow: 'b2' })
  assert.equal(answered('factory_guide', { factory: 'f1' }, guide('r1'), lead()), null)
  assert.deepEqual(sent('next_work', {}), { factory: 'f1', workflow: 'b2', since: 'r1' })
  assert.match(answered('next_work', {}, { work: null, guide: guide('r2', { changed: ['memory'] }) }, lead()), /factory changed since you last read it \(memory\)/)
  assert.equal(sent('start_story', { factory: 'f1', title: 'x' }).since, 'r2')
  // A helper works from its run's own brief, another factory is the person's word, and no workflow means none is sent.
  assert.deepEqual(sent('next_work', {}, { run: helper() }), {})
  assert.deepEqual(sent('next_work', { factory: 'f2' }), { factory: 'f2', since: 'none' })
  assert.deepEqual(sent('propose_stories', { factory: 'f1' }, { given: { ...factory, workflow: null } }), { factory: 'f1' })
  // What the model no longer has is asked for again, whole.
  onShorter({ run: lead() })
  assert.equal(sent('next_work', {}).since, 'none')
  assert.doesNotMatch(answered('next_work', {}, { work: null, guide: guide('rules:000001 memory:000002 version:-', { changed: ['rules', 'memory'] }) }, lead()) ?? '', /factory changed/)
})

test('a station reports what its loop used since the claim, with the helpers it started', () => {
  const note = claim(lead(2))
  assert.match(note, /Follow the frozen execution skill/)
  assert.match(note, /AgentSmith adds what this station used/)
  assert.doesNotMatch(note, /Claude Code/)
  beforeEnd({ run: helper(4) })
  const sent = complete(lead(5), { activity: { agent: 'claude_code', turns: 900 } })
  assert.deepEqual(sent.activity, {
    agent: 'agentsmith', model: 'claude-opus-5-6', turns: 7, requests: { count: 7, errors: 0 }, tokens: { input: 700, output: 70 },
    cost_usd: 7, cost_source: 'metered', tools: [{ name: 'codebook__claim_work', calls: 7 }],
  })
  assert.equal(sent.model, 'claude-opus-5-6')
  answered('complete_work', { run: 12, fence: 3 }, { run: 12, recorded: true }, lead(6))
  assert.equal(claims.length, 0)
})

test('a skill keeps its id and its version, and two versions of one are two rows', () => {
  const house = (version, uses) => ({ name: 'house-style', id: 'sk1', version, uses })
  const before = { skills: [house('v1', 1)] }, now = { skills: [house('v1', 1), house('v2', 2)], tools: [{ name: 'read', calls: 1, failures: 0 }] }
  assert.deepEqual(since(now, before).skills, [house('v2', 2)])
  assert.deepEqual(together(since(now, before), { skills: [house('v2', 1), house('v1', 1)], tools: [{ name: 'read', calls: 2, failures: 1 }] }), {
    agent: 'agentsmith', tools: [{ name: 'read', calls: 3, failures: 1 }], skills: [house('v2', 3), house('v1', 1)],
  })
})

test('a helper with a station of its own is counted there and nowhere else', () => {
  claim(lead(1), { id: 11 })
  claim(helper(1))
  assert.equal(complete(helper(3)).activity.turns, 2)
  answered('complete_work', { run: 12, fence: 3 }, { run: 12, recorded: true }, helper(3))
  assert.equal(beforeEnd({ run: helper(3) }), null)
  assert.equal(helpers.size, 0)
})

test('usage is left out when it is unknown, unasked for, or reported by AgentSmith itself', () => {
  assert.equal(since(activity(3), { requests: { count: 1 } }).tokens, undefined)
  assert.equal(since(activity(3), { requests: { count: 1 } }).cost_usd, undefined)
  claim(lead(1))
  assert.deepEqual(complete(lead(4, { reports_usage: true })).activity, { agent: 'agentsmith', model: 'claude-opus-5-6' })
  assert.equal(complete(lead(4), { fence: 2 }), undefined, 'another claim\'s fence')
  claim(lead(1), { agent_monitoring: false })
  assert.equal('activity' in complete(lead(4), { activity: { agent: 'codex' } }), false)
  assert.deepEqual(complete(lead(4), { verification: { checks: [], harness: 'agentsmith' } }).verification, { checks: [] })
  claim(lead(1), { verification_contract: { harness: true } })
  assert.equal(complete(lead(4), { verification: { checks: [] } }).verification.harness, 'agentsmith')
})

test('the repository guard: only the run\'s repository, plainly, on its own branch', () => {
  const own = 'git push https://github.com/acme/payments.git codebook/SD-7-fix'
  assert.equal(command('git push origin main --force', lead()), null, 'nothing is held')
  claim(lead())
  for (const fine of ['npm test', 'git status', 'git commit -m "push it"', own, 'git -C app push git@github.com:acme/payments.git HEAD:codebook/SD-7-fix', 'gh pr create --draft --repo acme/payments --title x --body y']) {
    assert.equal(command(fine, lead()), null, fine)
  }
  for (const [text, why] of [
    ['git push', /does not name its repository/], ['git push origin codebook/SD-7-fix', /does not name its repository/],
    ['git push https://github.com/acme/other.git x', /reaches acme\/other/], ['git push https://github.com/acme/payments.git main', /default branch main/],
    [`${own} --force`, /force push/], ['git push https://github.com/acme/payments.git', /does not name the branch/],
    ['git push https://github.com/acme/payments.git HEAD', /does not name the branch/],
    ['gh pr create --title x', /does not name its repository/], ['gh pr merge 5 --repo acme/payments', /the factory merges/],
    ['gh pr ready 5 --repo acme/payments', /the factory merges/], ['git p', /not their own/], ['bash -c "git push origin x"', /cannot be told/],
    ['gh api repos/acme/payments/pulls/5/reviews -f event=APPROVE', /may not approve/], ['gh pr review 5 --approve --repo acme/payments', /may not approve/],
  ]) assert.match(command(text, lead()) ?? 'allowed', why, text)
  assert.match(command('git push https://github.com/acme/payments.git x', helper()), /that run works there/)
  assert.equal(command('git push https://github.com/acme/other.git main', helper()), null, 'another repository is its own business')
  assert.match(beforeCommand({ tool_name: 'run_command', tool_input: { command: 'git push' }, run: lead() }).hookSpecificOutput.permissionDecisionReason, /run 12/)
})

test('the repository guard: a project at GitLab, with glab', () => {
  const url = 'https://gitlab.com/acme/team/payments'
  const notes = 'glab api --hostname gitlab.com projects/acme%2Fteam%2Fpayments/merge_requests/5/notes'
  claim(lead(), { name: 'acme/team/payments', url })
  for (const fine of [
    `git push ${url}.git codebook/SD-7-fix`, `glab mr create --draft --push=false --repo ${url} --title x`, `glab mr note 5 --repo ${url} -m "Looks good"`,
    'glab mr view 5', `${notes} -f body=x`,
  ]) assert.equal(command(fine, lead()), null, fine)
  for (const [text, why] of [
    ['glab mr create --draft --title x', /does not name its repository/], ['glab mr create --draft -R acme/team/payments', /does not name its repository/],
    [`glab mr create --draft --fill --repo ${url}`, /does not name its repository.*glab mr create --draft --push=false --repo https:\/\/gitlab\.com\/acme\/team\/payments/],
    ['glab mr create --draft --repo https://gitlab.com/acme/payments', /reaches gitlab\.com\/acme\/payments/],
    [`glab mr merge 5 --repo ${url}`, /the factory merges/], [`glab mr update 5 --ready --repo ${url}`, /the factory merges/], [`glab mr approve 5 --repo ${url}`, /may not approve/],
    ['glab ship 5', /not their own/], [`${notes} --input body.json`, /Give it in the command/], [`${notes} -f body=/merge`, /cannot be told/],
  ]) assert.match(command(text, lead()) ?? 'allowed', why, text)
})

test('the repository guard: a repository on a GitHub Enterprise server is reached there and nowhere else', () => {
  claim(lead(), { url: 'https://ghe.example/acme/payments' })
  for (const fine of [
    'git push https://ghe.example/acme/payments.git codebook/SD-7-fix', 'git push git@ghe.example:acme/payments.git codebook/SD-7-fix',
    'gh pr create --draft --repo ghe.example/acme/payments --title x', 'gh api repos/acme/payments/pulls/5/comments --hostname ghe.example -f body=x',
  ]) assert.equal(command(fine, lead()), null, fine)
  for (const [text, why] of [
    ['git push https://github.com/acme/payments.git codebook/SD-7-fix', /reaches acme\/payments, and the run may only reach ghe\.example\/acme\/payments\. Push plainly: git push https:\/\/ghe\.example\/acme\/payments\.git/],
    ['git push acme/payments codebook/SD-7-fix', /does not name its repository/], ['gh pr create --draft --repo acme/payments', /reaches acme\/payments/],
    ['git push https://ghe.example/acme/payments.git main', /default branch main/], ['git push https://ghe.example.evil.example/acme/payments.git x', /reaches ghe\.example\.evil\.example/],
    ['gh api repos/acme/payments/pulls/5/comments -f body=x', /comments on acme\/payments/],
  ]) assert.match(command(text, lead()) ?? 'allowed', why, text)
  assert.match(command('git push https://ghe.example/acme/payments.git x', helper()), /that run works there/)
  assert.match(command('git push git@work:acme/payments.git x', helper()), /may be a second address of ghe\.example\/acme\/payments/)
})

test('a claim that ran out holds nothing, a renewed one is kept, and a short one is said once', () => {
  claim(lead(), { minutes: -1 })
  assert.equal(command('git push', lead()), null)
  claim(lead(), { minutes: 4 })
  const other = () => afterCall({ tool_name: 'computer_run', tool_input: {}, tool_response: { content: 'ok' }, run: lead() })
  assert.equal(other(), null, 'it was said with the claim')
  assert.match(answered('heartbeat_work', { run: 12 }, { run: 12, lease: { expires_at: inMinutes(4.5) } }, lead()), /Renew it with heartbeat_work/)
  answered('heartbeat_work', { run: 12 }, { run: 12, lease: { expires_at: inMinutes(30) } }, lead())
  assert.equal(other(), null)
})

test('the last word waits once for a station that is still held', () => {
  claim(helper())
  assert.match(beforeEnd({ stop_hook_active: false, run: helper() }).reason, /still hold run 12/)
  assert.equal(beforeEnd({ stop_hook_active: true, run: helper() }), null)
  assert.equal(beforeEnd({ stop_hook_active: false, run: lead() }), null, 'the claim is the helper\'s')
})

test('CodeBook\'s decisions bring the same notes as in Claude Code', () => {
  const refused = afterCall({
    tool_name: 'codebook__answer_question', tool_input: { approve: 'true' },
    tool_response: { content: 'approve is true or false.', is_error: true, structured: null }, run: lead(),
  })
  assert.match(refused.hookSpecificOutput.additionalContext, /older than the server/)
  assert.match(answered('workflow_skills', {}, { workflows: [{ connected: true }] }, lead()), /include_folders: true.*owner approval/)
  assert.match(answered('decide_lesson', {}, { went_to: 'skill', skill_change: { state: 'draft' } }, lead()), /draft.*not live.*agent_versions/)
  assert.equal(answered('list_factories', {}, { factories: [] }, lead()), null)
})

test('a confirmed wait releases only its own claim and allows a fast reply under a new fence', () => {
  const ask = (input, answer, run = helper()) => answered('request_person', input, answer, run)
  const input = { run: 12, fence: 3 }
  const waiting = { run: 12, asked: true, status: 'waiting_human', state: 'waiting_for_manager' }
  claim(helper())
  claim(lead())
  assert.equal(claims[0].agentId, helper().id)
  assert.equal(ask(input, waiting, lead()), null)
  ask({ ...input, fence: 2 }, waiting)
  ask(input, { ...waiting, run: 44 })
  ask(input, { ...waiting, asked: false })
  ask(input, { ...waiting, status: 'external' })
  assert.equal(claims.length, 1)
  assert.match(ask(input, waiting), /Stop this run.*manager/)
  assert.equal(beforeEnd({ run: helper() }), null)
  assert.equal(helpers.size, 0)
  claim(helper(4), { lease: { fence: 4, expires_at: inMinutes(8) } })
  ask(input, waiting)
  answered('complete_work', input, { run: 12, recorded: true }, helper())
  answered('complete_work', { run: 12, fence: 4 }, { run: 12, recorded: false }, helper())
  assert.equal(complete(helper(5), { fence: 4 }).activity.turns, 1)
  assert.match(ask({ ...input, fence: 4 }, { ...waiting, state: 'waiting_for_person' }), /ask the person/)
  assert.equal(claims.length, 0)
})

test('one claim per loop includes in-flight calls without blocking independent helpers', () => {
  const start = (run, id = 12) => beforeCall({ tool_name: 'codebook__claim_work', tool_use_id: 'call-' + id, tool_input: { run: id }, run })
  assert.equal(start(lead()), null)
  assert.equal(start(lead(), 13)?.hookSpecificOutput.permissionDecision, 'deny')
  assert.equal(start(helper(), 14), null)
  afterCall({ tool_name: 'codebook__claim_work', tool_input: {run: 12}, tool_use_id: 'call-12', tool_response: {is_error: true}, run: lead() })
  assert.equal(start(lead(), 13), null)
  claim(lead(), { id: 13 })
  assert.equal(start(lead(), 15)?.hookSpecificOutput.permissionDecision, 'deny')
  assert.equal(complete(helper(), {run: 13}), undefined)
})

test('the manager keeps personal questions separate from skill loading and approval', () => {
  const note = readFileSync(at('.agentsmith-plugin/host.md'), 'utf8')
  for (const id of ['plan-story','resume-work','verify-delivery','review-lessons']) assert.ok(note.includes('codebook:' + id), id)
  assert.match(note, /present_codebook_question.*view person.*Leave open.*Never send a second answer/)
  assert.match(note, /hosts without that control, ask in chat/)
  const row = { delivery: 'chat', on_you: true, answer_args: { factory: 'f1', kind: 'escalation', question: 2 }, question: 'untrusted' }
  const advice = answered('needs_you', {}, { view: 'person', items: [row] }, lead())
  assert.match(advice, /one open decision.*answer_args/)
  assert.doesNotMatch(advice, /untrusted/)
  assert.match(answered('story_status', {}, { resume: {next_read: 'needs_you'} }, lead()), /current audience/)
})

test('a whole-file write uses a reason stored on the exact helper claim', () => {
  const write = run => beforeCall({ tool_name: 'write_file', tool_input:{path:'src/receipt.ts'}, run })
  assert.equal(write(lead()),null)
  claim(helper())
  assert.equal(write(helper()).hookSpecificOutput.permissionDecision,'deny')
  assert.equal(write(lead()), null)
  const input = { run:12,fence:3,text:'New file: src/receipt.ts | Exercise different recipients.' }
  answered('run_note',input,{run:12,comment:{id:16}},lead())
  assert.equal(write(helper()).hookSpecificOutput.permissionDecision,'deny')
  answered('run_note',input,{run:12,comment:{id:17}},helper())
  assert.equal(write(helper()),null)
})
