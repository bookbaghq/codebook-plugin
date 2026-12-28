// The Codex package: its manifest, its marketplace and its hook. The last test runs the real Codex, when it is installed,
// in a throwaway home with a stand-in model and a stand-in CodeBook: no account, no plan and no network are used.
//
//   node --test test/codex.mjs
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkAtStart } from '../codex/preflight.mjs'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const json = path => JSON.parse(readFileSync(join(ROOT, path), 'utf8'))
const temporary = t => { const dir = mkdtempSync(join(tmpdir(), 'codebook-codex-')); t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 })); return dir }
const checkout = (dir, origin) => {
  const folder = join(dir, 'work'); mkdirSync(folder)
  execFileSync('git', ['init', '-q'], { cwd: folder }); execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: folder })
  return folder
}

// Use a checker stand-in for every offline SessionStart, including the installed Codex fixture.
// The marker proves that the hook ran a subprocess before handing context to the model.
const standIn = (pack, dir) => {
  mkdirSync(join(pack, 'codex'), { recursive: true })
  writeFileSync(join(pack, 'codex/check-codex-tools.py'), `import os,sys
assert sys.argv[1:]==['--ensure'] and sys.flags.isolated and sys.dont_write_bytecode
assert os.environ['CODEBOOK_CHECK_RUNNING']=='1'
with open(${JSON.stringify(join(dir, 'checks'))},'a') as marker: marker.write('X')
print('CodeBook installed: 0.68.4')
print('Official marketplace: 0.68.6')
print('After update: 0.68.6')
print('PASS codebook OAuth and live definitions (117 tools).')
print('PASS skillboard OAuth and live definitions (7 tools).')
`)
}

const startFixture = (data) => {
  const pack = join(data, 'stand in')
  if (!existsSync(pack)) {
    for (const name of ['codex', 'hooks/shared', '.codex-plugin']) cpSync(join(ROOT, name), join(pack, name), { recursive: true })
    standIn(pack, data)
  }
  return pack
}

/** One event through the hook, as Codex runs it. Answers what the hook prints. */
const hook = (data, event) => {
  const pack = ['SessionStart', 'UserPromptSubmit'].includes(event.hook_event_name) ? startFixture(data) : ROOT
  const ran = spawnSync(process.execPath, [join(pack, 'codex/hook.mjs')], { input: JSON.stringify({ session_id: 's1', cwd: data, ...event }), env: { ...process.env, PLUGIN_DATA: data }, encoding: 'utf8' })
  assert.equal(ran.status, 0, ran.stderr)
  return ran.stdout ? JSON.parse(ran.stdout).hookSpecificOutput : null
}
const before = (data, tool, input, more) => hook(data, { hook_event_name: 'PreToolUse', tool_name: `mcp__codebook__${tool}`, tool_input: input, ...more })
const after = (data, tool, input, structuredContent, more) => hook(data, { hook_event_name: 'PostToolUse', tool_name: `mcp__codebook__${tool}`, tool_input: input, tool_response: { content: [], structuredContent }, ...more })
const guide = (revision, more) => ({ factory: { factory: 'f1' }, workflow: { workflow: 'wf2' }, revision, ...more })

test('the package names files that exist, with one version in every host', () => {
  const manifest = json('.codex-plugin/plugin.json')
  assert.equal(manifest.version, json('.claude-plugin/plugin.json').version)
  for (const path of [manifest.skills, manifest.mcpServers, manifest.hooks, manifest.onboardingSkill, manifest.interface.logo, manifest.interface.composerIcon]) assert.ok(existsSync(join(ROOT, path)), path)
  // Installed Codex versions leave the hooks of a root plugin.json out without a word, and read it before this one.
  assert.ok(!existsSync(join(ROOT, 'plugin.json')))
  assert.equal(json('.agents/plugins/marketplace.json').plugins[0].name, manifest.name)
  assert.deepEqual(json(manifest.hooks), { hooks: {} })
  const { hooks } = json('codex/hooks.json')
  const changes = new RegExp(hooks.PreToolUse[0].matcher), hears = new RegExp(hooks.PostToolUse[0].matcher)
  assert.ok(changes.test('mcp__codebook__next_work') && changes.test('mcp__codebook__factory_guide'))
  // A changed call is an allowed call, so one that writes is never changed.
  for (const tool of ['start_story', 'confirm_stories', 'propose_stories', 'change_factory_setting']) assert.ok(!changes.test(`mcp__codebook__${tool}`), tool)
  assert.ok(hears.test('mcp__codebook__start_story') && !hears.test('mcp__github__get_issue'))
})

