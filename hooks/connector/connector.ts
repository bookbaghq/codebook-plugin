// Calls to the CodeBook connector (https://app.codebook.work/mcp) through the session's own MCP connection.
// The engine holds the OAuth sign-in; this module never sees a token.

import type { EngineInterface, McpToolResult } from 'claude-code'

/** The server's key in .mcp.json. */
const SERVER_KEY = 'codebook'
const PLUGIN_SERVER = 'plugin:codebook:codebook'

export type Called<T> =
  | { ok: true; data: T }
  | { ok: false; code: string; message: string; isSignIn: boolean }

const SIGN_IN =
  `Sign in to CodeBook first: open /mcp (in the desktop app, the connectors menu), pick "${PLUGIN_SERVER}" and choose Authenticate. You sign in with your Bookbag account. If /mcp is not there, run \`claude mcp login ${PLUGIN_SERVER}\` in a terminal.`
const CONNECTOR_UNAVAILABLE: Called<never> = {
  ok: false,
  code: 'CONNECTOR_UNAVAILABLE',
  message: `Claude Code did not make the private CodeBook plugin connector (${PLUGIN_SERVER}) available in this session. Check /mcp. If only the claude.ai connector appears, start Claude Code from a terminal with ENABLE_CLAUDEAI_MCP_SERVERS=false claude. This hides claude.ai connectors for only this session. Then check /mcp for ${PLUGIN_SERVER}.`,
  isSignIn: false,
}

/** The three calls the pane makes on its own; auto mode needs an allow rule for each. */
export const PANE_READS = ['list_factories', 'story_status', 'story_trail'] as const

const AUTO_MODE = `Auto mode refused the pane's own read: it was not made from a message of yours. Allow the pane's three read-only calls in ~/.claude/settings.json under permissions.allow (${PANE_READS.map(tool => `mcp__plugin_codebook_codebook__${tool}`).join(', ')}), then press Refresh. Changes still go through your prompt box.`

let serverName: string | null = null

/** Connects the plugin's server (once) and answers the name `$.mcp.call` takes. */
async function server($: EngineInterface): Promise<Called<string>> {
  if (serverName !== null) return { ok: true, data: serverName }
  let connected = await $.mcp.connect(PLUGIN_SERVER)
  const useManifestKey = !connected.isConnected && connected.reason === 'unlisted'
  // The manifest lookup can load the connector on demand, but Claude Code can resolve it to a public connector at the same URL.
  if (useManifestKey) connected = await $.mcp.connect(SERVER_KEY)
  if (connected.isConnected) {
    if (connected.server !== PLUGIN_SERVER) return CONNECTOR_UNAVAILABLE
    serverName = connected.server
    return { ok: true, data: serverName }
  }
  const isSignIn = connected.reason === 'auth'
  if (connected.reason === 'unlisted' || (isSignIn && useManifestKey && !connected.message.includes(PLUGIN_SERVER))) {
    return CONNECTOR_UNAVAILABLE
  }
  return {
    ok: false,
    code: isSignIn ? 'SIGN_IN' : connected.reason.toUpperCase(),
    message: isSignIn ? SIGN_IN : connected.message,
    isSignIn,
  }
}

/** An answer the plugin could not read as JSON: said as such, never taken for an answer with nothing in it (#293). */
class Unreadable {
  /** `saved`: the file the engine's note named, when it was not read as the answer; `why`: what stopped that. */
  constructor(readonly text: string, readonly saved: string | null, readonly why: string | null = null) {}
}

/**
 * The file an engine's note names for an answer too large to hand over (#293, found with Claude Code 2.1.332). An
 * answer with structuredContent reaches a plugin as one text block of JSON; over 50,000 characters the engine saves
 * that JSON in the session's `tool-results` folder and hands over this note with a short preview instead:
 *
 *   <persisted-output>
 *   Output too large (63.7KB). Full output saved to: /…/tool-results/toolu_plugin_….txt
 *
 * This is the first refusal, by spelling alone: a path that is not a file in a folder named `tool-results`. The note
 * is text, and a connector could send text that looks like it, so the path is only a claim: `ownSavedAnswer` decides
 * whether the file is read.
 */
export function savedAnswer(text: string): string | null {
  if (!text.startsWith('<persisted-output>')) return null
  const path = /saved to: *([^\r\n]+)/.exec(text)?.[1]?.trim()
  if (!path) return null
  const parts = path.replace(/\\/g, '/').split('/')
  return parts.length > 2 && parts.at(-2) === 'tool-results' && parts.at(-1) && !parts.includes('..') ? path : null
}

/** What the engine last said of a session on a classic hook event: its id and where it keeps its transcript. */
let said: { session: string; transcript: string } | null = null

/**
 * Keeps what a classic hook event says of its session (#293). The engine has no call for the transcript's path in
 * every version this plugin runs on (Claude Code 2.1.325 has none; `$.session.info()` came later), but each classic
 * event carries `session_id` and `transcript_path`, the fields a settings hook reads on its input. register.tsx
 * hands over `classic.SessionStart` (startup, resume, clear, compact, fork) and `classic.UserPromptSubmit`.
 *
 * Kept in memory only: a reload of the hooks module forgets it until the next of those events.
 */
export function sessionSaid(e: { session_id?: unknown; transcript_path?: unknown }): void {
  if (typeof e.session_id === 'string' && e.session_id && typeof e.transcript_path === 'string') {
    said = { session: e.session_id, transcript: e.transcript_path }
  }
}

