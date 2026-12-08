// Your computer: what the person keeps for CodeBook on this computer, and on this computer only (since 7 Dec 2026,
// when CodeBook removed Factory settings › Your computer, its tables and `set_local_checkout`). It is one small JSON
// file, `~/.codebook/your-computer.json` (CODEBOOK_COMPUTER_FILE names another), which the Codex supervisor
// (scripts/codex-manager.py) reads too. Nothing in it is ever sent to CodeBook.
//
//   repositories["owner/name"]: { path, mode, factory, outside, other_checkouts, at }
//     path + mode: the build folder. `existing`: the code is in `path`; `clone_into`: it is cloned into `path`, and the
//     checkout is `path/<name>`. `factory`: the factory it was set for. `outside`: "I always work outside the factory
//     in this repository". `other_checkouts`: other checkouts of it the person said to leave alone.
//   factories[id]: { name, run_here_by_default, runs_at_once, cloud_stations: [{ station, name }], at }
//
// The plugin asks for a missing or moved build folder in the chat (the model's AskUserQuestion, beside "Use the factory
// for this?"), hears the answer, and puts the folder into the manager's and the station workers' context.

import type { EngineInterface } from 'claude-code'

import type { CodebookCheckout } from '../types'
import { repoOf } from './guard'

export const COMPUTER_FILE = '.codebook/your-computer.json'
export const RUNS_DEFAULT = 3
export const RUNS_MAX = 8

export type FolderMode = 'existing' | 'clone_into'
export type RepoEntry = { path?: string; mode?: FolderMode; factory?: string | null; outside?: boolean; other_checkouts?: string[]; at?: number }
export type CloudStation = { station: string; name?: string | null }
export type FactoryEntry = { name?: string | null; run_here_by_default?: boolean; runs_at_once?: number; cloud_stations?: CloudStation[]; at?: number }
export type Computer = { version: 1; repositories: Record<string, RepoEntry>; factories: Record<string, FactoryEntry> }

/** One factory's settings on this computer, with the defaults filled in. */
export type FactorySettings = { factory: string; name: string | null; hereByDefault: boolean; runsAtOnce: number; cloudStations: CloudStation[] }

const empty = (): Computer => ({ version: 1, repositories: {}, factories: {} })

/** A repository's key: its `owner/name` (a GitLab group path too), lower case, from a name or any address of it. */
export function repoKey(repository: string): string {
  const text = repository.trim()
  const github = repoOf(text)
  if (github !== null) return github
  const url = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?[^/:]+(?::\d+)?\/(.+)$/i.exec(text) ?? /^(?:[^@/:]+@)?[A-Za-z0-9.-]+:(?!\/)(.+)$/.exec(text)
  return (url?.[1] ?? text).replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase()
}

/** The folder a clone of the repository makes: its last name. */
export const folderName = (repository: string): string => repoKey(repository).split('/').pop() || 'repository'

/** Where the code is: the folder itself for `existing`, `<path>/<name>` for `clone_into`. */
export function checkoutPathOf(repository: string, entry: Pick<RepoEntry, 'path' | 'mode'>): string | null {
  if (typeof entry.path !== 'string' || entry.path === '') return null
  return entry.mode === 'clone_into' ? `${entry.path.replace(/\/+$/, '')}/${folderName(repository)}` : entry.path
}

async function homeOf($: EngineInterface): Promise<string> {
  let home: string | undefined
  try { home = await $.env.get('HOME') } catch { home = undefined }
  if (home) return home
  // Windows may set USERPROFILE and no HOME.
  try { return (await $.env.get('USERPROFILE')) ?? '' } catch { return '' }
}

/** `~/…` as an absolute path. */
export async function expandHome($: EngineInterface, path: string): Promise<string> {
  return path.replace(/^~(?=\/|$)/, await homeOf($))
}

/** The file, as an absolute path. */
export async function computerFile($: EngineInterface): Promise<string> {
  let named: string | undefined
  try { named = await $.env.get('CODEBOOK_COMPUTER_FILE') } catch { named = undefined }
  if (named) return expandHome($, named)
  return `${await homeOf($)}/${COMPUTER_FILE}`
}

