/** Manager-only adapter. Read selected receipt fields on stdin. No credentials or network. */
import { pathToFileURL } from 'node:url'

export function storyRiskAnswer({ request, story, brief, publication }) {
  if (!request || request.kind !== 'story_risk' || request.tool !== 'madebook_submit_story_risk' ||
      !Number.isSafeInteger(request.pull_request_id) || request.pull_request_id < 1 ||
      !Number.isSafeInteger(request.number) || request.number < 1 ||
      typeof request.head_sha !== 'string' || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(request.head_sha)) {
    throw Error('No valid MadeBook request for this commit.')
  }
  const card = brief?.card
  if (!story?.story || card?.key !== story.story || !Number.isSafeInteger(card.reference) ||
      card.reference < 1 || story.reference !== '#' + card.reference ||
      !['low', 'medium', 'high'].includes(card.risk?.level)) {
    throw Error('The frozen story ID or original risk rating is missing or inconsistent.')
  }
  if (!Number.isSafeInteger(brief.job) || brief.job < 1 || publication?.run !== brief.job ||
      typeof story.repository?.name !== 'string' || !/^[^\s/]+\/[^\s/]+$/.test(story.repository.name) ||
      story.repository.name !== request.repository || publication.pull_request !== request.number ||
      publication.head_sha !== request.head_sha) {
    throw Error('The publication does not match the run, repository, PR and commit in the request.')
  }
  return {
    pull_request_id: request.pull_request_id,
    head_sha: request.head_sha,
    story_reference: story.reference,
    band: card.risk.level,
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    let input = ''
    for await (const chunk of process.stdin.setEncoding('utf8')) {
      input += chunk
      if (input.length > 8192) throw Error('Use only the selected receipt fields.')
    }
    console.log(JSON.stringify(storyRiskAnswer(JSON.parse(input))))
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'Expected manager request and selected receipt fields as JSON.' : error.message)
    process.exitCode = 1
  }
}
