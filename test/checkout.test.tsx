import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'

import type { On } from 'claude-code'

import { contextText, forgetLoaded } from '../hooks/phases/load'
import { forgetRepositories } from '../hooks/phases/repository'
import { remoteOf } from '../hooks/shared/asking.mjs'
import { readCommand } from '../hooks/guard/guard'
import { WELCOME } from '../hooks/phases/setup'
import { DATA_NOW, STORE_DATA } from '../hooks/pane/factory'
import { forgetShell } from '../hooks/guard/resolve'
import { isComputerFile, plainPath } from './fixtures/computer-disk'

const OWN = 'mcp__plugin_codebook_codebook__'
const INSTRUCTIONS = 'This is a checkout of acme/shop, which the CodeBook factory "Shop" works on (workflow "Delivery").\n\nWhat to do here:\n- A request that changes code becomes a story first.'

type Answer = Record<string, unknown>
const factoryAnswer = (extra: Answer = {}): Answer => ({
  repository: { name: 'acme/shop', host: 'github.com' },
  factory_work: true,
  outside: false,
  factories: [{ factory: 'f1', name: 'Shop', outside: false }],
  instructions: INSTRUCTIONS,
  message: 'acme/shop is worked by the CodeBook factory "Shop".',
  ...extra,
})
const noFactory = (name: string): Answer => ({ repository: { name, host: 'github.com' }, factory_work: false, outside: false, factories: [], instructions: null, message: `No CodeBook factory of yours works on ${name}. Work as usual.` })

/** The folders of this world: a factory's checkout (its origin holds a token, as some do), another repository, and a folder with no git. */
const ORIGINS: Record<string, string> = {
  '/work/shop': 'https://x-access-token:ghp_secret123@github.com/Acme/Shop.git',
  '/work/shop/src': 'https://x-access-token:ghp_secret123@github.com/Acme/Shop.git',
  '/work/other': 'git@github.com:someone/elsewhere.git',
}
const TOPS: Record<string, string> = { '/work/shop/src': '/work/shop' }

type World = {
  cwd: string
  session: string
  answers: (args: Answer) => Answer | Promise<Answer>
  connected: boolean
  asked: Answer[]
  gitRuns: string[][]
  ran: string[]
  clock: ReturnType<typeof mock.clock>
  below: 'allow' | 'ask' | 'deny'
  /** What the person picks (or types under Other) in an AskUserQuestion dialog; null dismisses it. */
  said: string | null
  /** What a connector call of the model's answers instead of the usual, and the calls as they went out. */
  reply: (tool: string, args: Answer) => Answer | null
  sent: { tool: string; args: Answer }[]
  /** The note that stands in place of an answer Claude Code saved instead of handing it over. */
  large?: (tool: string, args: Answer) => string
  toasts: string[]
}

