// Keep only paths from a confirmed note. The explanation stays on the run.
export function explainedPaths(text, reply) {
  if (!Number.isSafeInteger(reply?.comment?.id) || reply.comment.id < 1 || typeof text !== 'string') return []
  return text.split(/\r?\n/).flatMap(line => {
    const match = /^New file: (.+?) \| (.+)$/i.exec(line.trim())
    return match && match[1].trim() && match[2].trim().length >= 8 ? [match[1].trim()] : []
  })
}

export function fileReason(run) {
  return 'Before creating this file on run ' + run + ', explain why existing code cannot serve the task. Save a run_note with your run and fence, one line per file: New file: path/from/checkout | Why this file is needed. Then retry the edit.'
}
