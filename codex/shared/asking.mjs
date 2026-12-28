// When to ask about the factory, and in which words: the same in every host. Only these words are heard as the person's
// choice. Of an origin only the host and "owner/name" ever leave the computer: the address may carry a user name or a token.

/** Phase 2: before each new job in a factory's checkout. */
export const QUESTION = 'Use the factory for this?'
/** Phase 4: when a factory has several workflows. */
export const WORKFLOW_QUESTION = 'Which workflow is this for?'

/** The port each kind of address means when it names none. */
const PORTS = { https: '443', http: '80', ssh: '22', 'git+ssh': '22', git: '9418' }

/**
 * An address of a repository in any spelling git takes, as `{ host, port, name, password }`: `port` is '' unless it is
 * another one than usual, `password` whether the address carries one. Null for a folder, a bundle, and an address that two
 * programs could read in two ways (`..`, an encoded character, a `#` or a second `@` before the host): it is never guessed.
 */
export function addressOf(address) {
  const text = address.trim()
  const url = /^(https?|ssh|git|git\+ssh):\/\/(?:([^@/?#\\\s]*)@)?([a-z0-9.-]+)(?::(\d+))?\/(.+)$/i.exec(text)
  const scp = url ? null : /^(?:[A-Za-z0-9_][A-Za-z0-9._-]*@)?([A-Za-z0-9][A-Za-z0-9.-]*):(.+)$/.exec(text)
  if (!url && !scp) return null
  const way = url ? url[1].toLowerCase() : 'ssh'
  const path = url ? url[5] : scp[2]
  let host = (url ? url[3] : scp[1]).toLowerCase()
  let port = url?.[4] ?? PORTS[way]
  if (host === 'www.github.com') host = 'github.com'
  // http and git are not encrypted, so any server can answer there. Only GitHub is known to send them on.
  if (port === PORTS[way] && (host === 'github.com' || !['http', 'git'].includes(way))) port = ''
  // GitHub takes SSH on port 443 too, at a host of its own.
  if (host === 'ssh.github.com' && way === 'ssh' && ['', '443'].includes(port)) [host, port] = ['github.com', '']
  // `host:/path` is a folder of that computer, but GitHub has none and reads it as the repository.
  if (scp && path.startsWith('/') && host !== 'github.com') return null
  const parts = path.replace(/^\/|\/+$/g, '').replace(/\.git$/i, '').split('/')
  if (parts.length < 2 || parts.some(part => !/^~?[A-Za-z0-9._-]+$/.test(part) || part === '.' || part === '..')) return null
  return { host, port, name: parts.join('/'), password: Boolean(url?.[2]?.includes(':')) }
}

/** `{ host, name }` from an origin in any spelling, or null for anything that is not a host's repository. */
export function remoteOf(origin) {
  const at = addressOf(origin)
  return at && { host: at.host.replace(/^www\./, ''), name: at.name }
}
