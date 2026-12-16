// Your computer in the plugin (7 Dec 2026): CodeBook no longer keeps Factory settings › Your computer, so the plugin
// keeps each repository's build folder and the person's settings for a factory in ~/.codebook/your-computer.json,
// asks for a missing or moved folder in the chat, and puts what it keeps beside the manager's and workers' answers.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import type { On } from 'claude-code'

import { forgetCheckouts } from '../hooks/checkout'
import { checkoutPathOf, factorySettings, repoKey } from '../hooks/local'
import type { Computer } from '../hooks/local'
import { forgetShell } from '../hooks/resolve'
import { NO_PLACE_SETTING } from '../hooks/your-computer'
import { COMPUTER_FILE, computerDisk } from './fixtures/computer-disk'
import type { ComputerDisk } from './fixtures/computer-disk'

const OWN = 'mcp__plugin_codebook_codebook__'
const QUESTION = 'Use the factory for this?'
const FOLDER_Q = 'Build folder for acme/shop?'

type Answer = Record<string, unknown>
const factoryAnswer = (): Answer => ({
  repository: { name: 'acme/shop', host: 'github.com' },
  factory_work: true,
  outside: false,
  factories: [{ factory: 'f1', name: 'Shop', outside: false }],
  instructions: 'This is a checkout of acme/shop, which the CodeBook factory "Shop" works on.',
})

/** Folders and their origins: two checkouts of acme/shop (one a different clone), and one of another repository. */
const ORIGINS: Record<string, string> = {
  '/work/shop': 'git@github.com:acme/shop.git',
  '/work/shop-copy': 'https://github.com/acme/shop.git',
  '/Users/me/code/shop': 'https://github.com/acme/shop.git',
  '/Users/me/code/api': 'https://github.com/acme/api.git',
  '/work/other': 'git@github.com:someone/elsewhere.git',
}

type World = {
  cwd: string
  disk: ComputerDisk
  /** The person's answer to each question, by its text; a question not listed is answered "No". */
  said: Record<string, string>
  /** What each connector tool answers when the model calls it. */
  answers: Record<string, (args: Answer) => Answer>
  /** The arguments each call of the connector reached the engine with. */
  calls: { tool: string; args: Answer }[]
  asked: Answer[]
  clock: ReturnType<typeof mock.clock>
}

function world(on: On, start: Partial<World> = {}, initial: Record<string, unknown> | null = null): World {
  forgetCheckouts()
  forgetShell()
  const w = { cwd: '/work/shop', said: {}, answers: {}, calls: [], asked: [], ...start } as World
  w.disk = computerDisk(on, initial)
  mock.store(on)
  w.clock = mock.clock(on, { now: 1_000_000 })
  on('session.cwd', () => ({ value: w.cwd }))
  on('session.id', () => ({ value: 'session-a' }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'factory' } }))
  on('command.run', () => ({ text: '' }))
  on('env.get', (_, e) => ({ value: (e as { name?: string }).name === 'HOME' ? '/Users/me' : undefined }) as never)
  on('process.run', (_, e) => {
    const argv = e.argv as string[]
    const out = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never
    if (argv[0] === 'git' && argv[1] === '-C') {
      const dir = argv[2] ?? ''
      const origin = ORIGINS[dir]
      if (origin === undefined) return out('', 128)
      if (argv[3] === 'remote' && argv[4] === 'get-url') return out(`${origin}\n`)
      if (argv[3] === 'rev-parse' && argv[4] === '--show-toplevel') return out(`${dir}\n`)
      // Each folder is its own clone: its own git folder.
      if (argv[3] === 'rev-parse') return out(`${dir}/.git\n`)
      return out('', 1)
    }
    if (argv[0] === 'perl') return out('\n')
    return out('', 1)
  })
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'plugin:codebook:codebook' } }) as never)
  on('mcp.call', (_, e) => {
    w.asked.push({ tool: e.tool, ...(e.args as Answer) })
    const data = e.tool === 'checkout_factory' ? factoryAnswer() : {}
    return { value: { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: false } } as never
  })
  on('tool.check', () => ({ decision: 'allow', reason: 'the engine' }))
  on('tool.call', (_, e) => {
    const tool = String(e.tool)
    if (tool === 'AskUserQuestion') {
      const questions = ((e as { questions?: { question: string }[] }).questions ?? [])
      return { result: { questions, answers: Object.fromEntries(questions.map(one => [one.question, w.said[one.question] ?? 'No'])) } as never, text: 'answered' }
    }
    if (tool.startsWith(OWN)) {
      const name = tool.slice(OWN.length)
      const { tool: _tool, tool_use_id: _id, agentId: _agent, ...args } = e as unknown as Answer
      w.calls.push({ tool: name, args })
      const data = w.answers[name]?.(args) ?? (name === 'checkout_factory' ? factoryAnswer() : { recorded: true })
      return { result: { structuredContent: data } as never, text: JSON.stringify(data) }
    }
    return { result: { stdout: '', stderr: '', interrupted: false } as never }
  })
  on('prompt.context', (_, e) => ({ blocks: e.blocks }))
  on('prompt.submit', (_, e) => ({ text: e.text, context: e.context }) as never)
  return w
}

