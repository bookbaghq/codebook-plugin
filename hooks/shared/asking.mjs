// When to ask about the factory, and in which words: the same in every host. Only these words are heard as the person's
// choice. Of an origin only the host and "owner/name" ever leave the computer: the address may carry a user name or a token.

/** Phase 2: before each new job in a factory's checkout. */
export const QUESTION = 'Use the factory for this?'
/** Phase 4: when a factory has several workflows. */
export const WORKFLOW_QUESTION = 'Which workflow is this for?'

/** `{ host, name }` from an origin in any spelling; null for a folder, a bundle or anything that is not a host's repository. */
export function remoteOf(origin) {
  const text = origin.trim()
  if (text === '' || /\s/.test(text)) return null
  let host = ''
  let path = ''
  const url = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^/:]+)(?::\d+)?\/(.+)$/i.exec(text)
  const scp = url ? null : /^(?:[^@/:]+@)?([A-Za-z0-9.-]+):(?!\/)(.+)$/.exec(text)
  if (url) {
    if (!/^(?:https?|ssh|git|git\+ssh):/i.test(text)) return null
    host = url[1] ?? ''
    path = url[2] ?? ''
  } else if (scp) {
    host = scp[1] ?? ''
    path = scp[2] ?? ''
  } else return null
  const segments = path.replace(/\/+$/, '').replace(/\.git$/i, '').split('/').filter(part => part !== '')
  if (segments.length < 2 || segments.some(part => !/^[A-Za-z0-9._~-]+$/.test(part))) return null
  host = host.toLowerCase().replace(/^www\./, '')
  if (host === 'ssh.github.com') host = 'github.com'
  return { host, name: segments.join('/') }
}
