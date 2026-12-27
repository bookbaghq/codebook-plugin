// Before CodeBook's own calls: where a story runs, which workflow it is for, what changed since the last read, and what a
// finished station used.
import { fileReason } from '../hooks/shared/new-files.mjs'
import { completed } from '../hooks/shared/calls.mjs'
import { TOOLS, claimOfRun, guides, live, pending, workOn } from './runs.mjs'

/** As in Claude Code: the host's own count, never the model's, and only for a claim that asked for it. When AgentSmith
 *  itself reports this whole run to TokenFox, the station says who did it and leaves the counting to that report. */
function counted(input, run) {
  const claim = claimOfRun(input.run)
  if (!claim || claim.agentId !== run.id || claim.fence !== Number(input.fence)) return input
  const next = { ...input }
  if (claim.monitored) {
    const done = workOn(claim, run.activity)
    next.activity = run.reports_usage ? { agent: 'agentsmith', ...(done.model ? { model: done.model } : {}) } : done
    if (done.model) next.model = done.model
  } else delete next.activity
  if (next.verification) {
    const { harness, ...verification } = next.verification
    next.verification = claim.harness ? { ...verification, harness: harness ?? 'agentsmith' } : verification
  }
  return next
}

export default function beforeCall({ tool_name, tool_input: input, tool_use_id, run, factory }) {
  if (tool_name === 'write_file' || tool_name === 'computer_write') {
    const held = live().find(one => one.agentId === run.id && one.writesCode === true)
    if (!held || held.paths?.includes(input.path ?? input.file_path)) return null
    return { hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason: fileReason(held.run) } }
  }
  const tool = tool_name.slice(TOOLS.length)
  if (tool === 'claim_work' && Number.isSafeInteger(input.run) && input.run > 0) {
    if (live().some(claim => claim.agentId === run.id) || pending.get(run.id)?.until > Date.now()) {
      return { hookSpecificOutput: { permissionDecision: 'deny', permissionDecisionReason:
        'This agent already holds or is claiming a station. Check story_status before retrying. Use a separate helper for concurrent work.' } }
    }
    pending.set(run.id, { call: tool_use_id, run: input.run, until: Date.now() + 120000 })
  }
  let next = input
  if (tool === 'complete_work') next = counted(input, run)
  // A story started here has this person as its runner. "here" is the only place there is.
  if (['start_story', 'confirm_stories'].includes(tool) && !input.run_location) next = { ...next, run_location: 'here' }
  // The workflow this agent was given, and the revision of the guide it still has. A helper works from its run's own brief.
  if (!run.helper) {
    const given = factory?.workflow ? { factory: factory.id, workflow: factory.workflow.id } : null
    const more = completed(tool, next, given, guides.get(run.id) ?? null)
    if (more) next = { ...next, ...more }
  }
  return next === input ? null : { hookSpecificOutput: { updatedInput: next } }
}
