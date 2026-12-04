// #293: `/factory manage` with a manager brief too large for the engine to hand to a plugin.
//
// Found with Claude Code 2.1.332 and a stand-in connector: an answer that carries structuredContent reaches a plugin
// as ONE text block of compact JSON, without structuredContent. Over 50,000 characters the engine saves that JSON in
// the session's `tool-results` folder and hands the plugin a note with a 2 KB preview instead. The forms below are
// that note (as the engine words it), and the three the story names: the whole text, structured content, a cut text.
import { expect, mock, test } from 'claude-code/testing'
import { savedAnswer } from '../hooks/connector'
import { CONTINUATION_STORE } from '../hooks/continuation'
import type { On } from 'claude-code'
import type { CodebookContinuation } from '../types'

type Form = 'saved' | 'saved-windows' | 'text' | 'structured' | 'cut'

const typed = (args: string) => ({
  command: 'factory', args, origin: { kind: 'composer' as const }, presentation: { isFullscreen: true, columns: 100 },
})

const OLD_SENTENCE = 'did not grant Run here access and return readiness'
const pad = (word: string, length: number) => (word + ' ').repeat(Math.ceil(length / (word.length + 1))).slice(0, length)
const TOTAL = 33

/** A brief in the shape read on 28 Nov 2026: 33 backlog stories and long manager, rules and station parts. */
function largeBrief(args: { backlog_limit?: unknown; backlog_offset?: unknown }) {
  const limit = typeof args.backlog_limit === 'number' ? args.backlog_limit : 20
  const offset = typeof args.backlog_offset === 'number' ? args.backlog_offset : 0
  const stories = Array.from({ length: Math.max(0, Math.min(TOTAL, offset + limit) - offset) }, (_, at) => {
    const number = offset + at + 1, ready = number % 3 === 1
    return { story: 'story' + number, reference: '#' + number, title: 'Story ' + number + ': ' + pad('readiness', 120),
      workflow: 'Software delivery', ready, parked_on: ready ? null : 'a person', ...(ready && { start_with: 'confirm_stories' }) }
  })
  const agents = ['Sarah', 'Zoe', 'Alex', 'Quinn', 'Riley', 'Harper', 'Morgan', 'Casey']
  return {
    factory: { factory: 'standin293', name: 'Stand-in Factory', url: 'https://codebook.invalid/factory/standin293' },
    workflow: { workflow: 'wf22', name: 'Software delivery' },
    workflows: [{ workflow: 'wf22', name: 'Software delivery' }],
    manager: { agent: { name: 'Harper', specialty: 'manager' }, instructions: pad('instruction', 2000), system: pad('system', 14000) },
    rules: Array.from({ length: 12 }, () => pad('rule', 900)),
    settings: { manager_may_change: true, rule: pad('setting', 900), where: pad('where', 600) },
    backlog: { offset, limit, total: TOTAL, next_offset: offset + limit < TOTAL ? offset + limit : null, stories },
    goes_alone: { level: 'full', alone: true, rule: pad('alone', 800) },
    factory_rules: { text: pad('factory-rule', 3000), factory: [], workflow: [], left_out: [] },
    stations: agents.map((name, at) => ({ station: 'col' + (129 + at), name: 'Station ' + (at + 1), runs: 'here',
      agent: { name, skill: { bytes: 2155, digest: pad('skill-digest-' + name, 2400) } } })),
    repositories: Array.from({ length: 20 }, (_, at) => ({ name: 'standin/repo-' + at, default_branch: 'main', writable: true })),
    // No you.local_harness: registering this computer's subscription is another test's subject.
    you: { name: 'Stand-in Person', may_read: true, may_start_stories: true, may_run_here: true, run_here_refusal: null },
    working_on: Array.from({ length: 10 }, (_, at) => ({ story: 'working' + at, files: pad('file', 1400) })),
    next: pad('next-step', 1200),
  }
}

/** The note the engine hands a plugin in place of an answer over 50,000 characters, word for word. */
const savedNote = (path: string, json: string) =>
  `<persisted-output>\nOutput too large (${(json.length / 1024).toFixed(1)}KB). Full output saved to: ${path}\n\nPreview (first 2KB):\n${json.slice(0, 2000)}\n...\n</persisted-output>`

/**
 * One path on the stand-in disk, as `$.fs.stat` answers it. `lands`: where it leads with every link followed (left
 * out: where it is; null: nowhere, or a look the engine withheld). `text`: what a read of the path gives, links
 * followed, so a refused path that holds a whole brief would start the watch if it were read.
 */
type Entry = { kind: 'file' | 'dir' | 'other'; isLink?: boolean; lands?: string | null; text?: string }

