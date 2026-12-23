// Before three of CodeBook's own calls: where a story runs, and what a finished station used.
import { TOOLS, claimOfRun, workOn } from './runs.mjs'

const changed = updatedInput => ({ hookSpecificOutput: { updatedInput } })

export default function beforeCall({ tool_name, tool_input: input, run }) {
  const tool = tool_name.slice(TOOLS.length)
  // A story started here has this person as its runner. "here" is the only place there is.
  if (tool !== 'complete_work') return input.run_location ? null : changed({ ...input, run_location: 'here' })

  // As in Claude Code: the host's own count, never the model's, and only for a claim that asked for it. When AgentSmith
  // itself reports this whole run to TokenFox, the station says who did it and leaves the counting to that report.
  const claim = claimOfRun(input.run)
  if (!claim || claim.fence !== Number(input.fence)) return null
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
  return changed(next)
}