function normalized(raw: unknown): Computer {
  const out = empty()
  const data = raw as { repositories?: unknown; factories?: unknown } | null
  if (data && typeof data.repositories === 'object' && data.repositories !== null) {
    for (const [key, value] of Object.entries(data.repositories as Record<string, unknown>)) {
      const one = value as RepoEntry | null
      if (!one || typeof one !== 'object') continue
      const entry: RepoEntry = {}
      if (typeof one.path === 'string' && one.path !== '') entry.path = one.path
      if (one.mode === 'existing' || one.mode === 'clone_into') entry.mode = one.mode
      if (typeof one.factory === 'string' && one.factory !== '') entry.factory = one.factory
      if (one.outside === true) entry.outside = true
      if (Array.isArray(one.other_checkouts)) entry.other_checkouts = one.other_checkouts.filter((p): p is string => typeof p === 'string')
      if (typeof one.at === 'number') entry.at = one.at
      out.repositories[repoKey(key)] = entry
    }
  }
  if (data && typeof data.factories === 'object' && data.factories !== null) {
    for (const [key, value] of Object.entries(data.factories as Record<string, unknown>)) {
      const one = value as FactoryEntry | null
      if (!one || typeof one !== 'object') continue
      const entry: FactoryEntry = {}
      if (typeof one.name === 'string') entry.name = one.name
      if (typeof one.run_here_by_default === 'boolean') entry.run_here_by_default = one.run_here_by_default
      if (typeof one.runs_at_once === 'number' && Number.isInteger(one.runs_at_once)) entry.runs_at_once = Math.min(RUNS_MAX, Math.max(1, one.runs_at_once))
      if (Array.isArray(one.cloud_stations)) {
        entry.cloud_stations = one.cloud_stations
          .filter((s): s is CloudStation => !!s && typeof (s as CloudStation).station === 'string' && (s as CloudStation).station !== '')
          .map(s => ({ station: s.station, ...(typeof s.name === 'string' ? { name: s.name } : {}) }))
      }
      if (typeof one.at === 'number') entry.at = one.at
      out.factories[key] = entry
    }
  }
  return out
}

/** What this computer keeps; an empty one when the file is missing or cannot be read. */
export async function readComputer($: EngineInterface): Promise<Computer> {
  try {
    return normalized(JSON.parse(await $.fs.read(await computerFile($))))
  } catch {
    return empty()
  }
}

/**
 * Changes the file: read, change, write only while it still stands as read (another session's write in between is
 * read again), a few times at most. Returns what was written.
 */
export async function changeComputer($: EngineInterface, change: (computer: Computer) => void): Promise<Computer> {
  const file = await computerFile($)
  for (let attempt = 0; attempt < 4; attempt++) {
    let version: number | undefined = 0
    let current = empty()
    try {
      const seen = await $.fs.stat(file)
      version = seen.version
      current = normalized(JSON.parse(await $.fs.read(file)))
    } catch { /* absent, or unreadable: written afresh */ }
    change(current)
    const text = `${JSON.stringify(current, null, 2)}\n`
    if (version === undefined) {
      await $.fs.write(file, text)
      return current
    }
    const wrote = await $.fs.write(file, text, { ifVersion: version }) as { isSet?: boolean } | undefined
    // An older Claude Code ignores ifVersion and answers nothing: the write landed, the last writer wins.
    if (wrote?.isSet !== false) return current
  }
  throw new Error(`Another program kept changing ${file}; nothing was saved.`)
}

/** One factory's settings, by its id or its name (case ignored); the defaults when it has none. */
export function factorySettings(computer: Computer, factory: string, name: string | null = null): FactorySettings {
  const wanted = factory.toLowerCase()
  const found = Object.entries(computer.factories).find(([id, one]) => id === factory || id.toLowerCase() === wanted || (one.name ?? '').toLowerCase() === wanted || (name !== null && (one.name ?? '').toLowerCase() === name.toLowerCase()))
  const entry = found?.[1] ?? {}
  return {
    factory: found?.[0] ?? factory,
    name: entry.name ?? name,
    hereByDefault: entry.run_here_by_default === true,
    runsAtOnce: entry.runs_at_once ?? RUNS_DEFAULT,
    cloudStations: entry.cloud_stations ?? [],
  }
}

/** Every saved build folder, as /factory status reads them. */
export function checkoutsOf(computer: Computer): CodebookCheckout[] {
  return Object.entries(computer.repositories)
    .filter(([, one]) => typeof one.path === 'string')
    .map(([repository, one]) => ({ repository, checkoutPath: checkoutPathOf(repository, one), mode: one.mode ?? 'existing' }))
}

/** The saved build folders, read now. */
export async function knownCheckouts($: EngineInterface): Promise<CodebookCheckout[]> {
  return checkoutsOf(await readComputer($))
}

/** Saves a build folder for a repository (and the factory it was set for). */
export async function saveFolder($: EngineInterface, repository: string, path: string, mode: FolderMode, factory: string | null): Promise<RepoEntry> {
  const key = repoKey(repository)
  const at = await $.clock.now()
  let saved: RepoEntry = {}
  await changeComputer($, computer => {
    const before = computer.repositories[key] ?? {}
    saved = { ...before, path, mode, factory: factory ?? before.factory ?? null, at }
    if (saved.factory === null) delete saved.factory
    computer.repositories[key] = saved
  })
  return saved
}

