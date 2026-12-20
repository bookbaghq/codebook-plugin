// Both clients follow one knowledge contract (references/knowledge-contract.md). These selectors read what a session
// advertises and what CodeBook answered, and name the next step. They make no connector or model call and hold no
// knowledge body, credential or grant.
export const KNOWLEDGE_CONTRACT_SINCE = '0.34.0'
export const PAGE_BYTES = 8192          // retrieve_run_knowledge's own maximum for one page
export const READ_BUDGET_BYTES = 16384  // two full pages for one fact; past it the fact stays unresolved
const OPERATIONS = {
  index: 'run_knowledge_index', retrieve: 'retrieve_run_knowledge', suggest: 'suggest_memory', note: 'run_note',
}

// Claude Code says mcp__plugin_codebook_codebook__run_note, Codex codebook.run_note or the bare name.
const base = (name) => String(name ?? '').split(/__|[./]/).pop()

/** What this session really offers. `tools` is its own list: names, or entries with a name and an input schema. */
export function advertised(tools) {
  const have = {}
  for (const entry of Array.isArray(tools) ? tools : []) {
    const name = typeof entry === 'string' ? entry : entry?.name
    if (typeof name !== 'string') continue
    const operation = Object.keys(OPERATIONS).find(key => OPERATIONS[key] === base(name))
    if (!operation) continue
    const schema = typeof entry === 'string' ? null : entry.inputSchema ?? entry.input_schema ?? entry.parameters
    have[operation] = { name, fields: schema?.properties ? new Set(Object.keys(schema.properties)) : null }
  }
  return have
}

// Send only fields the advertised schema lists, and only values this session holds.
function call(tool, args) {
  const kept = Object.entries(args).filter(([key, value]) => value !== undefined && value !== null && (!tool.fields || tool.fields.has(key)))
  return { tool: tool.name, args: Object.fromEntries(kept) }
}
const ok = (reply) => reply !== null && typeof reply === 'object' && !reply.error && !reply.lost
const of = (state, operation) => (state.replies ?? []).filter(one => base(one?.tool) === OPERATIONS[operation])

/** Only what completed: successful page reads, suggested memories and run notes. */
export function completed(replies) {
  const done = { reads: [], suggestions: [], notes: 0 }
  for (const { tool: named, reply } of replies ?? []) {
    const tool = base(named)
    if (!ok(reply)) continue
    if (tool === OPERATIONS.retrieve && reply.status === 'available') {
      done.reads.push({ handle: reply.handle, version: reply.version, version_id: reply.version_id, source_hash: reply.source_hash ?? null, offset: reply.offset, bytes: reply.bytes })
    } else if (tool === OPERATIONS.suggest && reply.suggested === true) {
      done.suggestions.push({ id: reply.id, title: reply.title })
    } else if (tool === OPERATIONS.note) done.notes++
  }
  return done
}

const unresolved = (state, why, more = {}) => ({
  step: 'unresolved', say: `Unresolved: ${state.fact}. ${why}`, claims: completed(state.replies), ...more,
})
const unavailable = (state, operation) => unresolved(state,
  `${OPERATIONS[operation]} is unavailable here.`, { unavailable: OPERATIONS[operation] })

/**
 * The next step for one fact. state: { tools, story, run, fence?, knowledge (brief.knowledge), fact, handle?,
 * answered?, check_freshness?, replies: [{ tool, args?, reply }] }. `fact` is empty when the brief answers; `handle`
 * is the one reference the client chose; `answered` is the client's own reading of the latest page.
 */
