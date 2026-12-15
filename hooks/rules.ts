/**
 * A station agent's allow / ask / deny rules (CodeBook's agentRules.js), as claim_work hands them over (`rules`):
 * applied here to the tools of the agent loop that holds the claim, on this computer. CodeBook enforces the same rules on
 * its own connector tools itself, so those are left to it.
 *
 * A rule is `tool` or `tool(matcher)`: `tool` a name (`bash`, `edit`, `mcp__github__create_pull_request`), `*`, or a name
 * ending in `*`; `matcher` a field of the call's input (`command`, `file_path`), present at all, or `field=a|b` (one of
 * those values). The first name of the field is found at any depth of the input. Names are compared in lower case,
 * values lower case with spaces and dashes as `_`. Deny wins over ask, and ask over allow; allow lets the call go on
 * to the person's own permission settings, it never approves a call by itself.
 */
export type AgentRules = { agent?: string; allow: string[]; ask: string[]; deny: string[] }
export type RuleVerdict = { decision: 'allow' | 'ask' | 'deny'; rule: string; agent?: string }

const RULE = /^([^\s()]+)\s*(?:\(\s*([^()]*?)\s*\))?$/
const word = (value: unknown) => String(value ?? '').trim().toLowerCase().replace(/[- ]+/g, '_')

/** `rules` from a claim_work answer, or undefined when it carries none in a shape this reads. */
export function rulesOf(value: unknown): AgentRules | undefined {
  const given = value as Partial<Record<'allow' | 'ask' | 'deny', unknown>> & { agent?: unknown } | null | undefined
  if (!given || typeof given !== 'object') return undefined
  const list = (one: unknown) => (Array.isArray(one) ? one.filter((x): x is string => typeof x === 'string' && x.trim() !== '').slice(0, 100) : [])
  const rules = { allow: list(given.allow), ask: list(given.ask), deny: list(given.deny) }
  if (!rules.allow.length && !rules.ask.length && !rules.deny.length) return undefined
  return { ...(typeof given.agent === 'string' && given.agent ? { agent: given.agent } : {}), ...rules }
}

function toolMatches(pattern: string, name: string): boolean {
  if (pattern === '*') return true
  return pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : pattern === name
}

function valuesAt(input: unknown, path: string): unknown[] {
  const [first, ...rest] = path.split('.')
  const starts: unknown[] = []
  const find = (value: unknown, depth: number): void => {
    if (depth > 10 || value === null || typeof value !== 'object') return
    if (Array.isArray(value)) { for (const one of value) find(one, depth + 1); return }
    for (const [key, one] of Object.entries(value as Record<string, unknown>)) { if (key.toLowerCase() === first) starts.push(one); find(one, depth + 1) }
  }
  find(input, 0)
  let at = starts
  for (const name of rest) {
    const next: unknown[] = []
    const step = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(step)
      else if (value && typeof value === 'object') { const hit = Object.entries(value as Record<string, unknown>).find(([key]) => key.toLowerCase() === name); if (hit) next.push(hit[1]) }
    }
    at.forEach(step)
    at = next
  }
  const leaves: unknown[] = []
  const flat = (value: unknown): void => { if (Array.isArray(value)) value.forEach(flat); else leaves.push(value) }
  at.forEach(flat)
  return leaves.filter(one => one !== null && one !== undefined && String(typeof one === 'object' ? JSON.stringify(one) : one).trim() !== '')
}

/** Does one rule's text cover this call? A rule this cannot read covers nothing. */
export function ruleMatches(text: string, tool: string, input: unknown): boolean {
  const parsed = RULE.exec(String(text).trim())
  if (!parsed?.[1]) return false
  if (!toolMatches(parsed[1].toLowerCase(), tool.toLowerCase())) return false
  const inner = (parsed[2] ?? '').trim()
  if (!inner) return true
  const at = inner.indexOf('=')
  const values = valuesAt(input, (at < 0 ? inner : inner.slice(0, at)).trim().toLowerCase())
  if (at < 0) return values.length > 0
  const wanted = new Set(inner.slice(at + 1).split('|').map(word).filter(Boolean))
  return values.some(one => typeof one !== 'object' && wanted.has(word(one)))
}

/** The rules' answer for one call: deny, then ask, then allow, from any of the rule sets held; undefined when none matches. */
export function ruleVerdict(sets: AgentRules[], tool: string, input: unknown): RuleVerdict | undefined {
  for (const decision of ['deny', 'ask', 'allow'] as const) {
    for (const set of sets) {
      const rule = set[decision].find(text => ruleMatches(text, tool, input))
      if (rule) return { decision, rule, ...(set.agent ? { agent: set.agent } : {}) }
    }
  }
  return undefined
}

/** What the person and the model are told when a rule holds a call. */
export function ruleReason(verdict: RuleVerdict): string {
  const whose = verdict.agent ? `${verdict.agent}'s rules` : 'This agent\'s rules'
  return verdict.decision === 'deny'
    ? `CodeBook: ${whose} deny this call (deny ${verdict.rule}). Leave it out, or ask the owner to change the rule on the agent's page in CodeBook.`
    : `CodeBook: ${whose} say to ask first (ask ${verdict.rule}).`
}
