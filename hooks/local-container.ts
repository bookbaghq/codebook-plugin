import type { EngineInterface } from 'claude-code'
import { lockedDependencySource } from './lockedDependencies'

type Options = {
  engine: string
  image: string
  directory: string
  commit: string
  checkoutCommit?: string
  line: string
  timeoutSeconds: number
  onStart?: () => Promise<void>
}

type Result = {
  started: boolean
  exitCode: number | null
  output: string
  isTruncated: boolean
  isTimedOut: boolean
  error: string | null
  ms: number
  cleanupConfirmed: boolean
}

const DOCKER = '/Applications/Docker.app/Contents/Resources/bin/docker'
const CLEAN_ENV = ['/usr/bin/env', '-i', 'PATH=/usr/bin:/bin', 'HOME=/var/empty']
const CONTROL_MS = 10_000
const MAX_WAIT_MS = 600_000
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const CONTAINER_ID = /^[a-f0-9]{64}$/
const IMAGE = /^[a-z0-9][a-z0-9./:_-]{0,254}@sha256:[a-f0-9]{64}$/
const STAGING = /^\/tmp\/codebook-container-[a-zA-Z0-9]{8}$/

// The child shell evaluates the saved line verbatim from its own writable /work (the approved checkout root).
const COMMAND = 'exec 2>&1; cp -R /input/. /work/ && exec /bin/sh -c "$1"'

