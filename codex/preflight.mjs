// The hook waits for the checker, never for a model turn. Pass only verified counts and version
// numbers into the session. A CLI failure can include private diagnostic output.
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const checker = fileURLToPath(new URL('../scripts/check-codex-tools.py', import.meta.url))
const python = process.platform === 'win32' ? 'python' : 'python3'
const prefix = 'CodeBook automatic startup check'
const advice = 'Continue unaffected work. See the CodeBook setup skill for the failed check. Keep existing connections and permissions.'

export function checkAtStart(event, run = spawnSync) {
  if (event.agent_id || process.env.CODEBOOK_CHECK_RUNNING === '1') return null
  // Work outside the current repository, including while Git resolves the marketplace remote.
  // The script path is absolute and Python isolated mode ignores the project's import paths.
  const env = { ...process.env, CODEBOOK_CHECK_RUNNING: '1' }
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[name]
  let result
  try {
    result = run(python, ['-I', '-B', checker, '--ensure'], {
      cwd: homedir(), env, encoding: 'utf8', timeout: 50_000, windowsHide: true,
      maxBuffer: 64 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    })
  } catch {
    return `${prefix} could not start. ${advice}`
  }
  if (result.error) {
    const reason = result.error.code === 'ETIMEDOUT' ? 'timed out'
      : result.error.code === 'ENOENT' ? 'needs Python 3' : 'could not finish'
    return `${prefix} ${reason}. ${advice}`
  }
  const output = result.stdout ?? ''
  const version = output.match(/^After update: (\d+\.\d+\.\d+)$/m)?.[1]
    ?? output.match(/^CodeBook installed: (\d+\.\d+\.\d+)$/m)?.[1]
  const latest = output.match(/^Official marketplace: (\d+\.\d+\.\d+)$/m)?.[1]
  const cb = output.match(/^PASS codebook OAuth and live definitions \((\d+) tools\)\.$/m)?.[1]
  const sb = output.match(/^PASS skillbook OAuth and live definitions \((\d+) tools\)\.$/m)?.[1]
  if (result.status === 0 && version && version === latest && cb && sb) {
    return `${prefix} passed. Installed version ${version} matches the marketplace. OAuth and live tool definitions verified for CodeBook (${cb} tools) and SkillBook (${sb} tools). Report this briefly for CodeBook work and continue. If the chat menu is stale, use the installed live catalog helper. Never replay a write.`
  }
  const failed = []
  if (!version || version !== latest || result.status === 1) failed.push('marketplace version')
  if (!cb) failed.push('CodeBook connection or tools')
  if (!sb) failed.push('SkillBook connection or tools')
  return `${prefix} incomplete. Installed version ${version ?? 'unknown'}. Unverified checks include ${failed.join(', ') || 'checker completion'}. ${advice}`
}
