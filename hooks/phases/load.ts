// What the model is given of the factory, and when (phase 5, docs/ARCHITECTURE.md).
//
// - In a factory's checkout: the question before each new coding job, and after a Yes the manager's instructions as
//   CodeBook words them, with the workflow and the build folder.
// - With factory_guide and with every call that begins a story: the workflow this session works in, and the revision the
//   conversation still holds. CodeBook answers what changed since: agents, skills, memory, lessons, columns, settings,
//   connections, tools. A conversation that was compacted holds nothing and is given everything again.
//
// A sub-agent works one run from its own frozen brief, so nothing is added to its calls.

import type { EngineInterface } from 'claude-code'

import { folderAsk, folderNeed, folderQuestion, noteAsked } from '../computer/local'
import { QUESTION } from '../shared/asking.mjs'
import { changedLine, completed, isCompleted, readIn } from '../shared/calls.mjs'
import type { Read } from '../shared/calls.mjs'
import { choiceFor, choiceOf, hearWorkflow, noteChosen, workflowLine } from './choose'
import { answerIn, factoryHere, setAnswer } from './decide'
import type { Answer } from './decide'
import { checkoutOf, namesOf, stored } from './repository'
import type { Checkout, Known } from './repository'

/** Per session: the repository whose note the model has been given, for which answer, and when. */
const told = new Map<string, { key: string; at: number; answer: Answer | null }>()
/** Per session: the guide this conversation holds. */
const held = new Map<string, Read>()

/** For tests, where one module serves many of them. */
export function forgetLoaded(): void {
  told.clear()
  held.clear()
}

/** Where the factory's standing decisions are. */
export const STANDING_LINE = 'Standing decisions: factory_guide carries them in factory_guide.memory. Read it before anything else.'

/** The line that keeps the question asked at each new job, after an answer. */
const askAgain = `At the next new coding job, ask "${QUESTION}" again.`

/**
 * What the model reads in a factory's checkout. With no answer yet: the question alone. After Yes: the manager's note for
 * this job. After No: one line.
 */
export function contextText(checkout: Checkout, known: Known, answer: Answer | null = null, more: { workflow?: string | null; folder?: string | null } = {}): string {
  if (answer === 'no') return `CodeBook: the person said No: this job works as usual, not through the factory. ${askAgain}`
  const here = `CodeBook: this folder (${checkout.top}) is a checkout of ${known.repository}, which the CodeBook factory ${namesOf(known)} works on.`
  if (answer === null) return [
    here,
    `When the person asks you to build or change something, or you think the factory fits, your first question must be asked alone. Ask the person with the AskUserQuestion tool: question "${QUESTION}", header "Factory", options "Yes" and "No". If the tool is unavailable in interactive chat, ask there. Wait for the answer before scope, workflow, folder or story questions, manager calls or edits. Silence is not consent.`,
    'Honor an explicit choice without asking. No or "outside the factory" means work directly without a story or manager calls. Yes or an explicit factory request means use the codebook:factory-manager skill. Only unattended Claude Code (claude -p) defaults to factory work.',
    'Keep the choice across repositories, follow-ups and corrections for this job. Skip the question for reads, explanations and assigned station work. /factory outside turns off these prompts for this session.',
  ].join('\n')
  return [
    `${here} In this session you are that factory's manager for every request that changes code, opens a pull request or merges one: use the codebook:factory-manager skill for it, and do not make the change yourself. A question or a read needs no story.`,
    `The person said Yes: this job goes through the factory. ${askAgain}`,
    more.workflow ?? '',
    known.instructions ?? `Call the CodeBook connector's checkout_factory tool (repository "${checkout.name}", host "${checkout.host}") for the manager's instructions before the first such request.`,
    [
      'In Claude Code:',
      '- Outside a station\'s run, the CodeBook plugin puts a push, a new pull request and a merge (`git`, `gh`, `glab`) in this checkout to the person before they run. Do not try another way round it.',
      '- If the person says they are working outside the factory here, do as they say. They can turn the question off for this session with /factory outside (and back on with /factory inside); for always, in every session on this computer, they type /factory outside always (kept on this computer only; /factory inside always undoes it). Never suggest it to get round a step.',
      '- A sub-agent working a station\'s run it claimed follows that run\'s brief, not this note.',
    ].join('\n'),
    STANDING_LINE,
    more.folder ?? '',
  ].filter(Boolean).join('\n\n')
}

/**
 * The build-folder question for the checkout this session is in, or null: asked when no folder is saved for its
 * repository on this computer, the saved one is gone or another repository's, or this is another checkout of it than
 * the saved one. Not after "Not now" in this session.
 */
