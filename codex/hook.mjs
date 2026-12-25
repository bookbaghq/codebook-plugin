// The plugin's hook in Codex (docs/ARCHITECTURE.md). Codex starts it for each event in hooks.json, with the event on stdin.
//
// - SessionStart: the first use on this computer, and a folder whose repository a factory may work on.
// - PreToolUse, for CodeBook's two reads: the workflow this conversation works in, and what it still holds of the guide.
//   A changed call must also be allowed, so a call that writes is never changed here: that stays between the model and the person.
// - PostToolUse: what the conversation holds from now on, and the notes that stand beside CodeBook's answers.
// - PostCompact: it no longer holds the guide.
//
// It keeps ids and revisions in the plugin's own data folder, calls nothing over the network, and says nothing on failure.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { QUESTION, WORKFLOW_QUESTION, remoteOf } from '../hooks/shared/asking.mjs'
import { changedLine, completed, isCompleted, readIn } from '../hooks/shared/calls.mjs'
import { governanceNote, hostGuidance, refusalText, staleToolNote } from '../hooks/shared/notes.mjs'

// A Codex observer can itself start a session. Give the main conversation the command instead
// of starting a second app server inside the hook, which would recurse and exceed its timeout.
const checker = fileURLToPath(new URL('../scripts/check-codex-tools.py', import.meta.url))
const python = process.platform === 'win32' ? 'python' : 'python3'
const preflight = `Before continuing CodeBook or SkillBook work in this session, run once from the working folder: ${python} -B ${JSON.stringify(checker)} --ensure
This checks the latest official CodeBook plugin, installs or upgrades it if needed, and verifies both live OAuth tool catalogs. Report the installed version and results briefly, then continue the assignment. If a chat tool or argument is missing, compare the live definition with scripts/codex-tool.py schema (use --server skillbook for SkillBook) from the installed plugin. Refresh tools where available and verify again. Use the live catalog when the chat menu is stale. Keep connections and permissions. Never replay a write. See the setup skill for missing sign-in or registration.`

const MONTH_MS = 30 * 24 * 3600 * 1000

function answer(event, data) {
  const folder = join(data, 'conversations')
  const file = join(folder, `${String(event.session_id).replace(/[^\w-]/g, '_')}.json`)
  const kept = () => { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return {} } }
  const keep = (value) => { mkdirSync(folder, { recursive: true }); writeFileSync(file, JSON.stringify(value)) }
  const say = (...lines) => {
    const text = lines.filter(Boolean).join('\n')
    return text ? { hookSpecificOutput: { hookEventName: event.hook_event_name, additionalContext: text } } : null
  }
  const forget = () => { const { workflow } = kept(); if (existsSync(file)) keep(workflow ? { workflow } : {}) }

  if (event.hook_event_name === 'PostCompact') { forget(); return null }

  if (event.hook_event_name === 'SessionStart') {
    const first = !existsSync(folder)
    mkdirSync(folder, { recursive: true })
    if (event.source !== 'resume') forget()
    for (const name of readdirSync(folder)) if (Date.now() - statSync(join(folder, name)).mtimeMs > MONTH_MS) rmSync(join(folder, name))
    const remote = remoteOf(originOf(event.cwd) ?? '')
    return say(
      !event.agent_id && preflight,
      first && 'The CodeBook plugin was just installed. Offer once to set it up with its `setup` skill, and go on with what the person asked.',
      remote && `CodeBook: this folder is a checkout of ${remote.name}. When the person asks you to build or change something here, or you think the factory fits, first call CodeBook's checkout_factory { repository: "${remote.name}", host: "${remote.host}" }, once in this conversation. With factory_work true ask "${QUESTION}" alone, with Yes and No, once per job, and wait. Only Yes, or an explicit request for the factory, starts factory work: then use the factory-manager skill. When the factory has several workflows, ask "${WORKFLOW_QUESTION}" next. A question or a read needs none of this, and neither does an assigned station.`,
    )
  }

  const tool = String(event.tool_name).split('__').at(-1)
  const input = event.tool_input ?? {}
  if (event.hook_event_name === 'PreToolUse') {
    // A sub-agent works from its run's own brief.
    if (event.agent_id) return null
    const { workflow = null, read = null } = kept()
    const more = completed(tool, input, workflow, read)
    return more && { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { ...input, ...more } } }
  }

  if (event.hook_event_name === 'PostToolUse') {
    const said = answerOf(event.tool_response)
    if (!said) return say(staleToolNote(tool, input, refusalText({ result: event.tool_response })))
    const read = !event.agent_id && isCompleted(tool) ? readIn(said) : null
    if (read) {
      const { workflow } = kept()
      const chosen = tool === 'factory_guide' && input.workflow ? { factory: read.factory, workflow: read.workflow } : workflow
      keep({ read, ...(chosen ? { workflow: chosen } : {}) })
    }
    // The reporting that `native_usage_version` announces is Claude Code's. Codex's supervisor counts for itself.
    const { native_usage_version: _, ...rest } = said
    return say(read && changedLine(said), hostGuidance(tool, rest), governanceNote(tool, said, !event.agent_id))
  }
  return null
}

function originOf(cwd) {
  try { return execFileSync('git', ['-C', cwd, 'remote', 'get-url', 'origin'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return null }
}

/** CodeBook's structured answer in what Codex hands over of an MCP call, or null for a refusal and for anything else. */
function answerOf(response) {
  const result = response?.Ok ?? response?.result ?? response
  if (!result || typeof result !== 'object' || result.isError || result.is_error) return null
  const structured = result.structuredContent ?? result.structured_content
  if (structured && typeof structured === 'object') return structured
  try {
    const value = JSON.parse((Array.isArray(result) ? result : result.content)?.find(part => part?.type === 'text')?.text)
    return value && typeof value === 'object' ? value : null
  } catch { return null }
}

try {
  const result = answer(JSON.parse(readFileSync(0, 'utf8')), process.env.PLUGIN_DATA)
  if (result) process.stdout.write(JSON.stringify(result))
} catch { /* the session goes on without the note */ }