function world(on: On, start: Partial<World> = {}, kept: Record<string, unknown> = { [STORE_DATA]: DATA_NOW }): World {
  forgetRepositories()
  forgetLoaded()
  forgetShell()
  const w = { cwd: '/work/shop', session: 'session-a', answers: (args: Answer) => (String(args.repository).toLowerCase() === 'acme/shop' ? factoryAnswer() : noFactory(String(args.repository))), connected: true, asked: [], gitRuns: [], ran: [], below: 'allow', said: 'Yes', reply: () => null, sent: [], toasts: [], ...start } as World
  mock.store(on, kept)
  on('ui.toast', (_, e) => { w.toasts.push(String((e as { text?: unknown }).text)); return { value: undefined } as never })
  w.clock = mock.clock(on, { now: 1_000_000 })
  on('session.cwd', () => ({ value: w.cwd }))
  on('session.id', () => ({ value: w.session }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'factory' } }))
  on('command.run', () => ({ text: '' }))
  on('env.get', (_, e) => ({ value: (e as { name?: string }).name === 'HOME' ? '/Users/me' : undefined }) as never)
  on('process.run', (_, e) => {
    const argv = e.argv as string[]
    const out = (stdout: string, exitCode = 0) => ({ value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never
    if (argv[0] === 'git' && argv[1] === '-C') {
      w.gitRuns.push(argv)
      const dir = argv[2] ?? ''
      const origin = ORIGINS[dir]
      if (origin === undefined) return out('', 128)
      if (argv[3] === 'remote' && argv[4] === 'get-url') return out(`${origin}\n`)
      if (argv[3] === 'rev-parse' && argv[4] === '--show-toplevel') return out(`${TOPS[dir] ?? dir}\n`)
      if (argv[3] === 'rev-parse') return out(`${dir}\n`)
      if (argv[3] === 'remote') return out('origin\n')
      return out('', 1)
    }
    if (argv[0] === 'perl') return out('\n')
    return out('', 1)
  })
  on('mcp.connect', () => ({ value: w.connected ? { isConnected: true, server: 'plugin:codebook:codebook' } : { isConnected: false, reason: 'auth', message: 'needs sign-in' } }) as never)
  on('mcp.call', async (_, e) => {
    if (e.tool !== 'checkout_factory') return { value: { content: [{ type: 'text', text: '{}' }], structuredContent: {}, isError: false } } as never
    w.asked.push(e.args as Answer)
    const data = await w.answers(e.args as Answer)
    return { value: { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: false } } as never
  })
  on('tool.check', () => ({ decision: w.below, reason: 'the engine' }))
  on('tool.call', (_, e) => {
    const tool = String(e.tool)
    if (tool === 'Bash') {
      w.ran.push(String((e as { command?: unknown }).command))
      return { result: { stdout: '', stderr: '', interrupted: false } as never }
    }
    // The person's answer in the AskUserQuestion dialog (w.said); a dismissed dialog is the engine's refusal.
    if (tool === 'AskUserQuestion') {
      const questions = ((e as { questions?: { question: string }[] }).questions ?? [])
      if (w.said === null) return { deny: 'The user dismissed the question.' }
      return { result: { questions, answers: Object.fromEntries(questions.map(one => [one.question, w.said])) } as never, text: `answered ${w.said}` }
    }
    const { tool: _tool, agentId: _agent, tool_use_id: _id, ...args } = e as unknown as Answer
    if (tool.startsWith(OWN)) w.sent.push({ tool: tool.slice(OWN.length), args })
    if (w.large) return { result: {} as never, text: w.large(tool.slice(OWN.length), args) }
    const data = w.reply(tool.slice(OWN.length), args) ?? (tool === OWN + 'claim_work' ? { run: 811, where: 'here', lease: { fence: 1 }, brief: { run_here: { repository: { name: 'acme/shop' } } } }
      : tool === OWN + 'checkout_factory' ? factoryAnswer()
        : { recorded: true, run: 811 })
    return { result: { structuredContent: data } as never, text: JSON.stringify(data) }
  })
  on('prompt.context', (_, e) => ({ blocks: e.blocks }))
  on('prompt.submit', (_, e) => ({ text: e.text, context: e.context }) as never)
  return w
}

const blockOf = async ($: Engine) => (await $.prompt.context({ blocks: [{ name: 'currentDate', text: 'today' }] })).blocks.find((b: { name: string }) => b.name === 'codebookFactory')?.text ?? null
const noteOf = async ($: Engine, text = 'add a refund button') => ((await $.prompt.submit({ text } as never)) as { context?: string[] }).context ?? []
const check = async ($: Engine, command: string) => $.tool.check({ tool: 'Bash', input: { command } } as never)

const QUESTION = 'Use the factory for this?'
const YES_LINE = 'The person said Yes: this job goes through the factory. At the next new coding job, ask "Use the factory for this?" again.'
const NO_NOTE = 'CodeBook: the person said No: this job works as usual, not through the factory. At the next new coding job, ask "Use the factory for this?" again.'
const MANAGER = 'In this session you are that factory\'s manager for every request that changes code'
/** The model asks with AskUserQuestion, as the note words it, and the person answers `said` (null dismisses it). */
const ask = async ($: Engine, w: World, said: string | null, question = QUESTION) => {
  w.said = said
  const options = [{ label: 'Yes', description: 'Run this job through the factory: story, proceed?, stations' }, { label: 'No', description: 'Work as usual for this job' }]
  return (await $.tool.call({ tool: 'AskUserQuestion', questions: [{ question, header: 'Factory', options, multiSelect: false }] } as never)) as { deny?: string; context?: readonly string[] }
}
const status = async ($: Engine) => String((await $.command.run({ command: 'factory', args: 'status' } as never)).text ?? '')

test('an origin is read as a host and a name, whatever its spelling, and never keeps a user name or a token', async () => {
  expect(remoteOf('https://github.com/Acme/Shop.git')).toEqual({ host: 'github.com', name: 'Acme/Shop' })
  expect(remoteOf('https://x-access-token:ghp_secret123@github.com/Acme/Shop.git')).toEqual({ host: 'github.com', name: 'Acme/Shop' })
  expect(remoteOf('git@github.com:acme/shop.git')).toEqual({ host: 'github.com', name: 'acme/shop' })
  expect(remoteOf('ssh://git@git.example.com:2222/group/sub/project')).toEqual({ host: 'git.example.com', name: 'group/sub/project' })
  expect(remoteOf('git@ssh.github.com:acme/shop.git')).toEqual({ host: 'github.com', name: 'acme/shop' })
  expect(remoteOf('ssh://git@ssh.github.com:443/acme/shop.git')).toEqual({ host: 'github.com', name: 'acme/shop' })
  for (const bad of ['/Users/me/code/shop', '../shop', 'file:///tmp/shop/x', 'origin', '', 'https://github.com/acme/../shop', 'https://evil.example#@github.com/acme/shop']) expect(remoteOf(bad)).toBeNull()
})

test('gh pr merge is read like a push and a pull request: where it runs and the repository it names', async () => {
  expect(readCommand('gh pr merge 12 --squash')?.merges).toEqual([{ cwd: null, repo: null }])
  expect(readCommand('cd /work/shop && gh pr merge 12 -R acme/shop')?.merges).toEqual([{ cwd: '/work/shop', repo: 'acme/shop' }])
  expect(readCommand('git push origin main')?.merges).toEqual([])
  expect(readCommand('git merge main && npm test')?.merges).toEqual([])
  expect(readCommand('sh -c "gh pr merge 12"')).toBeNull()
})

test('the initial prompt holds back manager instructions and the lookup sends only host and name', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/work/shop' } as never)
  const text = await blockOf($)
  expect(text).toContain('this folder (/work/shop) is a checkout of acme/shop, which the CodeBook factory "Shop" works on')
  // With no answer yet the note asks "Use the factory for this?" first; the manager's skill is for a Yes (or nobody to ask).
  expect(text).toContain(`Ask the person with the AskUserQuestion tool: question "${QUESTION}"`)
  expect(text).toContain('use the codebook:factory-manager skill')
  expect(text).not.toContain(INSTRUCTIONS)
  expect(text).toContain('/factory outside')
  // Asked once, by host and name: not the address git holds (it carries a token here) and not the folder.
  expect(w.asked).toEqual([{ repository: 'Acme/Shop', host: 'github.com' }])
  expect(JSON.stringify(w.asked)).not.toContain('ghp_secret123')
  expect(JSON.stringify(w.asked)).not.toContain('/work')
  // The first prompt carries nothing more, and nothing is asked again: the answer is kept.
  expect(await noteOf($)).toEqual([])
  expect(await noteOf($, 'and a test for it')).toEqual([])
  expect(w.asked.length).toBe(1)
})

