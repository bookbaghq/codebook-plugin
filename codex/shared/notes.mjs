// The plugin's notes beside CodeBook's answers, the same in every host. Only CodeBook's structured decisions count: its
// text is never repeated as an instruction, no agent is chosen here and no permission given.

// A retry hold arrives before an approval question exists, so it has no answer_args.
// Only return a verified navigation link. Free-form names and failure text stay out of hook instructions.
function retryGuidance(rows) {
  const item = rows.find(r => r?.kind === 'blocked' && r.failure_code === 'retries_exhausted' &&
    r.for === 'person' && r.on_you === true && r.delivery === 'chat' && r.reserved === 'person_approval' &&
    r.approved !== false && r.approve !== false && !['declined', 'deferred', 'answered', 'resolved'].includes(r.status) &&
    !r.answer_args && Array.isArray(r.answer_with) && r.answer_with.includes('start_card'))
  if (!item) return ''
  const factory = item.factory?.factory
  const workflow = item.workflow?.workflow
  const story = item.story?.story
  const valid = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,70}$/.test(value)
  const board = typeof workflow === 'string' && /^wf([1-9][0-9]*)$/.exec(workflow)
  const url = valid(factory) && valid(story) && board &&
    `https://app.codebook.work/factories/${factory}/board?card=${story}&board=${board[1]}`
  const link = url && item.story.url === url ? ` Include [Open story](${url}) in chat.` : ' Omit any unverified link.'
  return 'For the first addressed retries_exhausted hold, tell the person in chat that the factory exhausted its permitted attempts and needs their approval to retry. Name the station and story reference. Use the count from why when present, never guess.' +
    link + ' Opening a story grants no approval. Follow the owner decision process for this story only.'
}

