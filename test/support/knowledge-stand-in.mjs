// A stand-in for CodeBook's knowledge tools, for test/knowledge-contract.mjs. It runs in this process, opens no
// socket and calls no model. Reply shapes follow bookbaghq/codebook-app (runKnowledge.js, factoryMemory.js) on
// 20 Dec 2026; only the fields the contract reads are modelled.
import { createHash } from 'node:crypto'

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const refused = { error: { code: 'NOT_FOUND', message: 'Not found.' } }

// The input fields each tool lists since 20 Dec 2026. A call with any other field fails the test.
export const SCHEMAS = {
  run_knowledge_index: ['after', 'changes_after', 'delivery', 'factory', 'history_after', 'limit', 'refresh', 'run', 'story', 'workflow'],
  retrieve_run_knowledge: ['factory', 'fence', 'handle', 'limit', 'offset', 'run', 'story', 'workflow'],
  suggest_memory: ['body', 'description', 'fence', 'replaces', 'repository', 'run', 'title'],
  run_note: ['fence', 'member', 'run', 'text'],
  factory_memory: ['factory', 'kind', 'limit', 'memory', 'offset', 'query', 'state'],
}

/** A client as it advertises its tools: Claude Code prefixes the plugin's connector, Codex names the server apart. */
export function client(kind, { without = [] } = {}) {
  const named = (tool) => kind === 'claude_code' ? `mcp__plugin_codebook_codebook__${tool}` : tool
  const tools = Object.keys(SCHEMAS).filter(tool => !without.includes(tool)).map(tool => ({
    name: named(tool), ...(kind === 'codex' ? { server: 'codebook' } : {}),
    inputSchema: { type: 'object', properties: Object.fromEntries(SCHEMAS[tool].map(field => [field, {}])) },
  }))
  return { kind, tools }
}

