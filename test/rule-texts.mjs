// The manager decides, and tests run locally: the texts a model reads must carry CodeBook's rule sentences word for
// word, and must not tell the manager to ask a person how to deliver the work.
//
// `claude plugin test` loads code files only, so these checks are a plain Node script:
//
//   node --test test/rule-texts.mjs
//
// RULES below are the sentences CodeBook's server says to every assistant (bookbaghq/codebook-app,
// components/kanban/app/service/managerGuide.js: DECIDES, ASK_WHEN_BLOCKED, ASK_ONLY, GOES_ALONE, LOCAL_TESTING, FINISH_WITHOUT,
// MANAGER_LOCAL_TESTING, MANAGER_FINISH_WITHOUT, SETTINGS_ON, SETTINGS_OFF, SETTINGS_RULE, BACKLOG_LOOK, SELF_FIX_PARK,
// RULES_FIRST, DONE_AGREED). Since 7 Dec 2026 (proofs out) NO_RECIPE, PROOF_REUSE and SETTINGS_TOGGLE are gone, and
// SETTINGS_RULE no longer names a routine-proof authority.
// (SELF_FIX there is SELF_FIX_MANAGER here.) Change one here only together with that file.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { proposalGuidance } from '../skills/factory-manager/scripts/proposal-guidance.mjs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerKnowledgeContractTests } from './knowledge-contract.mjs'
import { passingTestFile } from './support/passing-test-file.mjs'

const cases = []
const test = (name, run) => cases.push({ name, run })
registerKnowledgeContractTests(test)