const POSIX = '/Users/dev/.claude/projects/-Users-dev-code-payments/0b798a53'
const WINDOWS = 'C:\\Users\\dev\\.claude\\projects\\C--code-payments\\0b798a53'

/** What a test's `$` raises a classic hook event with: the engine stamps the session's own fields unless given. */
type Raises = { classic: { SessionStart: (e: { source: 'startup'; session_id?: string; transcript_path?: string }) => Promise<unknown> } }

/**
 * A session whose connector answers manager_brief through `answer`. `open` says where the engine keeps this session's
 * transcript, as the engine itself says it (on a classic event: Claude Code 2.1.325, which the repository's check
 * runs, has no call for it), and makes its tool-results folder; `put` places a path on the stand-in disk.
 */
function session($: Raises, on: On, name: string, answer: (args: Record<string, unknown>) => unknown) {
  const store = new Map<string, unknown>(), disk = new Map<string, Entry>()
  const briefs: Record<string, unknown>[] = [], read: string[] = [], asked: string[] = [], submitted: string[] = []
  const clock = mock.clock(on, { now: 1_000_000 })
  // The engine takes either separator, and answers a real path with its computer's own. It resolves a path by its
  // computer's rules before the disk is asked: a test host that is not Windows may hand a hook a Windows path with its
  // working folder before it (the drive letter starts the key), and a Windows host a POSIX path with its own drive
  // before it (`at` finds the path the test put, with that drive or without it).
  const key = (path: string) => path.replace(/\\/g, '/').replace(/^.*?(?=[A-Za-z]:\/)/, '')
  const native = (path: string) => /^[A-Za-z]:\//.test(key(path)) ? key(path).replace(/\//g, '\\') : key(path)
  const put = (path: string, entry: Entry) => { disk.set(key(path), entry) }
  const at = (path: string) => {
    const whole = key(path), bare = whole.replace(/^[A-Za-z]:(?=\/)/, '')
    return disk.has(whole) || !disk.has(bare) ? whole : bare
  }
  const open = async (path: string, lands?: string, of: string = name) => {
    if (path) put(path.slice(0, -'.jsonl'.length) + '/tool-results', { kind: 'dir', ...(lands !== undefined && { lands }) })
    await $.classic.SessionStart({ source: 'startup', session_id: of, transcript_path: path })
  }
  on('fs.stat', (_, e) => {
    asked.push(e.path)
    const entry = disk.get(at(e.path))
    if (entry === undefined) return { deny: 'fs.stat failed: ENOENT' } as never
    const lands = entry.lands === undefined ? native(e.path) : entry.lands
    return { value: { kind: entry.kind, size: entry.text?.length ?? 0, mtimeMs: 0, isLink: entry.isLink ?? false,
      ...(e.resolve && lands !== null && { realPath: lands }) } }
  })
  // Beneath the plugin's own hook on the event, which is what hears it.
  on('classic.SessionStart', () => ({}))
  on('session.id', () => ({ value: name }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('command.register', () => ({ value: { command: 'factory' } }))
  on('store.get', (_, e) => ({ value: store.get(e.key) }))
  on('store.keys', () => ({ value: [...store.keys()] }))
  on('store.set', (_, e) => { store.set(e.key, e.value); return { value: undefined } })
  on('store.delete', (_, e) => { store.delete(e.key); return { value: undefined } })
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'plugin:codebook:codebook' } }))
  on('fs.read', (_, e) => {
    // Kept as the test spelled it, whichever computer runs the test.
    const path = at(String((e as { path?: unknown }).path))
    read.push(path)
    const saved = disk.get(path)?.text
    return (saved === undefined ? { deny: 'ENOENT: no such file' } : { value: saved }) as never
  })
  on('mcp.call', (_, e) => {
    if (e.tool === 'factory_events') return { value: { content: [{ type: 'text', text: JSON.stringify({ events: [], last_event: 7 }) }] } } as never
    if (e.tool !== 'manager_brief') throw Error('Unexpected connector request: ' + e.tool)
    briefs.push(e.args as Record<string, unknown>)
    return { value: answer(e.args as Record<string, unknown>) } as never
  })
  on('prompt.submit', (_, e) => { submitted.push(e.text); return { text: e.text, context: e.context } as never })
  const checkpoint = () => (store.get(CONTINUATION_STORE + name) as { value: CodebookContinuation } | undefined)?.value
  /** For a failure's message: the last paths the plugin asked the disk about, as the engine handed them over. */
  const lastAsked = () => 'the disk was last asked about ' + (asked.slice(-3).join(' | ') || 'nothing')
  return { clock, open, put, briefs, read, lastAsked, submitted, checkpoint }
}