export function knowledgeStep(state) {
  if (!state?.fact) return { step: 'continue', say: null, claims: completed([]) }
  const have = advertised(state.tools), knowledge = state.knowledge
  if (!knowledge) return unresolved(state, 'This brief carries no knowledge section.', { unavailable: 'brief.knowledge' })
  if (knowledge.status === 'unavailable') return unresolved(state, knowledge.reason || 'Knowledge is unavailable for this run.', { unavailable: 'brief.knowledge' })

  const pages = of(state, 'index').map(one => one.reply).filter(ok)
  const listed = [...(knowledge.items ?? []), ...pages.flatMap(page => page.items ?? [])]
  const entry = state.handle ? listed.find(item => item.handle === state.handle) : null
  if (!entry) {
    const last = pages.at(-1), more = last ? last.next_after != null : Number(knowledge.omitted) > 0
    if (of(state, 'index').some(one => !ok(one.reply))) return unresolved(state, 'The index read was refused.')
    if (more) {
      if (!have.index) return unavailable(state, 'index')
      return { step: 'call', call: call(have.index, { story: state.story, run: state.run, after: last?.next_after, limit: 25 }), say: 'Reading one page of this run\'s index.' }
    }
    if (state.handle) return unresolved(state, `${state.handle} is not in this run's index.`)
    if (listed.length) return { step: 'select', say: 'Choose one reference from this run\'s index by its title and reason.', handles: listed.map(item => item.handle) }
    return { step: 'gap', category: 'missing', say: `No guidance for: ${state.fact}.`, claims: completed(state.replies) }
  }

  const evidence = (source) => ({
    handle: entry.handle, kind: source.kind ?? entry.kind, id: source.id ?? entry.id, version: source.version ?? entry.version,
    version_id: source.version_id ?? entry.version_id, source_hash: source.source_hash ?? entry.source_hash ?? null,
  })
  if (listed.some(item => item.handle === entry.handle && item.stale === true)) {
    return unresolved(state, `${entry.handle} is marked stale.`, { gap: 'stale', evidence: evidence({}) })
  }
  const reads = of(state, 'retrieve').filter(one => one.reply?.handle === entry.handle || !ok(one.reply))
  if (typeof entry.body === 'string' && !reads.length) {
    return { step: 'cite', evidence: { ...evidence({}), inline: true }, say: `Answered from the brief: ${entry.handle} version ${entry.version}.`, claims: completed(state.replies) }
  }
  if (!have.retrieve || knowledge.retrieve_tool === null) return unavailable(state, 'retrieve')
  const first = { story: state.story, run: state.run, handle: entry.handle, fence: state.fence }
  if (!reads.length) return { step: 'call', call: call(have.retrieve, { ...first, offset: 0, limit: PAGE_BYTES }), say: `Reading ${entry.handle} from byte 0.` }

  const last = reads.at(-1).reply
  if (!ok(last)) return unresolved(state, `The read of ${entry.handle} was refused${last?.error?.code ? ` (${last.error.code})` : ''}.`)
  if (last.status !== 'available') {
    return unresolved(state, `${entry.handle} is a portable file: continue with ${last.tool ?? 'read_story_file'} for file ${last.file} version ${last.version}.`, { file: { id: last.file, version: last.version } })
  }
  const used = reads.reduce((sum, one) => sum + (ok(one.reply) ? Number(one.reply.bytes) || 0 : 0), 0)
  if (state.answered === true) {
    const compared = of(state, 'index').some(one => one.args?.refresh === true || Array.isArray(one.reply?.changes))
    if (state.check_freshness === true && have.index && !compared) {
      return { step: 'call', call: call(have.index, { story: state.story, run: state.run, refresh: true }), say: 'Comparing this run\'s index with the current catalog.' }
    }
    const cited = { ...evidence(last), bytes: [reads[0].reply.offset, last.offset + last.bytes - 1] }
    // A comparison with the current catalog replaces nothing: the run keeps the version it read.
    const changed = pages.flatMap(page => page.changes ?? []).find(change => change.kind === 'changed' && change.item?.from?.handle === entry.handle)
    const newer = changed ? { version: changed.item.to.version, source_hash: changed.item.to.source_hash ?? null } : undefined
    return {
      step: 'cite', evidence: cited, ...(newer ? { newer } : {}), claims: completed(state.replies),
      say: `Read ${entry.handle} version ${cited.version}, bytes ${cited.bytes[0]}-${cited.bytes[1]}.` +
        (newer ? ` The source is now version ${newer.version}: this run keeps version ${cited.version}, and a new authorized run can use the new one.` : ''),
    }
  }
  if (last.next_offset == null) return unresolved(state, `${entry.handle} was read in full without it.`, { gap: 'missing', evidence: evidence(last) })
  if (used >= READ_BUDGET_BYTES) return unresolved(state, `The ${READ_BUDGET_BYTES}-byte read budget ended first.`)
  return {
    step: 'call', say: `Reading ${entry.handle} from byte ${last.next_offset}.`,
    call: call(have.retrieve, { ...first, offset: last.next_offset, limit: Math.min(PAGE_BYTES, READ_BUDGET_BYTES - used) }),
  }
}