test('only Yes adds the standing-decisions line in a factory checkout, and none elsewhere', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/work/shop' } as never)
  expect(await blockOf($)).not.toContain('Standing decisions:')
  expect((await ask($, w, 'Yes')).context?.[0]).toContain('Standing decisions: factory_guide carries them in factory_guide.memory.')
  w.cwd = '/tmp/notes'
  expect(await blockOf($)).toBeNull()
})

test('a folder inside the checkout is the same checkout', async ($, on) => {
  const w = world(on, { cwd: '/work/shop/src' })
  expect(await blockOf($)).toContain('this folder (/work/shop) is a checkout of acme/shop')
  expect(w.asked.length).toBe(1)
})

test('in any other folder nothing is added and nothing is asked of the person: another repository, and a folder with no git at all', async ($, on) => {
  const w = world(on, { cwd: '/work/other', answers: () => noFactory('someone/elsewhere') })
  await $.session.start({ cwd: '/work/other' } as never)
  expect(await blockOf($)).toBeNull()
  expect(await noteOf($)).toEqual([])
  expect((await check($, 'git push origin main')).decision).toBe('allow')
  expect((await check($, 'gh pr merge 3')).decision).toBe('allow')
  expect(w.asked).toEqual([{ repository: 'someone/elsewhere', host: 'github.com' }])

  w.cwd = '/tmp/notes'
  w.asked.length = 0
  expect(await blockOf($)).toBeNull()
  expect(await noteOf($)).toEqual([])
  expect((await check($, 'git push')).decision).toBe('allow')
  expect(w.asked).toEqual([])   // not a checkout: CodeBook is not asked at all
})

test('signed out, nothing is added, nothing fails, and CodeBook is not tried again on every prompt', async ($, on) => {
  const w = world(on, { connected: false })
  await $.session.start({ cwd: '/work/shop' } as never)
  expect(await blockOf($)).toBeNull()
  expect(await noteOf($)).toEqual([])
  expect(await noteOf($, 'again')).toEqual([])
  expect((await check($, 'git push origin main')).decision).toBe('allow')
  expect(w.asked).toEqual([])
  // Signed in later: after a few minutes the next prompt learns it and carries the note.
  w.connected = true
  await w.clock.advance(6 * 60 * 1000)
  const late = await noteOf($, 'now signed in')
  expect(late.length).toBe(1)
  expect(late[0]).toContain(QUESTION)
})

test('offline, a prompt waits two seconds at most, once, and goes on with nothing added', async ($, on) => {
  let release: (answer: Answer) => void = () => {}
  const w = world(on, { answers: () => new Promise<Answer>(resolve => { release = resolve }) })
  const waiting = noteOf($)
  await w.clock.advance(2000)
  expect(await waiting).toEqual([])
  // The answer arrives after all: the next prompt carries the note, once.
  release(factoryAnswer())
  await w.clock.advance(1)
  const next = await noteOf($, 'second prompt')
  expect(next.length).toBe(1)
  expect(next[0]).toContain('codebook:factory-manager')
  expect(await noteOf($, 'third prompt')).toEqual([])
  expect(w.asked.length).toBe(1)
})

test('moving to another folder says the factory\'s rules no longer apply, once; coming back gives the note again', async ($, on) => {
  const w = world(on, { answers: args => (args.repository === 'Acme/Shop' ? factoryAnswer() : noFactory(String(args.repository))) })
  expect(await blockOf($)).toContain('acme/shop')
  w.cwd = '/work/other'
  const left = await noteOf($, 'now this one')
  expect(left).toEqual(['CodeBook: this session is no longer working in the factory\'s checkout of acme/shop (another folder, or the person works outside the factory there now). The factory manager\'s instructions do not apply here: work as usual.'])
  expect(await noteOf($, 'still here')).toEqual([])
  w.cwd = '/work/shop'
  await w.clock.advance(61 * 1000)
  const back = await noteOf($, 'back again')
  expect(back.length).toBe(1)
  expect(back[0]).toContain(QUESTION)
})

test('outside a station\'s run, a push, a pull request and a merge in the checkout are put to the person; everything else runs as the engine decides', async ($, on) => {
  const w = world(on)
  await blockOf($)
  for (const command of ['git push origin main', 'git push', 'gh pr create --draft --title x', 'gh pr merge 12 --squash', 'git add -A && git commit -m x && git push -u origin fix/a', 'cd /work/shop && gh pr merge 4']) {
    const verdict = await check($, command)
    expect(verdict.decision).toBe('ask')
    expect(verdict.reason).toContain('acme/shop is worked by the factory "Shop"')
    expect(verdict.reason).toContain('Allow it to do this yourself, this once')
    expect(verdict.reason).toContain('/factory outside')
  }
  expect((await check($, 'gh pr merge 12')).reason).toContain('this gh pr merge does not come from one of its stations\' runs')
  for (const command of ['git status', 'npm test', 'git commit -m "push the button later"', 'git log --oneline', 'gh pr view 12', 'gh pr list', 'git -C /work/other push origin main', 'cd /work/other && gh pr create --title x']) {
    expect((await check($, command)).decision).toBe('allow')
  }
  // What cannot be read is asked about too, never guessed.
  expect((await check($, 'sh -c "git push origin main"')).decision).toBe('ask')
  // The engine's own refusal stands, and its own question becomes ours only where ours applies.
  w.below = 'deny'
  expect((await check($, 'git push origin main')).decision).toBe('deny')
  w.below = 'ask'
  expect((await check($, 'git status')).reason).toBe('the engine')
  expect((await check($, 'git push')).reason).toContain('worked by the factory')
})