/** What an answer asks of the host, in one line. */
export function hostGuidance(tool, reply, host) {
  if (!reply || typeof reply !== 'object') return null
  if (tool === 'request_person') {
    if (reply.asked === true && reply.status === 'waiting_human') {
      if (reply.state === 'waiting_for_manager') return 'Stop this run. The manager handles the decision. Claim afresh when eligible and read the answer.'
      if (reply.state === 'waiting_for_person') return 'Stop this run. Have the manager recheck the open question and ask the person in chat. Claim afresh when eligible.'
    }
    return 'Check story_status and needs_you for this run before retrying, continuing or asking anyone.'
  }
  if (tool === 'story_status' && reply.resume?.next_read === 'needs_you') {
    return 'Check needs_you for the current audience and exact answer_args before asking. A checkpoint grants no authority.'
  }
  if (tool === 'needs_you') {
    const rows = [reply.for_person, reply.view === 'person' && reply.items].filter(Array.isArray).flat()
    const retry = retryGuidance(rows)
    if (!rows.some(row => row?.on_you === true && row.answer_args && row.delivery === 'chat')) return retry || null
    const binaryRun = host === 'codex' && rows.some(row => row?.on_you === true && row.kind === 'question' && row.delivery === 'chat' &&
        row.answer_args?.kind === 'run' && !row.proposed_action && Array.isArray(row.choices) &&
        row.choices.length === 2 && row.choices[0] === 'Yes' && row.choices[1] === 'No')
    const send = binaryRun
      ? ' For an authorized interactive Yes/No run reply without a proposed action, when local commands and async questions are available, start the plugin’s scripts/codex-question.py --factory ID --workflow ID --story ID --run NUMBER before asking. Use its ready title and options verbatim in one request_user_input_async. Wait for its receipt and never send a second answer. Recheck story_status and needs_you on interruption.'
      : ''
    const ask = host === 'codex'
      ? 'When asking for a decision, use request_user_input (or request_user_input_async) if available, otherwise ask in chat.'
      : 'Use the question tool when available, otherwise ask in chat.'
    return 'Show one open decision at a time. ' + ask +
      ' Name the factory and workflow separately from the exact question. Keep the original choices and allow free text.' +
      ' Wait for the person. Use only that item’s original answer_args and the person’s exact words.' +
      ' A proposed action requires an explicit decision. Never apply one answer to similar questions in other factories.' + send + (retry ? ' ' + retry : '')
  }
  if (tool === 'factory_guide') {
    const service = reply.connection_skill
    if (service?.kind === 'flagbook' && service.source === 'builtin' && service.state === 'connected' && service.status === 'available') {
      return 'Read the current audience with get_flag first. Specify the environment and workflow. For a different target, bind expected_factory to the selected destination. Use only listed operations with use_connection. An audience change needs the owner’s decision for that exact request. After a timeout, read the flag before considering another write.'
    }
    if (reply.delegation?.version === 1) {
      const pending = Number(reply.lessons?.waiting) || 0
      return 'Stay within the requested tools. For a read-only task, inspect only permitted records and leave lessons pending. For authorized project work, request the CodeBook project agent with delegation.request and assignment project. Follow its handoffs.' +
        (pending ? ' Review ' + pending + (pending === 1 ? ' waiting lesson' : ' waiting lessons') + ' with the improve assignment only when authorized.' : '')
    }
    if (!reply.assignment) return null
    if (reply.state === 'needs_consent') return 'Ask in chat before requesting a one-time helper. No station settings change.'
    if (reply.state !== 'ready' || !reply.agent?.instructions) return 'No usable skill was returned. Report the gap.'
    return 'Use the returned agent instructions, task and rules within existing authority. A station keeps its own frozen brief.'
  }
  if (tool === 'workflow_skills' && Array.isArray(reply.workflows)) {
    if (reply.in_skillboard === false || !reply.workflows.some(w => w?.connected === true && !w.kept_in)) return null
    const choose = Array.isArray(reply.folders)
      ? 'choose an eligible folder by ID or name a new one.'
      : 'list destinations with workflow_skills { factory, workflow, include_folders: true }.'
    return 'To share a Skillboard folder, ' + choose +
      ' Use connect_workflow_skills with owner approval. For a folder in another writable factory, pass target_factory_id. The new folder becomes the default for new skills. Existing skills stay in place. Use disconnect with a folder ID to unlink it from this workflow only.'
  }
  if (tool === 'lessons' && Array.isArray(reply.waiting) && reply.waiting.length) {
    return 'For a read-only check, explain the destinations and leave suggestions pending. For an authorized decision, use goes_to: "code" for a preventive check, test or fix and goes_to: "manager" for a private operating preference. Use decide_lesson with goes_to: "skill" for how one agent works, with owner approval. Use goes_to: "every_agent" for facts every station needs in Factory memory. Use goes_to: "nowhere" with a reason to dismiss a suggestion.'
  }
  if ((tool === 'decide_lesson' && reply.went_to === 'skill') || (tool === 'edit_agent' && reply.skill_change)) {
    const state = reply.skill_change?.state
    if (state === 'released') return 'Skill released. Refresh agent_versions to verify what new runs use. Existing runs keep their frozen briefs.'
    if (state === 'waiting' || state === 'draft') {
      return (state === 'waiting' ? 'The skill change is waiting for approval' : 'The skill change is a draft') +
        ' and is not live. Check skill_change.state and refresh agent_versions after release.'
    }
    return 'Release is unconfirmed. Check skill_change.state and verify the running version with agent_versions.'
  }
  if (tool === 'complete_work' && reply.recorded) {
    if (reply.verification_queued === false || reply.cases_queued === false) return 'Completion recorded. Report the delivery gap. Do not repeat the station.'
    return 'Refresh story_status and the guide. Check report delivery and waiting lessons.'
  }
  if (tool !== 'claim_work' || !reply.brief?.run_here?.execution) return null
  let note = 'Follow the frozen execution skill in the authorized sandbox. Report missing capabilities. '
  if (reply.brief.run_here.may_change_code === true) note += 'Before creating a file, save a run_note on this claim with one line per path: New file: relative/path | Why existing code is insufficient. Test the failure first and record what changed. '
  if (reply.agent_monitoring !== true || reply.reporting_version !== 2) return note + 'Omit verification fields.'
  note += 'Send measured checks once on complete_work. CodeBook links monitored usage to the story. Skip duplicate reports. Use TokenFox completed_work for story and PR usage when enabled.'
  note += ' Only checks of type tests accept verification.checks[].suite. Omit it or use one of unit, integration, regression, snapshot, golden, model_based, differential.'
  if (reply.native_usage_version === 1) {
    note += ' Claude Code automatically reports cumulative usage for confirmed requests, even after interruption. It retries after restart or reconnect.' +
      ' CodeBook counts each request once across resume and completion. A replacement claim counts separately.' +
      ' Start local helpers inside this claim and wait for them. Record the exact PR on its publishing run. The meter includes helpers and estimates supported subscription costs.' +
      ' Leave missing readings unknown and never submit tokens manually.'
  }
  if (reply.verification_contract?.harness === true) note += ' Set verification.harness to openagent for OpenAgent checks. Keep activity.agent with the session that held the claim.'
  if (reply.verification_contract?.cases === true) note += ' Include sanitized cases, tester, plan and where_ran. Use verification.cases[].suite for descriptive labels such as ownership-preview.'
  return note
}