export const RULES = {
  DECIDES: "You decide how the work gets delivered. Say what you decided in one line, and never ask the person about it: whether to split a story, the order stories merge in, which story a fix belongs in, which agent or model works a station within its saved settings, and whether to retry a failed run within its saved limits. To change a saved station assignment or setting, propose the exact change and wait for the person’s answer.",
  ASK_WHEN_BLOCKED: "When work needs a decision or information only the person can provide, ask the question in this conversation even if the blocker has no matching action. Use their reply to continue that work. Get explicit approval for decisions involving spending money, touching production data, deleting things, secrets and keys, a real outside account that no stand-in can replace, and a merge where the factory keeps a person's station.",
  // ASK_ONLY as bookbaghq/codebook-app#669 (7 Dec 2026) left it: no reserved sign-off any more.
  ASK_ONLY: "Ask the owner (ask_person) before a call that changes a saved factory, workflow or station setting, spends, touches production data, deletes, or uses secrets or a real outside account: such a call answers OWNER_APPROVAL_REQUIRED with the exact proposed_action to ask with, and the owner's yes runs it. Also ask for a merge where the factory keeps a person's station. Everything else about delivering the work you decide and do yourself.",
  NEW_STORIES: 'New stories follow the factory\'s own setting for how far you go alone. Where it says to ask, show the person each new story and ask "proceed?" before it starts. Where it lets you, confirm the stories you wrote yourself, say so in one line, and start the next ready story when one finishes.',
  GOES_ALONE: {
    suggest: { name: 'Ask before every new story', rule: 'Before a new story starts, show it to the person with its acceptance criteria and ask "proceed?". Start it only after their yes.', next: 'When a story finishes, say which story is ready next and ask "proceed?".' },
    full: { name: 'Any story it wrote', rule: 'Confirm the stories you wrote yourself, in any work order, and say so in one line. For a story a person wrote, show it and ask "proceed?" first.', next: 'When a story finishes, start the next ready story yourself, up to the factory\'s limits, and keep going until nothing is ready.' },
  },
  LOCAL_TESTING: [
    'Test on a local copy of the app that you build yourself. Never test against production.',
    'Build and start the app from your checkout, on free ports, with a throwaway database.',
    'Seed it, and create your own test accounts and organisations there.',
    'Use stand-ins for sign-in and for outside services.',
    'Ask a person only for a real outside account that no stand-in can replace, and offer to skip that one check.',
    'When you are done, stop the app and throw the local database away.',
  ],
  FINISH_WITHOUT: [
    'If the story can be finished with a stand-in, a recorded response or a contract test, finish it that way.',
    'Write on the card what was not checked.',
    'A story waits for a person only when nothing else can finish it. Then say in one sentence what only the person can give.',
  ],
  MANAGER_LOCAL_TESTING: 'Tests run on a local copy of the app, never on production. The station\'s agent builds it from the checkout, starts it on free ports with a throwaway database, seeds it, and creates its own test accounts and organisations there, with stand-ins for sign-in and outside services.',
  MANAGER_FINISH_WITHOUT: 'Before a story waits for a person, try the local route first. If it can be finished with a stand-in, a recorded response or a contract test, have it finished that way, with what was not checked written on the card. A story that still waits says in one sentence what only the person can give.',
  SELF_FIX_WORKER: "When a tool of CodeBook or of the plugin fails in a way that is not the story's fault, write a `run_note` with the tool, the exact error text and what you were doing, and finish what you can another way; do not report the station blocked for that alone. The manager files the problem as a fix story with `found_while`, says so in one line, and carries on. Never put a token, a key or a person's private data in the note.",
  SELF_FIX_MANAGER: "When a worker's run_note, or your own tool call, shows a tool of CodeBook or of the plugin failing in a way that is not the story's fault, file the fix story in the factory that owns it with `propose_stories` and `found_while`, say so in one line, and carry on. A problem in the plugin itself is filed against bookbaghq/codebook-plugin's factory. Confirm and start the fix only where that factory's level lets you. Never put a token, a key or a person's private data in the fix story.",
  SELF_FIX_PARK: 'Give found_while the story it was found on, the tool, its exact error text and the tool\'s repository: the same error twice is one fix story with a count, and with no factory of the person working that repository nothing is filed and the card says why. Park only the story that truly cannot move without the fix (found_while.waits), and say what it waits for.',
  MEMORY_READ: 'Read manager_brief.memory before anything else: its standing notes are what the owner already decided about how this factory works, so follow them and never ask the person what they already answer.',
  // 12 Dec 2026: the website calls manager memory "factory notes"; the tool keeps its name.
  MEMORY_SAVE: 'When the owner states a decision or a preference about how the factory works, save it as a factory note with save_manager_memory { standing: true } without being asked, and say so in one line.',
  STATION_RULES: ["A question about how to deliver the work goes to the factory's manager, never to the owner: decide what the story leaves open yourself and say what you decided in a run_note.","Bring the manager any blocker the station cannot resolve. The person decides on spending money, touching production data, deleting things, secrets and keys, a real outside account that no stand-in can replace, and a merge where the factory keeps a person's station.","Follow factory_rules for policies, approvals and evidence. Read the instructions from connected services to learn where to send work and how to read its results."],
  SETTINGS_ON: 'You may change any setting the owner can, after their yes: call the tool; when it answers OWNER_APPROVAL_REQUIRED, ask_person with its proposed_action, and their yes runs it.',
  SETTINGS_OFF: 'You may change any setting the owner can, after their yes: call the tool; when it answers OWNER_APPROVAL_REQUIRED, ask_person with its proposed_action, and their yes runs it.',
  SETTINGS_RULE: 'A factory\'s settings change only after the owner\'s yes to the exact call (ask_person with proposed_action, then answer_question approve: true).',
  BACKLOG_LOOK: 'After each finished story, look at the Backlog too. Start the stories that are ready, as the factory\'s setting for new stories allows, and tell the person which ones are parked and on what.',
  // Owner decisions of 7 Dec 2026 (proofs out, team columns): the manager asks for the rules first, and a story's
  // criteria are business terms the developer tests itself; the manager routes what it reports.
  RULES_FIRST: 'Rules first: before the story writer writes a story, ask the person what they want and the rules the work must keep (what is in and out of scope, constraints, anything they insist on), one question at a time, and wait for their answers. Put the answers on the story. Ask about what they want, never about how it gets delivered.',
  DONE_AGREED: 'Done is agreed before work starts: the story writer writes each story\'s acceptance criteria in business terms. The developer builds to them and tests its own work; when it finishes it tells you, and you decide where the story goes next from the workflow: a QA station, a person\'s station, Done or another station. A workflow with no QA station is not held to a second test.',
}
/** The fixed list, as ASK_WHEN_BLOCKED names its six things. */
const SIX = ['spending money', 'touching production data', 'deleting things', 'secrets and keys', 'a real outside account that no stand-in can replace', 'a merge where the factory keeps a person\'s station']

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

