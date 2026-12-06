// A proof action that declares its program (URL and SHA-256) runs exactly that program: the bytes are downloaded from
// EvalBook and checked against the declared SHA-256 before they run, so a new EvalBook runner needs no plugin release.
// This fallback is only for an older action that declares no program: EvalBook runner 1.4.0.
export const programSha256 = 'd9be8f5832aa3c4f590c62d77df6c393a8f4a3d90d13916922a76415ca065e77'

export const programDigest = /^[0-9a-f]{64}$/

// This code runs in the host's Node process. The native plugin itself has no filesystem or Node module access.
const programCache = String.raw`
const fs = require('node:fs');
const { promises: files } = fs;
const { join, sep } = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const limit = 512 * 1024;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function resolveProgram(endpoint, digest, checkout, home) {
  const origin = new URL(endpoint);
  if (origin.origin !== endpoint || (origin.protocol !== 'https:' &&
      !(origin.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(origin.hostname)))) throw Error('Invalid origin');
  if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('Invalid digest');
  const uid = process.getuid();
  const parent = await files.lstat(home);
  if (!parent.isDirectory() || parent.uid !== uid || (parent.mode & 0o022) || await files.realpath(home) !== home) throw Error('Unsafe home');
  const root = join(home, '.evalbook-proof-programs');
  const repo = await files.realpath(checkout);
  if (repo === root || root.startsWith(repo + sep) || repo.startsWith(root + sep) || repo === sep) throw Error('Checkout overlaps cache');
  await files.mkdir(root, { mode: 0o700 }).catch(error => { if (error.code !== 'EEXIST') throw error });
  const directory = await files.lstat(root);
  if (!directory.isDirectory() || directory.uid !== uid || (directory.mode & 0o077)) throw Error('Unsafe cache');
  const file = join(root, digest + '.mjs');
  const existing = await files.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
    .catch(error => { if (error.code === 'ENOENT') return null; throw error });
  if (existing) {
    try {
      const stat = await existing.stat();
      if (!stat.isFile() || stat.uid !== uid || stat.nlink !== 1 || (stat.mode & 0o077)) throw Error('Unsafe runner');
      if (stat.size > 0 && stat.size <= limit && hash(await existing.readFile()) === digest) return file;
    } finally { await existing.close() }
  }
  const address = new URL('/api/v1/runner/program', endpoint);
  const response = await fetch(address, {
    redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(8000)
  });
  if ((response.status >= 300 && response.status < 400) || response.redirected || (response.url && response.url !== address.href)) throw Error('Unexpected runner download location');
  if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > limit) throw Error('Runner unavailable');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit) throw Error('Runner is too large');
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks, size);
  if (!size || hash(bytes) !== digest) throw Error('Runner digest mismatch');
  const temp = join(root, '.' + randomUUID() + '.mjs');
  const output = await files.open(temp, 'wx', 0o600);
  try {
    try { await output.writeFile(bytes); await output.sync() } finally { await output.close() }
    await files.rename(temp, file);
  } finally { await files.rm(temp, {force: true}) }
  return file;
}
`

export const acquireProgram = programCache + `
resolveProgram(...process.argv.slice(1), require('node:os').userInfo().homedir)
  .then(file => process.stdout.write(file)).catch(error => {
    process.stderr.write(['Runner digest mismatch', 'Unexpected runner download location'].includes(error.message)
      ? error.message : 'Runner unavailable');
    process.exitCode = 1;
  });`