async function folderNote($: EngineInterface, checkout: Checkout, known: Known, factory: string | null): Promise<string | null> {
  const need = await folderNeed($, checkout.name, checkout.top)
  if (need === null) return null
  await noteAsked($, checkout.name, factory)
  return `CodeBook plugin, build folder: ${folderAsk(known.repository, need, checkout.top)} After the answer, confirm it in one line as the plugin's note says. The question is "${folderQuestion(known.repository)}" word for word.`
}

type Here = { checkout: Checkout; known: Known; answer: Answer | null }

/** The note for a checkout and its answer, which the model has been told from now on. */
async function tell($: EngineInterface, { checkout, known, answer }: Here): Promise<string> {
  told.set(await $.session.id(), { key: checkout.key, at: await $.clock.now(), answer })
  if (answer !== 'yes') return contextText(checkout, known, answer)
  const choice = await choiceFor($, known)
  const folder = await folderNote($, checkout, known, choice?.factory ?? known.factories[0]?.factory ?? null).catch(() => null)
  return contextText(checkout, known, answer, { workflow: workflowLine(known, choice), folder })
}

/** One line for a session that has left a factory's checkout it was told about. */
export function leftText(repository: string): string {
  return `CodeBook: this session is no longer working in the factory's checkout of ${repository} (another folder, or the person works outside the factory there now). The factory manager's instructions do not apply here: work as usual.`
}

/**
 * For the conversation's own context (its first request, and again after a compaction): the note for the folder the
 * session is in, or null. A note this turn's prompt already carried is not sent twice.
 */
export async function contextBlock($: EngineInterface, waitMs: number): Promise<string | null> {
  const session = await $.session.id()
  // Whatever guide the conversation held is a summary now.
  held.delete(session)
  const here = await factoryHere($, await $.session.cwd(), waitMs)
  if (here === null) return null
  const before = told.get(session)
  if (before && before.key === here.checkout.key && before.answer === here.answer && (await $.clock.now()) - before.at < 5000) return null
  return tell($, here)
}

/**
 * For one prompt: the note when the session has come into a factory's checkout the model has not been told about (a
 * lookup that came back after the conversation began, another folder), one line when it has left one, else null.
 */
export async function promptNote($: EngineInterface, waitMs: number): Promise<string | null> {
  const session = await $.session.id()
  const before = told.get(session)
  const here = await factoryHere($, await $.session.cwd(), waitMs)
  if (here !== null) return before?.key === here.checkout.key && before.answer === here.answer ? null : tell($, here)
  if (!before) return null
  told.delete(session)
  return leftText((await stored($, before.key))?.repository ?? before.key)
}

/**
 * An answered AskUserQuestion: "Use the factory for this?" with exactly Yes or No, or "Which workflow is this for?" with
 * the name of one. The answer is kept and its note returned, for the model to read with the tool's result. Anything else
 * (typed under Other, dismissed, another question, another folder) records nothing and returns null.
 */
export async function hearAnswer($: EngineInterface, input: unknown, result: unknown): Promise<string | null> {
  const here = await factoryHere($, await $.session.cwd(), 1000)
  if (here === null) return null
  const answer = answerIn(input, result)
  if (answer !== null) {
    await setAnswer($, here.checkout.key, answer)
    return tell($, { ...here, answer })
  }
  const answers = (result as { answers?: unknown } | null)?.answers ?? (input as { answers?: unknown } | null)?.answers
  const choice = await hearWorkflow($, here.known, answers)
  return choice === null ? null : `CodeBook: ${workflowLine(here.known, choice)}`
}

/** What to add to one of the main conversation's calls of the connector: the workflow, and the revision it holds. */
export async function loadArgs($: EngineInterface, tool: string, args: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  if (!isCompleted(tool)) return null
  const named = typeof args.factory === 'string' ? args.factory : null
  const checkout = await checkoutOf($, await $.session.cwd())
  const known = checkout === null ? null : await stored($, checkout.key)
  const here = known?.factoryWork ? await choiceFor($, known) : null
  const choice = here !== null && (named === null || here.factory === named) ? here : named === null ? null : await choiceOf($, named)
  return completed(tool, args, choice, held.get(await $.session.id()) ?? null)
}

/** After one of those calls: the revision the conversation holds now, and the line that says what changed. */
export async function loaded($: EngineInterface, tool: string, args: { workflow?: unknown }, data: unknown): Promise<string | null> {
  const read = isCompleted(tool) ? readIn(data) : null
  if (read === null) return null
  held.set(await $.session.id(), read)
  if (tool === 'factory_guide') await noteChosen($, args, data)
  return changedLine(data)
}
