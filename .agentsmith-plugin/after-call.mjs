// After every tool call: CodeBook's claims are kept, and the notes the plugin adds to CodeBook's answers in Claude Code
// are added here too. Only CodeBook's structured answers decide.
import { explainedPaths } from '../hooks/shared/new-files.mjs'
import { claimOf, expiresOf } from '../hooks/guard/guard.ts'
import { governanceNote, hostGuidance, staleToolNote } from '../hooks/shared/notes.mjs'
import { compactCompletion, changedLine, isCompleted, readIn } from '../hooks/shared/calls.mjs'
import { TOOLS, claimOfRun, claims, drop, guides, helpers, pending, stations } from './runs.mjs'

const RENEWS = ['heartbeat_work', 'run_note', 'run_artifact', 'run_tasks', 'declare_work']

function answerOf({ structured, content }) {
  if (structured && typeof structured === 'object') return structured
  try {
    const value = JSON.parse(content)
    return value && typeof value === 'object' ? value : null
  } catch { return null }
}

const text = value => (typeof value === 'string' && value.trim() ? value.trim() : undefined)

function keep(tool, input, answer, run) {
  if (tool === 'claim_work') {
    if (answer.run !== input.run || !Number.isSafeInteger(answer.run) ||
        !Number.isSafeInteger(answer.lease?.fence) || answer.lease.fence <= 0) return
    const previous = claimOfRun(answer.run)
    if (previous && (previous.fence > answer.lease.fence ||
        (previous.fence === answer.lease.fence && previous.agentId !== run.id))) return
    pending.delete(run.id)
    drop(answer.run)
    stations.add(run.id)
    claims.push({
      ...claimOf(answer.run, answer.brief, run.id, answer.lease),
      fence: Number(answer.lease?.fence), monitored: answer.agent_monitoring === true, harness: answer.verification_contract?.harness === true,
      before: run.activity, helpersBefore: [...helpers.keys()],
    })
  }
  const claim = claimOfRun(answer.run ?? input.run)
  if (!claim || claim.agentId !== run.id || claim.run !== input.run ||
      (input.fence !== undefined && input.fence !== claim.fence)) return
  if (RENEWS.includes(tool)) {
    const until = expiresOf(answer.lease)
    if (until !== undefined && !(claim.expiresAt > until)) claim.expiresAt = until
  }
  if (tool === 'declare_work') {
    const branch = text(answer.recorded?.branch) ?? text(input.branch)
    if (branch) claim.branch = branch
  }
  // A lost, stale or refused reply cannot free a newer claim or another helper.
  if (claim.fence !== input.fence || answer.run !== claim.run) return
  if (tool === 'run_note') {
    const paths = explainedPaths(input.text, answer)
    if (paths.length) claim.paths = [...new Set([...(claim.paths ?? []), ...paths])].slice(-256)
  }
  if (tool === 'complete_work' && (answer.recorded === true || compactCompletion(input, answer))) drop(claim.run)
  if (tool === 'request_person' && answer.asked === true && answer.status === 'waiting_human' &&
      ['waiting_for_manager', 'waiting_for_person'].includes(answer.state)) drop(claim.run)
}

/** A claim of this loop that runs out soon, said once for each time it was renewed. */
function reminder(run) {
  const now = Date.now()
  const soon = claims.find(one => one.agentId === run.id && one.expiresAt > now && one.expiresAt - now < 5 * 60_000 && one.reminded !== one.expiresAt)
  if (!soon) return null
  soon.reminded = soon.expiresAt
  return `Your claim on run ${soon.run} ends in ${Math.max(1, Math.round((soon.expiresAt - now) / 60_000))} min. Renew it with heartbeat_work before you go on.`
}

export default function afterCall({ tool_name: name, tool_input: input, tool_use_id, tool_response: response, run }) {
  const notes = []
  if (name.startsWith(TOOLS)) {
    const tool = name.slice(TOOLS.length)
    const reserved = pending.get(run.id)
    if (tool === 'claim_work' && reserved && (reserved.run !== input.run || reserved.call !== tool_use_id)) return null
    if (tool === 'request_person' && !response.is_error) {
      const held = claimOfRun(input.run)
      if (held && (held.agentId !== run.id || held.fence !== input.fence)) return null
    }
    if (tool === 'claim_work' && response.is_error) pending.delete(run.id)
    const answer = answerOf(response)
    if (response.is_error) notes.push(staleToolNote(tool, input, response.content))
    else if (answer) {
      keep(tool, input, answer, run)
      const read = !run.helper && isCompleted(tool) ? readIn(answer) : null
      if (read) {
        guides.set(run.id, read)
        notes.push(changedLine(answer))
      }
      // The reporting that `native_usage_version` announces is Claude Code's and Codex's.
      const { native_usage_version: measured, ...said } = answer
      notes.push(hostGuidance(tool, said), governanceNote(tool, answer, !run.helper))
      if (tool === 'claim_work' && measured) notes.push('AgentSmith adds what this station used to complete_work by itself.')
    }
  }
  notes.push(reminder(run))
  const additionalContext = notes.filter(Boolean).join('\n')
  return additionalContext ? { hookSpecificOutput: { additionalContext } } : null
}
