// Run only the standalone program the proof's receipt declares (or the native plugin's fallback when it declares none),
// after checking the downloaded bytes against that SHA-256.
import { constants, openSync, closeSync, fstatSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { spawnSync, spawn } from 'node:child_process'
import { userInfo } from 'node:os'
import { join } from 'node:path'

const [endpoint, proof, project, checkout, receiptDigest, mode] = process.argv.slice(2)
const source = readFileSync(new URL('../hooks/evalbook-program.ts', import.meta.url))
const { acquireProgram, programDigest, programSha256 } = await import('data:text/javascript;base64,' + source.toString('base64'))
const digest = receiptDigest || programSha256
if (!programDigest.test(digest)) process.exit(20)
if (!['challenge', 'device', 'bearer'].includes(mode)) process.exit(22)
const downloaded = spawnSync(process.execPath, ['-e', acquireProgram, endpoint, digest, checkout], {
  cwd: '/', encoding: 'utf8', timeout: 20000
})
const runner = join(userInfo().homedir, '.evalbook-proof-programs', digest + '.mjs')
if (downloaded.status !== 0 || downloaded.stdout !== runner) process.exit(21)
const fd = openSync(runner, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
try {
  const s = fstatSync(fd)
  if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid() || (s.mode & 0o077) ||
      s.size > 512 * 1024 || createHash('sha256').update(readFileSync(fd)).digest('hex') !== digest) process.exit(21)
} finally { closeSync(fd) }
const subject = ['--url', endpoint, '--proof', proof, '--project', project]
if (mode === 'challenge') {
  const challenge = spawnSync(process.execPath, [runner, ...subject, '--device-challenge'], {
    cwd: '/', encoding: 'utf8', timeout: 10000, maxBuffer: 4096
  })
  if (challenge.status !== 0) process.exit(22)
  try {
    const {proof_id, project_id, public_key} = JSON.parse(challenge.stdout)
    if (proof_id !== proof || String(project_id) !== project || !/^MCowBQYDK2VwAyEA[A-Za-z0-9_-]{43}$/.test(public_key)) process.exit(22)
    process.stdout.write(public_key)
  } catch { process.exit(22) }
} else {
  const child = spawn(process.execPath, [runner, ...subject, '--checkout', checkout, '--driver', 'container', '--no-browser'], {
    cwd: '/', stdio: 'ignore'
  })
  child.on('error', () => { process.exitCode = 22 })
  child.on('exit', code => { process.exitCode = code === 0 ? 0 : 22 })
}