test('factory manage starts for a large brief that grants run here', async ($, on) => {
  let form: Form = 'saved', saves = 0
  const sizes: number[] = []
  const { clock, open, put, briefs, read, lastAsked, checkpoint } = session($, on, 'large-brief', args => {
    const data = largeBrief(args), text = JSON.stringify(data, null, 2), json = JSON.stringify(data)
    sizes.push(text.length, json.length)
    if (form === 'text') return { content: [{ type: 'text', text }] }
    if (form === 'structured') return { structuredContent: data, content: [] }
    // The engine names the saved file with this computer's separators, in this session's own folder.
    const path = (form === 'saved-windows' ? WINDOWS + '\\tool-results\\' : POSIX + '/tool-results/') + `toolu_plugin_${++saves}.txt`
    put(path, { kind: 'file', text: json })
    return { content: [{ type: 'text', text: savedNote(path, json) }] }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  // What the engine really hands over first, then the same answer in the other forms.
  for (form of ['saved', 'saved-windows', 'text', 'structured'] as Form[]) {
    await open((form === 'saved-windows' ? WINDOWS : POSIX) + '.jsonl')
    const said = (await $.command.run(typed('manage Stand-in Factory'))).text
    expect(said, `${form}: ${lastAsked()}`).toContain('Watching Software delivery (standin293, wf22) for local manager work.')
    expect(said).not.toContain(OLD_SENTENCE)
    expect(checkpoint()?.manager?.workflow).toBe('wf22')
    if (form !== 'structured') await $.command.run(typed('stop'))
  }
  // Each of those briefs is past 70,000 characters as the server writes it, and past the engine's 50,000 as JSON.
  expect(Math.min(...sizes.filter((_, at) => at % 2 === 0))).toBeGreaterThan(70000)
  expect(Math.min(...sizes.filter((_, at) => at % 2 === 1))).toBeGreaterThan(50000)
  // The start check asks for one backlog story: it needs a backlog, not a page of one.
  expect(briefs).toEqual(Array.from({ length: 4 }, () => ({ factory: 'Stand-in Factory', backlog_limit: 1 })))
  expect(read.filter(path => path.includes('tool-results')).length).toBe(2)

  // The watch's own polls read the same large answer, a page at a time, to the end of the backlog.
  form = 'saved'
  await open(POSIX + '.jsonl')
  for (let tick = 0; tick < 6; tick++) await clock.advance(65000)
  const polls = briefs.slice(4)
  expect(polls[0]).toEqual({ factory: 'standin293', workflow: 'wf22' })
  expect(polls.some(args => args.backlog_offset === 20)).toBe(true)
  expect(polls.every(args => args.backlog_limit === undefined)).toBe(true)
  // Every third story is ready; the last of them, #31, is on the second page.
  expect(checkpoint()?.manager?.ready).toEqual(Array.from({ length: 11 }, (_, at) => 'story' + (at * 3 + 1)))
})

test('factory manage names what is missing when it cannot start', async ($, on) => {
  const whole = largeBrief({ backlog_limit: 1 })
  const structured = (data: unknown) => ({ structuredContent: data, content: [] })
  const refusal = 'Run here is switched off for Stand-in Factory: an owner paused it on 28 Nov. Switch it on under Factory settings › Controls.'
  const cases: { name: string; command?: string; answer: unknown; says: string[] }[] = [
    { name: 'the answer is cut off', answer: { content: [{ type: 'text', text: JSON.stringify(whole, null, 2).slice(0, 65000) }] },
      says: ["CodeBook's answer to manager_brief could not be read", '65,000 characters that are not JSON'] },
    { name: 'the saved answer is gone',
      answer: { content: [{ type: 'text', text: savedNote('/Users/dev/.claude/projects/p/s/tool-results/toolu_plugin_gone.txt', JSON.stringify(whole)) }] },
      says: ["CodeBook's answer to manager_brief could not be read", 'too large for Claude Code to hand to the plugin', 'toolu_plugin_gone.txt) is not there'] },
    { name: 'a note that names a file outside tool-results',
      answer: { content: [{ type: 'text', text: savedNote('/Users/dev/.claude/settings.json', JSON.stringify(whole)) }] },
      says: ["CodeBook's answer to manager_brief could not be read", 'characters that are not JSON'] },
    { name: 'CodeBook refuses: no such factory', command: 'manage Nowhere',
      answer: { isError: true, structuredContent: { error: { code: 'NOT_FOUND', message: 'You have no factory "Nowhere". Yours are: "Stand-in Factory".' } }, content: [] },
      says: ['You have no factory "Nowhere". Yours are: "Stand-in Factory".'] },
    { name: 'the answer names no factory', answer: structured({ ...whole, factory: undefined }),
      says: ['CodeBook did not find the factory "Stand-in Factory"', '/factory list'] },
    { name: 'the answer names no workflow', command: 'manage Stand-in Factory --workflow Release QA', answer: structured({ ...whole, workflow: undefined }),
      says: ['Stand-in Factory has no workflow "Release QA"', 'no stations to watch here'] },
    { name: 'Run here is refused, in the server\'s words', answer: structured({ ...whole, you: { may_run_here: false, run_here_refusal: refusal } }),
      says: [refusal] },
    { name: 'Run here is not allowed and no reason is given', answer: structured({ ...whole, you: { may_read: true, may_run_here: false, run_here_refusal: null } }),
      says: ["CodeBook does not let you run Stand-in Factory's work here", 'write access'] },
    { name: 'the answer does not say what the person may do', answer: structured({ ...whole, you: undefined }),
      says: ['does not say what you may do in Stand-in Factory'] },
    { name: 'the answer has no backlog', answer: structured({ ...whole, backlog: { total: 0 } }),
      says: ['has no backlog list for Software delivery'] },
  ]
  let now = cases[0]!
  const { open, read, checkpoint } = session($, on, 'cannot-start', () => now.answer)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await open('/Users/dev/.claude/projects/p/s.jsonl')

  const answers: string[] = []
  for (now of cases) {
    const said = (await $.command.run(typed(now.command ?? 'manage Stand-in Factory'))).text ?? ''
    for (const part of now.says) expect(said, now.name).toContain(part)
    expect(said, now.name).not.toContain(OLD_SENTENCE)
    expect(said, now.name).not.toContain('Watching')
    answers.push(said)
  }
  // One reason each, and no watch was started by any of them.
  expect(new Set(answers).size).toBe(cases.length)
  expect(checkpoint()?.manager).toBe(undefined)
  // The file a look-alike note named was never opened.
  expect(read.some(path => path.replace(/\\/g, '/').endsWith('/settings.json'))).toBe(false)
})

// The note's path is a connector's claim. Each refused path below would give a whole brief if it were read.
test("a saved answer is read only from this session's own tool-results folder", async ($, on) => {
  const json = JSON.stringify(largeBrief({ backlog_limit: 1 }))
  const brief: Entry = { kind: 'file', text: json }
  const own = POSIX + '/tool-results', other = POSIX.replace('0b798a53', '7c11d2e9') + '/tool-results'
  const outside = '/Users/dev/.claude/settings.json', volume = '/Volumes/dot/claude/0b798a53/tool-results'
  const elsewhere = "is not in this session's own tool-results folder"
  const unsaid = 'cannot be checked: Claude Code did not say where this session keeps its files'
  type Case = { name: string; path: string; disk: [string, Entry][]; transcript?: string; of?: string; lands?: string; refused?: string; reads?: string[] }
  const cases: Case[] = [
    { name: 'the real saved answer', path: own + '/toolu_plugin_1.txt', disk: [[own + '/toolu_plugin_1.txt', brief]], reads: [own + '/toolu_plugin_1.txt'] },
    { name: 'the real saved answer, where the home folder is a link to another volume', path: own + '/toolu_plugin_2.txt', lands: volume,
      disk: [[own + '/toolu_plugin_2.txt', { kind: 'file', lands: volume + '/toolu_plugin_2.txt' }], [volume + '/toolu_plugin_2.txt', brief]],
      reads: [volume + '/toolu_plugin_2.txt'] },
    { name: 'a symbolic link in the right folder that points outside it', path: own + '/toolu_plugin_3.txt',
      disk: [[own + '/toolu_plugin_3.txt', { ...brief, isLink: true, lands: outside }], [outside, brief]], refused: 'is a symbolic link' },
    { name: 'a symbolic link in the right folder that points inside it', path: own + '/toolu_plugin_4.txt',
      disk: [[own + '/toolu_plugin_4.txt', { ...brief, isLink: true, lands: own + '/toolu_plugin_1.txt' }]], refused: 'is a symbolic link' },
    { name: "a file in another session's tool-results folder", path: other + '/toolu_plugin_1.txt',
      disk: [[other, { kind: 'dir' }], [other + '/toolu_plugin_1.txt', brief]], refused: elsewhere },
    { name: 'a file in a folder merely named tool-results', path: '/tmp/tool-results/toolu_plugin_1.txt',
      disk: [['/tmp/tool-results', { kind: 'dir' }], ['/tmp/tool-results/toolu_plugin_1.txt', brief]], refused: elsewhere },
    { name: 'a file reached through a linked folder in the right folder', path: own + '/linked/tool-results/toolu_plugin_1.txt',
      disk: [[own + '/linked/tool-results/toolu_plugin_1.txt', { ...brief, lands: '/tmp/tool-results/toolu_plugin_1.txt' }]], refused: elsewhere },
    { name: 'a file in a folder inside the right folder', path: own + '/tool-results/toolu_plugin_1.txt',
      disk: [[own + '/tool-results/toolu_plugin_1.txt', brief]], refused: elsewhere },
    { name: 'a folder', path: own + '/toolu_plugin_5.txt', disk: [[own + '/toolu_plugin_5.txt', { kind: 'dir', text: json }]], refused: 'is not a regular file' },
    { name: 'a path the engine withheld', path: own + '/toolu_plugin_6.txt',
      disk: [[own + '/toolu_plugin_6.txt', { kind: 'other', isLink: true, lands: null, text: json }]], refused: 'leads nowhere, or Claude Code withheld it' },
    { name: 'a saved answer that is not JSON', path: own + '/toolu_plugin_7.txt', disk: [[own + '/toolu_plugin_7.txt', { kind: 'file', text: '<html>' }]],
      refused: 'could not be read as JSON', reads: [own + '/toolu_plugin_7.txt'] },
    { name: 'a session whose transcript the engine does not name', path: own + '/toolu_plugin_1.txt', transcript: '', disk: [],
      refused: unsaid },
    { name: 'a transcript the engine named for another session', path: other + '/toolu_plugin_1.txt', transcript: other.slice(0, -'/tool-results'.length) + '.jsonl',
      of: 'another-session', disk: [], refused: unsaid },
  ]
  let now = cases[0]!
  const { open, put, read, lastAsked, checkpoint } = session($, on, 'own-folder', () => ({ content: [{ type: 'text', text: savedNote(now.path, json) }] }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  // Before the engine has said anything of this session, no folder is its own: the real saved answer is not read.
  put(own, { kind: 'dir' })
  put(own + '/toolu_plugin_1.txt', brief)
  const early = (await $.command.run(typed('manage Stand-in Factory'))).text ?? ''
  expect(early).toContain(`(${own}/toolu_plugin_1.txt) ${unsaid}.`)
  expect(read.filter(path => path.includes('tool-results'))).toEqual([])

  for (now of cases) {
    await open(now.transcript ?? POSIX + '.jsonl', now.lands, now.of)
    for (const [path, entry] of now.disk) put(path, entry)
    const before = read.length
    const said = (await $.command.run(typed('manage Stand-in Factory'))).text ?? ''
    // Nothing is opened but the session's own file, by where it really is.
    expect(read.slice(before), `${now.name}: ${lastAsked()}`).toEqual(now.reads ?? [])
    if (now.refused === undefined) {
      expect(said, now.name).toContain('Watching Software delivery (standin293, wf22) for local manager work.')
      await $.command.run(typed('stop'))
    } else {
      expect(said, now.name).toContain("CodeBook's answer to manager_brief could not be read")
      expect(said, now.name).toContain(`(${now.path}) ${now.refused}.`)
      expect(said, now.name).not.toContain('Watching')
      expect(checkpoint()?.manager, now.name).toBe(undefined)
    }
  }
})

test('a saved answer is read only from a tool-results folder, with POSIX, Windows and mixed paths', () => {
  const note = (path: string) => savedNote(path, '{"factory":{"factory":"standin293"}}')
  for (const path of [
    '/Users/dev/.claude/projects/p/s/tool-results/toolu_plugin_1.txt',
    'C:\\Users\\dev\\.claude\\projects\\p\\s\\tool-results\\toolu_plugin_1.txt',
    'C:\\Users\\dev\\.claude/projects/p/s/tool-results\\toolu_plugin_1.txt',
  ]) expect(savedAnswer(note(path))).toBe(path)
  for (const path of [
    '/Users/dev/.claude/settings.json',
    'C:\\Users\\dev\\.ssh\\config',
    '/Users/dev/.claude/projects/p/s/tool-results/../../../../settings.json',
    '/Users/dev/.claude/projects/p/s/tool-results/',
    'tool-results/toolu_plugin_1.txt',
  ]) expect(savedAnswer(note(path))).toBe(null)
  // Only the engine's note is a note: the same words inside an answer are that answer's own text.
  expect(savedAnswer('Full output saved to: /Users/dev/.claude/projects/p/s/tool-results/toolu_plugin_1.txt')).toBe(null)
})
