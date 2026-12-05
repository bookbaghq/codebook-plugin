// Run only the same pinned, standalone program used by the native plugin.
import { constants, openSync, closeSync, fstatSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { spawnSync, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { userInfo } from 'node:os'
import { join } from 'node:path'

const [endpoint, proof, project, checkout, receiptDigest] = process.argv.slice(2)
const source = readFileSync(new URL('../hooks/evalbook-program.ts', import.meta.url))
const { acquireProgram, programSha256 } = await import('data:text/javascript;base64,' + source.toString('base64'))
if (receiptDigest && receiptDigest !== programSha256) process.exit(20)
const downloaded = spawnSync(process.execPath, ['-e', acquireProgram, endpoint, programSha256, checkout], {
  cwd: '/', encoding: 'utf8', timeout: 20000
})
const runner = join(userInfo().homedir, '.evalbook-proof-programs', programSha256 + '.mjs')
if (downloaded.status !== 0 || downloaded.stdout !== runner) process.exit(21)
const fd = openSync(runner, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
try {
  const s = fstatSync(fd)
  if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid() || (s.mode & 0o077) ||
      s.size > 512 * 1024 || createHash('sha256').update(readFileSync(fd)).digest('hex') !== programSha256) process.exit(21)
} finally { closeSync(fd) }
const child = spawn(process.execPath, [runner, '--proof', proof, '--project', project, '--checkout', checkout,
  '--url', endpoint, '--driver', 'container'], { cwd: '/', stdio: ['ignore', 'pipe', 'pipe'] })
for (const input of [child.stdout, child.stderr]) {
  const lines = createInterface({input})
  lines.on('line', line => {
    const match = line.match(/Confirm device ([a-zA-Z0-9_-]{10}) in your signed-in EvalBook window:/)
    if (match) console.log('device ' + match[1])
  })
}
child.on('error', () => process.exit(22))
child.on('exit', code => { process.exitCode = code === 0 ? 0 : 22 })
