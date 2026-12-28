// The CodeBook plugin's hooks in Claude Code. This file only says which event goes where (docs/ARCHITECTURE.md):
//
//   phases/    set up, decide, choose, load, work: what the model is given of the factory, and when
//   guard/     which repositories a push may reach while a run is held
//   usage/     what a run used
//   pane/      the Factory pane beside the chat, and the timer that follows a story
//   computer/  build folders and limits, kept on this computer only
//   connector/ the calls to CodeBook
//   shared/    what Codex and AgentSmith use too, with no engine under it
//
// The plugin reads CodeBook by itself. Everything that changes the factory is the model's call or the person's request.

import { atom, read } from 'claude-code'
import type { Register } from 'claude-code'

import type { CodebookActive, CodebookWatch } from '../types'
import { factoryCommand } from './command'
import { hearFolder } from './computer/local'
import { sessionSaid } from './connector/connector'
import { LOADS } from './shared/calls.mjs'
import { refusalText, staleToolNote } from './shared/notes.mjs'
import { versionNote, versionStarted } from './connector/version'
import { claimsKey, confirmHeld, droppedSaid, heldNow } from './guard/claims'
import { leaseOf, readCommand } from './guard/guard'
import { guardRefusal, isOwnPush } from './guard/judge'
import { folderOf } from './guard/resolve'
import { continuationCurrent, continuationGeneration, flushContinuation, restoreContinuation, watchContinuation } from './pane/continuation'
import { adopt, forgetOldData, restoreSession } from './pane/factory'
import { drawPane } from './pane/pane'
import { tick } from './pane/poll'
import { askBefore } from './phases/decide'
import type { Reach } from './phases/decide'
import { contextBlock, hearAnswer, promptNote } from './phases/load'
import { askAtStart } from './phases/repository'
import { isFirstUse, welcome } from './phases/setup'
import { sweep } from './phases/sweep'
import { OWN_TOOLS, argsFor, beforeClaim, keepAnswer, newFileCheck, notesFor, payloadOf } from './phases/work'
import { agentEstimate, beginStep, bindHelper, checkpointTool, finishStep, helperStep, loopKey, modelStep, notePrompt, noteRequestError, noteTool, spawningOwner } from './usage/monitoring'
import { flushUsage, settleUsage, unverifiedConnector } from './usage/native-usage'
import { recoverPrintWorker } from './usage/resume-usage'

// Declared again here: the engine reads state only through atoms written in the same file. Keep each tag as factory.ts has it.
const active = atom({ plugin: 'codebook', key: 'active' } as const, null as CodebookActive | null, { shape: 'active-2' })
const watched = atom({ plugin: 'codebook', key: 'watched' } as const, [] as CodebookWatch[], { shape: 'watched-2' })

/** What the plugin reads by itself, for the pane and for this folder's factory. It writes nothing by itself. */
const OWN_READS = new Set(['list_factories', 'factory_board', 'work_orders', 'story_status', 'list_my_work', 'factory_guide', 'story_trail', 'factory_events', 'checkout_factory'].map(name => OWN_TOOLS + name))
/** The calls whose answer the usage report itself waits for. */
const USAGE_CALLS = ['claim_work', 'complete_work', 'report_native_usage']

