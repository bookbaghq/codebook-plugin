import test from 'node:test'
import assert from 'node:assert/strict'
import { storyRiskAnswer } from '../scripts/manager-story-risk.mjs'

const head = 'a'.repeat(40)
const input = {
  request: { kind: 'story_risk', tool: 'madebook_submit_story_risk', pull_request_id: 12, repository: 'example/app', number: 8, head_sha: head },
  story: { story: 'alpha', reference: '#42', repository: { name: 'example/app' } },
  brief: { job: 15, card: { key: 'alpha', reference: 42, risk: { level: 'low', reason: 'private' } } },
  publication: { run: 15, pull_request: 8, head_sha: head },
}

test('the answer contains only the original story rating and the requested PR head', () => {
  assert.deepEqual(storyRiskAnswer(input), { pull_request_id: 12, head_sha: head, story_reference: '#42', band: 'low' })
})

test('never guesses a rating or answers on the wrong request, story, run, repository or commit', () => {
  for (const change of [
    i => { i.request = null }, i => { i.request.tool = 'approve' }, i => { i.request.pull_request_id = -1 },
    i => { i.request.head_sha = head.slice(0, 7) }, i => { i.brief.card.risk = null }, i => { i.brief.card.risk.level = 'unknown' },
    i => { i.story.story = 'other' }, i => { i.story.reference = '#43' }, i => { i.story.repository.name = 'other/app' },
    i => { i.publication.head_sha = 'b'.repeat(40) }, i => { i.publication.run++ }, i => { i.publication.pull_request++ },
  ]) {
    const bad = structuredClone(input)
    change(bad)
    assert.throws(() => storyRiskAnswer(bad))
  }
})