/** Forgets a repository's build folder (its other settings stay). */
export async function forgetFolder($: EngineInterface, repository: string): Promise<boolean> {
  const key = repoKey(repository)
  let had = false
  await changeComputer($, computer => {
    const before = computer.repositories[key]
    if (!before?.path) return
    had = true
    const { path: _path, mode: _mode, ...rest } = before
    computer.repositories[key] = rest
  })
  return had
}

/** "I always work outside the factory in this repository", on or off. */
export async function setOutsideAlways($: EngineInterface, repository: string, outside: boolean): Promise<void> {
  const key = repoKey(repository)
  await changeComputer($, computer => {
    const entry = { ...(computer.repositories[key] ?? {}) }
    if (outside) entry.outside = true
    else delete entry.outside
    computer.repositories[key] = entry
  })
}

/** Whether the person always works outside the factory in this repository, on this computer. */
export async function isOutsideAlways($: EngineInterface, repository: string): Promise<boolean> {
  return (await readComputer($)).repositories[repoKey(repository)]?.outside === true
}

/** Changes one factory's settings. */
export async function changeFactory($: EngineInterface, factory: string, name: string | null, change: (entry: FactoryEntry) => void): Promise<FactorySettings> {
  const at = await $.clock.now()
  const written = await changeComputer($, computer => {
    const id = factorySettings(computer, factory, name).factory
    const entry = { ...(computer.factories[id] ?? {}) }
    if (name !== null) entry.name = name
    change(entry)
    entry.at = at
    computer.factories[id] = entry
  })
  return factorySettings(written, factory, name)
}

// ── checking a folder ───────────────────────────────────────────────────────

const GIT_MS = 3000

async function git($: EngineInterface, dir: string, args: string[]): Promise<string | null> {
  try {
    const got = await $.process.run(['git', '-C', dir, ...args], { timeoutMs: GIT_MS })
    return got.exitCode === 0 ? got.stdout.trim() : null
  } catch {
    return null
  }
}

/** What a folder is: a checkout of which repository (its top folder), or nothing git knows. */
export async function checkoutAt($: EngineInterface, dir: string): Promise<{ top: string; repository: string | null } | null> {
  const real = await expandHome($, dir)
  const top = await git($, real, ['rev-parse', '--show-toplevel'])
  if (top === null) return null
  const origin = await git($, real, ['remote', 'get-url', 'origin'])
  return { top, repository: origin === null ? null : repoKey(origin.split('\n')[0] ?? '') }
}

/**
 * A saved build folder, checked now: `ok` (the code is there and its origin is the repository), `to_clone` (a
 * `clone_into` folder not cloned yet), `gone` (the folder is not there any more, or is no git checkout), or
 * `other_origin` (it is a checkout of something else).
 */
export type FolderState = { state: 'ok' | 'to_clone' | 'gone' | 'other_origin'; checkoutPath: string; origin?: string | null }

export async function folderState($: EngineInterface, repository: string, entry: RepoEntry): Promise<FolderState | null> {
  const checkoutPath = checkoutPathOf(repository, entry)
  if (checkoutPath === null) return null
  const at = await checkoutAt($, checkoutPath)
  if (at === null) {
    if (entry.mode === 'clone_into') {
      let parent = false
      try { parent = await $.fs.exists(await expandHome($, entry.path ?? '')) } catch { parent = false }
      return { state: parent ? 'to_clone' : 'gone', checkoutPath }
    }
    return { state: 'gone', checkoutPath }
  }
  return at.repository === repoKey(repository) ? { state: 'ok', checkoutPath } : { state: 'other_origin', checkoutPath, origin: at.repository }
}

/** One line per saved folder, checked now (for /factory status and /factory folders). */
export async function checkoutLines($: EngineInterface, list: CodebookCheckout[]): Promise<string[]> {
  const lines: string[] = []
  for (const c of list) {
    if (c.checkoutPath === null) {
      lines.push(`  ${c.repository}: no build folder on this computer yet (/factory folder ${c.repository} <path>, or answer Claude's question)`)
      continue
    }
    const state = await folderState($, c.repository, { path: c.mode === 'clone_into' ? c.checkoutPath.replace(/\/[^/]+$/, '') : c.checkoutPath, mode: c.mode ?? 'existing' })
    lines.push(
      state?.state === 'ok' ? `  ${c.repository}: ${c.checkoutPath} — checked now: the code is there, origin matches`
        : state?.state === 'to_clone' ? `  ${c.repository}: ${c.checkoutPath} — checked now: not cloned yet (the manager offers to clone it)`
          : state?.state === 'other_origin' ? `  ${c.repository}: ${c.checkoutPath} — checked now: origin is ${state.origin ?? 'not set'}, not ${c.repository}`
            : `  ${c.repository}: ${c.checkoutPath} — checked now: no git checkout there`,
    )
  }
  return lines
}

