export function hostGuidance(tool: string, reply: unknown, host?: 'codex'): string | null
export function governanceNote(tool: string, reply: unknown, main: boolean): string | null
export function refusalText(ran: { text?: unknown; result?: unknown }): string
export function staleToolNote(tool: string, args: unknown, error: string): string | null