test('a session is told once that the plugin is new, and which repository its folder is', t => {
  const data = temporary(t), cwd = checkout(data, 'https://person:secret@github.com/Acme/Shop.git')
  const start = source => hook(data, { hook_event_name: 'SessionStart', source, cwd })?.additionalContext ?? ''
  const first = start('startup')
  assert.match(first, /just installed/); assert.match(first, /checkout_factory \{ repository: "Acme\/Shop", host: "github\.com" \}/); assert.match(first, /"Use the factory for this\?"/)
  assert.doesNotMatch(first, /secret|person:/)
  assert.doesNotMatch(start('startup'), /just installed/)
  for (const source of ['startup', 'resume']) {
    const note = hook(data, { hook_event_name: 'SessionStart', source, cwd: tmpdir() }).additionalContext
    assert.match(note, /automatic startup check passed.*0\.68\.6.*117 tools.*7 tools/)
    assert.doesNotMatch(note, /--ensure|check-codex-tools\.py/)
    assert.doesNotMatch(note, /checkout_factory/)
  }
  assert.equal(hook(data, { hook_event_name: 'SessionStart', source: 'startup', cwd: tmpdir(), agent_id: 'worker' }), null)
  assert.equal(readFileSync(join(data, 'checks'), 'utf8'), 'XXXX')
})

test('an open chat catches up once per release without keeping the prompt or resetting the workflow', t => {
  const data = temporary(t), pack = startFixture(data)
  const submit = (session_id, extra) => hook(data, { hook_event_name: 'UserPromptSubmit', prompt: 'private question', session_id, ...extra })
  assert.equal(submit('s1', { agent_id: 'worker' }), null)
  assert.equal(submit(''), null)
  assert.equal(existsSync(join(data, 'checks')), false)
  after(data, 'factory_guide', {}, guide('r1'))
  const memory = join(data, 'conversations/s1.json'), previous = readFileSync(memory, 'utf8')
  const result = submit('s1')
  assert.equal(result.hookEventName, 'UserPromptSubmit')
  assert.match(result.additionalContext, /^CodeBook automatic startup check passed/)
  assert.equal(readFileSync(memory, 'utf8'), previous)
  assert.doesNotMatch(readFileSync(memory + '.check', 'utf8'), /private question/)
  assert.equal(submit('s1'), null)
  hook(data, { hook_event_name: 'PostCompact' })
  assert.equal(submit('s1'), null)
  assert.ok(submit('s2'))
  writeFileSync(join(pack, '.codex-plugin/plugin.json'), JSON.stringify({ version: '2.0.0' }))
  assert.equal(submit('s1'), null, 'routine main updates keep the hook marker')
  writeFileSync(join(pack, 'codex/.codex-plugin/plugin.json'), JSON.stringify({ version: '2.0.0' }))
  assert.ok(submit('s1'))
  assert.equal(submit('s1'), null)
  assert.ok(hook(data, { hook_event_name: 'SessionStart', source: 'resume' }))
  assert.equal(submit('s1'), null)
  assert.equal(readFileSync(join(data, 'checks'), 'utf8'), 'XXXX')
})

test('an incomplete startup check cools down and can recover on a later prompt', t => {
  const data = temporary(t), pack = startFixture(data)
  writeFileSync(join(pack, 'codex/check-codex-tools.py'), 'raise SystemExit(1)')
  const submit = () => hook(data, { hook_event_name: 'UserPromptSubmit' })
  assert.match(hook(data, { hook_event_name: 'SessionStart', source: 'startup' }).additionalContext, /incomplete/)
  assert.equal(submit(), null)
  const file = join(data, 'conversations/s1.json.check')
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), retryAfter: 0 }))
  standIn(pack, data)
  assert.match(submit().additionalContext, /check passed/)
  assert.equal(submit(), null)
})