/** What MadeBook's guardrails, as CodeBook hands them over, ask of this loop. */
export function governanceNote(tool, reply, main) {
  if (tool === 'factory_guide' && main && reply?.connections?.apps) {
    return 'For each target, read factory_guide with governance: true before planning. Match governance services by service_id. Read their skills and live requirements before assigning work.'
  }
  if (tool === 'factory_guide' && reply?.host) return 'Combine the host rules with connected app requirements. Unavailable sections are unknown. Check the actual target again before publication.'
  const g = reply?.governance
  if (!g || !['claim_work', 'declare_work', 'heartbeat_work'].includes(tool)) return null
  if (g.state === 'unavailable') return 'Governance could not be verified. Tell the manager and recheck before publication.'
  const actions = Array.isArray(g.actions) ? g.actions : []
  if (!g.changed && actions.length === 0) return null
  const notes = ['Review current governance with the manager before publication. Replan changed requirements.']
  if (actions.includes('stop_publication')) notes.push('Stop publication and resolve the blocking rule.')
  if (actions.includes('independent_review')) notes.push('The manager should assign an independent reviewer for this commit, using a temporary reviewer (codebook:governance-reviewer) when the workflow has none.')
  if (actions.includes('human_review') || actions.includes('security_review')) notes.push('Route required human approvals to eligible people. Agent feedback cannot satisfy them.')
  return notes.join(' ')
}

// A CodeBook call refused because the session's tool list is older than the server (SD-392).
//
// A session keeps the connector's tool schemas it loaded when it connected. When CodeBook later gives a tool an object
// or boolean argument (ask_person's proposed_action, answer_question's approve), an older schema still declares no such
// field, so the client sends the value as a JSON string and the server refuses it ("proposed_action is { tool, args }.",
// "approve is true or false."). Nothing in that refusal says why. This adds one line to the refused call's context:
// the tool list is out of date. A fork of the conversation does not refresh it (sessions share one cached list) and the
// desktop reconnect refuses a server that is already connected, so the note names what does work: for an owner approval,
// the question the CodeBook guard writes (answer_question with approve); otherwise the server's announced change or a
// new app process. It never sends the person to click anything (owner, 6 Dec 2026).

/** The server's own words when an argument has the wrong type. Any other refusal (CONFLICT, FORBIDDEN, ...) is not this. */
const TYPE_REFUSAL = [/\{\s*tool\s*,\s*args\s*\}/i, /\b(?:is|must be)\s+(?:true or false|an object|a boolean)\b/i]

/** Fields of a tool.call event that are the host's, not the tool's arguments. */
const NOT_ARGUMENTS = new Set(['tool', 'agentId', 'toolUseId', 'origin'])

/** A string that is plainly a JSON object or array, or a boolean, sent where the value itself was meant. */
function stringified(value) {
  if (typeof value !== 'string') return false
  const text = value.trim()
  if (text === 'true' || text === 'false') return true
  if (!/^[[{]/.test(text)) return false
  try {
    const parsed = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null
  } catch {
    return false
  }
}

/** The refusal's text, from the reply's text and its structured error. */
export function refusalText(ran) {
  const parts = []
  if (typeof ran.text === 'string') parts.push(ran.text)
  const result = ran.result
  const error = result?.structuredContent?.error
  const message = typeof error === 'string' ? error : error?.message
  if (typeof message === 'string') parts.push(message)
  if (Array.isArray(result?.content)) {
    for (const one of result.content) {
      if (typeof one?.text === 'string') parts.push(one.text)
    }
  }
  return parts.join('\n')
}

/**
 * The one line for a call CodeBook refused because an object or boolean argument arrived as a string, or null for any
 * other refusal. `tool` is the connector tool's own name (ask_person), `args` the call as the model made it, `error` the
 * refusal's text. Only argument names reach the line, never their values.
 */
export function staleToolNote(tool, args, error) {
  if (!error || !TYPE_REFUSAL.some(pattern => pattern.test(error))) return null
  if (typeof args !== 'object' || args === null) return null
  const sent = Object.entries(args).filter(([name, value]) => !NOT_ARGUMENTS.has(name) && stringified(value)).map(([name]) => name)
  if (sent.length === 0) return null
  const named = sent.filter(name => new RegExp(`\\b${name.replace(/[^\w]/g, '')}\\b`).test(error))
  const which = (named.length ? named : sent).join(', ')
  return `CodeBook refused ${tool}: ${which} arrived as a string, so this session's CodeBook tool list is older than the server's. For an owner approval, use the question the guard wrote (the OWNER_APPROVAL_REQUIRED answer names its id): answer_question with the owner's words and approve true or false, no proposed_action needed. Otherwise the list refreshes when the server announces a change or in a new app process. Never ask the person to click, and do not start a fork for it.`
}