test('manager merge keeps the ask', async ($, on) => {
  world(on)
  await $.tool.call({ tool: OWN + 'claim_work', run: 811, agentId: 'worker' } as never)
  const verdict = await check($, 'gh pr merge 12 --squash')
  expect(verdict.decision).toBe('ask')
  expect(verdict.reason).toContain('Allow it to do this yourself, this once')
})

test('from another folder, a push into the factory\'s checkout is asked about as well', async ($, on) => {
  world(on, { cwd: '/work/other', answers: args => (args.repository === 'Acme/Shop' ? factoryAnswer() : noFactory(String(args.repository))) })
  expect((await check($, 'git -C /work/shop push origin main')).decision).toBe('ask')
  expect((await check($, 'cd /work/shop && gh pr create --title x')).decision).toBe('ask')
  expect((await check($, 'git push origin main')).decision).toBe('allow')
})

test('while a station\'s run is held the question is not asked: its pushes are the station\'s own', async ($, on) => {
  world(on)
  await blockOf($)
  expect((await check($, 'git push origin codebook/57')).decision).toBe('ask')
  await $.tool.call({ tool: OWN + 'claim_work', run: 811 } as never)
  expect((await check($, 'git push origin codebook/57')).decision).toBe('allow')
  expect((await check($, 'gh pr create --draft')).decision).toBe('allow')
  await $.tool.call({ tool: OWN + 'complete_work', run: 811, fence: 1, outcome: 'pass', summary: 'ok' } as never)
  expect((await check($, 'git push origin codebook/57')).decision).toBe('ask')
})

test('/factory outside turns the factory off for this session only, and /factory inside turns it back on', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/work/shop' } as never)
  await blockOf($)
  const off = await $.command.run({ command: 'factory', args: 'outside' } as never)
  expect(off.text).toContain('For this session you work outside the factory "Shop" in acme/shop')
  expect((await check($, 'git push origin main')).decision).toBe('allow')
  expect((await noteOf($))[0]).toContain('no longer working in the factory\'s checkout of acme/shop')
  expect(await blockOf($)).toBeNull()
  // Another session in the same folder is still inside the factory.
  w.session = 'session-b'
  expect((await check($, 'git push origin main')).decision).toBe('ask')
  w.session = 'session-a'
  const on2 = await $.command.run({ command: 'factory', args: 'inside' } as never)
  expect(on2.text).toBe('This session works through the factory "Shop" in acme/shop again: this job goes through the factory, and the next new job asks "Use the factory for this?".')
  expect((await check($, 'git push origin main')).decision).toBe('ask')
  // Back inside counts as Yes for the job at hand: the manager's note, and the question again at the next new job.
  const back = (await noteOf($, 'back inside'))[0]
  expect(back).toContain(INSTRUCTIONS)
  expect(back).toContain('The person said Yes: this job goes through the factory.')
  // In a folder no factory works on there is nothing to turn off.
  w.cwd = '/tmp/notes'
  expect((await $.command.run({ command: 'factory', args: 'outside' } as never)).text).toContain('not a git checkout with an origin')
})

test('the person\'s own "I work outside the factory here", kept on this computer, is respected: nothing is added and nothing is asked', async ($, on) => {
  const w = world(on)
  // Kept on this computer (hooks/computer/local.ts), never asked of CodeBook: /factory outside always wrote it.
  const file: { text: string | null } = { text: JSON.stringify({ version: 1, repositories: { 'acme/shop': { outside: true } }, factories: {} }) }
  on('fs.read', (_, e) => (isComputerFile(e) && file.text !== null ? { value: file.text } : { deny: 'ENOENT' }) as never)
  expect(await blockOf($)).toBeNull()
  expect(await noteOf($)).toEqual([])
  expect((await check($, 'git push origin main')).decision).toBe('allow')
  expect((await $.command.run({ command: 'factory', args: 'outside' } as never)).text).toContain('You already always work outside the factory in acme/shop on this computer')
  // No "Use the factory for this?" either: the note never asks it here, and an answer to it changes nothing.
  const answered = await ask($, w, 'Yes')
  expect(answered.context ?? []).toEqual([])
  expect(await blockOf($)).toBeNull()
  expect(await noteOf($, 'after a Yes')).toEqual([])
  expect((await check($, 'git push origin main')).decision).toBe('allow')
  expect(await status($)).toContain('on this computer you always work outside the factory here')
  expect(JSON.stringify(w.asked)).not.toContain('outside')
})

