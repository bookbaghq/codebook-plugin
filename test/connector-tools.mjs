// Every CodeBook tool this plugin calls, or tells an agent to call, exists on the connector with the arguments given.
// test/fixtures/connector-tools.json is the connector's own list, recorded with test/support/record-connector-tools.mjs.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = path => readFileSync(join(root, path), 'utf8')
const files = (dir, ending) => readdirSync(join(root, dir), { recursive: true }).map(String)
  .filter(name => ending.test(name)).map(name => join(dir, name))

/** The text inside the bracket that opens at `at`, split at its own commas (strings and nested brackets kept whole). */
export function partsOf(text, at) {
  const parts = ['']
  let depth = 0, quote = ''
  for (let i = at; i < text.length; i++) {
    const c = text[i]
    if (quote) { if (c === quote && text[i - 1] !== '\\') quote = '' }
    else if (`'"\``.includes(c)) quote = c
    else if ('{[('.includes(c)) { if (depth++ === 0) continue }
    else if ('}])'.includes(c)) { if (--depth === 0) return parts.map(part => part.trim()).filter(Boolean) }
    else if (c === ',' && depth === 1) { parts.push(''); continue }
    parts[parts.length - 1] += c
  }
  return null
}

const keysOf = parts => parts.map(part => /^"?([a-z_]+)"?\s*\??\s*(?:[:=]|$)/.exec(part)?.[1]).filter(Boolean)

/** Every call the shipped files make or print: `{ where, tool, args, whole }`; `whole` when all its arguments are in sight. */
export function callsIn(path, text) {
  const calls = []
  const line = at => `${path}:${text.slice(0, at).split('\n').length}`
  const add = (match, tool, open, whole) => {
    const parts = text[open] === '{' || text[open] === '(' ? partsOf(text, open) : null
    if (parts) calls.push({ where: line(match.index), tool, args: keysOf(path.endsWith('.py') ? parts.slice(1) : parts), whole: whole && !parts.some(part => /^(?:\.\.\.|\*\*)/.test(part)) })
  }
  if (path.endsWith('.py')) {
    for (const match of text.matchAll(/\.tool\((?="([a-z_]+)")/g)) add(match, match[1], match.index + match[0].length - 1, true)
  } else if (/\.tsx?$/.test(path)) {
    for (const match of text.matchAll(/\bcall<[^\n]*?>\(\$, '([a-z_]+)', /g)) add(match, match[1], match.index + match[0].length, true)
  } else {
    // In prose: `tool { argument, optional?, argument: value }`. Not every required argument is repeated there.
    for (const match of text.matchAll(/`([a-z]+(?:_[a-z]+)+) (?=\{)/g)) add(match, match[1], match.index + match[0].length, false)
  }
  return calls
}

export function registerConnectorToolTests(test) {
  test('every CodeBook tool call the plugin makes or describes fits the connector', () => {
    const tools = JSON.parse(read('test/fixtures/connector-tools.json'))
    const shipped = [...files('hooks', /\.tsx?$/), ...files('scripts', /\.py$/), ...files('skills', /\.md$/), ...files('agents', /\.md$/), ...files('docs', /\.md$/), 'README.md']
    const calls = shipped.flatMap(path => callsIn(path, read(path)))
    const wrong = []
    for (const { where, tool, args, whole } of calls) {
      const known = tools[tool]
      if (!known) { wrong.push(`${where} ${tool}: no such tool`); continue }
      const names = known.map(name => name.replace('!', ''))
      for (const arg of args) if (!names.includes(arg)) wrong.push(`${where} ${tool}: no argument ${arg}`)
      if (whole) for (const name of known) if (name.endsWith('!') && !args.includes(name.slice(0, -1))) wrong.push(`${where} ${tool}: ${name.slice(0, -1)} is missing`)
    }
    assert.deepEqual(wrong, [])
    // The scan reads all three kinds of file.
    for (const kind of [/^hooks/, /^scripts/, /^skills/]) assert.ok(calls.filter(one => kind.test(one.where)).length >= 10, String(kind))
    // A tool named with the connector's prefix (the permission list in the README, the pane's own reads).
    for (const path of shipped) for (const [, name] of read(path).matchAll(/mcp__plugin_codebook_codebook__([a-z_]+)/g)) assert.ok(tools[name], `${path}: ${name}`)
  })

  test('the tool scan sees a wrong name, a wrong argument and a missing one', () => {
    assert.deepEqual(callsIn('a.ts', "await call<{ a?: number }>($, 'old_tool', { factory, ...(x && { y }), note: f(1, 2) })")[0], { where: 'a.ts:1', tool: 'old_tool', args: ['factory', 'note'], whole: false })
    assert.deepEqual(callsIn('a.py', 'host.tool("needs_you", **scope, view="person")')[0], { where: 'a.py:1', tool: 'needs_you', args: ['view'], whole: false })
    assert.deepEqual(callsIn('a.md', '`send_card { story,\n  why?, reason: "a, b" }`')[0], { where: 'a.md:1', tool: 'send_card', args: ['story', 'why', 'reason'], whole: false })
  })
}