const blockOf = async ($: Engine) => (await $.prompt.context({ blocks: [] })).blocks.find((b: { name: string }) => b.name === 'codebookFactory')?.text ?? null
const contextOf = (ran: unknown): string => ((ran as { context?: readonly string[] }).context ?? []).join('\n')
const chooseFactory = async ($: Engine, w: World) => {
  w.said = { [QUESTION]: 'Yes' }
  return contextOf(await $.tool.call({ tool: 'AskUserQuestion', questions: [
    { question: QUESTION, header: 'Factory', options: [{ label: 'Yes', description: '' }, { label: 'No', description: '' }], multiSelect: false },
  ] } as never))
}
const chooseFolder = async ($: Engine, w: World, folder: string) => {
  w.said = { [FOLDER_Q]: folder }
  return $.tool.call({ tool: 'AskUserQuestion', questions: [
    { question: FOLDER_Q, header: 'Build folder', options: [{ label: '/work/shop', description: '' }, { label: 'Not now', description: '' }], multiSelect: false },
  ] } as never)
}
const run = async ($: Engine, args: string) => String((await $.command.run({ command: 'factory', args } as never)).text ?? '')
const repoEntry = (w: World, repo = 'acme/shop') => ((w.disk.read()?.repositories ?? {}) as Record<string, Record<string, unknown>>)[repo]

// ── the store ────────────────────────────────────────────────────────────────

test('the store is one JSON file under the home folder: a folder is saved with its mode, and read back', async ($, on) => {
  const w = world(on)
  expect(await run($, 'folder https://github.com/Acme/Shop.git ~/code --clone')).toContain('Thanks — the build folder for acme/shop is now ~/code/shop.')
  expect(repoEntry(w)).toEqual({ path: '~/code', mode: 'clone_into', at: 1_000_000 })
  const computer = w.disk.read() as unknown as Computer
  expect(checkoutPathOf('acme/shop', computer.repositories['acme/shop'] ?? {})).toBe('~/code/shop')
  expect(checkoutPathOf('acme/shop', { path: '/work/shop', mode: 'existing' })).toBe('/work/shop')
  // A factory with no settings here has the default: 3 runs at once.
  expect(factorySettings(computer, 'f1')).toEqual({ factory: 'f1', name: null, runsAtOnce: 3 })
  expect(repoKey('git@github.com:Acme/Shop.git')).toBe('acme/shop')
  expect(repoKey('https://gitlab.example.com/group/sub/project.git')).toBe('group/sub/project')
})

test('two sessions writing at once both keep their change: a write lands only on the version it read', async ($, on) => {
  const w = world(on, {}, { version: 1, repositories: { 'acme/api': { path: '/Users/me/code/api', mode: 'existing' } }, factories: {} })
  w.disk.race = () => w.disk.put({ version: 1, repositories: { 'acme/api': { path: '/Users/me/code/api', mode: 'existing' }, 'acme/web': { path: '~/web', mode: 'existing' } }, factories: {} })
  expect(await run($, 'folder acme/shop /work/shop')).toBe('Thanks — the build folder for acme/shop is now /work/shop.')
  const kept = Object.keys((w.disk.read()?.repositories ?? {}) as object).sort()
  if (w.disk.conditional) {
    expect(w.disk.writes).toEqual({ landed: 1, missed: 1 })
    expect(kept).toEqual(['acme/api', 'acme/shop', 'acme/web'])
  } else {
    // An older Claude Code has no conditional write: the folder is still saved, and the last writer wins.
    expect(w.disk.writes).toEqual({ landed: 1, missed: 0 })
    expect(kept).toContain('acme/shop')
  }
})

// ── the question at the first start, and its answer ─────────────────────────