const carries = (text, name, sentences) => {
  for (const sentence of [sentences].flat()) assert.ok(text.includes(sentence), `${name} does not carry: ${sentence}`)
}

test('the list in these checks is the protected decisions of ASK_WHEN_BLOCKED, in its order', () => {
  let from = 0
  for (const thing of SIX) {
    const at = RULES.ASK_WHEN_BLOCKED.indexOf(thing, from)
    assert.ok(at >= from, `ASK_WHEN_BLOCKED does not name "${thing}" in order`)
    from = at + thing.length
  }
})

test('the manager skill: it decides how the work gets delivered and says so in one line (Q1)', () => {
  carries(skill, 'The manager skill', RULES.DECIDES)
  for (const how of ['Split.', 'Order.', 'A fix.', 'Agent and model.', 'Retry.']) assert.ok(skill.includes(how), `no "${how}" under how each is decided`)
  assert.ok(skill.includes('After two retries for the same cause, stop retrying and say in one line what blocks it'))
})

test('the manager skill: the server still wins where the two differ', () => {
  assert.ok(skill.includes('Where this file and they ever differ, they win'))
  assert.ok(skill.includes('Where `manager_brief.rules` words one differently, the server wins.'))
})

test('the manager skill: nothing tells it to ask a person about a split, an order, a fix, an agent, a model or a retry', () => {
  const gone = [
    'Delegate, never decide',
    'Never decide it for them',
    'Should #29 wait for #26',
    'ask whether one should wait',
    'Never retry in a loop by yourself',
    'and offer `start_card`',
    'always at least whether the scope',
    'tell the person: Factory settings → Proof runs',
    'pass `new: true` only when they say',
    'Which?"',
    'OK to use',
    'I\'d split it',
  ]
  for (const old of gone) assert.ok(!skill.includes(old), `The manager skill still says: ${old}`)
  // Every sentence that speaks of asking about delivery must be one that forbids it.
  const topic = /\b(split|merge order|goes first|should wait|whether to retry|retry (?:a|it|the)|which model|which agent)\b/i
  const asks = /\b(ask|asks|asking|asked)\b/i
  const forbids = /\b(never ask|never asks|never asked|do not ask|not ask|not asked)\b/i
  // Allowed besides: "asks a person only for the six things".
  const allowed = /\basks? (?:a|the) person only for\b/
  let seen = 0
  for (const whole of skill.split(/(?<=[.?!]"?)\s+/)) {
    const sentence = whole.replace(/\bthe person asks\b/gi, '')   // the person asking the manager is not the manager asking
    if (!asks.test(sentence) || !topic.test(sentence)) continue
    seen++
    assert.ok(forbids.test(sentence) || allowed.test(sentence), `The manager skill asks about delivery: ${sentence}`)
  }
  assert.ok(seen >= 3, 'the check found no sentence about asking: it is reading the skill wrongly')
})

test('protected decisions still require approval on every surface (Q3)', () => {
  carries(skill, 'The manager skill', RULES.ASK_WHEN_BLOCKED)
  for (const [name, text] of [['The factory-worker agent', worker], ['The README', readme]]) {
    const list = SIX.slice(0, 5).join(', ')
    assert.ok(text.includes(list), `${name} does not name the six things in ASK_WHEN_BLOCKED's words and order: ${list}`)
    assert.ok(text.includes(SIX[5]), `${name} does not name: ${SIX[5]}`)
  }
  // The skill explains each of the six under its own name.
  for (const thing of SIX) assert.ok(skill.includes(`${thing[0].toUpperCase()}${thing.slice(1)}.`), `The manager skill does not explain: ${thing}`)
})

test('the manager skill: new stories and the next story follow the factory\'s setting (Q2)', () => {
  carries(skill, 'The manager skill', RULES.NEW_STORIES)
  for (const [level, said] of Object.entries(RULES.GOES_ALONE)) {
    assert.ok(skill.includes(`${said.name} (\`${level}\``), `the level ${level} is not named "${said.name}"`)
    carries(skill, `The manager skill, level ${level}`, [said.rule, said.next])
  }
  for (const part of ['`manager_brief.goes_alone`', '`{ level, name, alone, rule, next }`', '`confirm_stories { proposal, decided_by: "manager" }`', 'only the proposal’s own `goes_alone.may_confirm_yourself` set to literal `true` grants manager confirmation']) assert.ok(skill.includes(part), `the skill does not say: ${part}`)
  for (const where of ['`list_my_work { factory }`', '`manager_brief.proposals`', '`factory_board { factory, backlog_offset: 0 }`']) assert.ok(skill.includes(where), `it does not look in ${where}`)
  for (const limit of ['"Runs at once on my computer"', '`parallel.cards_at_once`', 'rule 7']) assert.ok(skill.includes(limit), `the limit ${limit} is not named`)
})

test('tests run on a local copy the worker builds, seeds and creates accounts in itself, never production (Q4)', () => {
  carries(worker, 'The factory-worker agent', RULES.LOCAL_TESTING)
  carries(skill, 'The manager skill', RULES.MANAGER_LOCAL_TESTING)
  for (const step of ['Build from your worktree', 'Free ports.', 'A throwaway database.', 'Seed it, and create the accounts there.', 'Stand-ins for what is outside.']) assert.ok(worker.includes(step), `the worker has no step: ${step}`)
  for (const never of ['never the person\'s checkout, their running app, their ports or their database', 'Never copy the person\'s `.env`']) assert.ok(worker.includes(never), `the worker does not say: ${never}`)
  assert.ok(skill.includes('never the person\'s checkout, running app, ports or database'))
  assert.ok(!worker.includes('When only a person can decide (unclear requirement'), 'the worker still stops for a choice the brief leaves open')
  assert.ok(worker.includes('When the brief leaves something open, decide it.'))
})

// One owner question path (#391): CodeBook (#615) has no review_* tools, approval cards or decision modes any more.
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

test('a story is finished with a stand-in, and the card says what was not checked (Q6)', () => {
  carries(skill, 'The manager skill', RULES.MANAGER_FINISH_WITHOUT)
  carries(worker, 'The factory-worker agent', RULES.FINISH_WITHOUT)
  assert.ok(worker.includes('"Not checked:"'))
})

test('the factory\'s settings change only where its switch lets the manager, after the person\'s yes (Q9)', () => {
  carries(skill, 'The manager skill', [RULES.SETTINGS_RULE, RULES.SETTINGS_ON, RULES.SETTINGS_OFF])
  for (const part of ['`manager_brief.settings`', '`{ manager_rules, manager_may_change, switch, rule, where, now, change_with?, never }`', '`manager_may_change: true`', '`manager_may_change: false`',
    '`change_factory_setting { factory, setting, value, reason }`', '`send_to_evalbook`', '`merge_mode`', '`set_agent_rules`', '`allow confirm_stories(decided_by=manager)`', '`pending: true`', '`manager_brief.settings.manager_may_change`']) {
    assert.ok(skill.includes(part), `the skill does not say: ${part}`)
  }
  // The server's principle no longer forbids changing a setting outright: neither does the skill.
  for (const old of ['change a setting', 'Controls; you never do']) assert.ok(!skill.includes(old), `The manager skill still says: ${old}`)
  for (const current of ['ask_person { question, proposed_action }', 'answer_question { approve }',
    'that action is not retried']) assert.ok(skill.includes(current), current)
  assert.ok(!skill.includes('In `off` mode the owner changes settings on the website.'))
  assert.ok(readme.includes('`change_factory_setting`'))
})

test('the manager skill carries ASK_ONLY word for word, with no reserved sign-off', () => {
  carries(plain(readFileSync(join(root, 'skills/factory-manager/SKILL.md'), 'utf8')), 'The manager skill', RULES.ASK_ONLY)
  assert.ok(!RULES.ASK_ONLY.includes('sign-off'))
  // Since 7 Dec 2026 there is no milestone check: a milestone is done on the manager's judgement.
  assert.ok(skill.includes('A milestone is done when you judge all its stories done.'))
  assert.ok(!skill.includes('When a milestone check cannot run'))
})

// bookbaghq/codebook-app#669 (7 Dec 2026): Controls became Pause plus the manager agent's rules. Nothing the plugin
// ships, or the Codex supervisor sends, names a removed tool, input or setting.
const REMOVED = ['preview_criterion_signoff', 'approve_criterion_signoff', 'settle_criterion_signoff', 'reserved: "sign_off"',
  'check_cannot_run', 'milestone_reruns', 'agent_approval_delivery', 'merge_outside_pull_requests', 'board_only',
  'manager_recovery', 'expected_policy', 'planner_autonomy', 'approved_order', 'low_risk', 'reduce_autonomy', 'autonomy level',
  'Agent approval requests in chat', 'human sign-off', 'owner step',
  // Proofs out (7 Dec 2026): CodeBook has no proof runs, recipes, proof hosts, focused checks or milestone checks.
  'request_proof', 'proof_result', 'proof_checks', 'local_proofs', 'claim_proof', 'approve_proof_definition',
  'preview_proof_definition', 'authorize_proof_host', 'request_proof_device_approval', 'run_recipe_change',
  'withdraw_recipe_change', 'set_station_proof_required', 'request_hosted_http_criterion',
  'request_milestone_browser_proof', 'link_milestone_browser_receipt', 'decide_milestone_check',
  'proof_hosts', 'proof_container_', '/factory prove']
test('no shipped file names a tool, input or setting CodeBook removed', () => {
  const shipped = (dir) => readdirSync(join(root, dir), { recursive: true }).map(String)
    .filter((name) => /\.(md|ts|tsx|mjs|py|json)$/.test(name)).map((name) => join(dir, name))
  for (const file of ['README.md', 'AGENTS.md', ...shipped('skills'), ...shipped('agents'), ...shipped('hooks'), ...shipped('scripts'), ...shipped('docs'), ...shipped('types')]) {
    const text = readFileSync(join(root, file), 'utf8')
    for (const gone of REMOVED) assert.ok(!text.includes(gone), `${file} still names ${gone}`)
  }
})

test('the skill and the worker carry the self-fixing sentence: a tool problem becomes a fix story and the session keeps working (Q12)', () => {
  carries(skill, 'The manager skill', RULES.SELF_FIX_MANAGER)
  carries(worker, 'The factory-worker agent', RULES.SELF_FIX_WORKER)
  assert.ok(skill.includes('`found_while`') && worker.includes('`found_while`'))
})

test('the manager skill carries the park sentence right after the self-fixing one, as the server joins them (#128)', () => {
  carries(skill, 'The manager skill', `${RULES.SELF_FIX_MANAGER} ${RULES.SELF_FIX_PARK}`)
})

test('rules first: the manager asks for what the person wants and its rules before the story writer writes (7 Dec 2026)', () => {
  carries(skill, 'The manager skill', RULES.RULES_FIRST)
  const entry = plain(readFileSync(join(root, 'skills/factory-manager/SKILL.md'), 'utf8'))
  const section = entry.slice(entry.indexOf('## 2. Plan only the work that is new'), entry.indexOf('## 3.'))
  assert.ok(section.includes(RULES.RULES_FIRST), 'section 2 does not carry RULES_FIRST')
  assert.ok(section.indexOf(RULES.RULES_FIRST) < section.indexOf("the factory's story writer"), 'RULES_FIRST does not come before the story writer step')
  const planning = plain(readFileSync(join(root, 'skills/factory-manager/references/story-planning.md'), 'utf8'))
  assert.ok(planning.includes(`Step 0. ${RULES.RULES_FIRST}`), 'story planning has no step 0 with RULES_FIRST')
  assert.ok(planning.indexOf(RULES.RULES_FIRST) < planning.indexOf('The factory has a story writer'), 'step 0 does not come first')
})

test('done is agreed: business-terms criteria, the developer tests its own work, the manager routes (7 Dec 2026)', () => {
  carries(skill, 'The manager skill', RULES.DONE_AGREED)
  const planning = plain(readFileSync(join(root, 'skills/factory-manager/references/story-planning.md'), 'utf8'))
  carries(planning, 'Story planning', RULES.DONE_AGREED)
  for (const [name, text] of [['The manager skill', skill], ['The factory-worker agent', worker]]) {
    for (const old of ['marks a criterion met only from a verified run', '[{ text, evidence, spec }]', 'Before you ask for a proof', 'retry_of', 'milestone check\'s job'])
      assert.ok(!text.includes(old), `${name} still says: ${old}`)
  }
  assert.ok(worker.includes('`[{ text }]`'), 'the story-writing station does not write criteria as text')
  assert.ok(worker.includes('complete_work'), 'the worker does not report to the manager through complete_work')
})

test('a code station writes its plan as tasks right after declare_work and ticks them; tasks are never proof (#421)', () => {
  const tools = worker.slice(0, worker.indexOf('Use the manager\'s compact task handoff'))
  assert.ok(tools.includes('`run_note`, `run_artifact`, `run_tasks`, `request_person`'), 'run_tasks is not among the connector tools')
  assert.ok(worker.includes('`run_artifact`, `run_tasks`, `request_person` and `complete_work`. Without it'), 'run_tasks is not in the fence list')
  assert.ok(worker.includes('`run_note`, `run_artifact` and `run_tasks` renew it too'), 'run_tasks does not renew the lease')
  const code = worker.slice(worker.indexOf('Code stations'), worker.indexOf('Never merge, mark a pull request ready'))
  const declare = code.indexOf('`declare_work`, go on without it.)'), plan = code.indexOf('`run_tasks { run, fence, plan: [...] }`')
  const work = code.indexOf('Do exactly what the station and the story ask'), tests = code.indexOf('Test your own work against each acceptance criterion')
  assert.ok(declare > -1 && plan > declare && plan < work && work < tests, 'the plan is not written right after declare_work and before any code change')
  for (const part of [
    'before you change any code',
    'three to eight short steps in the order you will do them',
    '`run_tasks { run, fence, done: [...] }`',
    'in batches after a group of steps, not one call per file',
    'On a retry or send-back, call it again with the new full plan, reusing the exact titles of steps that still apply: ticked steps stay and no second list appears.',
    'Before you report, every task is ticked or left out of the plan.',
    'Tasks are your own working plan, not the acceptance criteria and not proof',
    'ticked tasks are never a reason to report pass. Pass, fail or blocked rests on testing against the criteria',
    'If an older CodeBook has no `run_tasks`, go on without it, as with `declare_work`.',
  ]) assert.ok(code.includes(part), `the code station item does not say: ${part}`)
  // Helpers and associate managers' helpers do not plan: the lead owns the run and its fence.
  const helper = worker.slice(worker.indexOf('Helper mode'), worker.indexOf('Associate manager.'))
  assert.ok(!helper.includes('run_tasks'), 'helper mode asks a helper to plan with run_tasks')
})

test('team columns: the associate manager delegates to its helpers by skill and completes the run itself (7 Dec 2026)', () => {
  const crew = plain(readFileSync(join(root, 'skills/factory-manager/references/crew-stations.md'), 'utf8'))
  for (const part of ['associate manager', 'helpers', '`qa-reviewer`', '`code-reviewer`', '`test-writer`', 'Helpers work only what the associate manager hands them', '`complete_work` once with the column\'s outcome']) {
    assert.ok(crew.includes(part), `team columns do not say: ${part}`)
  }
  for (const part of ['Helper mode', 'Associate manager.', '`qa-reviewer`', 'complete the station\'s run yourself']) {
    assert.ok(worker.includes(part), `the factory-worker agent does not say: ${part}`)
  }
  assert.ok(!worker.includes('Crew member mode.'), 'the worker still has the old crew member mode heading')
})

test('factory-manager skill and factory-worker agent carry the server memory sentences word for word', () => {
  carries(skill, 'The manager skill', [RULES.MEMORY_READ, RULES.MEMORY_SAVE])
  carries(worker, 'The factory-worker agent', RULES.STATION_RULES)
  assert.ok(worker.includes('`standing_decisions`') && skill.includes('`standing_decisions`'))
})

test('after each finished story the manager looks at the Backlog and says what is parked (Q11)', () => {
  carries(skill, 'The manager skill', RULES.BACKLOG_LOOK)
  for (const part of ['`manager_brief.backlog`', '`{ stories: [{ story, title, workflow, proposal?, ready, parked_on, start_with? }], ready, parked, say }`', '`start_with`', '`parked_on`', 'No `backlog` in the brief (an older CodeBook)']) {
    assert.ok(skill.includes(part), `the skill does not say: ${part}`)
  }
  assert.ok(readme.includes('tells you which ones are parked and on what'))
})

test('the README tells the owner the same rules', () => {
  for (const said of ['never asks you about it: whether to split a story, the order stories merge in, which story a fix belongs in, which agent or model works a station within its saved settings, and whether to retry a failed run within its saved limits', 'the server wins', ...Object.values(RULES.GOES_ALONE).map((l) => l.name)]) {
    assert.ok(readme.includes(said), `The README does not say: ${said}`)
  }
})

test('factory continuation checks active work and proposed backlog', () => {
  const skill = plain(readFileSync(join(root, 'skills/factory-manager/SKILL.md'), 'utf8'))
  const next = plain(readFileSync(join(root, 'skills/factory-manager/references/next-story.md'), 'utf8'))
  assert.match(skill, /After each finished story, inspect queued runs, open proposals and the separate proposed stories drawer/)
  assert.match(skill, /Do not start another session's work or duplicate a run/)
  assert.match(next, /manager_brief \{ factory, backlog_offset: backlog.next_offset \}.*same workflow scope/)
  assert.match(next, /Continue until `backlog.next_offset` is null/)
  assert.match(next, /A configured station named Backlog holds stories already on the board/)
  assert.match(next, /the stories it waits for, a paused work order/)
  assert.match(next, /the person's "proceed\?"/)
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

test('legacy approval metadata preserves ask-first fallback', () => {
  assert.match(guidanceFor('propose_stories', proposed({ may_confirm_yourself: true })), /decided_by: "manager"/)
  for (const route of [{ may_confirm_yourself: false }, {}, undefined, { level: 'full', alone: true }, { may_confirm_yourself: 'true' }]) {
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
  for (const relative of ['agents/factory-worker.md','skills/factory-manager/references/review-and-recovery.md','skills/factory-manager/references/station-dispatch.md']) {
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
const REMOVED_TOOLS = ['manager_chats', 'read_manager_chat', 'search_manager_chats', 'message_manager_chat', 'open_sub_manager',
  'stop_manager_chat', 'archive_manager_chat', 'raise_manager_ceiling', 'delete_manager_chat', 'ask_agent',
  'read_agent_conversations', 'set_station_cloud', 'set_station_model', 'plan_work_order', 'connect_factory_harness']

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