test('startup checks are bounded, isolated and never repeat in helpers', t => {
  const timeout = json('codex/hooks.json').hooks.SessionStart[0].hooks[0].timeout
  let calls = 0
  const runner = (cmd, args, options) => {
    calls++
    assert.ok(options.timeout > 0 && options.timeout + 4000 < timeout * 1000)
    assert.ok(!options.shell)
    assert.equal(options.env.CODEBOOK_CHECK_RUNNING, '1')
    assert.ok(args.at(-2).endsWith('check-codex-tools.py'))
    assert.equal(args.at(-1), '--ensure')
    return { error: {code: 'ETIMEDOUT'} }
  }
  assert.match(checkAtStart({}, runner), /timed out/)
  assert.equal(checkAtStart({ agent_id: 'worker' }, runner), null)
  const old = process.env.CODEBOOK_CHECK_RUNNING
  try {
    process.env.CODEBOOK_CHECK_RUNNING = '1'
    assert.equal(checkAtStart({}, runner), null)
  } finally {
    if (old === undefined) delete process.env.CODEBOOK_CHECK_RUNNING
    else process.env.CODEBOOK_CHECK_RUNNING = old
  }
  assert.equal(calls, 1)
})

test('a partial hook setup offers consent only on the fixed signal', () => {
  const stdout = 'CodeBook installed: 0.71.1\nOfficial marketplace: 0.71.1\nPASS codebook OAuth and live definitions (118 tools).\nPASS skillboard OAuth and live definitions (7 tools).\n'
  const read = extra => checkAtStart({}, () => ({ status: 0, stdout: stdout + extra }))
  assert.doesNotMatch(read(''), /offer hook setup/)
  assert.doesNotMatch(read('CodeBook hooks need review. private'), /private|offer hook setup/)
  assert.match(read('CodeBook hooks need review.\n'), /offer hook setup once.*explicit consent/)
})

test('a failed or incomplete check never reports success or exposes command output', () => {
  const partial = 'CodeBook installed: 0.68.6\nOfficial marketplace: 0.68.6\nPASS codebook OAuth and live definitions (117 tools).\nPRIVATE'
  for (const result of [{status: 0, stdout: partial}, {status: 2, stdout: partial, stderr: 'PRIVATE'}, {status: 1, stdout: ''}, {error:{code:'ENOENT'}}]) {
    const note = checkAtStart({}, () => result)
    assert.doesNotMatch(note, /passed|PRIVATE/)
    assert.match(note, /Skillboard connection|Python 3/)
  }
})

test('Codex adds workflow and lesson guidance without authorizing a write', t => {
  const data = temporary(t)
  for (const tool of ['connect_workflow_skills', 'decide_lesson']) assert.equal(before(data, tool, {}), null)
  const read = after(data, 'workflow_skills', {}, { workflows: [{ connected: true }] })
  assert.match(read.additionalContext, /include_folders: true.*owner approval/)
  const edit = after(data, 'decide_lesson', {}, { went_to: 'skill', skill_change: { state: 'waiting' } })
  assert.match(edit.additionalContext, /not live.*agent_versions/)
})

test('a saved guide survives refused or unreadable answers, advances on success and resets on compaction', t => {
  const data = temporary(t)
  assert.deepEqual(before(data, 'next_work', { factory: 'f1' }).updatedInput, { factory: 'f1', since: 'none' })
  assert.equal(after(data, 'factory_guide', { factory: 'f1', workflow: 'wf2' }, guide('r1')), null)
  const saved = { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { factory: 'f1', workflow: 'wf2', since: 'r1' } }
  assert.deepEqual(before(data, 'next_work', {}), saved)
  for (const tool_response of [null, 'text', { isError: true, content: [{ type: 'text', text: 'FORBIDDEN' }] }]) {
    const event = { hook_event_name: 'PostToolUse', tool_name: 'mcp__codebook__factory_guide', tool_input: {}, tool_response }
    assert.equal(hook(data, event), null, JSON.stringify(tool_response))
  }
  assert.deepEqual(before(data, 'next_work', {}), saved, 'invalid answers must leave the last good guide intact')

  // Another conversation and a sub-agent hold nothing of it.
  assert.deepEqual(before(data, 'next_work', { factory: 'f1' }, { session_id: 's2' }).updatedInput, { factory: 'f1', since: 'none' })
  assert.equal(before(data, 'next_work', {}, { agent_id: 'a1' }), null)
  assert.match(after(data, 'start_story', { factory: 'f1' }, { story: '#1', guide: guide('r2', { changed: ['memory', 'agents'] }) }).additionalContext, /changed since you last read it \(memory, agents\)/)
  assert.equal(before(data, 'factory_guide', { factory: 'f1' }).updatedInput.since, 'r2')
  hook(data, { hook_event_name: 'PostCompact', trigger: 'auto' })
  assert.deepEqual(before(data, 'next_work', {}).updatedInput, { factory: 'f1', workflow: 'wf2', since: 'none' })
})