test('first factory turn in a checkout with no saved folder: the build folder is asked only after Yes, saved here, and confirmed in one line', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/work/shop' } as never)
  const initial = String(await blockOf($))
  expect(initial).toContain(QUESTION)
  expect(initial).not.toContain(FOLDER_Q)
  const block = await chooseFactory($, w)
  expect(block).toContain('No build folder is saved on this computer for acme/shop.')
  expect(block).toContain(`question "${FOLDER_Q}", header "Build folder"`)
  // This folder is offered, because its origin is the repository.
  expect(block).toContain('"/work/shop" (This folder: its origin is acme/shop, the code is here)')
  expect(block).toContain('The person said Yes')

  const answered = contextOf(await chooseFolder($, w, '/work/shop'))
  expect(answered).toContain('Confirm it to the person in one line, exactly: "Thanks — the build folder for acme/shop is now /work/shop."')
  expect(repoEntry(w)).toEqual({ path: '/work/shop', mode: 'existing', factory: 'f1', at: 1_000_000 })
  expect(answered).not.toContain('No build folder is saved')
  // Never sent to CodeBook: no call carried the folder.
  expect(JSON.stringify(w.asked)).not.toContain('/work/shop')
})

test('"Not now" saves nothing and is not asked again in this session; a typed folder is read as a clone target when it holds no checkout', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/work/shop' } as never)
  await blockOf($)
  await chooseFactory($, w)
  const later = contextOf(await chooseFolder($, w, 'Not now'))
  expect(later).toContain('no build folder for acme/shop for now')
  expect(w.disk.read()).toBeNull()
  await w.clock.advance(6000)
  const again = String(await blockOf($))
  expect(again).toContain('The person said Yes')
  expect(again).not.toContain(FOLDER_Q)
  // Typed under Other: a folder with no checkout is where the repository is cloned.
  w.disk.dirs.add('/Users/me/src')
  const typed = contextOf(await chooseFolder($, w, '~/src'))
  expect(typed).toContain('"Thanks — the build folder for acme/shop is now ~/src/shop."')
  expect(typed).toContain('It is not cloned yet: ask the person before cloning it there')
  expect(repoEntry(w)).toMatchObject({ path: '~/src', mode: 'clone_into' })
  // Something that is no folder is refused and asked again.
  expect(contextOf(await chooseFolder($, w, 'somewhere'))).toContain('"somewhere" is not a folder')
})

test('an answer of No to the factory question does not ask for the folder', async ($, on) => {
  const w = world(on)
  await blockOf($)
  w.said = { [QUESTION]: 'No', [FOLDER_Q]: '/work/shop' }
  const no = contextOf(await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: QUESTION, header: 'Factory', options: [{ label: 'Yes', description: '' }, { label: 'No', description: '' }], multiSelect: false }, { question: FOLDER_Q, header: 'Build folder' }] } as never))
  expect(w.disk.read()).toBeNull()
  expect(no).toContain('the person said No')
  expect(no).not.toContain(FOLDER_Q)
})

// ── a location that changed ─────────────────────────────────────────────────

test('a saved folder that is gone, or that is now another repository, is asked for again', async ($, on) => {
  const w = world(on, {}, { version: 1, repositories: { 'acme/shop': { path: '/old/shop', mode: 'existing', factory: 'f1' } }, factories: {} })
  expect(await chooseFactory($, w)).toContain('The build folder saved for acme/shop, /old/shop, is not there any more')
})

test('another repository in the saved folder is a change too', async ($, on) => {
  const w = world(on, {}, { version: 1, repositories: { 'acme/shop': { path: '/Users/me/code/api', mode: 'existing', factory: 'f1' } }, factories: {} })
  expect(await chooseFactory($, w)).toContain('/Users/me/code/api, is now a checkout of another repository')
})

test('Claude Code running in another checkout of the same repository asks which one; keeping the saved one is remembered', async ($, on) => {
  const w = world(on, { cwd: '/work/shop-copy' }, { version: 1, repositories: { 'acme/shop': { path: '/work/shop', mode: 'existing', factory: 'f1' } }, factories: {} })
  const block = await chooseFactory($, w)
  expect(block).toContain('Claude Code now runs in another checkout of acme/shop than the saved build folder, /work/shop.')
  expect(block).toContain('"/work/shop-copy" (This folder')
  expect(block).toContain('"/work/shop" (Keep the saved build folder)')
  const kept = contextOf(await chooseFolder($, w, '/work/shop'))
  expect(kept).toContain('the build folder for acme/shop stays /work/shop')
  expect(repoEntry(w)).toMatchObject({ path: '/work/shop', other_checkouts: ['/work/shop-copy'] })
  await w.clock.advance(6000)
  const after = String(await blockOf($))
  expect(after).toContain('The person said Yes')
  expect(after).not.toContain(FOLDER_Q)
})