// ── the question in the chat ────────────────────────────────────────────────

export const FOLDER_HEADER = 'Build folder'
export const NOT_NOW = 'Not now'
const QUESTION_OF = /^Build folder for (\S+)\?$/
export const folderQuestion = (repository: string): string => `Build folder for ${repository}?`
const CLONE = /^Clone into (.+)$/

/** Why the folder is asked for. */
export type FolderNeed =
  | { why: 'missing' }
  | { why: 'gone' | 'other_origin'; saved: string }
  | { why: 'elsewhere'; saved: string }

type Option = { label: string; description: string }

/** The question's options: this folder when it is a checkout of the repository, the saved one, a clone, Not now. */
export function folderOptions(repository: string, need: FolderNeed, here: string | null): Option[] {
  const options: Option[] = []
  if (here !== null) options.push({ label: here, description: `This folder: its origin is ${repository}, the code is here` })
  if (need.why === 'elsewhere') options.push({ label: need.saved, description: 'Keep the saved build folder' })
  if (here === null) options.push({ label: `Clone into ~/code`, description: `Clone ${repository} into ~/code/${folderName(repository)} (asked again before cloning)` })
  options.push({ label: NOT_NOW, description: 'Ask again in the next session' })
  return options
}

/** The sentence that tells the model to ask, with the exact question and options. */
export function folderAsk(repository: string, need: FolderNeed, here: string | null): string {
  const why = need.why === 'missing' ? `No build folder is saved on this computer for ${repository}.`
    : need.why === 'gone' ? `The build folder saved for ${repository}, ${need.saved}, is not there any more (or is no git checkout).`
      : need.why === 'other_origin' ? `The build folder saved for ${repository}, ${need.saved}, is now a checkout of another repository.`
        : `Claude Code now runs in another checkout of ${repository} than the saved build folder, ${need.saved}.`
  const options = folderOptions(repository, need, here).map(one => `"${one.label}" (${one.description})`).join(', ')
  return `${why} Ask the person with the AskUserQuestion tool: question "${folderQuestion(repository)}", header "${FOLDER_HEADER}", options ${options}. They may type another folder under Other. The CodeBook plugin saves the answer on this computer only.`
}

/** What the person answered: a folder (and how to read it), "Not now", or nothing this module asked. */
async function readFolderAnswer($: EngineInterface, repository: string, said: string): Promise<{ path: string; mode: FolderMode } | 'not_now' | null> {
  const text = said.trim()
  if (text === NOT_NOW) return 'not_now'
  const clone = CLONE.exec(text)
  return folderFromPath($, repository, (clone ? clone[1] ?? '' : text).trim(), clone ? 'clone_into' : null)
}

/**
 * A folder the person named for a repository, read: `existing` when it is a checkout of that repository (its top
 * folder), else the folder to clone it into. `mode` given: as given. Null when it is no absolute or `~/` path.
 */
export async function folderFromPath($: EngineInterface, repository: string, path: string, mode: FolderMode | null = null): Promise<{ path: string; mode: FolderMode } | null> {
  if (!/^(?:~(?=\/|$)|\/)/.test(path)) return null
  if (mode === 'clone_into') return { path: path.replace(/(?<=.)\/+$/, ''), mode }
  const at = await checkoutAt($, path)
  if (at !== null && at.repository === repoKey(repository)) {
    // The top of the checkout, in the spelling the person gave when it is the same folder.
    const real = await expandHome($, path)
    return { path: at.top === real.replace(/\/+$/, '') ? path.replace(/(?<=.)\/+$/, '') : at.top, mode: 'existing' }
  }
  return { path: path.replace(/(?<=.)\/+$/, ''), mode: mode ?? 'clone_into' }
}

// Per session: repositories the person said "Not now" for, and the factory a question was asked for.
const STORE_SKIP = 'computer-skip-1:'
const STORE_ASKED = 'computer-asked-1:'
const STORE_FACTORY_REPOS = 'computer-factory-repos-1:'
const KEEP_MS = 30 * 24 * 3600 * 1000

async function sessionOf($: EngineInterface): Promise<string> {
  try { return (await $.session.id()) || 'process' } catch { return 'process' }
}

export async function skipped($: EngineInterface, repository: string): Promise<boolean> {
  const kept = (await $.store.get(STORE_SKIP + (await sessionOf($)))) as { repos?: unknown } | undefined
  return Array.isArray(kept?.repos) && kept.repos.includes(repoKey(repository))
}

async function skip($: EngineInterface, repository: string): Promise<void> {
  const key = STORE_SKIP + (await sessionOf($))
  const kept = (await $.store.get(key)) as { repos?: unknown } | undefined
  const repos = Array.isArray(kept?.repos) ? kept.repos.filter((r): r is string => typeof r === 'string') : []
  if (!repos.includes(repoKey(repository))) repos.push(repoKey(repository))
  await $.store.set(key, { at: await $.clock.now(), repos })
}