test('a repository that leaves the factory is seen within a minute, and an answer that does not come leaves what was known', async ($, on) => {
  const w = world(on)
  expect(await blockOf($)).toContain('acme/shop')
  expect((await check($, 'git push origin main')).decision).toBe('ask')
  // The repository is taken out of the factory on the website. Within the minute nothing is asked again.
  w.answers = () => factoryAnswer({ factory_work: false, factories: [], instructions: null })
  await w.clock.advance(30 * 1000)
  expect((await check($, 'git push origin main')).decision).toBe('ask')
  expect(w.asked.length).toBe(1)
  await w.clock.advance(31 * 1000)
  expect((await check($, 'git push origin main')).decision).toBe('allow')
  expect(w.asked.length).toBe(2)
  expect((await noteOf($, 'after the switch'))[0]).toContain('no longer working in the factory\'s checkout')
  // Back in the factory, but CodeBook does not answer: after a second the session goes on with what it knew (no factory).
  w.answers = () => new Promise<Answer>(() => {})
  await w.clock.advance(61 * 1000)
  const waiting = check($, 'git push origin main')
  await w.clock.advance(1000)
  expect((await waiting).decision).toBe('allow')
})

test('a session that starts asks again at once, so a change made a moment ago is known by its first prompt', async ($, on) => {
  const w = world(on)
  expect(await blockOf($)).toContain('acme/shop')
  // Seconds later the repository leaves the factory on the website, and the person opens a new session in the same folder.
  w.answers = () => factoryAnswer({ factory_work: false, factories: [], instructions: null })
  await w.clock.advance(5000)
  w.session = 'session-b'
  await $.session.start({ cwd: '/work/shop' } as never)
  expect(await blockOf($)).toBeNull()
  expect((await check($, 'git push origin main')).decision).toBe('allow')
  expect(w.asked.length).toBe(2)
})

test('what the model itself asked CodeBook is kept, so the plugin does not ask again', async ($, on) => {
  const w = world(on)
  // The model called checkout_factory (as the connector's instructions tell every host to): no second question from the plugin.
  await $.tool.call({ tool: OWN + 'checkout_factory', repository: 'https://github.com/acme/shop.git' } as never)
  expect((await noteOf($))[0]).toContain(QUESTION)
  expect(w.asked).toEqual([])
})

test('the note says what only Claude Code does, and falls back to the tool when CodeBook sent no text', async () => {
  const checkout = { top: '/work/shop', host: 'github.com', name: 'Acme/Shop', key: 'github.com/acme/shop' }
  const bare = contextText(checkout, { key: checkout.key, at: 1, repository: 'acme/shop', factoryWork: true, factories: ['Shop', 'Billing'].map(name => ({ factory: name, name, workflows: [] })), instructions: null }, 'yes')
  expect(bare).toContain('the CodeBook factory "Shop", "Billing" works on')
  expect(bare).toContain('Call the CodeBook connector\'s checkout_factory tool (repository "Acme/Shop", host "github.com")')
  expect(bare).toContain('A sub-agent working a station\'s run it claimed follows that run\'s brief, not this note.')
})

// ── "Use the factory for this?" at the start of every new coding job (SD-402) ──

test('the first question stands alone, without the manager instructions CodeBook sent', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/work/shop' } as never)
  const text = await blockOf($)
  expect(text).toContain('first question must be asked alone')
  expect(text).toContain(`question "${QUESTION}", header "Factory", options "Yes" and "No"`)
  expect(text).toContain('Wait for the answer before scope')
  expect(text).toContain('outside the factory')
  expect(text).toContain('follow-ups and corrections')
  expect(text).toContain('Skip the question for reads, explanations and assigned station work')
  expect(text).toContain('unavailable in interactive chat, ask there')
  expect(text).not.toContain(INSTRUCTIONS)
  expect(text).not.toContain('Standing decisions:')
  expect(text).not.toContain('Build folder for')
  expect(text).not.toContain(MANAGER)
  expect((await check($, 'git push origin main')).decision).toBe('ask')
  expect(await noteOf($)).toEqual([])
})

test('answering Yes runs this job through the factory and the next new job is asked again', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/work/shop' } as never)
  await blockOf($)
  const answered = await ask($, w, 'Yes')
  expect(answered.context?.length).toBe(1)
  const yes = answered.context?.[0] ?? ''
  expect(yes).toContain(MANAGER)
  expect(yes).toContain('use the codebook:factory-manager skill')
  expect(yes).toContain(YES_LINE)
  expect(yes).toContain(INSTRUCTIONS)
  expect(yes).toContain('Standing decisions:')
  // Within the job answered Yes, the question is not offered again.
  expect(yes).not.toContain('ask the person with the AskUserQuestion tool')
  // The next prompt does not repeat it; after a compaction the conversation gets the same Yes note again.
  expect(await noteOf($, 'and a test for it')).toEqual([])
  await w.clock.advance(6000)
  expect(await blockOf($)).toBe(yes)
  // A push, a pull request and a merge in the checkout are still put to the person.
  for (const command of ['git push origin main', 'gh pr create --draft --title x', 'gh pr merge 12 --squash']) expect((await check($, command)).decision).toBe('ask')
})

test('answering No works as usual for this job, no question before a push, and the next new job is asked again', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/work/shop' } as never)
  await blockOf($)
  const answered = await ask($, w, 'No')
  expect(answered.context).toEqual([NO_NOTE])
  // No manager instructions, and nothing asked before a push, a pull request or a merge.
  for (const command of ['git push origin main', 'gh pr create --draft --title x', 'gh pr merge 12 --squash']) expect((await check($, command)).decision).toBe('allow')
  expect(await noteOf($, 'go on')).toEqual([])
  await w.clock.advance(6000)
  const after = await blockOf($)
  expect(after).toBe(NO_NOTE)
  expect(after).not.toContain(INSTRUCTIONS)
  // Another session in the same folder is unaffected: it is asked, and its push is put to the person.
  w.session = 'session-b'
  expect(await blockOf($)).toContain(`question "${QUESTION}"`)
  expect((await check($, 'git push origin main')).decision).toBe('ask')
})