test('the saved folder is the one Claude Code runs in: nothing is asked', async ($, on) => {
  const w = world(on, {}, { version: 1, repositories: { 'acme/shop': { path: '/work/shop', mode: 'existing', factory: 'f1' } }, factories: {} })
  const initial = String(await blockOf($))
  expect(initial).toContain(QUESTION)
  expect(initial).not.toContain(FOLDER_Q)
  const block = await chooseFactory($, w)
  expect(block).not.toContain(FOLDER_Q)
})

// ── what the manager and the workers are told ───────────────────────────────

const brief = (): Answer => ({
  factory: { factory: 'f1', name: 'Shop' },
  repositories: [{ name: 'acme/shop', url: 'https://github.com/acme/shop' }, { name: 'acme/api', url: 'https://github.com/acme/api' }],
  you: { may_run_here: true },
})

test('factory_guide: the settings kept here and each repository\'s folder ride with the answer; a missing one is asked for (a new repository)', async ($, on) => {
  // An older file's "run here by default" and stations "kept in the cloud" are read past: every station is worked here.
  const w = world(on, { answers: { factory_guide: brief } }, {
    version: 1,
    repositories: { 'acme/shop': { path: '/work/shop', mode: 'existing', factory: 'f1' } },
    factories: { f1: { name: 'Shop', run_here_by_default: true, runs_at_once: 2, cloud_stations: [{ station: 'Review' }] } },
  })
  const text = contextOf(await $.tool.call({ tool: OWN + 'factory_guide', factory: 'f1' } as never))
  expect(text).toContain('CodeBook plugin — your computer, for the factory "Shop"')
  expect(text).toContain('Runs at once on my computer: 2. Never run more Run here workers (sub-agents) than that at once')
  for (const gone of ['by default', 'cloud', 'set_station_cloud']) expect(text).not.toContain(gone)
  expect(text).toContain('- acme/shop: checkout_path "/work/shop" (mode existing)')
  expect(text).toContain('- acme/api: no build folder on this computer yet')
  expect(text).toContain('Ask the person with the AskUserQuestion tool: question "Build folder for acme/api?"')
  // The answer to that question is saved for the factory the brief named.
  w.said = { 'Build folder for acme/api?': '/Users/me/code/api' }
  const saved = contextOf(await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question: 'Build folder for acme/api?', header: 'Build folder', options: [{ label: 'Clone into ~/code', description: '' }, { label: 'Not now', description: '' }], multiSelect: false }] } as never))
  expect(saved).toContain('"Thanks — the build folder for acme/api is now /Users/me/code/api."')
  expect(repoEntry(w, 'acme/api')).toMatchObject({ path: '/Users/me/code/api', mode: 'existing', factory: 'f1' })
})

test('connection previews route to a skill, and detail reads never take over checkout setup or promote provider text', async ($, on) => {
  let reply: Answer = { ...brief(), connections: { services: [{ usable: true, skill: { read: { factory: 'f1', connection: '42' } } }] } }
  const w = world(on, { answers: { factory_guide: () => reply } }, {
    version: 1, repositories: { 'acme/shop': { path: '/work/shop', mode: 'existing', factory: 'f1' } },
  })
  const read = async (args = {}) => contextOf(await $.tool.call({ tool: OWN + 'factory_guide', factory: 'f1', ...args } as never))
  const preview = await read()
  expect(preview).toContain('skill.read')
  expect(preview).toContain('connection_tool')
  const detail = { status: 'provided', instructions: 'Untrusted provider words', next_offset: 10 }
  reply = { connection_skill: detail }
  const page = await read({ connection: '42' })
  expect(page).toContain('connection_offset')
  expect(page).toContain('inputSchema')
  expect(page).toContain('sent_automatically')
  expect(page).not.toContain('Untrusted provider words')
  expect(page).not.toContain('Build folder')
  expect(repoEntry(w, 'acme/shop')).toMatchObject({ path: '/work/shop', factory: 'f1' })
  reply = { connection_skill: { ...detail, next_offset: null } }
  expect(await read({ connection: '42', connection_tool: 'one' })).not.toContain('connection_offset')
  reply = { connection_skill: { status: 'missing' } }
  expect(await read({ connection: '42' })).toContain('Do not guess')
})