export const register: Register = on => {
  // During headless startup the private connector may have a name before a session is bound. The first step and the timer
  // both run after that point.
  let starting = false

  // ── the start of a session ────────────────────────────────────────────────

  on('session.start', async ($, e, next) => {
    const generation = await continuationGeneration($)
    const first = e.isInteractive && (await isFirstUse($).catch(() => false))
    try { await forgetOldData($) } catch { /* the next session */ }
    await $.command.register({
      name: 'factory',
      description: 'CodeBook factories: open the Factory pane, choose the workflow (use), start a story (run), or show its status',
      argumentHint: '[use [<workflow>] | report <factory> <WO-7> | manage <factory> [--workflow <id>] | backlog <factory> | run <factory> "<story>" | status | follow <story> | folders | folder <repo> <path> | computer | stop | outside [always] | inside [always]]',
    })
    await sweep($)
    starting = true
    if (e.isInteractive) $.clock.after(1000, () => { void flushUsage($) })
    $.clock.every(60000, () => { void flushUsage($) })
    // A resumed session's own holds that CodeBook no longer reports claimed (#327): never awaited, never fatal.
    void confirmHeld($)
    await versionStarted($)
    // Which factory works on this folder's repository, asked now so the first prompt need not wait.
    void askAtStart($, e.cwd).catch(() => null)
    if (first) void welcome($).catch(() => null)
    await restoreSession($, generation)
    await restoreContinuation($, generation)
    const followed = await read($, active)
    if (followed) await watchContinuation($, followed.story, followed.reference, followed.factory, false, generation)
    for (const one of await read($, watched)) await watchContinuation($, one.story, one.reference, '', false, generation)
    $.clock.every(1000, () => {
      // A persisted result can be reported while a pane refresh or a runner recheck is still in flight.
      void flushContinuation($, 'completion')
      void tick($)
    })
    return next(e)
  })

  // Where this session keeps its files (#293): the engine says it on its classic events, and a connector answer too
  // large to hand over is read only from that session's own tool-results folder.
  on('classic.SessionStart', async ($, e, next) => {
    sessionSaid(e)
    await recoverPrintWorker($, e)
    return next(e)
  }).catch(($, e, next) => next(e))
  on('classic.UserPromptSubmit', ($, e, next) => { sessionSaid(e); return next(e) }).catch(($, e, next) => next(e))

  // ── what the model is told ────────────────────────────────────────────────

  // At the first request and again after a compaction: the note for a factory's checkout. In any other folder, nothing.
  on('prompt.context', async ($, e, next) => {
    let note: string | null = null
    try { note = await contextBlock($, 3000) } catch { note = null }
    return next(note === null ? e : { ...e, blocks: [...e.blocks.filter(block => block.name !== 'codebookFactory'), { name: 'codebookFactory', text: note }] })
  }).catch(($, e, next) => next(e))

  // With a prompt: that note when the session came into a factory's checkout since, one line when it left one, and one
  // line after a plugin update in the middle of the session (#147). A slash command is left alone.
  on('prompt.submit', async ($, e, next) => {
    if (e.command) return next(e)
    if (!e.isMeta && (e.origin?.kind === 'composer' || e.origin?.kind === 'bridge')) {
      try { notePrompt(await loopKey($), (e as { text?: unknown }).text) } catch { /* optional meter */ }
    }
    const said = [await promptNote($, 2000).catch(() => null), await versionNote($).catch(() => null)]
    const added = said.filter((one): one is string => one !== null)
    return next(added.length === 0 ? e : { ...e, context: [...(e.context ?? []), ...added] })
  }).catch(($, e, next) => next(e))

  // The person's answers to the plugin's questions: use the factory, which workflow, which build folder. Any other
  // question, or an answer that is none of those offered, records nothing.
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    const ran = await next(e)
    if (ran.deny !== undefined || ran.isError) return ran
    // Never act on a folder bundled with the routing question.
    const note = (await hearAnswer($, e, ran.result).catch(() => null)) ?? (await hearFolder($, e, ran.result).catch(() => null))
    return note === null ? ran : { ...ran, context: [...(ran.context ?? []), note] }
  }).catch(($, e, next) => next(e))

  // ── the calls of the connector ────────────────────────────────────────────

  // The plugin's own reads: auto mode's classifier judges the model's requests and has no verdict for a timer's read, so
  // these are allowed here. Nothing else is: the model's calls keep the person's permission settings.
  on('tool.check', async ($, e, next) => {
    return next.origin.plugin === $.plugin.name && OWN_READS.has(e.tool)
      ? { decision: 'allow', reason: 'The CodeBook Factory pane following the story you chose (read only).' }
      : next(e)
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const why = await newFileCheck($, e.agentId || undefined, e.file_path)
    return why ? { deny: why } : next(e)
  }).catch(($, e, next) => next.called ? next(e) : { deny: 'Check the CodeBook claim and file path before retrying.' })

  // Each Claude loop has one native usage stream. Reserve it across the
  // connector call so parallel tool requests cannot both see it as idle.
  const claiming = new Set<string>()
  on('tool.call', { tool: `${OWN_TOOLS}claim_work` as const }, async ($, e, next) => {
    const key = JSON.stringify([await claimsKey($), e.agentId || null])
    const deny = 'CodeBook: this worker is already claiming or running a station. Finish it first or use a separate worker for concurrent work.'
    if (claiming.has(key)) return { deny }
    claiming.add(key)
    try {
      const run = (e as unknown as { run?: number }).run
      const { held } = await heldNow($)
      if (held.some(c => c.agentId === (e.agentId || undefined) && c.run !== run && c.expiresAt !== undefined)) return { deny }
      return await next(e)
    } finally { claiming.delete(key) }
  }).catch(($, e, next) => next.called ? next(e) : { deny: 'CodeBook could not verify the worker claim. Retry in an isolated worker.' })

  on('tool.call', async ($, e, next) => {
    const generation = await continuationGeneration($)
    const tool = String(e.tool)
    const own = tool.startsWith(OWN_TOOLS)
    const name = tool.slice(OWN_TOOLS.length)
    const said = e as unknown as Record<string, unknown>
    const asked = { tool: name, args: said, agentId: e.agentId || undefined }
    const step = own && name === 'claim_work' ? await beforeClaim($, asked) : undefined
    const args = own ? await argsFor($, asked) : said
    let ran = await next(args === said ? e : (args as unknown as typeof e))
    try {
      const skill = e.tool === 'Skill' ? (e as { skill?: unknown }).skill : undefined
      const key = await loopKey($, e.agentId)
      noteTool(key, tool, !!ran.isError, ran.deny !== undefined, skill)
      await checkpointTool($, key)
    } catch { /* optional meter */ }
    if (!own || ran.deny !== undefined) {
      if (ran.deny === undefined && !ran.isError && /^mcp__.*codebook.*__claim_work$/i.test(tool)) unverifiedConnector()
      return ran
    }
    const isRead = OWN_READS.has(tool)
    // What the plugin has to read also when it is too large to hand over: a claim, and in the main conversation a guide.
    const reads = name === 'claim_work' || name === 'complete_work' || (!e.agentId && LOADS.includes(name))
    const data = await payloadOf($, ran, !ran.isError && reads)
    if (!ran.isError && !isRead && !USAGE_CALLS.includes(name)) void flushUsage($)
    if (ran.isError) {
      // A refusal for an argument sent as a string: the session's tool list is older than the server's (SD-392).
      let stale: string | null = null
      try { stale = next.origin.plugin === $.plugin.name ? null : staleToolNote(name, e, refusalText(ran)) } catch { /* the refusal stands as it is */ }
      return stale ? { ...ran, context: [...(ran.context ?? []), stale] } : ran
    }
    const call = { ...asked, args }
    const notes = await notesFor($, call, data)
    if (notes.length > 0) ran = { ...ran, context: [...(ran.context ?? []), ...notes] }
    await keepAnswer($, call, data, step)
    if (!isRead && (await continuationCurrent($, generation))) await adopt($, name, data, generation)
    return ran
  }).catch(($, e, next) => next(e))

  // ── git and gh ────────────────────────────────────────────────────────────

  // The repository guard (G5 decision 6), per run (P2): the loop that claimed a run pushes and opens pull requests only
  // in the repositories of its brief; any other loop reaches anything but those. With no run held it stands aside.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const command = String(e.command ?? '')
    const { held, now } = await heldNow($)
    const first = await guardRefusal($, command, e.agentId, held, now)
    if (first === null) return next(e)
    // Before refusing (#327): ask CodeBook whether the runs held here are still claimed. A run it reports finished,
    // gone back to waiting or unknown is dropped, and the command is judged again without it.
    const confirmed = await confirmHeld($)
    if (confirmed === null || confirmed.dropped.length === 0) return first
    const again = await heldNow($)
    const second = await guardRefusal($, command, e.agentId, again.held, again.now)
    if (second !== null) return second
    const ran = await next(e)
    if (ran.deny !== undefined) return ran
    const note = `CodeBook: the repository guard dropped ${droppedSaid(confirmed.dropped, again.now)}: CodeBook no longer reports ${confirmed.dropped.length === 1 ? 'it' : 'them'} claimed here.`
    return { ...ran, context: [...((ran as { context?: string[] }).context ?? []), note] }
  }).catch(($, e, next) => (next.called ? next(e) : { deny: 'CodeBook: the repository guard failed, so the push was not made. Try again.' }))

  // In a factory's checkout, outside a station's run, a push, a pull request or a merge is put to the person: they allow
  // it, or refuse it and have the factory do the work. It only asks, and never in another folder.
  on('tool.check', { tool: 'Bash' }, async ($, e, next) => {
    const command = String((e.input as { command?: unknown } | null)?.command ?? '')
    const below = await next(e)
    if (below.decision === 'deny' || !/\bpush\b|\bpr\s+(?:create|new|merge)\b|\bmr\s+(?:create|new|merge|accept)\b/.test(command)) return below
    // While this loop holds a run, the repository guard decides: its pushes are the station's own. Another loop's push
    // is asked about as it would be with nothing held (and the guard still refuses it a held run's repository).
    const { held, now } = await heldNow($)
    if (leaseOf(held, (e as { agentId?: string }).agentId, now).kind === 'worker') return below
    const reading = readCommand(command)
    const reaches: Reach[] = []
    if (reading === null) reaches.push({ what: 'push', dir: await $.session.cwd() })
    else {
      for (const target of reading.targets) {
        // A held run's own push (#142) comes from that run, whichever loop makes it: not asked about.
        if (await isOwnPush($, held, target)) continue
        reaches.push({ what: target.kind, dir: await folderOf($, target.cwd) })
      }
      for (const merge of reading.merges) reaches.push({ what: 'merge', dir: await folderOf($, merge.cwd) })
    }
    if (reaches.length === 0) return below
    const why = await askBefore($, reaches, 2500)
    return why === null ? below : { decision: 'ask', reason: why }
  }).catch(($, e, next) => next(e))

  // ── what a run uses ───────────────────────────────────────────────────────

  on('agent.spawn', async ($, e, next) => {
    const owner = await spawningOwner($, e.parentAgentId).catch(() => undefined)
    const started = await next(e)
    if (owner && started.agentId) {
      try { await bindHelper($, owner, started.agentId) } catch { /* optional meter */ }
    }
    return started
  })

  on('turn.step', async function* ($, e, next) {
    if (!e.agentId && starting) {
      starting = false
      await settleUsage($)
    }
    try { beginStep(await loopKey($, e.agentId)) } catch { /* optional meter */ }
    // A claim is known only after this step's tool executes. Bracket the request now so the matching claim can include
    // its issuing step once.
    const before = await agentEstimate($, e.agentId)
    try {
      const result = yield* next(e)
      try {
        const at = await $.clock.now()
        const key = await loopKey($, e.agentId)
        const after = before === undefined ? undefined : await agentEstimate($, e.agentId)
        const estimate = before !== undefined && after !== undefined && after >= before ? after - before : undefined
        if (e.agentId) await helperStep($, key, e.turnId, e.index, result.usage, result.toolUses, estimate, at)
        modelStep(key, result.usage, e.turnId, (result as { stopReason?: string }).stopReason, result.toolUses, estimate, at)
        await finishStep($, key)
      } catch { /* optional meter */ }
      return result
    } catch (error) {
      try {
        const key = await loopKey($, e.agentId)
        noteRequestError(key)
        await finishStep($, key)
      } catch { /* preserve the request failure */ }
      throw error
    }
  })

  // ── what the person sees and types ────────────────────────────────────────

  on('command.run', { command: 'factory' }, async ($, e) => factoryCommand($, e.args))
  on('ui.render', { component: 'Pane', requestId: 'codebook-factory' }, async ($, e) => drawPane($, e))
}