test('the latest answer to "Use the factory for this?" decides the current job', async ($, on) => {
  const w = world(on)
  await blockOf($)
  expect((await ask($, w, 'No')).context).toEqual([NO_NOTE])
  expect((await check($, 'git push origin main')).decision).toBe('allow')
  // No, then Yes: back in the factory, with the push question.
  const yes = await ask($, w, 'Yes')
  expect(yes.context?.[0]).toContain(MANAGER)
  expect(yes.context?.[0]).toContain(YES_LINE)
  expect((await check($, 'git push origin main')).decision).toBe('ask')
  expect(await status($)).toContain('This job goes through the factory (you said Yes). The next new job asks again.')
  // Yes, then No: out again.
  expect((await ask($, w, 'No')).context).toEqual([NO_NOTE])
  expect((await check($, 'git push origin main')).decision).toBe('allow')
  expect(await status($)).toContain('This job works as usual (you said No). The next new job asks again.')
})

test('only a Yes or No to "Use the factory for this?" in a factory\'s checkout is recorded', async ($, on) => {
  const w = world(on)
  await blockOf($)
  const nothing = async () => {
    expect(await status($)).toContain('Not asked yet: the next new coding job here asks "Use the factory for this?".')
    expect((await check($, 'git push origin main')).decision).toBe('ask')
  }
  // An answer typed under Other.
  expect((await ask($, w, 'No, just the tests')).context ?? []).toEqual([])
  await nothing()
  // A dismissed question.
  const dismissed = await ask($, w, null)
  expect(dismissed.deny).toBe('The user dismissed the question.')
  await nothing()
  // Another question, answered No.
  expect((await ask($, w, 'No', 'Use the factory for the tests?')).context ?? []).toEqual([])
  expect((await ask($, w, 'No', 'Which library should we use?')).context ?? []).toEqual([])
  await nothing()
  // The question asked outside a factory's checkout.
  w.cwd = '/work/other'
  w.answers = args => (args.repository === 'Acme/Shop' ? factoryAnswer() : noFactory(String(args.repository)))
  expect((await ask($, w, 'No')).context ?? []).toEqual([])
  w.cwd = '/work/shop'
  await nothing()
  // The same question in the checkout is heard.
  expect((await ask($, w, 'No')).context).toEqual([NO_NOTE])
  expect((await check($, 'git push origin main')).decision).toBe('allow')
})

test('/factory outside, /factory inside and /factory status follow the per-job answer', async ($, on) => {
  const w = world(on)
  await $.session.start({ cwd: '/work/shop' } as never)
  await blockOf($)
  expect(await status($)).toContain('This folder: a checkout of acme/shop, worked by the factory "Shop". Not asked yet: the next new coding job here asks "Use the factory for this?".')
  await ask($, w, 'Yes')
  expect(await status($)).toContain('This folder: a checkout of acme/shop, worked by the factory "Shop". This job goes through the factory (you said Yes). The next new job asks again.')
  await ask($, w, 'No')
  expect(await status($)).toContain('This job works as usual (you said No). The next new job asks again.')
  // Outside for the session: no note, no question, no push question; an answer then changes nothing.
  const off = await $.command.run({ command: 'factory', args: 'outside' } as never)
  expect(off.text).toContain('does not ask "Use the factory for this?"')
  expect(await status($)).toContain('Outside the factory for this session (/factory outside). /factory inside turns the question back on.')
  expect(await blockOf($)).toBeNull()
  expect((await ask($, w, 'Yes')).context ?? []).toEqual([])
  expect((await check($, 'git push origin main')).decision).toBe('allow')
  expect(await status($)).toContain('Outside the factory for this session')
  // Inside again: the question is back on, and this job counts as Yes.
  await $.command.run({ command: 'factory', args: 'inside' } as never)
  expect(await status($)).toContain('This job goes through the factory (you said Yes). The next new job asks again.')
  expect((await check($, 'git push origin main')).decision).toBe('ask')
  const note = (await noteOf($, 'inside again'))[0] ?? ''
  expect(note).toContain(MANAGER)
  expect(note).toContain(YES_LINE)
})

test('a session\'s factory answer is swept after thirty days like its other checkout state', async ($, on) => {
  const w = world(on)
  // (No session starts until the end: a started session ticks every second, which a month's advance cannot carry.)
  const day = 24 * 3600 * 1000
  await blockOf($)
  await ask($, w, 'No')                         // session-a, on day 0
  w.session = 'session-b'
  await ask($, w, 'No')                         // session-b, on day 0
  await w.clock.advance(21 * day)
  w.session = 'session-d'
  await blockOf($)
  await ask($, w, 'No')                         // session-d, on day 21
  await w.clock.advance(10 * day)
  // Day 31: session-b starts. session-a's answer is past thirty days and goes; session-d's (ten days old) stays, and so
  // does the starting session's own, however old.
  w.session = 'session-b'
  await $.session.start({ cwd: '/work/shop' } as never)
  expect(await status($)).toContain('This job works as usual (you said No).')
  expect((await check($, 'git push origin main')).decision).toBe('allow')
  w.session = 'session-d'
  expect(await status($)).toContain('This job works as usual (you said No).')
  expect((await check($, 'git push origin main')).decision).toBe('allow')
  w.session = 'session-a'
  expect(await status($)).toContain('Not asked yet: the next new coding job here asks "Use the factory for this?".')
  expect((await check($, 'git push origin main')).decision).toBe('ask')
})

