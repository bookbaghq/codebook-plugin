export const QUESTION: string
export const WORKFLOW_QUESTION: string
export function addressOf(address: string): { host: string; port: string; name: string; password: boolean } | null
export function remoteOf(origin: string): { host: string; name: string } | null
