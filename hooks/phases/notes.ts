// What an answer of CodeBook's asks of the host, in one line. Only its structured decisions count: no agent is chosen here
// and no permission given. Shared with AgentSmith.

type Reply = {
  delegation?: { version?: number }
  lessons?: { waiting?: number }
  assignment?: unknown
  state?: string
  agent?: { instructions?: unknown }
  recorded?: boolean
  verification_queued?: boolean
  cases_queued?: boolean
  brief?: { run_here?: { execution?: unknown } }
  agent_monitoring?: boolean
  reporting_version?: number
  native_usage_version?: number
  verification_contract?: { harness?: boolean; cases?: boolean }
}

export function hostGuidance(tool: string, data: unknown): string | null {
  if (!data || typeof data !== 'object') return null
  const reply = data as Reply
  if (tool === 'factory_guide') {
    if (reply.delegation?.version === 1) {
      const pending = Number(reply.lessons?.waiting) || 0
      return 'Request the CodeBook project agent with delegation.request and assignment project. Follow its handoffs.' +
        (pending ? ' Put ' + pending + (pending === 1 ? ' waiting lesson' : ' waiting lessons') + ' in place with the improve assignment.' : '')
    }
    if (!reply.assignment) return null
    if (reply.state === 'needs_consent') return 'Ask in chat before requesting a one-time helper. No station settings change.'
    if (reply.state !== 'ready' || !reply.agent?.instructions) return 'No usable skill was returned. Report the gap.'
    return 'Use the returned agent instructions, task and rules within existing authority. A station keeps its own frozen brief.'
  }
  if (tool === 'complete_work' && reply.recorded) {
    if (reply.verification_queued === false || reply.cases_queued === false) return 'Completion recorded. Report the delivery gap. Do not repeat the station.'
    return 'Refresh story_status and the guide. Check report delivery and waiting lessons.'
  }
  if (tool !== 'claim_work' || !reply.brief?.run_here?.execution) return null
  let note = 'Follow the frozen execution skill in the authorized sandbox. Report missing capabilities. '
  if (reply.agent_monitoring !== true || reply.reporting_version !== 2) return note + 'Omit verification fields.'
  note += 'Send measured checks once on complete_work. CodeBook links monitored usage to the story. Skip duplicate reports. Use TokenFox completed_work for story and PR usage when enabled.'
  if (reply.native_usage_version === 1) {
    note += ' Claude Code automatically reports cumulative usage for confirmed requests, even after interruption. It retries after restart or reconnect.' +
      ' CodeBook counts each request once across resume and completion. A replacement claim counts separately.' +
      ' Start local helpers inside this claim and wait for them. Record the exact PR on its publishing run. The meter includes helpers and estimates supported subscription costs.' +
      ' Leave missing readings unknown and never submit tokens manually.'
  }
  if (reply.verification_contract?.harness === true) note += ' Set verification.harness to agentsmith for AgentSmith checks. Keep activity.agent with the session that held the claim.'
  if (reply.verification_contract?.cases === true) note += ' Include sanitized cases, tester, plan and where_ran.'
  return note
}
