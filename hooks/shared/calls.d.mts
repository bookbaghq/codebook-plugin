/** The guide a conversation holds: whose it is, and as of when. */
export type Read = { factory: string; workflow: string; revision: string }
type Args = Record<string, unknown>

export const LOADS: readonly string[]
export function isCompleted(tool: string): boolean
export function completed(tool: string, args: Args, workflow: { factory: string; workflow: string } | null, read: Read | null): Args | null
export function readIn(answer: unknown): Read | null
export function changedLine(answer: unknown): string | null
