// Codex runs each hook in a fresh process. Reserve one counter stream before
// the RPC, including simultaneous calls in the same model response.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { compactCompletion } from '../hooks/shared/calls.mjs'
import { explainedPaths, fileReason } from '../hooks/shared/new-files.mjs'

const deny = reason => ({ hookSpecificOutput: {
  hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason,
} })
const pause = new Int32Array(new SharedArrayBuffer(4))
const renewals = new Set(['heartbeat_work', 'run_tasks', 'run_note', 'run_artifact'])

function claimFile(folder, event) {
  const id = createHash('sha256').update(JSON.stringify([event.session_id, event.agent_id || null])).digest('hex')
  return join(folder, 'claim-' + id)
}

// An edit outside a code-writing CodeBook claim stays entirely with the host.
export function checkPatch(folder, event) {
  if (!event.session_id || !event.cwd || typeof event.tool_input?.command !== 'string') return
  const additions = [...event.tool_input.command.matchAll(/^\*\*\* Add File: (.+)$/gm)]
  if (!additions.length) return
  let held
  try { held = JSON.parse(readFileSync(claimFile(folder, event), 'utf8')) }
  catch (e) { if (e.code === 'ENOENT') return; return deny('Cannot read the CodeBook claim. Check story_status before creating files.') }
  if (!held?.code || !held.fence || held.until <= Date.now()) return
  if (additions.some(([, path]) => !held.paths?.includes(resolve(event.cwd, path.trim())))) return deny(fileReason(held.run))
}

export function trackClaim(folder, event, tool, reply) {
  const pre = event.hook_event_name === 'PreToolUse'
  // One counter stream per thread, even across connectors. A receipt can only
  // release the reservation belonging to the connector that issued it.
  const qa = event.tool_name.startsWith('mcp__codex_apps__codebook_qa_oauth_verification')
  if (tool !== 'claim_work' && (pre || (!renewals.has(tool) && tool !== 'complete_work' && tool !== 'request_person'))) return
  const { run, fence } = event.tool_input ?? {}
  if (!Number.isSafeInteger(run) || run < 1 || !event.session_id) return
  const file = claimFile(folder, event)
  const lock = file + '.lock'
  const wait = 'CodeBook cannot reserve this counter stream. Retry in a separate worker thread.'
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    const deadline = Date.now() + 1000
    while (true) {
      try { mkdirSync(lock); break } catch (e) {
        if (e.code !== 'EEXIST' || Date.now() >= deadline) throw e
        // No network calls under this lock. Recover after a killed hook.
        try { if (Date.now() - statSync(lock).mtimeMs > 30000) rmSync(lock, { recursive: true }) } catch {}
        Atomics.wait(pause, 0, 0, 10)
      }
    }
    try {
      let held
      try { held = JSON.parse(readFileSync(file, 'utf8')) } catch (e) { if (e.code !== 'ENOENT') throw e }
      const now = Date.now()
      if (held && held.until <= now) held = null
      function save(value) {
        writeFileSync(file + '.tmp', JSON.stringify({ ...value, qa }), { mode: 0o600 })
        renameSync(file + '.tmp', file)
      }
      if (pre) {
        if (held) return deny('CodeBook already reserved run ' + held.run + ' in this thread. Use a separate worker thread for each concurrent run, or finish the held run first.')
        save({ run, until: now + 120000 })
        return
      }
      if (held && (held.run !== run || Boolean(held.qa) !== qa)) return
      if (tool === 'claim_work') {
        if (reply?.run === run && reply.where === 'here' && Number.isSafeInteger(reply.lease?.fence) && reply.lease.fence > 0) {
          const until = Date.parse(reply.lease.expires_at)
          if (!held?.fence || reply.lease.fence >= held.fence) save({ run, fence: reply.lease.fence, code: reply.brief?.run_here?.may_change_code === true, until: Number.isFinite(until) ? until : now + 900000 })
        } else if (held && !held.fence && (reply?.error || event.tool_response?.isError || event.tool_response?.is_error)) {
          rmSync(file, { force: true })
        }
        return
      }
      if (!held?.fence || fence !== held.fence || reply?.run !== run) return
      if (held.code && tool === 'run_note' && event.cwd) {
        const paths = explainedPaths(event.tool_input.text, reply).map(path => resolve(event.cwd, path))
        if (paths.length) {
          held.paths = [...new Set([...(held.paths ?? []), ...paths])].slice(-256)
          save(held)
        }
      }
      if (tool === 'request_person' && reply.asked === true && reply.status === 'waiting_human' &&
          ['waiting_for_manager', 'waiting_for_person'].includes(reply.state)) rmSync(file, { force: true })
      if (tool === 'complete_work' && (compactCompletion(event.tool_input, reply) || (reply.recorded === true && reply.where === 'here' &&
          ['completed', 'failed', 'blocked'].includes(reply.status)))) rmSync(file, { force: true })
      if (renewals.has(tool) && reply.lease?.fence === fence) {
        const until = Date.parse(reply.lease.expires_at)
        if (until > held.until) save({ ...held, until })
      }
    } finally { rmSync(lock, { recursive: true, force: true }) }
  } catch { if (pre) return deny(wait) }
}
