import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { loadHook } from './support/native-hooks.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const proof = 123
const repository = 'fixture/repo'
const reportUrl = 'http://fixture.invalid/proofs/report'
const head = 'a'.repeat(40)
const base = 'b'.repeat(40)
const step = (run, line) => ({ run, name: 'test', line, timeout_seconds: 10, baseline: false })

async function fixture(t, { grant = true, rejectsCapability = false, cleanupCode = 0, unknownExit = false } = {}) {
  const scratch = await mkdtemp(join(tmpdir(), 'codebook-proof-stop-'))
  t.after(() => rm(scratch, { recursive: true, force: true }))
  const { runProof } = await loadHook(root, scratch, 'proof')
  const operatorStop = { available: false, requested: false }
  const claimed = []
  const reports = []
  const checks = []
  const childStarted = Promise.withResolvers()
  const cleanupStarted = Promise.withResolvers()
  const finishCleanup = Promise.withResolvers()
  let added = false
  const answer = (exitCode = 0, stdout = '') => ({ exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })
  const $ = {
    clock: { now: async () => Date.now() },
    env: { get: async (name) => name === 'HOME' ? scratch : undefined },
    ui: { status: async () => {} },
    mcp: {
      connect: async () => ({ isConnected: true, server: 'plugin:codebook:codebook' }),
      call: async (_server, name, args) => {
        assert.equal(name, 'claim_proof')
        if (!args.peek) claimed.push(args)
        if (rejectsCapability && args.group_stop_version) return {
          isError: true,
          structuredContent: { error: { code: 'INVALID_PARAMS', message: 'Unexpected argument group_stop_version' } },
          content: [],
        }
        const value = args.peek ? { waiting: [{ proof, repository, commit: null, commands: ['test', 'lint'] }] } : {
          proof,
          token: 'ordinary-fixture',
          report_url: reportUrl,
          expected_commit: head,
          repository: { id: 1, full_name: repository },
          recipe: { network: 'loopback' },
          steps: [step(124, 'fixture-head'), { ...step(125, 'fixture-baseline'), baseline: true, for_run: 124, commit: base }, step(126, 'fixture-pending')],
          ...(grant ? { group_stop_version: 1, stop_token: 'stop-fixture' } : {}),
        }
        return { structuredContent: value, content: [{ type: 'text', text: JSON.stringify(value) }] }
      },
    },
    http: {
      fetch: async (url, request) => {
        assert.equal(url, reportUrl)
        const body = JSON.parse(request.body)
        reports.push({ token: request.headers.authorization, body })
        const result = body.event === 'group_stopped'
          ? { data: true, proof, retired: 1, remaining: 0 }
          : { data: true, status: body.exit_code ? 'failed' : 'passed', tests: 1 }
        return { ok: true, text: JSON.stringify(result) }
      },
    },
    // Git, sandbox probes and report transport are stand-ins. The active check uses a real disposable child.
    process: {
      run: async (argv) => {
        if (argv.includes('--show-toplevel')) return answer(0, scratch)
        if (argv.includes('get-url')) return answer(0, `https://github.com/${repository}.git`)
        if (argv.includes('rev-parse')) return answer(0, argv.includes('HEAD') ? head : base)
        if (argv[0] === 'uname') return answer(0, 'Darwin')
        if (argv[0] === 'test') return answer(1)
        if (argv.includes('worktree') && argv.includes('add')) added = true
        if (argv[0] === 'rm' && added) {
          cleanupStarted.resolve()
          await finishCleanup.promise
          return answer(cleanupCode)
        }
        const check = argv.at(-1)?.match(/\bfixture-(?:head|baseline|pending)\b/)?.[0]
        if (!check) return answer()
        checks.push(check)
        if (check === 'fixture-head') return answer(1)
        if (check === 'fixture-pending') return answer()
        const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'inherit'] })
        t.after(() => child.kill())
        const closed = once(child, 'close')
        await once(child, 'spawn')
        childStarted.resolve(child)
        const [exitCode] = await closed
        if (unknownExit) throw new Error('Engine did not confirm termination')
        return answer(exitCode)
      },
    },
  }
  const execution = runProof($, { proof, known: [{ repository, checkoutPath: scratch }], operatorStop })
  return { operatorStop, claimed, reports, checks, childStarted, cleanupStarted, finishCleanup, execution }
}

test('Native stopped proof requires child termination and successful cleanup', { timeout: 5000 }, async (t) => {
  for (const options of [{}, { cleanupCode: 1 }, { unknownExit: true }]) {
    await t.test(JSON.stringify(options), async (t) => {
      const f = await fixture(t, options)
      const child = await f.childStarted.promise
      assert.equal(f.operatorStop.available, true)
      f.operatorStop.requested = true
      assert.equal(child.exitCode, null)
      assert.deepEqual(f.reports, [])
      child.stdin.end()
      await f.cleanupStarted.promise
      assert.equal(child.exitCode, 0)
      assert.deepEqual(f.reports, [])
      f.finishCleanup.resolve()
      const result = await f.execution
      assert.deepEqual(f.checks, ['fixture-head', 'fixture-baseline'])
      assert.deepEqual(f.reports.slice(0, 2).map(({ token, body }) => [token, body.run]), [
        ['Bearer ordinary-fixture', 125], ['Bearer ordinary-fixture', 124],
      ])
      if (options.cleanupCode || options.unknownExit) {
        assert.equal(f.reports.length, 2)
        assert.match(result.stopResult, /could not confirm child termination and cleanup/)
      } else {
        assert.deepEqual(f.reports.slice(2), [{ token: 'Bearer stop-fixture', body: { event: 'group_stopped', proof } }])
        assert.match(result.stopResult, /proof group #123 and retired 1 unfinished check.*usual proof request/)
      }
      assert.equal(f.claimed.length, 1)
    })
  }
})

test('Native stopped proof recovery preserves compatibility and normal retry', { timeout: 5000 }, async (t) => {
  for (const rejectsCapability of [false, true]) {
    await t.test(rejectsCapability ? 'rejects unknown capability' : 'returns no stop grant', async (t) => {
      const f = await fixture(t, { grant: false, rejectsCapability })
      const child = await f.childStarted.promise
      assert.deepEqual(f.claimed.map(args => args.group_stop_version), rejectsCapability ? [1, undefined] : [1])
      assert.equal(f.operatorStop.available, false)
      f.operatorStop.requested = true
      child.stdin.end()
      f.finishCleanup.resolve()
      const result = await f.execution
      assert.equal(result.stopResult, undefined)
      assert.deepEqual(f.checks, ['fixture-head', 'fixture-baseline', 'fixture-pending'])
      assert.deepEqual(f.reports.map(({ token, body }) => [token, body.run]), [
        ['Bearer ordinary-fixture', 125], ['Bearer ordinary-fixture', 124], ['Bearer ordinary-fixture', 126],
      ])
    })
  }
})