// ── which workflow, and only what changed (phases/choose.ts, load.ts, calls.ts) ──

const BUGS = { workflow: 'b2', name: 'Bugs' }, DELIVERY = { workflow: 'b1', name: 'Delivery' }
const shop = (...workflows: { workflow: string; name: string }[]) => ({ answers: () => factoryAnswer({ factories: [{ factory: 'f1', name: 'Shop', workflows }] }) })
const guide = (args: Answer, revision: string, extra: Answer = {}): Answer => ({ factory: { factory: 'f1', name: 'Shop' }, workflow: args.workflow === 'b2' ? BUGS : DELIVERY, revision, ...extra })
const answered = ($: Engine, question: string) => $.tool.call({ tool: 'AskUserQuestion', questions: [{ question, header: 'x', options: [], multiSelect: false }] } as never) as Promise<{ context?: string[] }>
const send = ($: Engine, tool: string, args: Answer = {}) => $.tool.call({ tool: OWN + tool, ...args } as never) as Promise<{ context?: string[] }>
const start = ($: Engine) => $.session.start({ cwd: '/work/shop', surface: 'terminal', isInteractive: true })

test('one workflow needs no question: it goes with the calls that begin a story, and the model may name another', async ($, on) => {
  const w = world(on, shop(DELIVERY))
  await start($)
  const note = (await answered($, 'Use the factory for this?')).context?.join('\n') ?? ''
  expect(note).toContain('This session works in the workflow "Delivery" (b1) of factory f1.')
  expect(note).not.toContain('Which workflow is this for?')
  await send($, 'next_work')
  expect(w.sent.at(-1)).toEqual({ tool: 'next_work', args: { factory: 'f1', workflow: 'b1', since: 'none' } })
  await send($, 'next_work', { factory: 'f1', workflow: 'b2', since: 'mine' })
  expect(w.sent.at(-1)).toEqual({ tool: 'next_work', args: { factory: 'f1', workflow: 'b2', since: 'mine' } })
  // Another factory's call, and a call that lists the work of every workflow, go as they were written.
  await send($, 'propose_stories', { factory: 'f2' })
  expect(w.sent.at(-1)).toEqual({ tool: 'propose_stories', args: { factory: 'f2' } })
  await send($, 'list_my_work')
  expect(w.sent.at(-1)).toEqual({ tool: 'list_my_work', args: {} })
})

test('several workflows: the person is asked once, the answer goes with every call, and it holds for the next job', async ($, on) => {
  const w = world(on, shop(DELIVERY, BUGS))
  await start($)
  const note = (await answered($, 'Use the factory for this?')).context?.join('\n') ?? ''
  expect(note).toContain('"Delivery" (b1), "Bugs" (b2)')
  expect(note).toContain('question "Which workflow is this for?"')
  await send($, 'next_work')
  expect(w.sent.at(-1)!.args).toEqual({ since: 'none' })
  w.said = 'Something else'
  expect((await answered($, 'Which workflow is this for?')).context).toBeUndefined()
  w.said = 'Bugs'
  expect((await answered($, 'Which workflow is this for?')).context?.[0]).toContain('works in the workflow "Bugs" (b2)')
  await send($, 'start_story', { factory: 'f1', title: 'x' })
  expect(w.sent.at(-1)!.args).toEqual({ factory: 'f1', title: 'x', run_location: 'here', workflow: 'b2', since: 'none' })
  w.said = 'Yes'
  expect((await answered($, 'Use the factory for this?')).context?.join('\n')).toContain('works in the workflow "Bugs" (b2)')
})

test('/factory use lists the workflows and chooses one; a guide read for another one chooses that', async ($, on) => {
  const w = world(on, { ...shop(DELIVERY, BUGS), reply: (tool, args) => (tool === 'factory_guide' ? guide(args, 'r1') : null) })
  await start($)
  const typed = async (args: string) => String((await $.command.run({ command: 'factory', args } as never) as { text?: unknown }).text)
  expect(await typed('use')).toContain('  Bugs (b2)')
  expect(await typed('use nothing')).toContain('There is no workflow "nothing" here.')
  expect(await typed('use bugs')).toBe('This session works in the workflow "Bugs" now.')
  expect(await typed('use')).toContain('▸ Bugs (b2)')
  await send($, 'factory_guide', { factory: 'f1', workflow: 'b1' })
  expect(await typed('use')).toContain('▸ Delivery (b1)')
  await send($, 'next_work')
  expect(w.sent.at(-1)!.args).toEqual({ factory: 'f1', workflow: 'b1', since: 'r1' })
})

test('every new story asks only for what changed; a compacted conversation is given everything again', async ($, on) => {
  let revision = 'r1'
  const w = world(on, { ...shop(DELIVERY), reply: (tool, args) => {
    if (tool === 'factory_guide') return guide(args, revision, args.since ? { changed: ['agents'], agents: [] } : {})
    return tool === 'next_work' ? { work: null, guide: guide(args, revision, { changed: args.since === revision ? [] : ['memory', 'workflow'] }) } : null
  } })
  await start($)
  await answered($, 'Use the factory for this?')
  await send($, 'factory_guide', { factory: 'f1' })
  expect(w.sent.at(-1)!.args).toEqual({ factory: 'f1', workflow: 'b1' })
  const same = await send($, 'next_work')
  expect(w.sent.at(-1)!.args).toEqual({ factory: 'f1', workflow: 'b1', since: 'r1' })
  expect((same.context ?? []).join('\n')).not.toContain('The factory changed')
  revision = 'r2'
  const changed = await send($, 'next_work')
  expect((changed.context ?? []).join('\n')).toContain('The factory changed since you last read it (memory, workflow).')
  await send($, 'start_story', { factory: 'f1', title: 'x' })
  expect(w.sent.at(-1)!.args.since).toBe('r2')
  // One agent's skill, or a station's settings, is not the guide: nothing is added and nothing is remembered from it.
  await send($, 'factory_guide', { factory: 'f1', station: 'Build' })
  expect(w.sent.at(-1)!.args).toEqual({ factory: 'f1', station: 'Build' })
  await blockOf($)
  await send($, 'next_work')
  expect(w.sent.at(-1)!.args.since).toBe('none')
})

