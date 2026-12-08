// The disk beneath the plugin, for the file it keeps the person's settings on this computer in
// (~/.codebook/your-computer.json, hooks/local.ts), and the folders that exist. Any other path is not there.
import type { On } from 'claude-code'

export const COMPUTER_FILE = '/Users/me/.codebook/your-computer.json'

/** A path as the test wrote it: on Windows the engine hands it over with backslashes and a drive letter. */
export const plainPath = (path: unknown): string => String(path).replace(/\\/g, '/').replace(/^[A-Za-z]:(?=\/)/, '')

/** Whether an fs event's path is the settings file. */
export const isComputerFile = (e: unknown, file = COMPUTER_FILE): boolean => plainPath((e as { path?: unknown }).path) === file

export type ComputerDisk = {
  /** The file as written now, parsed; null while absent. */
  read: () => Record<string, unknown> | null
  /** Replaces the file, as another program would (its version moves). */
  put: (value: Record<string, unknown> | null) => void
  /** Folders that exist (for a clone_into folder not cloned yet). */
  dirs: Set<string>
  /** How many writes landed, and how many missed their version. */
  writes: { landed: number; missed: number }
  /** Whether the engine passed a write's ifVersion through (an older Claude Code drops it). */
  conditional: boolean
  /** Before each conditional write lands: a change another session makes in between (once). */
  race?: () => void
}

export function computerDisk(on: On, initial: Record<string, unknown> | null = null, file = COMPUTER_FILE): ComputerDisk {
  let text: string | null = initial === null ? null : JSON.stringify(initial)
  let version = text === null ? 0 : 1
  const disk: ComputerDisk = {
    read: () => (text === null ? null : (JSON.parse(text) as Record<string, unknown>)),
    put: value => { text = value === null ? null : JSON.stringify(value); version++ },
    dirs: new Set(),
    writes: { landed: 0, missed: 0 },
    conditional: false,
  }
  const pathOf = (e: unknown) => plainPath((e as { path?: unknown }).path)
  on('fs.read', (_, e) => (pathOf(e) === file && text !== null ? { value: text } : { deny: 'ENOENT: no such file' }) as never)
  on('fs.stat', (_, e) => (pathOf(e) === file && text !== null
    ? { value: { kind: 'file', size: text.length, mtimeMs: 0, isLink: false, version } }
    : { deny: 'ENOENT: no such file' }) as never)
  on('fs.exists', (_, e) => ({ value: (pathOf(e) === file && text !== null) || disk.dirs.has(pathOf(e)) }) as never)
  on('fs.write', (_, e) => {
    const asked = e as { path?: unknown; text?: unknown; ifVersion?: unknown }
    if (pathOf(e) !== file) return { deny: 'EACCES: only the settings file is written in this test' } as never
    if (disk.race) { const race = disk.race; disk.race = undefined; race() }
    if (typeof asked.ifVersion === 'number') {
      disk.conditional = true
      const now = text === null ? 0 : version
      if (asked.ifVersion !== now) { disk.writes.missed++; return { value: { isSet: false, version: now } } as never }
    }
    text = String(asked.text)
    version++
    disk.writes.landed++
    return { value: typeof asked.ifVersion === 'number' ? { isSet: true, version } : undefined } as never
  })
  return disk
}
