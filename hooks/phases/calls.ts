// The factory's data with every call (phase 5, docs/ARCHITECTURE.md): which workflow, and only what changed.
//
// Pure, and shared by all three hosts: Claude Code's hooks (load.ts), Codex's and AgentSmith's. CodeBook answers a guide
// with a `revision`. Sent back as `since`, it brings the parts of the factory that changed since: agents, skills, memory,
// lessons, columns, settings, connections, tools. So every new story starts from the factory as it is now.

/** The calls that begin a story, or read the factory. Each takes `since` and answers what changed. */
export const LOADS = ['factory_guide', 'next_work', 'start_story', 'confirm_stories'] as const
/** The calls that need one workflow. confirm_stories goes by its proposal, and list_my_work lists the work of all of them. */
const IN_WORKFLOW: readonly string[] = ['factory_guide', 'next_work', 'start_story', 'propose_stories']
/** With one of these factory_guide answers one thing, not the factory. */
const ONE_THING = ['agent', 'station', 'assignment', 'connection', 'governance'] as const

export type Read = { factory: string; workflow: string; revision: string }
type Args = Record<string, unknown>

/** Whether a call is one that completed() can add something to. */
export const isCompleted = (tool: string): boolean => (LOADS as readonly string[]).includes(tool) || IN_WORKFLOW.includes(tool)

const loads = (tool: string, args: Args): boolean => (LOADS as readonly string[]).includes(tool) && !(tool === 'factory_guide' && ONE_THING.some(key => args[key] !== undefined))

/**
 * What to add to a call, or null for nothing. `workflow`: the one this loop works in, for the factory the call names (or
 * for any, when it names none). `read`: the guide this conversation still holds. What the model wrote itself always stands.
 */
export function completed(tool: string, args: Args, workflow: { factory: string; workflow: string } | null, read: Read | null): Args | null {
  const added: Args = {}
  const here = workflow !== null && (args.factory === undefined || args.factory === workflow.factory) ? workflow : null
  if (here && args.workflow === undefined && IN_WORKFLOW.includes(tool) && !(tool === 'factory_guide' && !loads(tool, args))) {
    if (args.factory === undefined) added.factory = here.factory
    added.workflow = here.workflow
  }
  if (loads(tool, args) && args.since === undefined) {
    const asked = (args.workflow ?? added.workflow) as string | undefined
    const holds = read !== null && (args.factory === undefined || args.factory === read.factory) && (asked === undefined || asked === read.workflow)
    // "none" is no revision: the whole guide comes back. A plain factory_guide without `since` does the same.
    if (holds) added.since = read.revision
    else if (tool !== 'factory_guide') added.since = 'none'
  }
  return Object.keys(added).length > 0 ? added : null
}

/** The guide an answer carries, itself or under `guide`, as this conversation holds it from now on. */
export function readIn(data: unknown): Read | null {
  const answer = data as { guide?: unknown; revision?: unknown } | null
  const guide = (answer?.guide ?? answer) as { factory?: { factory?: unknown }; workflow?: { workflow?: unknown }; revision?: unknown } | null
  const factory = guide?.factory?.factory, workflow = guide?.workflow?.workflow, revision = guide?.revision
  return typeof factory === 'string' && typeof workflow === 'string' && typeof revision === 'string' ? { factory, workflow, revision } : null
}

/** The line that goes with an answer that says what changed. Null when nothing did, or when all of it is new. */
export function changedLine(data: unknown): string | null {
  const answer = data as { guide?: unknown } | null
  const guide = (answer?.guide ?? answer) as { changed?: unknown } | null
  if (!Array.isArray(guide?.changed) || guide.changed.length === 0) return null
  return `The factory changed since you last read it (${guide.changed.join(', ')}). What this answer says replaces what you read before.`
}
