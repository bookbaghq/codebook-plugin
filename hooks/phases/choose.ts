// Which factory and which workflow this session works in (phase 4, docs/ARCHITECTURE.md).
//
// A factory can have several workflows, and only the person knows which one a job is for. The choice is made by their
// answer to WORKFLOW_QUESTION, by `/factory use`, or by the workflow a factory_guide call named. It holds for this
// session and repository until another is chosen. load.ts sends it with every call that would otherwise have to guess.

import type { EngineInterface } from 'claude-code'

import { KEEP_MS, checkoutOf, knownFor, stored } from './repository'
import type { Known, Place } from './repository'

const STORE_CHOICE = 'workflow-1:'

/** The question, word for word: only this one is heard as the person's choice. */
export const WORKFLOW_QUESTION = 'Which workflow is this for?'

export type Choice = { factory: string; workflow: string; name: string }

type KeptChoices = { at: number; choices: Record<string, Choice> }

async function kept($: EngineInterface): Promise<Record<string, Choice>> {
  const saved = (await $.store.get(STORE_CHOICE + (await $.session.id()))) as Partial<KeptChoices> | undefined
  return saved?.choices ?? {}
}

async function keep($: EngineInterface, key: string, choice: Choice): Promise<void> {
  const choices = { ...(await kept($)), [key]: choice }
  await $.store.set(STORE_CHOICE + (await $.session.id()), { at: await $.clock.now(), choices } satisfies KeptChoices)
}

const pairs = (known: Known): Choice[] => known.factories.flatMap(place => place.workflows.map(one => ({ factory: place.factory, ...one })))

/** This session's workflow for a repository: the one chosen, or the only one there is; null while it is still to be asked. */
export async function choiceFor($: EngineInterface, known: Known): Promise<Choice | null> {
  const all = pairs(known)
  const chosen = (await kept($))[known.key]
  return all.find(one => one.factory === chosen?.factory && one.workflow === chosen.workflow) ?? (all.length === 1 ? all[0]! : null)
}

/** The workflow chosen for a factory in this session, whichever of its repositories the session is in. */
export async function choiceOf($: EngineInterface, factory: string): Promise<Choice | null> {
  return Object.values(await kept($)).find(one => one.factory === factory) ?? null
}

/** What the model reads about the workflow: the one it works in, or the question to ask first. Null: nothing to say. */
export function workflowLine(known: Known, choice: Choice | null): string | null {
  const all = pairs(known)
  if (all.length === 0) return null
  if (choice !== null) return `This session works in the workflow "${choice.name}" (${choice.workflow}) of factory ${choice.factory}. ${all.length > 1 ? 'The plugin sends it with your calls. When the person names another workflow, pass that one as `workflow` to factory_guide first.' : ''}`.trim()
  const listed = all.map(one => `"${one.name}" (${one.workflow}${known.factories.length > 1 ? `, factory ${one.factory}` : ''})`).join(', ')
  return `${known.repository} is worked by several workflows: ${listed}. Unless the person already named one, ask with the AskUserQuestion tool: question "${WORKFLOW_QUESTION}", header "Workflow", the workflow names as options (at most four; name the others in the question's text). Ask it before scope or story questions, and guess nothing.`
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

/** The workflow a person named in answer to WORKFLOW_QUESTION, or null when that was not the question or the name is unknown. */
export async function hearWorkflow($: EngineInterface, known: Known, answers: unknown): Promise<Choice | null> {
  const said = answers !== null && typeof answers === 'object' ? (answers as Record<string, unknown>)[WORKFLOW_QUESTION] : undefined
  if (typeof said !== 'string') return null
  const named = pairs(known).filter(one => same(one.name, said) || same(one.workflow, said))
  if (named.length !== 1) return null
  await keep($, known.key, named[0]!)
  return named[0]!
}

/** A factory_guide call that named its workflow: from now on this session works there. */
export async function noteChosen($: EngineInterface, args: { workflow?: unknown }, data: unknown): Promise<void> {
  if (typeof args.workflow !== 'string') return
  const guide = data as { factory?: { factory?: unknown }; workflow?: { workflow?: unknown; name?: unknown } } | null
  const { factory } = guide?.factory ?? {}
  const { workflow, name } = guide?.workflow ?? {}
  if (typeof factory !== 'string' || typeof workflow !== 'string') return
  const checkout = await checkoutOf($, await $.session.cwd())
  const known = checkout === null ? null : await stored($, checkout.key)
  const key = known?.factories.some(one => one.factory === factory) ? known.key : factory
  await keep($, key, { factory, workflow, name: typeof name === 'string' ? name : workflow })
}

const listed = (places: Place[], chosen: Choice | null): string =>
  places.flatMap(place => [place.name, ...place.workflows.map(one => `  ${chosen?.factory === place.factory && chosen.workflow === one.workflow ? '▸' : ' '} ${one.name} (${one.workflow})`)]).join('\n')

/** `/factory use [<factory>] <workflow>`: this session's workflow in this folder; alone, the list of them. */
export async function useCommand($: EngineInterface, words: string[]): Promise<string> {
  const checkout = await checkoutOf($, await $.session.cwd())
  const known = checkout === null ? null : await knownFor($, checkout, 4000)
  if (known === null || !known.factoryWork) return 'No CodeBook factory of yours works on this folder, so there is no workflow to choose here.'
  if (words.length === 0) return `${listed(known.factories, await choiceFor($, known))}\n\nChoose with /factory use <workflow>.`
  const said = words.at(-1)!
  const place = words.length > 1 ? words.slice(0, -1).join(' ') : null
  const found = known.factories
    .filter(one => place === null || same(one.name, place) || same(one.factory, place))
    .flatMap(one => one.workflows.filter(({ workflow, name }) => same(name, said) || same(workflow, said)).map(workflow => ({ factory: one.factory, ...workflow })))
  if (found.length !== 1) return `${found.length === 0 ? `There is no workflow "${said}" here.` : `Several factories have a workflow "${said}": name the factory too.`}\n\n${listed(known.factories, null)}`
  await keep($, known.key, found[0]!)
  return `This session works in the workflow "${found[0]!.name}" now.`
}

/** At session start: sessions that have gone leave nothing behind. */
export async function sweepChoices($: EngineInterface): Promise<void> {
  const now = await $.clock.now()
  const own = STORE_CHOICE + (await $.session.id())
  for (const key of await $.store.keys()) {
    if (!key.startsWith(STORE_CHOICE) || key === own) continue
    const saved = (await $.store.get(key)) as { at?: unknown } | undefined
    if (typeof saved?.at !== 'number' || now - saved.at > KEEP_MS) await $.store.delete(key)
  }
}
