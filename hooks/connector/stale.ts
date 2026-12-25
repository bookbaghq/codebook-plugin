// A CodeBook call refused because the session's tool list is older than the server (SD-392).
//
// A session keeps the connector's tool schemas it loaded when it connected. When CodeBook later gives a tool an object
// or boolean argument (ask_person's proposed_action, answer_question's approve), an older schema still declares no such
// field, so the client sends the value as a JSON string and the server refuses it ("proposed_action is { tool, args }.",
// "approve is true or false."). Nothing in that refusal says why. This adds one line to the refused call's context:
// the tool list is out of date. A fork of the conversation does not refresh it (sessions share one cached list) and the
// desktop reconnect refuses a server that is already connected, so the note names what does work: for an owner approval,
// the question the CodeBook guard writes (answer_question with approve); otherwise the server's announced change or a
// new app process. It never sends the person to click anything (owner, 6 Dec 2026).

/** The server's own words when an argument has the wrong type. Any other refusal (CONFLICT, FORBIDDEN, ...) is not this. */
const TYPE_REFUSAL = [/\{\s*tool\s*,\s*args\s*\}/i, /\b(?:is|must be)\s+(?:true or false|an object|a boolean)\b/i]

/** Fields of a tool.call event that are the host's, not the tool's arguments. */
const NOT_ARGUMENTS = new Set(['tool', 'agentId', 'toolUseId', 'origin'])

/** A string that is plainly a JSON object or array, or a boolean, sent where the value itself was meant. */
function stringified(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const text = value.trim()
  if (text === 'true' || text === 'false') return true
  if (!/^[[{]/.test(text)) return false
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null
  } catch {
    return false
  }
}

/** The refusal's text, from the reply's text and its structured error. */
export function refusalText(ran: { text?: unknown; result?: unknown }): string {
  const parts: string[] = []
  if (typeof ran.text === 'string') parts.push(ran.text)
  const result = ran.result as { structuredContent?: { error?: unknown }; content?: unknown } | undefined
  const error = result?.structuredContent?.error
  const message = typeof error === 'string' ? error : (error as { message?: unknown } | undefined)?.message
  if (typeof message === 'string') parts.push(message)
  if (Array.isArray(result?.content)) {
    for (const one of result.content) {
      const text = (one as { text?: unknown } | null)?.text
      if (typeof text === 'string') parts.push(text)
    }
  }
  return parts.join('\n')
}

/**
 * The one line for a call CodeBook refused because an object or boolean argument arrived as a string, or null for any
 * other refusal. `tool` is the connector tool's own name (ask_person), `args` the call as the model made it, `error` the
 * refusal's text. Only argument names reach the line, never their values.
 */
export function staleToolNote(tool: string, args: unknown, error: string): string | null {
  if (!error || !TYPE_REFUSAL.some(pattern => pattern.test(error))) return null
  if (typeof args !== 'object' || args === null) return null
  const sent = Object.entries(args as Record<string, unknown>).filter(([name, value]) => !NOT_ARGUMENTS.has(name) && stringified(value)).map(([name]) => name)
  if (sent.length === 0) return null
  const named = sent.filter(name => new RegExp(`\\b${name.replace(/[^\w]/g, '')}\\b`).test(error))
  const which = (named.length ? named : sent).join(', ')
  return `CodeBook refused ${tool}: ${which} arrived as a string, so this session's CodeBook tool list is older than the server's. For an owner approval, use the question the guard wrote (the OWNER_APPROVAL_REQUIRED answer names its id): answer_question with the owner's words and approve true or false, no proposed_action needed. Otherwise the list refreshes when the server announces a change or in a new app process. Never ask the person to click, and do not start a fork for it.`
}
