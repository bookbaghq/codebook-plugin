// Which version of the plugin runs, and which one the session started on (#147). A `claude plugin update` in the middle
// of a session replaces the hooks at once; the skills and agents stay as they were loaded at the start.

import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

// Atoms outlive a reload of the hooks, which is what an update does.
const startVersion = atom({ plugin: 'codebook', key: 'startVersion' } as const, null as string | null)
const noticedVersion = atom({ plugin: 'codebook', key: 'noticedVersion' } as const, null as string | null)

/** The plugin's version as its files say now, from `.claude-plugin/plugin.json` (the engine names no version). */
async function versionNow($: EngineInterface): Promise<string | null> {
  try {
    const version = (JSON.parse(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`)) as { version?: unknown }).version
    return typeof version === 'string' && version.trim() !== '' ? version.trim() : null
  } catch {
    return null
  }
}

/**
 * When the running hooks are another version than the session started on (#147): both versions and the line that says
 * so. A session whose start version was never read (it started on a version without this code) takes the running one
 * as its start, and says nothing.
 */
export async function versionMismatch($: EngineInterface): Promise<{ now: string; start: string; line: string } | null> {
  const now = await versionNow($)
  if (now === null) return null
  const start = await read($, startVersion)
  if (start === null) {
    await update($, startVersion, () => now)
    return null
  }
  if (start === now) return null
  return { now, start, line: `CodeBook plugin: this session's hooks are now version ${now}, but its skills and agents were loaded from version ${start}. Run /reload-plugins (or restart Claude Code) so they match.` }
}

/** At session start: the version its skills and agents load from now. */
export async function versionStarted($: EngineInterface): Promise<void> {
  const started = await versionNow($)
  await update($, startVersion, () => started)
  await update($, noticedVersion, () => null)
}

/** The line about an update in the middle of the session, on the first prompt after each one; else null. */
export async function versionNote($: EngineInterface): Promise<string | null> {
  const mismatch = await versionMismatch($)
  if (mismatch === null || (await read($, noticedVersion)) === mismatch.now) return null
  await update($, noticedVersion, () => mismatch.now)
  return mismatch.line
}