/** Execute one already-authorized ordinary command in the selected local Docker Desktop Linux engine. */
export async function runLocalContainer($: EngineInterface, options: Options): Promise<Result> {
  const result: Result = { started: false, exitCode: null, output: '', isTruncated: false, isTimedOut: false,
    error: null, ms: 0, cleanupConfirmed: true }
  const run = (argv: string[], timeoutMs = CONTROL_MS) => $.process.run(argv, { cwd: '/', timeoutMs })
  let dockerPrefix: string[] = []
  const docker = (args: string[], timeoutMs = CONTROL_MS) => run([...dockerPrefix, ...args], timeoutMs)
  let scratch = '', container = '', attemptLabel = '', createAttempted = false
  let startTime: number | null = null
  let failure = 'Check did not start. Local Docker setup could not be confirmed.'
  const cleanupErrors: string[] = []

  try {
    failure = 'Check did not start. Select Docker Desktop (docker) and an installed image by name@sha256:digest.'
    if (options.engine !== 'docker' || !IMAGE.test(options.image)) throw new Error()
    const checkoutCommit = options.checkoutCommit ?? options.commit
    failure = 'Check did not start. The saved source, working directory, command or timeout is invalid.'
    if (!COMMIT.test(options.commit) || !COMMIT.test(checkoutCommit) || !options.directory.startsWith('/')
      || options.directory.includes('\0')
      || !options.line.trim() || options.line.includes('\0') || !Number.isSafeInteger(options.timeoutSeconds) || options.timeoutSeconds < 1) throw new Error()
    const limitMs = options.timeoutSeconds * 1000

    // Docker contexts, credential helpers, proxies and all session credentials are excluded from the client.
    failure = 'Check did not start. The selected local Docker Desktop engine is unavailable. Start it and retry.'
    if ((await run(['/bin/test', '-x', DOCKER])).exitCode !== 0) throw new Error()
    const home = await $.env.get('HOME')
    const userSocket = home && home.startsWith('/') ? `${home}/.docker/run/docker.sock` : null
    const socket = userSocket && (await run(['/bin/test', '-S', userSocket])).exitCode === 0
      ? userSocket : '/var/run/docker.sock'
    if ((await run(['/bin/test', '-S', socket])).exitCode !== 0) throw new Error()

    failure = 'Check did not start. The private staging directory is unavailable.'
    const stage = await run(['/usr/bin/mktemp', '-d', '/tmp/codebook-container-XXXXXXXX'])
    if (stage.exitCode !== 0 || stage.isStdoutTruncated || !STAGING.test(stage.stdout.trim())) throw new Error()
    scratch = stage.stdout.trim()
    failure = `Check did not start. Could not verify clean checkout ${checkoutCommit} and stage commit ${options.commit}.`
    const snapshot = await run([...CLEAN_ENV, '/usr/bin/python3', '-I', '-S', '-c', lockedDependencySource,
      'snapshot', options.directory, options.commit, scratch, checkoutCommit], 120_000)
    if (snapshot.exitCode !== 0 || snapshot.isStdoutTruncated) throw new Error()
    const staged = JSON.parse(snapshot.stdout)
    if (staged?.ready !== true || staged.commit !== options.commit || typeof staged.attempt !== 'string' || !/^[a-f0-9]{32}$/.test(staged.attempt)) {
      if (typeof staged?.detail === 'string') failure += ' ' + staged.detail.slice(0, 300)
      throw new Error()
    }
    attemptLabel = 'com.codebook.proof-attempt=' + staged.attempt
    dockerPrefix = [...CLEAN_ENV, DOCKER, '--host', `unix://${socket}`, '--config', `${scratch}/config`]

    failure = 'Check did not start. The selected local Docker Desktop Linux engine is unavailable. Start it and retry.'
    const server = await docker(['version', '--format', '{{.Server.Os}}'])
    if (server.exitCode !== 0 || server.isStdoutTruncated || server.stdout.trim() !== 'linux') throw new Error()
    failure = `Check did not start. The selected Linux image ${options.image} must be installed locally and declare no volumes.`
    const inspected = await docker(['image', 'inspect', '--format',
      '{{.Id}} {{.Os}} {{if .Config.Volumes}}volumes{{else}}none{{end}}', options.image])
    const image = /^(sha256:[a-f0-9]{64}) linux none$/.exec(inspected.stdout.trim())?.[1]
    if (inspected.exitCode !== 0 || inspected.isStdoutTruncated || !image) throw new Error()

    failure = 'Check did not start. Docker could not create the isolated Linux container.'
    createAttempted = true
    const created = await docker(['create', '--label', attemptLabel, '--pull', 'never', '--network', 'none', '--read-only',
      '--user', '65534:65534', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--no-healthcheck',
      '--pids-limit', '512', '--ipc', 'private', '--shm-size', '256m', '--log-driver', 'local',
      '--mount', `type=bind,src=${scratch}/source,dst=/input,readonly`,
      '--tmpfs', '/work:rw,nosuid,nodev,exec,size=1g,mode=0755,uid=65534,gid=65534',
      '--tmpfs', '/tmp:rw,nosuid,nodev,size=512m,mode=1777', '--workdir', '/work',
      '--env', 'HOME=/tmp', '--env', 'TMPDIR=/tmp', '--env', 'CI=1', '--env', `CODEBOOK_PROOF_COMMIT=${options.commit}`,
      '--entrypoint', '/bin/sh', image, '-c', COMMAND, 'codebook-proof', options.line])
    if (created.exitCode !== 0 || created.isStdoutTruncated || !CONTAINER_ID.test(created.stdout.trim())) throw new Error()
    container = created.stdout.trim()

    failure = 'Docker could not confirm that the local command started.'
    startTime = await $.clock.now()
    const started = await docker(['start', container], Math.min(CONTROL_MS, limitMs))
    if (started.exitCode !== 0) throw new Error()
    result.started = true
    // Waiting for the UI must never extend the command deadline.
    void options.onStart?.().catch(() => {})
    failure = 'The local container started, but Docker could not confirm its exit status.'
    // The plugin host limits a single process call. Reattach docker wait until the saved command deadline.
    while (result.exitCode === null) {
      const remaining = limitMs - ((await $.clock.now()) - startTime)
      if (remaining <= 0) { result.isTimedOut = true; break }
      const waitMs = Math.min(remaining, MAX_WAIT_MS)
      const waitStart = await $.clock.now()
      let waited
      try {
        waited = await docker(['wait', container], waitMs)
      } catch (err) {
        if ((await $.clock.now()) - waitStart < waitMs && !/time(d)? ?out|still running/i.test(String(err))) throw err
        if (remaining > MAX_WAIT_MS) continue
        result.isTimedOut = true
        break
      }
      if (waited.exitCode !== 0 || waited.isStdoutTruncated || !/^(?:0|[1-9][0-9]{0,2})$/.test(waited.stdout.trim())) throw new Error()
      const exit = Number(waited.stdout.trim())
      if (exit > 255) throw new Error()
      result.exitCode = exit
    }
    if (result.isTimedOut) {
      failure = 'The local command reached its time limit. Docker could not confirm that it stopped.'
      if ((await docker(['kill', container])).exitCode !== 0) throw new Error()
    }
    result.ms = Math.max(0, (await $.clock.now()) - startTime)
    failure = 'Docker could not retrieve the local command output.'
    const logs = await docker(['logs', container])
    if (logs.exitCode !== 0) throw new Error()
    result.output = logs.stdout + (logs.stderr ? '\n' + logs.stderr : '')
    result.isTruncated = logs.isStdoutTruncated || logs.isStderrTruncated
  } catch {
    result.error = failure
    result.exitCode = null
    if (startTime !== null) result.ms = Math.max(0, (await $.clock.now()) - startTime)
  } finally {
    // If create's reply was lost, recover only this attempt's unpredictable label. Never prune other resources.
    if (createAttempted) {
      try {
        if (!container) {
          const found = await docker(['container', 'ls', '--all', '--quiet', '--no-trunc', '--filter', 'label=' + attemptLabel])
          if (found.exitCode !== 0 || found.isStdoutTruncated || (found.stdout.trim() && !CONTAINER_ID.test(found.stdout.trim()))) throw new Error()
          container = found.stdout.trim()
        }
        if (container && (await docker(['rm', '--force', '--volumes', container])).exitCode !== 0) throw new Error()
      } catch {
        cleanupErrors.push(`Docker cleanup is unconfirmed for ${container || attemptLabel}.`)
      }
    }
    if (scratch) {
      try {
        if ((await run(['/bin/rm', '-rf', scratch])).exitCode !== 0) throw new Error()
      } catch {
        cleanupErrors.push(`Private staging cleanup is unconfirmed for ${scratch}.`)
      }
    }
    if (cleanupErrors.length) {
      result.cleanupConfirmed = false
      result.exitCode = null
      result.error = [result.error, ...cleanupErrors].filter(Boolean).join(' ')
    }
  }
  return result
}