export function standIn() {
  const sources = new Map(), runs = new Map(), suggestions = [], calls = [], served = [], notes = []
  let handles = 0, lose = 0, notesFail = false
  const current = (source) => source.versions.at(-1)

  const tools = {
    run_knowledge_index(args) {
      const run = runs.get(args.run)
      if (!run || run.story !== args.story) return refused
      const items = run.items.filter(item => sources.get(item.source).granted).map(item => ({ ...describe(item), state: 'reference', stale: sources.get(item.source).stale }))
      const after = args.after ?? 0, limit = args.limit ?? 25
      const reply = { run: run.run, snapshot: run.snapshot, status: 'delivered', items: items.slice(after, after + limit), next_after: after + limit < items.length ? after + limit : null, visible: items.length }
      if (args.refresh !== true) return reply
      // A comparison with the current catalog. It replaces nothing in the run's frozen snapshot.
      const changes = items.filter(item => current(sources.get(item.id)).version_id !== item.version_id).map(item => {
        const now = current(sources.get(item.id))
        return { kind: 'changed', item: { from: item, to: { kind: item.kind, id: item.id, version: now.version, source_hash: sha(now.body), title: item.title } } }
      })
      return { ...reply, changes, changes_total: changes.length, changes_next_after: null }
    },
    retrieve_run_knowledge(args) {
      const run = runs.get(args.run), item = run?.items.find(one => one.handle === args.handle)
      // Another run's handle, a withdrawn grant and a wrong fence are all the same refusal: nothing else is disclosed.
      if (!run || run.story !== args.story || !item || !sources.get(item.source).granted || args.fence !== run.fence) return refused
      const bytes = Buffer.from(sources.get(item.source).versions.find(one => one.version_id === item.version_id).body)
      const offset = args.offset ?? 0, limit = args.limit ?? 8192
      if (offset < 0 || offset >= bytes.length || limit < 1 || limit > 8192) return { error: { code: 'INVALID_INPUT', message: 'Invalid byte range.' } }
      const chunk = bytes.subarray(offset, Math.min(offset + limit, bytes.length))
      served.push({ run: run.run, handle: item.handle, source: item.source, version: describe(item).version, offset, bytes: chunk.length })
      return {
        run: run.run, ...describe(item), status: 'available', encoding: 'base64', content: chunk.toString('base64'),
        source_bytes_sha256: sha(bytes), chunk_sha256: sha(chunk), offset, bytes: chunk.length, total_bytes: bytes.length,
        next_offset: offset + chunk.length < bytes.length ? offset + chunk.length : null, recorded: true,
      }
    },
    suggest_memory(args) {
      const run = runs.get(args.run)
      if (!run || args.fence !== run.fence) return { error: { code: 'CONFLICT', message: 'The lease is not held.' } }
      if (/permission to/i.test(args.body)) return { error: { code: 'READS_AS_RULE', message: 'That reads like a rule or a permission.' } }
      let one = suggestions.find(each => each.title.toLowerCase() === args.title.toLowerCase())
      if (!one) suggestions.push(one = { id: suggestions.length + 1 })
      Object.assign(one, { title: args.title, body: args.body })
      if (lose > 0) { lose--; return { lost: true } }   // saved, and the answer never arrives
      return { suggested: true, id: one.id, title: one.title, replaces: args.replaces ?? null, secrets_removed: 0 }
    },
    run_note(args) {
      const run = runs.get(args.run)
      if (notesFail || !run || args.fence !== run.fence) return { error: { code: 'CONFLICT', message: 'The lease is not held.' } }
      notes.push({ run: args.run, text: args.text })
      return { run: args.run, comment: { id: notes.length } }
    },
    // The factory's memory. The selector never opens one by itself: any call here fails the tests' count.
    factory_memory: () => ({ memories: [{ id: 1, title: 'A memory', description: '' }] }),
  }
  function describe(item) {
    const source = sources.get(item.source), version = source.versions.find(one => one.version_id === item.version_id)
    return { handle: item.handle, kind: 'knowledge', id: source.id, version: version.version, version_id: version.version_id, source_hash: sha(version.body), title: source.title, reason: source.reason }
  }

  return {
    calls, served, notes, suggestions,
    source(id, factory, title, body, reason = 'Repository guidance for this story.') {
      sources.set(id, { id, factory, title, reason, granted: true, stale: false, versions: [{ version_id: id * 100 + 1, version: 'v1', body }] })
    },
    publish(id, body) {
      const source = sources.get(id), number = source.versions.length + 1
      source.versions.push({ version_id: id * 100 + number, version: `v${number}`, body })
    },
    withdraw(id) { sources.get(id).granted = false },
    markStale(id) { sources.get(id).stale = true },
    loseNextAnswer() { lose = 1 },
    failNotes() { notesFail = true },
    /** The frozen brief of a claimed run: the current versions of its own factory's sources, and nothing else. */
    claim(run, { story, factory, fence = 1, inBrief = Infinity, retrieval = true, knowledge = true }) {
      const items = [...sources.values()].filter(source => source.factory === factory && source.granted)
        .map(source => ({ handle: `k${++handles}`, source: source.id, version_id: current(source).version_id }))
      runs.set(run, { run, story, factory, fence, snapshot: run * 10, items })
      const listed = items.slice(0, inBrief).map(item => ({ ...describe(item), delivery: 'reference' }))
      return {
        story, run, fence,
        ...(knowledge ? { knowledge: {
          status: 'prepared', snapshot: run * 10, run, items: listed, omitted: items.length - listed.length, index_tool: 'run_knowledge_index',
          retrieve_tool: retrieval ? 'retrieve_run_knowledge' : null, capability: retrieval ? 'bounded exact retrieval' : 'retrieval not granted',
          policy: { policy_ref: 'madebook:policy:7', policy_digest: 'sha256:' + sha('policy 7') },
        } } : {}),
      }
    },
    /** One call as that client makes it: only a tool it advertises, only fields its schema lists. */
    call(who, name, args) {
      const tool = who.tools.find(one => one.name === name)
      if (!tool) throw new Error(`${who.kind} called ${name}, which it does not advertise`)
      const unknown = Object.keys(args).filter(field => !(field in tool.inputSchema.properties))
      if (unknown.length) throw new Error(`${who.kind} sent ${name} fields its schema does not list: ${unknown.join(', ')}`)
      const base = name.split('__').pop()
      calls.push({ client: who.kind, tool: base, args })
      return tools[base](args)
    },
  }
}
