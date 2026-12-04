// The no-metadata action keeps its deployed fallback. Pinned actions may select any reviewed release.
export const programSha256 = 'd5086f1004026687f79931190e5021500ba5f07cadf8e4befb00c33cc9d6137f'

export const reviewedPrograms = new Set([
  '12add45fe8f378b5d08b9fe426da3c626f32a4c3799aff23279654de8b596469', // EvalBook #127
  '9204055213017c858b961395d81d34429d5e7f432ecea441216882159f7d45c4', // EvalBook #128
  programSha256, // runner 1.3.0
  'a94427005f093a482f3f9128896304311ecbf703d51900e53088f7c5a52e0b5c', // EvalBook #131
])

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