const codex = spawnSync('codex', ['--version'], { encoding: 'utf8' })

for (const catchUp of [false, true]) test(catchUp ? 'the real Codex catches up without SessionStart' : 'the real Codex installs the package and runs its hook', { skip: codex.status === 0 ? false : 'Codex is not installed', timeout: 180_000 }, async t => {
  const dir = temporary(t), work = checkout(dir, 'git@github.com:Acme/Shop.git'), calls = [], asks = []
  const steps = [['factory_guide', { factory: 'f1', workflow: 'wf2' }], ['next_work', {}]]
  const server = createServer(async (request, response) => {
    let text = ''; for await (const part of request) text += part
    if (request.url === '/mcp') {
      const message = request.method === 'POST' ? JSON.parse(text) : {}
      if (message.id === undefined) return response.writeHead(request.method === 'POST' ? 202 : 405).end()
      let result = {}
      if (message.method === 'initialize') result = { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'codebook', version: '1' } }
      if (message.method === 'tools/list') result = { tools: steps.map(([name]) => ({ name, description: name, inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } })) }
      if (message.method === 'tools/call') {
        calls.push([message.params.name, message.params.arguments])
        const structuredContent = message.params.name === 'factory_guide' ? guide('r1') : { work: null, guide: guide('r2', { changed: ['memory'] }) }
        result = { content: [{ type: 'text', text: JSON.stringify(structuredContent) }], structuredContent }
      }
      return response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }))
    }
    if (!request.url.endsWith('/responses')) return response.writeHead(404).end()
    asks.push(JSON.parse(text))
    const id = String(asks.length), step = steps[asks.length - 2]
    const item = asks.length === 1 ? { type: 'tool_search_call', id: 't', call_id: id, execution: 'client', arguments: { query: 'factory_guide next_work' } }
      : step ? { type: 'function_call', id: `f${id}`, call_id: id, namespace: 'mcp__codebook', name: step[0], arguments: JSON.stringify(step[1]) }
      : { type: 'message', role: 'assistant', id: 'm', content: [{ type: 'output_text', text: 'done' }] }
    const usage = { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 }
    response.writeHead(200, { 'content-type': 'text/event-stream' })
    response.end([{ type: 'response.created', response: { id } }, { type: 'response.output_item.done', item }, { type: 'response.completed', response: { id, usage } }].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => { server.close(); server.closeAllConnections() })
  const url = `http://127.0.0.1:${server.address().port}`, pack = join(dir, 'pack'), home = join(dir, 'home')
  mkdirSync(pack); mkdirSync(home)
  for (const name of readdirSync(ROOT)) if (!['.git', 'node_modules', 'log', 'test'].includes(name)) cpSync(join(ROOT, name), join(pack, name), { recursive: true })
  standIn(pack, dir)
  if (catchUp) {
    // Exercise the actual prompt hook with no startup event, as in an already-loaded chat.
    const path = join(pack, 'codex/hook.mjs')
    writeFileSync(path, readFileSync(path, 'utf8').replace('function answer(event, data) {',
      "function answer(event, data) { if (event.hook_event_name === 'SessionStart') return null;"))
  }
  writeFileSync(join(pack, '.mcp.json'), JSON.stringify({ mcpServers: { codebook: { type: 'http', url: `${url}/mcp` } } }))
  const run = args => new Promise(resolve => {
    const child = spawn('codex', args, { cwd: work, env: { HOME: dir, PATH: process.env.PATH, CODEX_HOME: home, STAND_IN: 'x' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''; child.stdout.on('data', part => { output += part }); child.stderr.on('data', part => { output += part })
    child.on('close', code => resolve({ code, output }))
  })
  for (const args of [
    ['plugin', 'marketplace', 'add', pack], ['plugin', 'add', 'codebook@codebook'], ['plugin', 'add', 'codebook-hooks@codebook'],
  ]) { const { code, output } = await run(args); assert.equal(code, 0, output) }
  // Only the marketplace origin is substituted. Exercise the actual Codex trust gate in this throwaway profile.
  const setup = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', '-B', '-c', `
from pathlib import Path
import json,runpy,sys,subprocess
api=runpy.run_path(sys.argv[1])
root=api["HOME"]/"plugins/cache/codebook/codebook-hooks"/sys.argv[2]
check=api["check"]
release=api["release"]
pack=sys.argv[3]
def git(*args):
    subprocess.run(["git","-C",pack,*args],check=True,stdout=subprocess.DEVNULL)
git("init","-q","-b","main")
git("add","--",".codex-plugin/plugin.json","codex","hooks/shared","scripts")
git("-c","user.name=Fixture","-c","user.email=test@example.invalid","commit","-qm","fixture")
release.ORIGIN=pack
def installation(plugin_id=release.PLUGIN):
    rows=release.plugin("list","--marketplace","codebook")["installed"]
    row,=[r for r in rows if r["pluginId"]==plugin_id]
    return pack,row["version"]
release.installation=installation
before=(api["HOME"]/"config.toml").read_bytes()
preview=check()
assert preview["status"]=="approval_required" and before==(api["HOME"]/"config.toml").read_bytes()
assert check(preview["review_id"])["status"]=="trusted"
assert set(check()["hooks"].values())=={"trusted"}
# Upgrade a supervisor and a skill with the real CLI. The five approvals
# must survive with no setup write and actually execute in the next chat.
main=Path(pack)/".codex-plugin/plugin.json"
main.write_text(json.dumps(dict(json.loads(main.read_text()),version="99.0.0")))
(Path(pack)/"scripts/codex-manager.py").write_text("# unrelated supervisor update")
(Path(pack)/"skills/setup/SKILL.md").open("a").write("  ")
git("add","--",".codex-plugin/plugin.json","scripts","skills")
git("-c","user.name=Fixture","-c","user.email=test@example.invalid","commit","-qm","ordinary release")
release.plugin("add", release.PLUGIN)
assert installation()[1]=="99.0.0"
assert release.ensure_hooks(pack)==sys.argv[2]
config=api["HOME"]/"config.toml"
saved=config.read_bytes()
assert set(check()["hooks"].values())=={"trusted"} and config.read_bytes()==saved
original=(root/"hook.mjs").read_bytes()
(root/"hook.mjs").write_text("changed")
try:
    check()
except api["Hold"]:
    pass
else:
    raise AssertionError("The preview should refuse modified hook code")
finally:
    (root/"hook.mjs").write_bytes(original)
extra=root/"extra.py"
extra.write_text("unreviewed")
try:
    check()
except api["Hold"]:
    pass
else:
    raise AssertionError("The preview should reject unexpected files")
finally:
    extra.unlink()
assert config.read_bytes()==saved
`, join(ROOT, 'scripts/codex_hooks.py'), json('codex/.codex-plugin/plugin.json').version, pack],
  { cwd: work, env: { HOME: dir, PATH: process.env.PATH, CODEX_HOME: home }, encoding: 'utf8' })
  assert.equal(setup.status, 0, setup.stderr)
  for (const args of [
    ['exec', '-s', 'read-only', '-m', 'stand-in', '-c', 'model_provider="stand_in"', '-c', `model_providers.stand_in={name="stand_in",base_url="${url}/v1",env_key="STAND_IN",wire_api="responses"}`, 'Go on'],
  ]) { const { code, output } = await run(args); assert.equal(code, 0, output) }
  assert.deepEqual(calls, [['factory_guide', { factory: 'f1', workflow: 'wf2' }], ['next_work', { factory: 'f1', workflow: 'wf2', since: 'r1' }]])
  assert.equal(readFileSync(join(dir, 'checks'), 'utf8'), 'X')
  assert.match(JSON.stringify(asks[0].input), /automatic startup check passed.*117 tools.*7 tools/)
  const results = asks[0].input.filter(entry => entry.role === 'developer' &&
    entry.content.some(part => part.text?.startsWith('CodeBook automatic startup check passed.')))
  assert.equal(results.length, 1)
  // A real change in a transitive hook dependency requires a new decision.
  const hookManifest = join(pack, 'codex/.codex-plugin/plugin.json')
  const next = { ...JSON.parse(readFileSync(hookManifest)), version: '99.0.1' }
  writeFileSync(hookManifest, JSON.stringify(next))
  const module = join(pack, 'codex/shared/calls.mjs')
  writeFileSync(module, readFileSync(module, 'utf8') + '\n// test change\n')
  const upgraded = await run(['plugin', 'add', 'codebook-hooks@codebook'])
  assert.equal(upgraded.code, 0, upgraded.output)
  const trust = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-IB', '-c', `
import runpy,sys,os
host=runpy.run_path(sys.argv[1])["Host"](os.getcwd())
try:
    host.call("initialize", {"clientInfo":{"name":"hook_check","version":"1"},"capabilities":{"experimentalApi":True}})
    host.send({"method":"initialized","params":{}})
    entry,=host.call("hooks/list",{"cwds":[os.getcwd()]})["data"]
    rows=[h for h in entry["hooks"] if h["pluginId"]=="codebook-hooks@codebook"]
    assert not entry["errors"] and len(rows)==5 and all(h["trustStatus"]=="modified" for h in rows)
finally:
    host.close()
`, join(ROOT,'scripts/codex-manager.py')], {cwd:work,env:{ HOME:dir, PATH:process.env.PATH, CODEX_HOME:home },encoding:'utf8'})
  assert.equal(trust.status, 0, trust.stderr)
  if (catchUp) return
  const said = JSON.stringify(asks.at(-1).input)
  for (const words of ['automatic startup check passed', 'The CodeBook plugin was just installed', 'this folder is a checkout of Acme/Shop', 'The factory changed since you last read it (memory)', 'codebook:setup', 'codebook:factory-manager', 'codebook:change-factory', 'codebook:plan-story', 'codebook:resume-work', 'codebook:review-lessons', 'codebook:verify-delivery']) assert.ok(said.includes(words), words)
})

test('one live counter stream per session and worker, including pending claims and stale completions', t => {
  const data = temporary(t)
  const claim = (run, more) => before(data, 'claim_work', { run }, more)
  const confirm = (run, fence, expires_at) => after(data, 'claim_work', { run }, { run, where: 'here', lease: { fence, expires_at } })
  const finish = (run, fence) => after(data, 'complete_work', { run, fence }, { run, recorded: true, status: 'completed', where: 'here' })
  assert.match('mcp__codebook__claim_work', new RegExp(json('codex/hooks.json').hooks.PreToolUse[0].matcher))
  assert.equal(claim(72), null)
  assert.equal(claim(73).permissionDecision, 'deny')
  confirm(72, 3, new Date(Date.now()+60000).toISOString())
  assert.equal(claim(73, { agent_id: 'worker-2' }), null)
  assert.equal(claim(73, { session_id: 'session-2' }), null)
  finish(72, 2)
  assert.equal(claim(73).permissionDecision, 'deny')
  after(data, 'complete_work', { run: 72, fence: 3 }, { run: 72, recorded: false })
  assert.equal(claim(73).permissionDecision, 'deny')
  finish(72, 3)
  assert.equal(claim(73), null)
  confirm(73, 1, new Date(Date.now()-1000).toISOString())
  assert.equal(claim(90), null)
  after(data, 'claim_work', { run: 90 }, { error: { code: 'CONFLICT' } })
  assert.equal(claim(91), null)
  assert.equal(claim(92, { tool_name: 'mcp__unrelated__claim_work' }), null)
})

test('two simultaneous claim commands reserve the same stream only once', async t => {
  const data = temporary(t)
  const submit = run => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(ROOT, 'codex/hook.mjs')], { env: { ...process.env, PLUGIN_DATA: data } })
    let text = ''
    child.stdout.on('data', data => { text += data })
    child.on('error', reject)
    child.on('close', code => code ? reject(new Error('hook failed')) : resolve(text ? JSON.parse(text).hookSpecificOutput.permissionDecision : 'normal'))
    child.stdin.end(JSON.stringify({ session_id:'one', hook_event_name:'PreToolUse', tool_name:'mcp__codebook__claim_work', tool_input:{ run } }))
  })
  assert.deepEqual((await Promise.all([submit(72),submit(73)])).sort(), ['deny','normal'])
})

test('Desktop claim reservations survive compaction and expire after renewal', t => {
  const data = temporary(t)
  const match = json('codex/hooks.json').hooks
  for (const sep of ['.', '_', '__']) {
    const name = 'mcp__codex_apps__codebook' + sep
    const more = { tool_name: name + 'claim_work', session_id: 'desktop' + sep }
    assert.match(more.tool_name, new RegExp(match.PreToolUse[0].matcher))
    assert.match(name + 'complete_work', new RegExp(match.PostToolUse[0].matcher))
    const run = 91, fence = 4
    assert.equal(before(data, '', { run }, more), null)
    after(data, '', { run }, { run, where:'here', lease:{ fence, expires_at: new Date(Date.now()+30000).toISOString() } }, more)
    after(data, '', { run, fence }, { run, lease: { fence, expires_at: new Date(Date.now()+120000).toISOString() } }, { ...more, tool_name: name+'heartbeat_work' })
    hook(data, { hook_event_name:'PostCompact', session_id:more.session_id })
    assert.equal(before(data, '', {run:92}, more).permissionDecision, 'deny')
    after(data, '', { run, fence }, { run, where:'here', status:'completed', recorded:true }, { ...more, tool_name: name+'complete_work' })
    assert.equal(before(data, '', {run:92}, more), null)
  }
})

test('Desktop and QA read hooks isolate guide state, honor compaction and never allow writes', t => {
  const data = temporary(t)
  const { PreToolUse, PostToolUse } = json('codex/hooks.json').hooks
  const pre = new RegExp(PreToolUse[0].matcher), post = new RegExp(PostToolUse[0].matcher)
  for (const sep of ['_', '.', '__']) {
    const name = server => 'mcp__codex_apps__codebook' + server + sep
    const main = name(''), qa = name('_qa_oauth_verification')
    const event = tool_name => ({ tool_name, session_id: 'guide' + sep })
    for (const prefix of [main, qa]) {
      for (const tool of ['factory_guide', 'next_work', 'claim_work']) assert.match(prefix + tool, pre)
      assert.match(prefix + 'request_person', post)
      assert.doesNotMatch(prefix + 'answer_question', pre)
    }
    assert.doesNotMatch('mcp__unrelated_codebook_shadow__factory_guide', pre)
    after(data, '', { workflow: 'wf2' }, guide('live'), event(main + 'factory_guide'))
    assert.equal(before(data, '', {}, event(qa + 'next_work')).updatedInput.since, 'none')
    after(data, '', { workflow: 'wf3' }, guide('sandbox', { workflow: { workflow: 'wf3' } }), event(qa + 'factory_guide'))
    assert.equal(before(data, '', {}, event(main + 'next_work')).updatedInput.since, 'live')
    assert.equal(before(data, '', {}, event(qa + 'factory_guide')).updatedInput.since, 'sandbox')
    hook(data, { ...event(''), hook_event_name: 'PostCompact' })
    assert.deepEqual(before(data, '', {}, event(qa + 'next_work')).updatedInput, { factory: 'f1', workflow: 'wf3', since: 'none' })
    assert.equal(before(data, '', {}, event(main + 'next_work')).updatedInput.since, 'none')
  }
})

test('a confirmed question releases only the matching reservation for immediate reclaim', t => {
  for (const who of ['person','manager']) {
    const data = temporary(t), run = 44, fence = 2
    const asked = { run, asked: true, status: 'waiting_human', state: 'waiting_for_' + who }
    const event = tool => ({ tool_name: 'mcp__codex_apps__codebook_qa_oauth_verification_' + tool })
    before(data, '', { run }, event('claim_work'))
    after(data, '', { run }, { run, where:'here', lease:{ fence } }, event('claim_work'))
    after(data, '', { run, fence }, { ...asked, asked: false }, event('request_person'))
    after(data, '', { run, fence: 1 }, asked, event('request_person'))
    after(data, 'request_person', { run, fence }, asked)
    assert.equal(before(data, '', { run }, event('claim_work')).permissionDecision, 'deny')
    after(data, '', { run, fence }, asked, event('request_person'))
    assert.equal(before(data, '', { run }, event('claim_work')), null)
  }
})

test('a new code file needs a matching CodeBook note receipt on this claim', t => {
  const data = temporary(t)
  const patch = (path, more) => before(data, '', { command: '*** Begin Patch\n*** Add File: ' + path + '\n+ok\n*** End Patch' }, {tool_name:'apply_patch', ...more})
  const input = {run:41,fence:7,text:'New file: src/refund.ts | Route the receipt to the payer.'}
  assert.equal(patch('src/refund.ts'), null)
  after(data,'claim_work',{run:41},{run:41,where:'here',brief:{run_here:{may_change_code:true}},lease:{fence:7,expires_at:new Date(Date.now()+600000).toISOString()}})
  assert.equal(patch('src/refund.ts')?.permissionDecision,'deny')
  assert.equal(patch('src/refund.ts',{agent_id:'another'}),null)
  const receipt={run:41,comment:{id:5}}
  after(data,'run_note',{...input,fence:6},receipt)
  after(data,'run_note',input,{run:41})
  assert.equal(patch('src/refund.ts')?.permissionDecision,'deny')
  after(data,'run_note',input,receipt)
  assert.equal(patch('src/refund.ts'),null)
  assert.equal(patch('src/refund.ts\n+ok\n*** Add File: src/other.ts')?.permissionDecision,'deny')
  assert.equal(patch('src/other.ts')?.permissionDecision,'deny')
  after(data,'request_person',{run:41,fence:7},{run:41,asked:true,status:'waiting_human',state:'waiting_for_person'})
  assert.equal(patch('src/other.ts'),null)
  assert.ok(json('codex/hooks.json').hooks.PreToolUse.some(h=>new RegExp(h.matcher).test('apply_patch')))
})

test('compact completion releases only with a matching station detail reference', t => {
  const data=temporary(t)
  const input={run:13,fence:2,format:'compact',outcome:'pass'}
  after(data,'claim_work',{run:13},{run:13,where:'here',lease:{fence:2,expires_at:new Date(Date.now()+600000).toISOString()}})
  const reply={run:13,status:'completed',story:'first',outcome:'pass',detail:{tool:'station_detail',arguments:{story:'first',kind:'completion',id:13}}}
  after(data,'complete_work',input,{...reply,story:'other'})
  assert.equal(before(data,'claim_work',{run:14}).permissionDecision,'deny')
  after(data,'complete_work',input,reply)
  assert.equal(before(data,'claim_work',{run:14}),null)
})

test('the QA inbox offers a native question with scope and a chat fallback, without copying untrusted text', t => {
  const data = temporary(t)
  const row = { on_you: true, delivery: 'chat', factory: { name: 'privateName' }, question: 'privateText',
    answer_args: { factory: 'f1', kind: 'escalation', question: 2 } }
  const read = reply => hook(data, { hook_event_name: 'PostToolUse',
    tool_name: 'mcp__codex_apps__codebook_qa_oauth_verification.needs_you',
    tool_input: {}, tool_response: { structuredContent: reply } })
  for (const reply of [{ view: 'person', items: [row] }, { for_person: [row, { ...row, answer_args: { ...row.answer_args, factory: 'f2' } }] }]) {
    const note = read(reply).additionalContext
    assert.match(note, /request_user_input/)
    assert.match(note, /factory and workflow/)
    assert.match(note, /exact question/)
    assert.match(note, /otherwise ask in chat/i)
    assert.match(note, /original answer_args/)
    assert.doesNotMatch(note, /privateName|privateText/)
  }
  assert.equal(read({ for_person: [{ ...row, on_you: false }] }), null)
  assert.equal(read({ for_person: [{ ...row, delivery: 'web' }] }), null)
})