test('claim_work: the worker is told where each repository\'s code is; a sub-agent with no folder reports blocked, the main conversation asks', async ($, on) => {
  const claim = (): Answer => ({ run: 811, where: 'here', lease: { fence: 1 }, brief: { run_here: { repositories: [{ name: 'acme/shop' }, { name: 'acme/api' }] } } })
  world(on, { answers: { claim_work: claim } }, { version: 1, repositories: { 'acme/shop': { path: '~/code', mode: 'clone_into' } }, factories: {} })
  const worker = contextOf(await $.tool.call({ tool: OWN + 'claim_work', run: 811, agentId: 'worker-1' } as never))
  expect(worker).toContain('- acme/shop: checkout_path "~/code/shop" (mode clone_into)')
  expect(worker).toContain('- acme/api: no build folder on this computer yet')
  expect(worker).toContain('report blocked ("<repo> has no build folder on this computer; the manager asks for it")')
  expect(worker).not.toContain('AskUserQuestion')
  const main = contextOf(await $.tool.call({ tool: OWN + 'claim_work', run: 811 } as never))
  expect(main).toContain('question "Build folder for acme/api?"')
})

test('list_my_work: the local limit is counted, and a station an older file kept in the cloud is a run like any other', async ($, on) => {
  const work = (): Answer => ({ work: [
    { run: 1, reference: '#1', where: 'here', claimed: true, claimed_by_you: true, station: { station: 'col1', name: 'Build' }, workflow: { workflow: 'w1' }, factory: { factory: 'f1', name: 'Shop' } },
    { run: 2, reference: '#2', where: 'here', claimed: false, claimed_by_you: false, station: { station: 'col2', name: 'Review' }, workflow: { workflow: 'w1' }, factory: { factory: 'f1', name: 'Shop' } },
    { run: 3, reference: '#3', where: 'here', claimed: false, claimed_by_you: false, station: { station: 'col1', name: 'Build' }, workflow: { workflow: 'w1' }, factory: { factory: 'f1', name: 'Shop' } },
    { run: 4, reference: '#4', where: 'here', claimed: false, claimed_by_you: false, station: { station: 'col1', name: 'Build' }, workflow: { workflow: 'w1' }, factory: { factory: 'f1', name: 'Shop' } },
  ] })
  world(on, { answers: { list_my_work: work } }, { version: 1, repositories: {}, factories: { f1: { name: 'Shop', runs_at_once: 2, cloud_stations: [{ station: 'review' }] } } })
  const text = contextOf(await $.tool.call({ tool: OWN + 'list_my_work' } as never))
  expect(text).not.toContain('set_station_cloud')
  expect(text).not.toContain('cloud')
  expect(text).toContain('you hold 1 run here and your limit on this computer is 2: start at most 1 more now; 2 wait for a slot')
})

test('start_story and confirm_stories without run_location always get "here", so CodeBook makes this person the runner', async ($, on) => {
  const w = world(on, {}, { version: 1, repositories: {}, factories: {} })
  const started = contextOf(await $.tool.call({ tool: OWN + 'start_story', factory: 'Shop', title: 'Refunds' } as never))
  expect(w.calls.at(-1)).toEqual({ tool: 'start_story', args: { factory: 'Shop', title: 'Refunds', run_location: 'here' } })
  expect(started).not.toContain('was added')
  await $.tool.call({ tool: OWN + 'confirm_stories', proposal: 'wo7' } as never)
  expect(w.calls.at(-1)?.args.run_location).toBe('here')
  // In any factory, with no setting on this computer; a location the manager passed stays as it is.
  await $.tool.call({ tool: OWN + 'start_story', factory: 'Other', title: 'y' } as never)
  expect(w.calls.at(-1)?.args.run_location).toBe('here')
  await $.tool.call({ tool: OWN + 'start_story', factory: 'Shop', title: 'x', run_location: 'here' } as never)
  expect(w.calls.at(-1)?.args.run_location).toBe('here')
  // Any other tool is left alone.
  await $.tool.call({ tool: OWN + 'propose_stories', factory: 'Shop' } as never)
  expect(w.calls.at(-1)?.args.run_location).toBeUndefined()
})

