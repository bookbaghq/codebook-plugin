// The timer behind the Factory pane: it follows the stories the person chose, and the workflow this session watches.

import { atom, read } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { CodebookWatch } from '../../types'
import { flushContinuation, hasContinuation, pollContinuation } from './continuation'
import { flushAsk, refresh, refreshWatched, setLink, takePollSoon } from './factory'

// Declared again here: the engine reads state only through atoms written in the same file. Keep each tag as factory.ts has it.
const active = atom({ plugin: 'codebook', key: 'active' } as const, null, { shape: 'active-2' })
const story = atom({ plugin: 'codebook', key: 'story' } as const, null, { shape: 'story-6' })
const watched = atom({ plugin: 'codebook', key: 'watched' } as const, [] as CodebookWatch[], { shape: 'watched-2' })

const POLL_MS = 4000
const QUIET_POLL_MS = 30000

// Module memory: rebuilt after a reload from the next poll.
let lastPoll = 0
let isPolling = false

export async function tick($: EngineInterface): Promise<void> {
  await flushAsk($)
  if (isPolling) return
  const a = await read($, active)
  const others = await read($, watched)
  if (a === null && others.length === 0 && !await hasContinuation($)) return
  const s = await read($, story)
  const now = await $.clock.now()
  const isQuiet = (a === null || (s !== null && s.finished !== null)) && others.length === 0
  if (now - lastPoll < POLL_MS - 200) { await flushContinuation($); return }
  const isAsked = takePollSoon()
  if (isQuiet && !isAsked && now - lastPoll < QUIET_POLL_MS - 200) { await flushContinuation($); return }
  isPolling = true
  try {
    lastPoll = now
    if (a !== null) await refresh($)
    await refreshWatched($)
    const monitored = new Set(others.map(one => one.story))
    if (a) monitored.add(a.story)
    const observation = await pollContinuation($, monitored)
    if (observation) await setLink($, observation)
  } finally {
    isPolling = false
  }
  await flushAsk($)
  await flushContinuation($)
}
