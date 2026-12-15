// Only CodeBook's structured decisions affect the hook. Never echo service text as plugin instructions.
export function governanceNote(tool: string, data: unknown, main: boolean): string | null {
  const reply = data as { governance?: { changed?: boolean; actions?: string[]; state?: string }; host?: unknown; connections?: { apps?: unknown[] } } | null
  if (tool === 'factory_guide' && main && reply?.connections?.apps) {
    return 'For each target, read factory_guide with governance_repository before planning. Match governance services by service_id and repository. Read their skills and live requirements before assigning work.'
  }
  if (tool === 'factory_guide' && reply?.host) return 'Combine the host rules with connected app requirements. Unavailable sections are unknown. Check the actual target again before publication.'
  const g = reply?.governance
  if (!g || !['claim_work', 'declare_work', 'heartbeat_work'].includes(tool)) return null
  if (g.state === 'unavailable') return 'Governance could not be verified. Tell the manager and recheck before publication.'
  if (g.state === 'choose_repository') return 'Check each target repository separately with the manager.'
  const actions = Array.isArray(g.actions) ? g.actions : []
  if (!g.changed && actions.length === 0) return null
  const notes = ['Review current governance with the manager before publication. Replan changed requirements.']
  if (actions.includes('stop_publication')) notes.push('Stop publication and resolve the blocking rule.')
  if (actions.includes('independent_review')) notes.push('The manager should assign an independent reviewer for this commit, using a temporary reviewer (codebook:governance-reviewer) when the workflow has none.')
  if (actions.includes('human_review') || actions.includes('security_review')) notes.push('Route required human approvals to eligible people. Agent feedback cannot satisfy them.')
  return notes.join(' ')
}
