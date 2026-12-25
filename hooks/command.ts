// The /factory command: what a person types to see and steer the factory. It only reads CodeBook; whatever changes the
// factory is a request the person sends.

import { atom, read } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { CodebookLink } from '../types'
import { COMPUTER_USAGE, FOLDER_USAGE, FOLDERS_USAGE, computerCommand, folderCommand, foldersText } from './computer/your-computer'
import { checkoutLines, knownCheckouts } from './computer/local'
import { call, words } from './connector/connector'
import { versionMismatch } from './connector/version'
import { backlogText, backlogUsage } from './pane/backlog'
import { continuationGeneration, manageUsage, watchWorkflow, workflowStatus } from './pane/continuation'
import { follow, loadFactories, refresh, setLink, splitRun, startRequest, unfollow } from './pane/factory'
import type { Status } from './pane/factory'
import { PANE } from './pane/pane'
import { orderReport, type WorkOrderReport } from './pane/work-order-report'
import { useCommand } from './phases/choose'
import { checkoutLine, outsideCommand } from './phases/decide'
import { flushUsage, usageStatus } from './usage/native-usage'

// Declared again here: the engine reads state only through atoms written in the same file. Keep each tag as factory.ts has it.
const active = atom({ plugin: 'codebook', key: 'active' } as const, null, { shape: 'active-2' })
const story = atom({ plugin: 'codebook', key: 'story' } as const, null, { shape: 'story-6' })
const factories = atom({ plugin: 'codebook', key: 'factories' } as const, null, { shape: 'factories-2' })
const picked = atom({ plugin: 'codebook', key: 'picked' } as const, null, { shape: 'factories-2' })
const link = atom({ plugin: 'codebook', key: 'link' } as const, { state: 'idle' } as CodebookLink, {
  shape: 'link-1',
})

async function openPane($: EngineInterface): Promise<boolean> {
  const opened = await $.ui.open({ id: PANE, title: 'Factory' })
  return opened.isPlaced
}

const HELP = [
  '/factory — open the Factory pane (pick a factory, follow a story)',
  '/factory use [<workflow>] — choose the workflow this session works in (alone: the list of them)',
  '/factory report <factory> <WO-7> — read a work order: milestones, deadline and open questions',
  '/factory run <factory> "<story title>" — start a story, follow it, and work its stations in this session',
  "/factory status — where the followed story is, and where each repository's code is on this computer",
  FOLDERS_USAGE,
  FOLDER_USAGE,
  COMPUTER_USAGE,
  manageUsage + ' — watch for authorized local work after the current order ends',
  backlogUsage + ' — list unplaced stories and pending proposals',
  '/factory list — the factories you can see',
  '/factory follow <story> [<factory>] — follow a story in a workflow or in the backlog (#57 needs the factory)',
  '/factory stop — stop following the story',
  '/factory outside | inside — in a factory\'s checkout: work outside the factory for this session (no "Use the factory for this?", no question before a push), or through it again (counts as Yes for the job at hand)',
  '/factory outside always | inside always — the same for this repository in every session on this computer (kept here only)',
].join('\n')

async function statusText($: EngineInterface): Promise<{ text: string; context?: string[] }> {
  // Where each repository's code is on this computer: the build folders kept here (computer/local.ts), checked now.
  const known = await knownCheckouts($)
  const code = known.length > 0 ? ['The code on this computer (build folders kept here only):', ...(await checkoutLines($, known))].join('\n') : ''
  const followed = await storyText($)
  // Whether the folder this session is in is a factory's checkout.
  const here = await checkoutLine($).catch(() => null)
  const manager = await workflowStatus($)
  // While the hooks run another version than the skills and agents were loaded from (#147).
  const versions = (await versionMismatch($).catch(() => null))?.line ?? ''
  return { ...followed, text: [versions, manager, followed.text, here ?? '', code].filter(Boolean).join('\n\n') }
}

async function storyText($: EngineInterface): Promise<{ text: string; context?: string[] }> {
  const a = await read($, active)
  if (a === null) return { text: 'No story is followed. Start one with /factory run <factory> "<title>".' }
  await refresh($)
  const s = await read($, story)
  const l = await read($, link)
  if (l.state === 'signin' || l.state === 'error') return { text: l.message }
  if (s === null) return { text: `Following ${a.reference} in ${a.factoryName}; no status yet.` }
  const lines = s.stations.map(one => `${one.isCurrent ? '▸' : ' '} ${one.name}: ${one.state.replace(/_/g, ' ')}`)
  const where = s.finished
    ? `finished (${s.finished})`
    : s.question !== null
      ? `waiting for your answer: "${s.question}" (Answer in the Factory pane, or in the chat)`
      : s.waitingOn === 'person'
        ? s.waitingOnYou
          ? 'waiting for you: Approve or Send back in the Factory pane'
          : 'waiting for a person'
        : s.waitingOn === 'runner'
          ? s.waitingClaimedByYou
            ? 'being worked here'
            : 'waiting for an agent here'
          : s.inBacklog ? 'in the backlog' : 'moving'
  const text = [`${a.reference} "${a.title}" (${a.factoryName}) — ${where}`, ...lines, a.url ?? ''].join('\n').trim()
  return { text, context: [JSON.stringify({ codebook_story: a, stations: s.stations, waiting: s.waitingOn })] }
}