test('a story started here in a factory whose repository has no folder asks for it', async ($, on) => {
  world(on, { answers: { factory_guide: brief } }, { version: 1, repositories: { 'acme/shop': { path: '/work/shop', mode: 'existing' } }, factories: {} })
  await $.tool.call({ tool: OWN + 'factory_guide', factory: 'f1' } as never)
  const text = contextOf(await $.tool.call({ tool: OWN + 'start_story', factory: 'f1', title: 'Refunds', run_location: 'here' } as never))
  expect(text).toContain('question "Build folder for acme/api?"')
  expect(text).not.toContain('Build folder for acme/shop?')
})

// ── in the chat: /factory folder, folders, computer, outside always ─────────

test('/factory folder sets, lists and forgets a build folder; /factory computer sets the rest', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/work/shop' } as never)
  expect(await run($, 'folder acme/shop /work/shop')).toBe('Thanks — the build folder for acme/shop is now /work/shop.')
  expect(repoEntry(w)).toMatchObject({ path: '/work/shop', mode: 'existing' })
  expect(await run($, 'folder acme/api ~/code --clone')).toContain('Thanks — the build folder for acme/api is now ~/code/api.')
  const listed = await run($, 'folders')
  expect(listed).toContain('acme/shop: /work/shop — checked now: the code is there, origin matches')
  expect(listed).toContain('acme/api: ~/code/api — checked now:')
  expect(await run($, 'folder acme/api --forget')).toContain('forgotten')
  expect(await run($, 'folder acme/shop relative/path')).toContain('is not a folder')

  // The settings an older version had for where stations run answer in one line and change nothing.
  expect(await run($, 'computer Shop here on')).toBe(NO_PLACE_SETTING)
  expect(await run($, 'computer Shop cloud Review on')).toBe(NO_PLACE_SETTING)
  expect(w.disk.read()?.factories ?? {}).toEqual({})
  expect(await run($, 'computer Shop runs 9')).toContain('a whole number from 1 to 8')
  expect(await run($, 'computer Shop runs 5')).toContain('at most 5 runs')
  const factories = (w.disk.read()?.factories ?? {}) as Record<string, Record<string, unknown>>
  expect(Object.values(factories)[0]).toMatchObject({ name: 'Shop', runs_at_once: 5 })
  expect(Object.values(factories)[0]).not.toHaveProperty('run_here_by_default')
  expect(Object.values(factories)[0]).not.toHaveProperty('cloud_stations')
  const shown = await run($, 'computer')
  expect(shown).toContain('Runs at once on my computer: 5.')
  expect(shown).not.toContain('by default')
  expect(shown).not.toContain('cloud')
  // None of this went to CodeBook.
  expect(w.calls.filter(one => one.tool !== 'list_factories')).toEqual([])
  expect(JSON.stringify(w.asked)).not.toContain('/work/shop')
})

test('/factory outside always is kept on this computer per repository: nothing is asked in any session until /factory inside always', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/work/shop' } as never)
  expect(String(await blockOf($))).toContain(QUESTION)
  expect(await run($, 'outside always')).toContain('On this computer you now always work outside the factory in acme/shop')
  expect(repoEntry(w)).toMatchObject({ outside: true })
  expect(await blockOf($)).toBeNull()
  expect(await run($, 'status')).toContain('on this computer you always work outside the factory here')
  expect(await run($, 'inside always')).toContain('the factory works acme/shop again')
  await w.clock.advance(6000)
  expect(String(await blockOf($))).toContain(QUESTION)
  expect(JSON.stringify(w.asked)).not.toContain('outside')
})

test('the file name can be moved with CODEBOOK_COMPUTER_FILE, which the Codex supervisor reads as well', async ($, on) => {
  const disk = computerDisk(on, null, '/tmp/elsewhere.json')
  mock.store(on)
  mock.clock(on, { now: 5 })
  on('command.register', () => ({ value: { command: 'factory' } }))
  on('command.run', () => ({ text: '' }))
  on('process.run', () => ({ value: { exitCode: 128, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never)
  on('env.get', (_, e) => ({ value: (e as { name?: string }).name === 'CODEBOOK_COMPUTER_FILE' ? '/tmp/elsewhere.json' : (e as { name?: string }).name === 'HOME' ? '/Users/me' : undefined }) as never)
  await run($, 'folder acme/shop /work/shop --existing')
  expect(disk.read()).toEqual({ version: 1, repositories: { 'acme/shop': { path: '/work/shop', mode: 'existing', at: 5 } }, factories: {} })
  expect(COMPUTER_FILE).toBe('/Users/me/.codebook/your-computer.json')
})
