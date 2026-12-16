// Read-only handoff, rendered from the same work_orders response used by chat.
// A milestone is a group of stories: it is done when the manager judges all its stories done (no milestone checks).
// CodeBook runs no agent and meters nothing itself since 12 Dec 2026: the cost shown is what the working sessions reported.
type Milestone = { milestone: number; label: string; state?: string }
type ExecutionLimits = { deadline: string | null; deadline_reached: boolean; last_refusal?: string }
export type WorkOrderReport = {
  order?: string
  work_order: { reference: string; title: string; status: string; paused: boolean; execution_limits?: ExecutionLimits | null }
  factory_paused: boolean
  milestones: Milestone[]
  questions: { question: string }[]
  money: { total_usd: number | null; complete: boolean; tokens: number } | null
}

export function orderReport(report: WorkOrderReport): string {
  const w = report.work_order
  const lines = [`${w.reference}: ${w.title} — ${w.status}${w.paused ? ' (paused)' : ''}${report.factory_paused ? ' (factory paused)' : ''}`]
  const limits = w.execution_limits
  if (limits?.deadline) lines.push('Deadline: ' + limits.deadline + (limits.deadline_reached ? ' (reached). New work is held.' : '.'))
  if (limits?.last_refusal) lines.push('Last operation held: ' + limits.last_refusal)
  for (const m of report.milestones) lines.push(`Milestone ${m.milestone}: ${m.label}${m.state ? ` — ${m.state.replace(/_/g, ' ')}` : ''}`)
  if (!report.milestones.length) lines.push('No numbered milestones.')
  for (const q of report.questions) lines.push(`Open question: ${q.question}`)
  const money = report.money
  if (!money || money.total_usd == null) lines.push('Reported cost: no dollar total available.')
  else lines.push(`Reported cost: $${money.total_usd.toFixed(4)}${money.complete ? '' : ' (partial)'}.`)
  return lines.join('\n')
}
