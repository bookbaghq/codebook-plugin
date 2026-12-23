// Before the agent or a helper says its last word: a station it still holds is finished first. It is asked once.
import { helpers, live, stations } from './runs.mjs'

export default function beforeEnd({ stop_hook_active: asked, run }) {
  const held = live().filter(one => one.agentId === run.id)
  if (held.length && !asked) {
    const runs = held.map(one => one.run).join(', ')
    return {
      decision: 'block',
      reason: `You still hold run ${runs}. Finish it with complete_work and its outcome (pass, fail or blocked), or, when you cannot, say so and give its number back, so the claim does not wait for its time to run out.`,
    }
  }
  // What a helper used belongs to the station its agent works, unless it worked one of its own.
  if (run.helper && !stations.has(run.id)) helpers.set(run.id, run.activity)
  return null
}