/** Remembers which factory a folder question was asked for, so the answer is saved with it. */
export async function noteAsked($: EngineInterface, repository: string, factory: string | null): Promise<void> {
  if (factory === null) return
  const key = STORE_ASKED + (await sessionOf($))
  const kept = ((await $.store.get(key)) as { factories?: Record<string, string> } | undefined)?.factories ?? {}
  await $.store.set(key, { at: await $.clock.now(), factories: { ...kept, [repoKey(repository)]: factory } })
}

async function askedFactory($: EngineInterface, repository: string): Promise<string | null> {
  const kept = ((await $.store.get(STORE_ASKED + (await sessionOf($)))) as { factories?: Record<string, string> } | undefined)?.factories
  return kept?.[repoKey(repository)] ?? (await factoryOfRepo($, repository))
}

/** A factory's repositories as CodeBook last listed them (manager_brief), and the factory of each repository. */
export async function rememberFactoryRepos($: EngineInterface, factory: string, name: string | null, repositories: string[]): Promise<void> {
  await $.store.set(STORE_FACTORY_REPOS + factory, { at: await $.clock.now(), name, repositories: repositories.map(repoKey) })
}

export async function reposOfFactory($: EngineInterface, factory: string): Promise<{ factory: string; repositories: string[] } | null> {
  const wanted = factory.toLowerCase()
  for (const key of await $.store.keys()) {
    if (!key.startsWith(STORE_FACTORY_REPOS)) continue
    const id = key.slice(STORE_FACTORY_REPOS.length)
    const kept = (await $.store.get(key)) as { name?: unknown; repositories?: unknown } | undefined
    if (id !== factory && (typeof kept?.name !== 'string' || kept.name.toLowerCase() !== wanted)) continue
    return { factory: id, repositories: Array.isArray(kept?.repositories) ? kept.repositories.filter((r): r is string => typeof r === 'string') : [] }
  }
  return null
}

export async function factoryOfRepo($: EngineInterface, repository: string): Promise<string | null> {
  const wanted = repoKey(repository)
  for (const key of await $.store.keys()) {
    if (!key.startsWith(STORE_FACTORY_REPOS)) continue
    const kept = (await $.store.get(key)) as { repositories?: unknown } | undefined
    if (Array.isArray(kept?.repositories) && kept.repositories.includes(wanted)) return key.slice(STORE_FACTORY_REPOS.length)
  }
  return null
}

/** At session start: what gone sessions left behind. */
export async function sweepComputer($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  const own = await sessionOf($)
  for (const key of await $.store.keys()) {
    if (![STORE_SKIP, STORE_ASKED, STORE_FACTORY_REPOS].some(prefix => key.startsWith(prefix))) continue
    if (key === STORE_SKIP + own || key === STORE_ASKED + own) continue
    const kept = (await $.store.get(key)) as { at?: unknown } | undefined
    const keep = key.startsWith(STORE_FACTORY_REPOS) ? KEEP_MS : 24 * 3600 * 1000
    if (typeof kept?.at !== 'number' || now - kept.at > keep) await $.store.delete(key)
  }
}

/** The line the assistant confirms a save with. */
export const savedLine = (repository: string, checkoutPath: string): string => `Thanks — the build folder for ${repository} is now ${checkoutPath}.`

/**
 * An answered AskUserQuestion: each "Build folder for <repo>?" in it is saved (or Not now kept for the session), and
 * the note for the model is returned: confirm the save in one line. Null when the call asked none of these.
 */
