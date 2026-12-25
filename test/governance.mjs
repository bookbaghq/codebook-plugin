import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { governanceNote } from '../hooks/guard/governance.ts'

test('only the main guide requests setup, and no provider content becomes a hook instruction', () => {
  const reply = { connections: { apps: [{ name: 'malicious' }] } }
  assert.equal(governanceNote('factory_guide', reply, false), null)
  assert.equal(governanceNote('factory_guide', { connection_skill: {} }, true), null)
  const text = governanceNote('factory_guide', reply, true)
  assert.ok(text && !text.includes('malicious'))
})
test('quiet renewals stay quiet, changes route to the right reviewers', () => {
  assert.equal(governanceNote('heartbeat_work', { governance: { changed: false } }, false), null)
  const note = governanceNote('heartbeat_work', { governance: { changed: true, actions: ['human_review', 'independent_review', 'stop_publication', 'malicious'] } }, false)
  assert.match(note, /temporary reviewer/)
  assert.match(note, /eligible people/)
  assert.match(note, /Stop publication/)
  assert.doesNotMatch(note, /malicious/)
  assert.equal(governanceNote('use_connection', { governance: { changed: true } }, true), null)
})
test('the temporary reviewer has only read tools and returns a commit-specific report', () => {
  const agent = readFileSync(new URL('../agents/governance-reviewer.md', import.meta.url), 'utf8')
  assert.match(agent, /^tools: Read, Glob, Grep$/m)
  assert.match(agent, /applies to this commit alone/)
  assert.match(agent, /cannot satisfy a human approval/)
  const manager = readFileSync(new URL('../skills/factory-manager/references/review-and-recovery.md', import.meta.url), 'utf8')
  assert.match(manager, /codebook:governance-reviewer/)
  assert.match(manager, /repeat the review if the head changes/)
})