/**
 * Where Claude Code keeps this session's files, on a stand-in disk. `put` saves an answer over 50,000 characters there (or
 * in another folder) and gives the note that Claude Code hands over instead. `read`: the saved answers that were read.
 */
async function savedAnswers($: Engine, on: On) {
  const folder = '/Users/me/.claude/projects/-work-shop/session-a/tool-results'
  const disk = new Map<string, string>(), folders = new Set([folder]), read: string[] = []
  on('fs.stat', (_, e) => {
    const path = plainPath(e.path), text = disk.get(path)
    if (text === undefined && !folders.has(path)) return { deny: 'ENOENT' } as never
    return { value: { kind: text === undefined ? 'dir' : 'file', size: text?.length ?? 0, mtimeMs: 0, isLink: false, ...(e.resolve && { realPath: e.path }) } } as never
  })
  on('fs.read', (_, e) => {
    const path = plainPath(e.path), text = disk.get(path)
    if (text === undefined) return { deny: 'ENOENT' } as never
    read.push(path)
    return { value: text } as never
  })
  on('classic.SessionStart', () => ({}))
  await $.classic.SessionStart({ source: 'startup', session_id: 'session-a', transcript_path: folder.replace('/tool-results', '.jsonl') } as never)
  const put = (data: Answer, where = folder) => {
    const json = JSON.stringify(data), path = `${where}/toolu_${disk.size + 1}.txt`
    expect(json.length).toBeGreaterThan(50_000)
    folders.add(where)
    disk.set(path, json)
    return `<persisted-output>\nOutput too large (${(json.length / 1024).toFixed(1)}KB). Full output saved to: ${path}\n\nPreview (first 2KB):\n${json.slice(0, 2000)}\n...\n</persisted-output>`
  }
  return { read, put }
}
const LONG = { manager: { instructions: 'instruction '.repeat(5000) } }

test('a guide too large to hand over is remembered too, and so is the one that comes with a new story', async ($, on) => {
  let revision = 'r1'
  const w = world(on, shop(DELIVERY))
  const saved = await savedAnswers($, on)
  await start($)
  await answered($, 'Use the factory for this?')
  w.large = (tool, args) => {
    const whole = guide(args, revision, { ...LONG, ...(args.since ? { changed: args.since === revision ? [] : ['memory', 'workflow'] } : {}) })
    return saved.put(tool === 'factory_guide' ? whole : { recorded: true, guide: whole })
  }
  await send($, 'factory_guide', { factory: 'f1' })
  await send($, 'confirm_stories', { proposal: 'p1' })
  expect(w.sent.at(-1)!.args.since).toBe('r1')
  for (const tool of ['next_work', 'start_story', 'confirm_stories']) {
    const before = revision
    revision += 'x'
    const told = await send($, tool, { factory: 'f1' })
    expect([tool, w.sent.at(-1)!.args.since]).toEqual([tool, before])
    expect((told.context ?? []).join('\n')).toContain('The factory changed since you last read it (memory, workflow).')
  }
  await send($, 'next_work')
  expect(w.sent.at(-1)!.args.since).toBe(revision)
})

test('a large guide is read only from this session\'s own folder, and only for the main conversation', async ($, on) => {
  const w = world(on, shop(DELIVERY))
  const saved = await savedAnswers($, on)
  await start($)
  await answered($, 'Use the factory for this?')
  for (const elsewhere of ['/tmp/tool-results', '/Users/me/.claude/projects/-work-shop/session-b/tool-results']) {
    w.large = (_, args) => saved.put(guide(args, 'r1', LONG), elsewhere)
    await send($, 'factory_guide', { factory: 'f1' })
    await send($, 'next_work')
    expect(w.sent.at(-1)!.args.since).toBe('none')
  }
  w.large = (_, args) => saved.put(guide(args, 'r1', LONG))
  await send($, 'factory_guide', { factory: 'f1', agentId: 'worker-1' })
  expect(saved.read).toEqual([])
  await send($, 'next_work')
  expect(w.sent.at(-1)!.args.since).toBe('none')
})

test('a sub-agent works from its frozen brief: nothing of the session is added to its calls', async ($, on) => {
  const w = world(on, shop(DELIVERY))
  await start($)
  await answered($, 'Use the factory for this?')
  await send($, 'next_work', { agentId: 'worker-1' })
  expect(w.sent.at(-1)!.args).toEqual({})
})

test('the first session on a computer says once how to set up; the next ones, and unattended ones, say nothing', async ($, on) => {
  const w = world(on, {}, {})
  await start($)
  expect(w.toasts).toEqual([WELCOME])
  await start($)
  expect(w.toasts.length).toBe(1)
})

test('an unattended first session says nothing about setting up', async ($, on) => {
  const w = world(on, {}, {})
  await $.session.start({ cwd: '/work/shop', surface: 'print', isInteractive: false } as never)
  expect(w.toasts).toEqual([])
})