export async function hearFolder($: EngineInterface, input: unknown, result: unknown): Promise<string | null> {
  const asked = (input as { questions?: unknown } | null)?.questions
  if (!Array.isArray(asked)) return null
  const given = (result as { answers?: unknown } | null)?.answers ?? (input as { answers?: unknown } | null)?.answers
  const answers = given !== null && typeof given === 'object' ? (given as Record<string, unknown>) : {}
  const notes: string[] = []
  for (const one of asked) {
    const question = (one as { question?: unknown } | null)?.question
    const named = typeof question === 'string' ? QUESTION_OF.exec(question) : null
    if (!named) continue
    const repository = named[1] ?? ''
    const said = answers[question as string]
    if (typeof said !== 'string' || said.trim() === '') continue
    const read = await readFolderAnswer($, repository, said)
    if (read === null) {
      notes.push(`CodeBook plugin: "${said}" is not a folder (give an absolute path or one under ~/), so no build folder was saved for ${repository}. Ask again.`)
      continue
    }
    if (read === 'not_now') {
      await skip($, repository)
      notes.push(`CodeBook plugin: no build folder for ${repository} for now; this session does not ask again. A run here of ${repository} cannot start until one is set (/factory folder ${repository} <path>).`)
      continue
    }
    const before = (await readComputer($)).repositories[repoKey(repository)]
    const kept = before?.path !== undefined && checkoutPathOf(repository, before) === checkoutPathOf(repository, read)
    if (kept) {
      // The person kept the saved folder over the checkout this session runs in: that one is not asked about again.
      let here: { top: string; repository: string | null } | null = null
      try { here = await checkoutAt($, await $.session.cwd()) } catch { here = null }
      const saved = await expandHome($, checkoutPathOf(repository, read) ?? '')
      if (here !== null && here.repository === repoKey(repository) && here.top !== saved.replace(/\/+$/, '')) await keepOver($, repository, here.top)
      notes.push(`CodeBook plugin: the build folder for ${repository} stays ${checkoutPathOf(repository, read)}. Say so in one line.`)
      continue
    }
    const saved = await saveFolder($, repository, read.path, read.mode, await askedFactory($, repository))
    const checkoutPath = checkoutPathOf(repository, saved) ?? read.path
    const state = await folderState($, repository, saved)
    const clone = state?.state === 'to_clone' || state?.state === 'gone'
      ? ` It is not cloned yet: ask the person before cloning it there (git clone "<clone_url>" "${checkoutPath.replace(/^~(?=\/)/, '$HOME')}").`
      : ''
    notes.push(`CodeBook plugin: saved on this computer only (never sent to CodeBook). Confirm it to the person in one line, exactly: "${savedLine(repository, checkoutPath)}"${clone}`)
  }
  return notes.length > 0 ? notes.join('\n') : null
}

/** The person kept the saved folder over this other checkout: it is not asked about again. */
export async function keepOver($: EngineInterface, repository: string, other: string): Promise<void> {
  const key = repoKey(repository)
  await changeComputer($, computer => {
    const entry = { ...(computer.repositories[key] ?? {}) }
    const list = new Set(entry.other_checkouts ?? [])
    list.add(other)
    entry.other_checkouts = [...list]
    computer.repositories[key] = entry
  })
}

/**
 * Whether a repository's build folder must be asked for now, and why: none saved, the saved one gone or another
 * repository's, or (given `here`, the checkout this session runs in) a different checkout of the same repository than
 * the saved one. Null: nothing to ask (also after "Not now" in this session).
 */
