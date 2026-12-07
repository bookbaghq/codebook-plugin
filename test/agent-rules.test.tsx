// A station agent's allow / ask / deny rules (owner, 7 Dec 2026: rules per agent, enforced like Claude Code's, not
// told to the model): claim_work hands them over, and the plugin holds the loop that claimed the run to them on its own
// tools. CodeBook's connector tools are CodeBook's to enforce; another loop is not held by this run's rules.
import { expect, mock, test } from 'claude-code/testing'

import type { On } from 'claude-code'

import { ruleMatches, ruleVerdict, rulesOf } from '../hooks/rules'
import { forgetShell } from '../hooks/resolve'

const OWN = 'mcp__plugin_codebook_codebook__'
const T0 = Date.parse('2026-12-07T09:00:00.000Z')
const RULES = { agent: 'Sarah', allow: ['read'], ask: ['write(file_path)'], deny: ['edit', 'mcp__github__*'] }

function session(on: On) {
  const ran: string[] = []
  forgetShell()
  mock.store(on)
  mock.clock(on, { now: T0 })
  on('session.cwd', () => ({ value: '/work/app' }))
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }) as never)
  on('mcp.connect', () => ({ value: { isConnected: true, server: 'plugin:codebook:codebook' } }))
  on('tool.check', () => ({ decision: 'allow', reason: 'the engine' }) as never)
  on('tool.call', (_, e) => {
    const tool = String(e.tool)
    ran.push(tool)
    const data = tool === OWN + 'claim_work'
      ? { run: 4100, where: 'here', lease: { fence: 1, expires_at: new Date(T0 + 3_600_000).toISOString() }, rules: RULES,
        brief: { run_here: { repository: { name: 'bookbaghq/codebook-app' }, card_reference: { key: 'SD-390', branch: 'codebook/SD-390-run-4100' } } } }
      : { ok: true }
    return { result: { structuredContent: data } as never, text: JSON.stringify(data) }
  })
  return { ran }
}

test('the loop holding a claim is held to its agent\'s rules; another loop is not', async ($, on) => {
  const { ran } = session(on)
  await $.tool.call({ tool: OWN + 'claim_work', run: 4100, agentId: 'sarah-loop' } as never)
  const check = async (tool: string, agentId: string, input: Record<string, unknown> = {}) =>
    (await $.tool.check({ tool, agentId, input } as never)) as { decision?: string; reason?: string }
  const edit = { file_path: '/work/app/a.js', old_string: 'a', new_string: 'b' }

  const denied = await check('Edit', 'sarah-loop', edit)
  expect(denied.decision).toBe('deny')
  expect(String(denied.reason)).toContain('Sarah\'s rules deny this call (deny edit)')
  expect(String((await check('mcp__github__create_pull_request', 'sarah-loop', { title: 'x' })).reason)).toContain('deny mcp__github__*')
  const asked = await check('Write', 'sarah-loop', { file_path: '/work/app/b.js', content: 'x' })
  expect(asked.decision).toBe('ask')
  expect(String(asked.reason)).toContain('ask write(file_path)')
  // An allow is not an approval: the engine below decides.
  expect(await check('Read', 'sarah-loop', { file_path: '/work/app/a.js' })).toEqual({ decision: 'allow', reason: 'the engine' })
  // Another loop of the same session works under no claim of Sarah's.
  expect((await check('Edit', 'alex-loop', edit)).reason).toBe('the engine')
  // CodeBook's own tools are CodeBook's to enforce: the plugin does not stand in front of them.
  expect((await check(OWN + 'run_note', 'sarah-loop', { run: 4100, note: 'hi' })).reason).toBe('the engine')
  expect(ran).toEqual([OWN + 'claim_work'])
})

test('rules read the way CodeBook writes them', () => {
  expect(rulesOf(undefined)).toBeUndefined()
  expect(rulesOf({ allow: [], ask: [], deny: [] })).toBeUndefined()
  expect(rulesOf({ agent: 'Jade', allow: ['*(criteria.evidence)'], deny: 3 })).toEqual({ agent: 'Jade', allow: ['*(criteria.evidence)'], ask: [], deny: [] })

  expect(ruleMatches('edit', 'Edit', {})).toBe(true)
  expect(ruleMatches('mcp__github__*', 'mcp__github__merge_pull_request', {})).toBe(true)
  expect(ruleMatches('write(file_path)', 'Write', { content: 'x' })).toBe(false)
  expect(ruleMatches('write(file_path)', 'Write', { file_path: '/a' })).toBe(true)
  // The first name of a field is found at any depth; values compare in lower case, dashes and spaces as `_`.
  const story = { stories: [{ title: 't', criteria: [{ text: 'a', evidence: 'Sign-off' }, { text: 'b', evidence: 'test', spec: 'x' }] }] }
  expect(ruleMatches('*(criteria.evidence=browser|command|http|test)', 'some_tool', story)).toBe(true)
  expect(ruleMatches('*(criteria.evidence=sign_off)', 'some_tool', story)).toBe(true)
  expect(ruleMatches('*(criteria.evidence=browser)', 'some_tool', story)).toBe(false)
  expect(ruleMatches('not a rule (', 'Edit', {})).toBe(false)

  // Deny wins over ask, and ask over allow, across every rule set the loop holds.
  expect(ruleVerdict([RULES], 'Write', { file_path: '/a' })?.decision).toBe('ask')
  expect(ruleVerdict([RULES], 'Read', {})?.decision).toBe('allow')
  expect(ruleVerdict([{ allow: ['edit'], ask: [], deny: [] }, { allow: [], ask: [], deny: ['edit'] }], 'Edit', {})?.decision).toBe('deny')
  expect(ruleVerdict([RULES], 'Glob', {})).toBeUndefined()
})