/**
 * The next step for one thing the run learned. state: { tools, run, fence, learned: { title, body, description?,
 * repository?, replaces? }, replies: [{ tool, args?, reply }] }. A receipt is a suggestion: someone keeps or drops it.
 */
export function suggestStep(state) {
  const have = advertised(state?.tools), learned = state?.learned ?? {}, claims = () => completed(state.replies)
  const missing = [...['run', 'fence'].filter(field => !state?.[field]), ...['title', 'body'].filter(field => !learned[field]?.trim())]
  if (missing.length) return { step: 'incomplete', missing, say: `Not sent. The suggestion still needs: ${missing.join(', ')}.`, claims: claims() }

  const fallback = (why) => {
    const notes = of(state, 'note')
    if (notes.some(one => ok(one.reply))) return { step: 'done', outcome: 'noted', say: `${why} I recorded it in the run note.`, claims: claims() }
    if (!have.note || notes.length) return { step: 'done', outcome: 'unsaved', say: `${why} No run note could be recorded: "${learned.title}" is not saved.`, claims: claims() }
    return { step: 'call', call: call(have.note, { run: state.run, fence: state.fence, text: `Learned: ${learned.title}. ${learned.body}` }), say: `${why} Recording it in a run note.` }
  }
  if (!have.suggest) return { ...fallback('Suggesting a memory is unavailable here.'), unavailable: OPERATIONS.suggest }

  const sent = of(state, 'suggest'), last = sent.at(-1)?.reply
  if (ok(last) && last.suggested === true) return { step: 'done', outcome: 'suggested', id: last.id, say: 'Suggested to the factory\'s memory.', claims: claims() }
  // A lost answer may have been saved. The same title updates the suggestion that waits, so it is sent once more.
  if (!sent.length || (last?.lost && sent.length === 1)) {
    return {
      step: 'call', say: 'Suggesting it to the factory\'s memory.',
      call: call(have.suggest, { run: state.run, fence: state.fence, title: learned.title, description: learned.description, body: learned.body, repository: learned.repository, replaces: learned.replaces }),
    }
  }
  return fallback(last?.lost ? 'The suggestion could not be confirmed.' : `The suggestion was refused${last?.error?.code ? ` (${last.error.code})` : ''}.`)
}

const SKILL = 'codebook-knowledge-contract'
const LAYOUTS = { claude_code: `.claude/skills/${SKILL}/SKILL.md`, codex: `.agents/skills/${SKILL}/SKILL.md` }
const NOTICE = 'Printed from the CodeBook plugin package (skills/factory-manager/references/knowledge-contract.md). Writing this file installs no plugin, enables no connector and grants no identity, permission or tool: those stay in CodeBook and in this client\'s own configuration. It carries no project knowledge.'

/** The same contract as a skill file for a session without the plugin. Printed, never written: the person places it. */
export function projectedSkill(target, contract) {
  const path = LAYOUTS[target]
  if (!path) throw new Error(`Choose a target: ${Object.keys(LAYOUTS).join(', ')}.`)
  const description = 'Where CodeBook project knowledge lives and how to read it within bounds: the frozen brief, one bounded reference read, what the factory remembers, and what to say when a tool is absent.'
  return { path, content: `---\nname: ${SKILL}\ndescription: ${JSON.stringify(description)}\n---\n\n<!-- ${NOTICE} -->\n\n${contract.replace(/\r\n/g, '\n').trim()}\n` }
}
