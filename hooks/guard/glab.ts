// What a `glab` command (GitLab's own program) would do: open a merge request, merge it, approve it, make it ready,
// or comment on it. guard.ts asks it as it asks readGh, and judge.ts decides the same way for both.
//
// Three things differ from gh. A draft is a word in the title, so another title makes it ready. A comment with a line
// `/merge` merges. And `group/name` can be on several servers, which glab picks by its own settings: only an address says it.

import { apiReads, commentOf, repoOf } from './guard.ts'
import type { GhRead } from './guard'

/** The options of `glab mr` that take the next word as their value. */
const WITH_VALUE = new Set(
  ('assignee attach description description-file file head label line merge-after message milestone old-line re-request-review related-issue repo ' +
    'reviewer sha source-branch squash-message state target-branch template title unlabel').split(' '),
)

/** What a letter stands for. It is not the same in every command: `-d` is the description, and in `merge` a yes or no. */
const EVERYWHERE = { R: 'repo', y: 'yes' }
const WRITES = { ...EVERYWHERE, a: 'assignee', d: 'description', f: 'fill', l: 'label', m: 'milestone', t: 'title' }
const CREATE = { ...WRITES, H: 'head', b: 'target-branch', i: 'related-issue', s: 'source-branch', w: 'web' }
const MERGE = { ...EVERYWHERE, d: 'remove-source-branch', m: 'message', r: 'rebase', s: 'squash' }
const NOTE = { ...EVERYWHERE, m: 'message' }
const LETTERS: Record<string, Record<string, string>> = {
  create: CREATE, new: CREATE, update: { ...WRITES, r: 'ready', u: 'unlabel' }, merge: MERGE, accept: MERGE, note: NOTE, comment: NOTE, approve: { ...EVERYWHERE, s: 'sha' },
}

/** A line of a comment or a description that GitLab carries out (a "quick action") and that merges, or helps to. */
const COMMANDS = /(?:^|\n|\\n|=|")[ \t]*\/(merge|ready|approve|submit_review)(?![\w/-])/

/** The command in a text that merges, makes ready or approves, or null. */
export const actionIn = (text: string): string | null => COMMANDS.exec(text)?.[1] ?? null

/** A title GitLab reads as a draft's. */
const DRAFT = /^\s*(?:draft:|\[draft\]|\(draft\))/i

/** A command's options, by their long names, and its other words. */
function optionsOf(words: string[], letters: Record<string, string>): { said: Map<string, string>; left: string[] } {
  const said = new Map<string, string>()
  const left: string[] = []
  for (let at = 0; at < words.length; at++) {
    const word = words[at] ?? ''
    if (word === '--') return { said, left: [...left, ...words.slice(at + 1)] }
    const long = /^--([\w-]+)(?:=([\s\S]*))?$/.exec(word)
    if (long) said.set(long[1] ?? '', long[2] ?? (WITH_VALUE.has(long[1] ?? '') ? words[++at] ?? '' : 'true'))
    else if (!/^-[A-Za-z]/.test(word)) left.push(word)
    else {
      for (let i = 1; i < word.length; i++) {
        const name = letters[word[i] ?? ''] ?? ''
        if (!WITH_VALUE.has(name)) said.set(name, 'true')
        else {
          said.set(name, word.slice(i + 1).replace(/^=/, '') || (words[++at] ?? ''))
          break
        }
      }
    }
  }
  return { said, left }
}

/** One `glab mr …` command, from the word after `mr`. */
function readMergeRequest(words: string[]): GhRead {
  // `glab mr -R <repo> merge 5`: the one option that may come first.
  const at = words.findIndex((word, i) => !word.startsWith('-') && !/^(?:-R|--repo)$/.test(words[i - 1] ?? ''))
  const sub = words[at] ?? ''
  const { said, left } = optionsOf(words.filter((_, i) => i !== at), LETTERS[sub] ?? EVERYWHERE)
  const isOn = (name: string): boolean => said.has(name) && !/^(?:false|f|0)$/i.test(said.get(name) ?? '')
  // `glab mr merge https://…/-/merge_requests/5`: the page says the repository.
  const page = left.map(word => /^(https?:\/\/.+?)\/-\/merge_requests\/\d+/.exec(word)?.[1]).find(Boolean)
  const it = { repo: page ?? said.get('repo') ?? null, cli: 'glab' as const }

  const action = words.map(actionIn).find(Boolean)
  const merges = ['merge', 'accept'].includes(sub) || action === 'merge' || isOn('auto-merge')
  const approves = sub === 'approve' || action === 'approve' || action === 'submit_review'
  const title = said.get('title')
  const readies = action === 'ready' || (sub === 'update' && (isOn('ready') ||
    (!isOn('draft') && !isOn('wip') && (isOn('fill') || isOn('fill-title') || (title !== undefined && !DRAFT.test(title))))))
  const opens = sub === 'create' || sub === 'new'
  // It pushes the branch first when it is told to, and with --fill unless it is told not to.
  const pushes = opens && (said.has('push') ? isOn('push') : isOn('fill'))
  return {
    ...(opens && { pr: it }),
    ...(pushes && { push: said.get('source-branch') ?? '' }),
    ...(merges && { merge: it }),
    ...(readies && { ready: it }),
    ...(approves && { approval: it }),
  }
}

/** The endpoints a comment on a merge request is posted to. The project is its whole name, encoded. */
const COMMENTS = /^\/?projects\/([^/?]+)\/merge_requests\/\d+\/(?:notes|discussions(?:\/[0-9a-f]+\/notes)?)\/?$/

/** One `glab …` command. */
export function readGlab(argv: string[]): GhRead {
  const at = argv.findIndex((word, i) => i > 0 && !word.startsWith('-'))
  const command = argv[at] ?? ''
  const rest = argv.slice(at + 1)
  if (command === 'mr') return readMergeRequest(rest)
  // It pushes each branch of a stack and opens a merge request for it, wherever its settings say.
  if (command === 'stack') return rest.includes('sync') ? { isUnreadable: true, isWrite: true } : {}
  if (command !== 'api') return command === '' ? {} : { other: command }
  if (apiReads(rest)) return {}
  const comment = commentOf(rest, COMMENTS)
  if (comment) {
    const repo = repoOf(`https://${comment.host}${decodeURIComponent(comment.match[1] ?? '')}`)
    if (repo !== null && !rest.some(actionIn)) return { comment: { repo, endpoint: comment.endpoint, review: null, cli: 'glab', ...(comment.input && { input: comment.input }) } }
  }
  const reachesCode = rest.some(word => /merge_requests|\/repository\/|\/fork|graphql|mutation/i.test(word))
  return reachesCode ? { isUnreadable: true, isWrite: true } : {}
}