/** What `/factory …` answers. `line` is what was typed after it. */
export async function factoryCommand($: EngineInterface, line: string): Promise<{ text: string; context?: string[] }> {
  const [verb = '', ...rest] = words(line.trim())
  const lower = verb.toLowerCase()

  if (lower === '' || lower === 'open') {
    const isPlaced = await openPane($)
    if ((await read($, active)) === null && (await read($, factories)) === null) {
      const failed = await loadFactories($)
      if (failed) return { text: failed }
    } else {
      void refresh($)
    }
    return {
      text: isPlaced
        ? 'The Factory pane is open beside the chat.'
        : 'The Factory pane is ready; widen the window (or open the pane from the panes menu) to see it.',
    }
  }

  if (lower === 'help') return { text: HELP }

  if (lower === 'list') {
    const failed = await loadFactories($)
    if (failed) return { text: failed }
    const list = (await read($, factories)) ?? []
    if (list.length === 0) return { text: 'You have no factories yet. Make one on app.codebook.work.' }
    const lines = list.map(
      f => `${f.name}${f.warehouse ? ` (${f.warehouse})` : ''}${f.mayStart ? '' : ' · watch only'}${f.url ? ` ${f.url}` : ''}`,
    )
    return { text: lines.join('\n') }
  }

  if (lower === 'use') return { text: await useCommand($, rest) }

  if (lower === 'run' || lower === 'start') {
    const usage = '/factory run <factory> "<story title>"'
    if (rest.length === 0) return { text: `Usage: ${usage}\n\n${HELP}` }
    const failed = await loadFactories($)
    if (failed) return { text: failed }
    const names = ((await read($, factories)) ?? []).map(f => f.name)
    const split = splitRun(rest, names, (await read($, picked))?.name ?? null)
    if (split !== null && !split.title) {
      return { text: `What should ${split.factory} make? Usage: ${usage}` }
    }
    if (split === null) {
      return {
        text: `Which factory? Start with one of yours: ${names.map(name => `"${name}"`).join(', ')}.\nUsage: ${usage}`,
      }
    }
    const request = startRequest(split.factory, split.title)
    const filled = await $.prompt.fill({ text: request, mode: 'replace' })
    await openPane($)
    return {
      text: filled.isFilled
        ? 'The request is in your prompt box: press Enter. Claude, as the factory manager, will write the stories, put them in their column, then run the stations here.'
        : `Send this in the chat to start the story: ${request}`,
    }
  }

  if (lower === 'manage') return { text: await watchWorkflow($, rest) }
  if (lower === 'backlog') return { text: await backlogText($, rest) }

  if (lower === 'report') {
    const order = rest.at(-1) ?? '', factory = rest.slice(0, -1).join(' ')
    if (!factory || !/^wo-?[1-9]\d*$/i.test(order)) return { text: 'Usage: /factory report <factory> <WO-7>' }
    const got = await call<WorkOrderReport>($, 'work_orders', { factory, order })
    if (!got.ok) return { text: got.message }
    return { text: orderReport(got.data) }
  }
  if (lower === 'status') {
    void flushUsage($)
    const status = await statusText($)
    return { ...status, text: [status.text, ...await usageStatus($)].join('\n') }
  }

  if (lower === 'follow') {
    const generation = await continuationGeneration($)
    const [storyRef = '', ...factoryWords] = rest
    const factory = factoryWords.join(' ')
    if (!storyRef) return { text: 'Usage: /factory follow <story> [<factory>]' }
    const args: Record<string, unknown> = { story: storyRef }
    if (factory) args.factory = factory
    const got = await call<Status>($, 'story_status', { ...args, limit: 1 })
    await setLink($, got)
    if (!got.ok) return { text: got.message }
    const s = got.data
    if (!await follow($, {
      story: s.story.story,
      factory: s.factory.factory,
      factoryName: s.factory.name,
      workflow: s.workflow?.workflow ?? null,
      reference: s.story.reference,
      title: s.story.title,
      url: s.url ?? null,
    }, generation)) return { text: 'Following was cancelled by /factory stop.' }
    await openPane($)
    return { text: `Following ${s.story.reference} "${s.story.title}" in ${s.factory.name}.` }
  }

  if (lower === 'outside' || lower === 'inside') {
    const always = rest[0]?.toLowerCase() === 'always'
    if (rest.length > (always ? 1 : 0)) return { text: `Usage: /factory ${lower} [always]` }
    return { text: await outsideCommand($, lower === 'outside', always) }
  }

  if (lower === 'folders') return { text: await foldersText($) }
  if (lower === 'folder') return { text: await folderCommand($, rest) }
  if (lower === 'computer') {
    return { text: await computerCommand($, rest, async word => {
      if (await loadFactories($)) return null
      const list = (await read($, factories)) ?? []
      const found = list.find(one => one.factory === word || one.name.toLowerCase() === word.toLowerCase())
      return found ? { factory: found.factory, name: found.name } : null
    }) }
  }

  if (lower === 'stop') {
    await unfollow($)
    return { text: 'Stopped following the story and watching for workflow readiness. The workflow keeps moving on app.codebook.work.' }
  }

  return { text: `I don't know "/factory ${verb}".\n\n${HELP}` }
}