export async function folderNeed($: EngineInterface, repository: string, here: string | null = null, computer?: Computer): Promise<FolderNeed | null> {
  if (await skipped($, repository)) return null
  const entry = (computer ?? await readComputer($)).repositories[repoKey(repository)]
  if (!entry?.path) return { why: 'missing' }
  const state = await folderState($, repository, entry)
  if (state === null) return { why: 'missing' }
  if (state.state === 'gone' || state.state === 'other_origin') return { why: state.state, saved: state.checkoutPath }
  if (here !== null && state.state === 'ok') {
    const saved = await expandHome($, state.checkoutPath)
    const real = await expandHome($, here)
    if (saved.replace(/\/+$/, '') !== real.replace(/\/+$/, '') && !(entry.other_checkouts ?? []).includes(here)) {
      // A worktree of the saved clone is the same checkout: its git folders are one.
      const common = async (dir: string) => git($, dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
      const [a, b] = [await common(saved), await common(real)]
      if (a === null || b === null || a !== b) return { why: 'elsewhere', saved: state.checkoutPath }
    }
  }
  return null
}

/**
 * The folder lines for the repositories a run's brief or the manager names, for the model: each folder (checked now),
 * and the question for each one that is missing or moved. `main` is false for a station's sub-agent, which cannot ask
 * the person: it is told to report blocked and leave the question to the manager.
 */
export async function folderLines($: EngineInterface, repositories: string[], factory: string | null, main: boolean): Promise<string[]> {
  const computer = await readComputer($)
  const lines: string[] = []
  const asks: string[] = []
  for (const repository of [...new Set(repositories.map(repoKey))]) {
    const entry = computer.repositories[repository]
    const need = await folderNeed($, repository, null, computer)
    if (need === null && entry?.path) {
      const state = await folderState($, repository, entry)
      lines.push(`- ${repository}: checkout_path "${checkoutPathOf(repository, entry)}" (mode ${entry.mode ?? 'existing'}${state?.state === 'to_clone' ? ', not cloned yet: ask before cloning' : ''})`)
      continue
    }
    if (need === null) {
      lines.push(`- ${repository}: no build folder on this computer (the person said Not now)`)
      continue
    }
    lines.push(`- ${repository}: ${need.why === 'missing' ? 'no build folder on this computer yet' : `the saved build folder ${'saved' in need ? need.saved : ''} needs checking (${need.why === 'gone' ? 'not there' : need.why === 'other_origin' ? 'another repository' : 'moved'})`}`)
    if (main) {
      await noteAsked($, repository, factory)
      asks.push(folderAsk(repository, need, null))
    }
  }
  if (lines.length === 0) return []
  const head = 'Build folders on this computer (kept by the CodeBook plugin, never sent to CodeBook; workers use checkout_path, worktrees go next to it as "<checkout_path>-<n>"):'
  const tail = main ? asks : lines.some(line => !line.includes('checkout_path')) ? ['A repository without a usable build folder: change nothing there and report blocked ("<repo> has no build folder on this computer; the manager asks for it").'] : []
  return [head, ...lines, ...tail]
}

// ── what the manager is told ────────────────────────────────────────────────

/** The repository names a brief or an answer lists (`repositories[].name`, `url`, `full_name`), as keys. */
export function reposListed(list: unknown): string[] {
  if (!Array.isArray(list)) return []
  const names: string[] = []
  for (const one of list) {
    const repo = one as { name?: unknown; full_name?: unknown; url?: unknown; html_url?: unknown; clone_url?: unknown } | string | null
    const raw = typeof repo === 'string' ? repo : [repo?.full_name, repo?.html_url, repo?.url, repo?.clone_url, repo?.name].find((v): v is string => typeof v === 'string' && v.includes('/'))
    if (typeof raw === 'string' && raw !== '') names.push(repoKey(raw))
  }
  return [...new Set(names)]
}

/** The lines that say a factory's settings on this computer and what the manager does about each. */
export function settingsLines(settings: FactorySettings): string[] {
  const cloud = settings.cloudStations.map(one => one.name ?? one.station)
  return [
    settings.hereByDefault
      ? '- Run my stories on my computer by default: on. Pass run_location "here" to start_story and confirm_stories (the plugin adds it when a call leaves it out).'
      : '- Run my stories on my computer by default: off. Without run_location, start_story runs in CodeBook\'s cloud and confirm_stories in the proposal\'s own location.',
    `- Runs at once on my computer: ${settings.runsAtOnce}. Never run more Run here workers (sub-agents) than that at once in this factory; start the next when one finishes. CodeBook does not count them any more.`,
    cloud.length > 0
      ? `- Stations kept in CodeBook's cloud: ${cloud.join(', ')}. When a run of one waits for you here (list_my_work, story_status, a claim), call set_station_cloud { factory, station } to move it to CodeBook's cloud now, and spawn no worker for it.`
      : '- Stations kept in CodeBook\'s cloud: none.',
  ]
}

/**
 * The note added to a manager_brief answer: the person's settings on this computer for the factory, and the build
 * folder of each of its repositories (asked for when missing or moved). Null for an answer about one agent.
 */
export async function briefNote($: EngineInterface, data: unknown, main: boolean): Promise<string | null> {
  const brief = data as { factory?: { factory?: unknown; name?: unknown }; repositories?: unknown } | null
  const id = typeof brief?.factory?.factory === 'string' ? brief.factory.factory : null
  if (id === null) return null
  const name = typeof brief?.factory?.name === 'string' ? brief.factory.name : null
  const repositories = reposListed(brief?.repositories)
  await rememberFactoryRepos($, id, name, repositories)
  const settings = factorySettings(await readComputer($), id, name)
  const folders = await folderLines($, repositories, id, main)
  return [
    `CodeBook plugin — your computer, for the factory ${name ? `"${name}"` : id} (kept on this computer only and never sent to CodeBook, so CodeBook's answers do not show them: act on them yourself):`,
    ...settingsLines(settings),
    ...folders,
    'The person changes these with /factory computer and /factory folder (or by answering the build-folder question).',
  ].join('\n')
}

/** The note added to a claim_work answer: where each repository of the run's brief is on this computer. */
export async function claimNote($: EngineInterface, data: unknown, main: boolean): Promise<string | null> {
  const here = (data as { brief?: { run_here?: { repository?: unknown; repositories?: unknown } } } | null)?.brief?.run_here
  if (!here) return null
  const listed = Array.isArray(here.repositories) && here.repositories.length > 0 ? here.repositories : here.repository ? [here.repository] : []
  const repositories = reposListed(listed)
  if (repositories.length === 0) return null
  const factory = typeof (data as { factory?: { factory?: unknown } } | null)?.factory?.factory === 'string' ? (data as { factory: { factory: string } }).factory.factory : null
  const lines = await folderLines($, repositories, factory, main)
  return lines.length > 0 ? lines.join('\n') : null
}

type WorkRow = { run?: unknown; story?: unknown; reference?: unknown; where?: unknown; claimed?: unknown; claimed_by_you?: unknown; station?: { station?: unknown; name?: unknown } | null; workflow?: { workflow?: unknown } | null; factory?: { factory?: unknown; name?: unknown } | null }

/**
 * The note added to a list_my_work answer: runs waiting here at a station the person keeps in CodeBook's cloud (the
 * manager moves each with set_station_cloud), and how many more runs fit this computer's limit, per factory.
 */
export async function workNote($: EngineInterface, data: unknown): Promise<string | null> {
  const work = (data as { work?: unknown } | null)?.work
  if (!Array.isArray(work)) return null
  const computer = await readComputer($)
  const byFactory = new Map<string, { name: string | null; held: number; waiting: number; cloud: string[] }>()
  for (const row of work as WorkRow[]) {
    if (row?.where !== 'here') continue
    const id = typeof row.factory?.factory === 'string' ? row.factory.factory : null
    if (id === null) continue
    const name = typeof row.factory?.name === 'string' ? row.factory.name : null
    const one = byFactory.get(id) ?? { name, held: 0, waiting: 0, cloud: [] }
    byFactory.set(id, one)
    if (row.claimed_by_you === true) { one.held++; continue }
    if (row.claimed === true) continue
    const settings = factorySettings(computer, id, name)
    const station = typeof row.station?.station === 'string' ? row.station.station : null
    const stationName = typeof row.station?.name === 'string' ? row.station.name : null
    const kept = settings.cloudStations.some(s => [station, stationName].some(v => v !== null && (s.station.toLowerCase() === v.toLowerCase() || (s.name ?? '').toLowerCase() === v.toLowerCase())))
    if (kept && station !== null) {
      const workflow = typeof row.workflow?.workflow === 'string' ? `, workflow: "${row.workflow.workflow}"` : ''
      one.cloud.push(`run ${String(row.run)}${typeof row.reference === 'string' ? ` (${row.reference})` : ''} at ${stationName ?? station}: set_station_cloud { factory: "${id}", station: "${station}"${workflow} }`)
    } else one.waiting++
  }
  const lines: string[] = []
  for (const [id, one] of byFactory) {
    const settings = factorySettings(computer, id, one.name)
    const free = Math.max(0, settings.runsAtOnce - one.held)
    const label = one.name ? `"${one.name}"` : id
    if (one.cloud.length > 0) lines.push(`CodeBook plugin: in ${label} you keep these stations in CodeBook's cloud on this computer; move each run now and spawn no worker for it: ${one.cloud.join('; ')}.`)
    if (one.waiting > 0) lines.push(`CodeBook plugin: in ${label} you hold ${one.held} run${one.held === 1 ? '' : 's'} here and your limit on this computer is ${settings.runsAtOnce}: start at most ${free} more now${free < one.waiting ? `; ${one.waiting - free} wait for a slot` : ''}.`)
  }
  return lines.length > 0 ? lines.join('\n') : null
}

/**
 * start_story or confirm_stories without run_location, in a factory the person runs here by default on this computer:
 * the arguments with run_location "here", and the line that says so. Null: nothing to add.
 */
export async function hereByDefault($: EngineInterface, tool: string, args: Record<string, unknown>): Promise<{ args: Record<string, unknown>; note: string } | null> {
  if (tool !== 'start_story' && tool !== 'confirm_stories') return null
  if (args.run_location !== undefined && args.run_location !== null && args.run_location !== '') return null
  const factory = typeof args.factory === 'string' && args.factory !== '' ? args.factory : null
  if (factory === null) return null
  const computer = await readComputer($)
  const settings = factorySettings(computer, factory)
  if (!settings.hereByDefault || !Object.keys(computer.factories).some(id => id === settings.factory)) return null
  return {
    args: { ...args, run_location: 'here' },
    note: `CodeBook plugin: run_location "here" was added to ${tool}: on this computer you run your stories here by default in ${settings.name ? `"${settings.name}"` : factory} (/factory computer turns it off).`,
  }
}

/** After a story starts here: the folder question for each of the factory's repositories that has none yet. */
export async function startNote($: EngineInterface, args: Record<string, unknown>, data: unknown): Promise<string | null> {
  const where = (data as { run_location?: unknown; where?: unknown } | null)
  const location = typeof args.run_location === 'string' ? args.run_location : typeof where?.run_location === 'string' ? where.run_location : typeof where?.where === 'string' ? where.where : null
  if (location !== 'here') return null
  const factory = typeof args.factory === 'string' ? args.factory : null
  if (factory === null) return null
  const known = await reposOfFactory($, factory)
  if (known === null || known.repositories.length === 0) return null
  const computer = await readComputer($)
  const missing: string[] = []
  for (const repository of known.repositories) if ((await folderNeed($, repository, null, computer)) !== null) missing.push(repository)
  if (missing.length === 0) return null
  const lines = await folderLines($, missing, known.factory, true)
  return lines.join('\n')
}