/**
 * Whether the file a note names is this session's own saved answer: its real path to read, or why it is not read.
 *
 * The session's folder comes from the engine, never from the note: a classic event's `transcript_path` (`sessionSaid`)
 * is `…/projects/<project>/<session id>.jsonl`, and the engine keeps what it saves for that session beside it, in
 * `<session id>/tool-results/`. It counts only while the event's `session_id` is `$.session.id()`, so a path kept from
 * before a clear or a resume names no folder. The file is read only when it is a regular file, is not itself a
 * symbolic link, and lands (every link followed) directly inside where that folder lands. So a link out of the folder,
 * another session's folder and any other folder named `tool-results` are refused. A session that keeps no transcript
 * on this computer, or one no classic event has spoken of yet, names no folder, and then nothing is read. Never throws.
 *
 * Checked a moment before the read, not held until it; a hard link keeps its own spelling and is not told apart.
 */
export async function ownSavedAnswer($: EngineInterface, path: string): Promise<{ real: string } | { refused: string }> {
  const session = await $.session.id().catch(() => '')
  const transcript = said !== null && session !== '' && said.session === session ? said.transcript : ''
  if (!/\.jsonl$/i.test(transcript)) return { refused: 'cannot be checked: Claude Code did not say where this session keeps its files' }
  const folder = await $.fs.stat(`${transcript.slice(0, -'.jsonl'.length)}/tool-results`, { resolve: true }).catch(() => undefined)
  if (folder?.kind !== 'dir' || !folder.realPath) return { refused: "cannot be checked: this session's own tool-results folder was not found" }
  const file = await $.fs.stat(path, { resolve: true }).catch(() => undefined)
  if (file === undefined) return { refused: 'is not there' }
  if (file.realPath === undefined) return { refused: 'leads nowhere, or Claude Code withheld it' }
  if (file.isLink) return { refused: 'is a symbolic link' }
  if (file.kind !== 'file') return { refused: 'is not a regular file' }
  // Real path against real path, with the separator the engine itself wrote.
  const root = folder.realPath.replace(/[\\/]$/, '') + (folder.realPath.startsWith('/') ? '/' : '\\')
  const name = file.realPath.startsWith(root) ? file.realPath.slice(root.length) : ''
  return name && !/[\\/]/.test(name) ? { real: file.realPath } : { refused: "is not in this session's own tool-results folder" }
}

async function payload($: EngineInterface, result: McpToolResult): Promise<unknown> {
  if (result.structuredContent !== undefined) return result.structuredContent
  const text = result.content.find(block => block.type === 'text')?.text
  if (text === undefined) return null
  try {
    return JSON.parse(text)
  } catch {
    // Not JSON: a saved answer, a cut one, or plain words.
  }
  const saved = savedAnswer(text)
  if (saved === null) return new Unreadable(text, null)
  const own = await ownSavedAnswer($, saved)
  if ('refused' in own) return new Unreadable(text, saved, own.refused)
  try {
    return JSON.parse(await $.fs.read(own.real))
  } catch {
    // Gone since the look, too large to read or not JSON.
    return new Unreadable(text, saved, 'could not be read as JSON')
  }
}

/** Calls one connector tool. A refusal (NOT_FOUND, CONFLICT, ...) is a result, never a throw. */
export async function call<T>($: EngineInterface, tool: string, args: Record<string, unknown>): Promise<Called<T>> {
  const named = await server($)
  if (!named.ok) return named
  let result: McpToolResult
  try {
    result = await $.mcp.call(named.data, tool, args)
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error)
    // The engine's refusal names the call and the permission check; say it in the pane's words.
    const message = /classifier|permission|refused/i.test(raw)
      ? `Claude Code's permission check refused the call to CodeBook (${tool}). ${raw.replace(/^.*refused:\s*/, '').slice(0, 200)}`
      : raw
    const isSignIn = /\b401\b|unauthori[sz]ed|needs auth/i.test(raw)
    if (isSignIn) serverName = null
    if (!isSignIn && /auto mode classifier/i.test(raw)) return { ok: false, code: 'AUTO_MODE', message: AUTO_MODE, isSignIn }
    return { ok: false, code: isSignIn ? 'SIGN_IN' : 'UNREACHABLE', message: isSignIn ? SIGN_IN : message, isSignIn }
  }
  const read = await payload($, result)
  const data = read as { error?: { code?: string; message?: string }; message?: string } | null
  if (result.isError) {
    const text = result.content.find(block => block.type === 'text')?.text
    return {
      ok: false,
      code: data?.error?.code ?? 'FAILED',
      message: data?.error?.message ?? text ?? 'CodeBook refused the call.',
      isSignIn: false,
    }
  }
  if (read instanceof Unreadable) {
    return {
      ok: false,
      code: 'UNREADABLE',
      message: read.saved !== null
        ? `CodeBook's answer to ${tool} could not be read: it was too large for Claude Code to hand to the plugin, and the file its note names (${read.saved}) ${read.why ?? 'was not read'}.`
        : `CodeBook's answer to ${tool} could not be read: ${read.text.length.toLocaleString('en-US')} characters that are not JSON, starting "${read.text.slice(0, 80).replace(/\s+/g, ' ')}".`,
      isSignIn: false,
    }
  }
  return { ok: true, data: data as T }
}

/** Splits `run Payments "Let customers refund"` into words, keeping quoted runs whole. */
export function words(text: string): string[] {
  const out: string[] = []
  const pattern = /"([^"]*)"|'([^']*)'|“([^”]*)”|(\S+)/g
  for (const match of text.matchAll(pattern)) {
    out.push(match[1] ?? match[2] ?? match[3] ?? match[4] ?? '')
  }
  return out
}
