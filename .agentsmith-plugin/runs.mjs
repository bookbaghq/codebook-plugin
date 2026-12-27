// The CodeBook runs claimed in this AgentSmith run. AgentSmith opens the hooks once for each run and keeps them in one
// place until it ends, so this module remembers. A loop is the agent itself or one of its helpers, by its `run.id`; a
// helper's id is its agent's with `_h<n>` behind it. A claim belongs to the loop that made it.
import { liveClaims } from '../hooks/guard/guard.ts'

export const TOOLS = 'codebook__'
export const claims = []
// Two calls in a single turn can both reach PreToolUse before either has a receipt.
export const pending = new Map()

/** The loops that worked a station, and what each finished helper that did not has used. */
export const stations = new Set()
export const helpers = new Map()

/** The CodeBook guide each loop has read and still has, by its `run.id` (hooks/shared/calls.mjs). */
export const guides = new Map()

export const live = () => liveClaims(claims, Date.now())
export const claimOfRun = run => claims.find(one => one.run === Number(run))
export const drop = run => {
  const at = claims.findIndex(one => one.run === run)
  if (at >= 0) claims.splice(at, 1)
}

const less = (now, before = 0) => (Number.isFinite(now) ? Math.max(0, now - before) : undefined)

/** A tool, a server or a skill in the counts. Two versions of one skill are counted apart. */
const same = (a, b) => a.name === b.name && a.version === b.version

/** `now` without what was already there at `before`: what a loop did since. What is unknown stays out. */
export function since(now, before = {}) {
  const out = { agent: 'agentsmith', ...(now.model ? { model: now.model } : {}) }
  const asked = before.requests?.count > 0
  if (now.turns !== undefined) out.turns = less(now.turns, before.turns)
  if (now.requests) out.requests = { count: less(now.requests.count, before.requests?.count), errors: less(now.requests.errors ?? 0, before.requests?.errors) }
  if (now.tokens && (!asked || before.tokens)) {
    out.tokens = Object.fromEntries(Object.entries(now.tokens).map(([key, value]) => [key, less(value, before.tokens?.[key])]))
  }
  if (now.cost_usd !== undefined && (!asked || before.cost_usd !== undefined)) {
    out.cost_usd = less(now.cost_usd, before.cost_usd)
    if (now.cost_source) out.cost_source = now.cost_source
  }
  for (const [group, main] of [['tools', 'calls'], ['skills', 'uses'], ['mcp_servers', 'calls']]) {
    const rows = (now[group] ?? []).map(one => {
      const old = before[group]?.find(other => same(other, one)) ?? {}
      return Object.fromEntries(Object.entries(one).map(([key, value]) => [key, typeof value === 'number' ? less(value, old[key]) : value]))
    }).filter(one => one[main] > 0)
    if (rows.length) out[group] = rows
  }
  return out
}

const GUESSED = ['provider', 'metered', 'estimated']

/** Two loops' work as one. A total one of them does not know is not known. */
export function together(a, b) {
  const out = { ...a, ...(a.model ? {} : b.model ? { model: b.model } : {}) }
  if (a.turns !== undefined || b.turns !== undefined) out.turns = (a.turns ?? 0) + (b.turns ?? 0)
  if (a.requests || b.requests) out.requests = { count: (a.requests?.count ?? 0) + (b.requests?.count ?? 0), errors: (a.requests?.errors ?? 0) + (b.requests?.errors ?? 0) }
  const silent = one => !one.requests?.count
  for (const key of ['tokens', 'cost_usd']) {
    if ((a[key] === undefined && !silent(a)) || (b[key] === undefined && !silent(b))) delete out[key]
    else if (key === 'cost_usd') { if (a[key] !== undefined || b[key] !== undefined) out[key] = (a[key] ?? 0) + (b[key] ?? 0) }
    else if (a[key] || b[key]) {
      out[key] = { ...a[key] }
      for (const [name, value] of Object.entries(b[key] ?? {})) out[key][name] = (out[key][name] ?? 0) + value
    }
  }
  delete out.cost_source
  // The less certain of the two says what the sum is worth.
  const source = [a.cost_source, b.cost_source].filter(Boolean).sort((x, y) => GUESSED.indexOf(y) - GUESSED.indexOf(x))[0]
  if (out.cost_usd !== undefined && source) out.cost_source = source
  for (const group of ['tools', 'skills', 'mcp_servers']) {
    const rows = (a[group] ?? []).map(one => ({ ...one }))
    for (const one of b[group] ?? []) {
      const row = rows.find(other => same(other, one))
      if (!row) rows.push({ ...one })
      else for (const [key, value] of Object.entries(one)) if (typeof value === 'number') row[key] = (row[key] ?? 0) + value
    }
    if (rows.length) out[group] = rows.slice(0, 32)
  }
  return out
}

/** What was done for a claim: its loop since the claim, and the helpers that loop started since. */
export function workOn(claim, activity) {
  let done = since(activity, claim.before)
  for (const [loop, helper] of helpers) {
    if (loop.startsWith(`${claim.agentId}_h`) && !claim.helpersBefore.includes(loop)) done = together(done, helper)
  }
  return done
}
