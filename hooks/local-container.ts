import type { EngineInterface } from 'claude-code'
import { guestController, observeMachineJob, prepareMachineStage } from './podman-bwrap'
import { lockedDependencySource } from './lockedDependencies'

type Options = {
  engine: string
  image: string
  machine?: string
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
const PODMAN = ['/opt/podman/bin/podman', '/opt/homebrew/bin/podman', '/usr/local/bin/podman']
const ENV = ['/usr/bin/env', '-i', 'PATH=/usr/bin:/bin']
const CLEAN_ENV = [...ENV, 'HOME=/var/empty']
const CONTROL_MS = 10_000
const MAX_WAIT_MS = 600_000
const COMMIT = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const CONTAINER_ID = /^[a-f0-9]{64}$/
const IMAGE = /^[a-z0-9][a-z0-9./:_-]{0,254}@sha256:[a-f0-9]{64}$/
const IMAGE_ID = /^sha256:[a-f0-9]{64}$/
const MACHINE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/
const MAC_TEMP = /^\/(?:private\/)?var\/folders\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+\/T\/?$/

// The child shell evaluates the saved line verbatim from its own writable /work (the approved checkout root).
const COMMAND = 'exec 2>&1; cp -R /input/. /work/ && cd /work && printf "CODEBOOK_STARTED_%s\\n" "$2" && exec /bin/sh -c "$1"'

/** Execute one already-authorized ordinary command in the selected local Linux engine. */
export async function runLocalContainer($: EngineInterface, options: Options): Promise<Result> {
  const result: Result = { started: false, exitCode: null, output: '', isTruncated: false, isTimedOut: false,
    error: null, ms: 0, cleanupConfirmed: true }
  const run = (argv: string[], timeoutMs = CONTROL_MS) => $.process.run(argv, { cwd: '/', timeoutMs })
  const bubblewrap = options.engine === 'podman-bwrap'
  const podman = options.engine === 'podman' || bubblewrap
  const engineName = podman ? 'Podman' : 'Docker'
  let clientPrefix: string[] = []
  const client = (args: string[], timeoutMs = CONTROL_MS) => run([...clientPrefix, ...args], timeoutMs)
  let scratch = '', container = '', attemptLabel = '', createAttempted = false
  let startTime: number | null = null
  let guest: ((command: string) => ReturnType<typeof run>) | undefined
  let guestSubmitted = false, guestReplied = false, guestFinal = false
  let failure = 'Check did not start. Local container setup could not be confirmed.'
  const cleanupErrors: string[] = []

  try {
    failure = 'Check did not start. Select a supported local engine (docker, podman or podman-bwrap) and an installed, immutable Linux image.'
    if ((!podman && options.engine !== 'docker') || !(IMAGE.test(options.image) || (podman && IMAGE_ID.test(options.image)))) throw new Error()
    failure = 'Check did not start. The machine selection requires Podman and a valid local machine name.'
    const machine = options.machine || 'podman-machine-default'
    if ((options.machine && !podman) || !MACHINE_NAME.test(machine)) throw new Error()
    const checkoutCommit = options.checkoutCommit ?? options.commit
    failure = 'Check did not start. The saved source, working directory, command or timeout is invalid.'
    if (!COMMIT.test(options.commit) || !COMMIT.test(checkoutCommit) || !options.directory.startsWith('/')
      || options.directory.includes('\0')
      || !options.line.trim() || options.line.includes('\0') || !Number.isSafeInteger(options.timeoutSeconds) || options.timeoutSeconds < 1) throw new Error()
    const limitMs = options.timeoutSeconds * 1000

    const home = await $.env.get('HOME')
    let binary = DOCKER, socket: string
    let stagePrefix = '/tmp/codebook-container-'
    if (podman) {
      failure = 'Check did not start. The selected local Podman CLI is unavailable.'
      let installed: string | undefined
      for (const path of PODMAN) {
        if ((await run(['/bin/test', '-x', path])).exitCode === 0) { installed = path; break }
      }
      if (!installed) throw new Error()
      binary = installed
      failure = `Check did not start. Podman machine ${machine} needs a running rootless Linux VM and its local API socket.`
      // Machine inspection reads the operator's local VM metadata. No configured remote connection,
      // SSH agent, proxy, registry credentials, or inherited CLI environment is used for proof commands.
      if (!home?.startsWith('/') || /[\x00-\x1f\x7f",]/.test(home)
          || home.slice(1).split('/').some(part => !part || part === '.' || part === '..')) throw new Error()
      let temp = await $.env.get('TMPDIR')
      if (!temp || !MAC_TEMP.test(temp)) {
        const systemTemp = await run([...CLEAN_ENV, '/usr/bin/getconf', 'DARWIN_USER_TEMP_DIR'])
        if (systemTemp.exitCode !== 0 || systemTemp.isStdoutTruncated) throw new Error()
        temp = systemTemp.stdout.trim()
      }
      if (!MAC_TEMP.test(temp)) throw new Error()
      const machineEnv = [...ENV, `HOME=${home}`, `TMPDIR=${temp}`]
      const format = '{{.Name}}\n{{.State}}\n{{.Rootful}}\n{{.ConnectionInfo.PodmanSocket.Path}}'
      const inspect = await run([...machineEnv, binary, 'machine', 'inspect', '--format', format, machine])
      const fields = inspect.stdout.trim().split('\n')
      const socketSuffix = `/podman/${machine}-api.sock`
      socket = fields[3] ?? ''
      if (inspect.exitCode !== 0 || inspect.isStdoutTruncated || fields.length !== 4 || fields[0] !== machine
          || fields[1] !== 'running' || fields[2] !== 'false' || !socket.endsWith(socketSuffix)
          || socket.slice(0, -socketSuffix.length).replace(/^\/private\//, '/') !==
             temp.replace(/^\/private\//, '/').replace(/\/$/, '')) throw new Error()
      // The machine SSH subcommand targets localhost. Force its SSH client to ignore user config.
      guest = command => run(['/usr/bin/env', '-i', `PATH=${scratch}/config:/usr/bin:/bin`,
        `HOME=${home}`, `TMPDIR=${temp}`, binary, 'machine', 'ssh', machine, command])
      stagePrefix = '/private/tmp/codebook-container-'
    } else {
      failure = 'Check did not start. The selected local Docker Desktop engine is unavailable. Start it and retry.'
      if ((await run(['/bin/test', '-x', binary])).exitCode !== 0) throw new Error()
      const userSocket = home && home.startsWith('/') ? `${home}/.docker/run/docker.sock` : null
      socket = userSocket && (await run(['/bin/test', '-S', userSocket])).exitCode === 0
        ? userSocket : '/var/run/docker.sock'
    }
    if ((await run(['/bin/test', '-S', socket])).exitCode !== 0) throw new Error()

    failure = 'Check did not start. The private staging directory is unavailable.'
    const stage = await run(['/usr/bin/mktemp', '-d', stagePrefix + 'XXXXXXXX'])
    const stagedPath = stage.stdout.trimEnd()
    if (stage.exitCode !== 0 || stage.isStdoutTruncated || !stagedPath.startsWith(stagePrefix)
        || !/^[a-zA-Z0-9]{8}$/.test(stagedPath.slice(stagePrefix.length))) throw new Error()
    scratch = stagedPath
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
    clientPrefix = podman ? [...ENV, `HOME=${scratch}/config`, binary, '--url', `unix://${socket}`]
      : [...CLEAN_ENV, binary, '--host', `unix://${socket}`, '--config', `${scratch}/config`]

    failure = `Check did not start. The selected local ${engineName} Linux engine is unavailable. Start it and retry.`
    const server = await client(podman ? ['info', '--format', '{{.Host.OS}} {{.Host.Security.Rootless}}']
      : ['version', '--format', '{{.Server.Os}}'])
    if (server.exitCode !== 0 || server.isStdoutTruncated || server.stdout.trim() !== (podman ? 'linux true' : 'linux')) throw new Error()
    failure = `Check did not start. The selected Linux image ${options.image} must be installed locally and declare no volumes.`
    const idField = podman ? '{{.ID}}' : '{{.Id}}'
    const inspected = await client(['image', 'inspect', '--format',
      idField + ' {{.Os}} {{if .Config.Volumes}}volumes{{else}}none{{end}}', options.image])
    const imageId = /^(sha256:)?([a-f0-9]{64}) linux none$/.exec(inspected.stdout.trim())
    if (inspected.exitCode !== 0 || inspected.isStdoutTruncated || !imageId || (!podman && !imageId[1])) throw new Error()
    const image = 'sha256:' + imageId[2]
    if (IMAGE_ID.test(options.image) && image !== options.image) throw new Error()

    if (podman && guest) {
      failure = `Check did not start. Podman machine ${machine} must already share /private/tmp with this Mac.`
      const request = { attempt: staged.attempt, image, commit: options.commit, line: options.line, timeout: options.timeoutSeconds, stage: scratch }
      const prepared = await run([...CLEAN_ENV, '/usr/bin/python3', '-I', '-S', '-c', prepareMachineStage,
        scratch, staged.attempt, bubblewrap ? guestController : '', bubblewrap ? JSON.stringify(request) : ''])
      if (prepared.exitCode !== 0) throw new Error()
      // The only guest shell text here consists of fixed literals and a strictly validated mktemp path.
      const marker = await guest('/usr/bin/cat ' + scratch + '/share-token')
      if (marker.exitCode !== 0 || marker.isStdoutTruncated || marker.stdout.trimEnd() !== staged.attempt) throw new Error()
      if (bubblewrap) {
        failure = 'Guest Bubblewrap setup or submission could not be confirmed. Check the rootless machine and its user service manager.'
        startTime = await $.clock.now()
        guestSubmitted = true
        const submit = await guest('/usr/bin/bash ' + scratch + '/guest.sh submit')
        guestReplied = submit.exitCode >= 0 && submit.exitCode < 255
        if (submit.exitCode !== 0) throw new Error()
        // RuntimeMaxSec and the guest finalizer continue to enforce the saved deadline across Mac disconnects.
        const deadline = startTime + limitMs + 30_000
        while (!guestFinal) {
          const remaining = deadline - (await $.clock.now())
          if (remaining <= 0) throw new Error()
          const slice = Math.min(remaining, 20_000)
          const observed = await run([...CLEAN_ENV, '/usr/bin/python3', '-I', '-S', '-c', observeMachineJob,
            scratch, result.started ? 'finish' : 'start', String(slice)], slice + CONTROL_MS)
          if (observed.exitCode !== 0 || observed.isStdoutTruncated) throw new Error()
          const receipt = observed.stdout.trim()
          if (receipt === 'pending') continue
          if (receipt === 'started') {
            result.started = true
            void options.onStart?.().catch(() => {})
            continue
          }
          const final = JSON.parse(receipt)
          if (!final || typeof final.started !== 'boolean' || typeof final.isTimedOut !== 'boolean'
              || typeof final.isTruncated !== 'boolean' || typeof final.cleanupConfirmed !== 'boolean'
              || !(final.error === null || typeof final.error === 'string')
              || !(final.exitCode === null || (Number.isInteger(final.exitCode) && final.exitCode >= 0 && final.exitCode <= 255))
              || (!final.started && final.exitCode !== null)
              || (final.exitCode !== null && (final.isTimedOut || final.error || !final.cleanupConfirmed))
              || (final.exitCode === null && !final.isTimedOut && !final.error)) throw new Error()
          guestFinal = true
          if (final.started && !result.started) void options.onStart?.().catch(() => {})
          result.started = final.started
          result.isTimedOut = final.isTimedOut
          result.isTruncated = final.isTruncated
          result.cleanupConfirmed = final.cleanupConfirmed
          result.exitCode = final.exitCode
          result.error = final.error
          result.ms = Math.max(0, (await $.clock.now()) - startTime)
          if (result.started) {
            failure = 'Guest Bubblewrap could not return the command output.'
            const output = await run(['/bin/cat', scratch + '/output'])
            if (output.exitCode !== 0) throw new Error()
            result.output = output.stdout
            result.isTruncated ||= output.isStdoutTruncated
          }
        }
        return result
      }
    }

    failure = `Check did not start. ${engineName} could not create the isolated Linux container.`
    createAttempted = true
    // The rootless VM needs chroot for Chromium's own sandbox. Never pass server proxy environment to the command.
    const podmanFlags = podman ? ['--cap-add', 'SYS_CHROOT', '--http-proxy=false'] : []
    const created = await client(['create', '--label', attemptLabel, '--pull', 'never', '--network', 'none', '--read-only',
      '--user', '65534:65534', '--cap-drop', 'ALL', ...podmanFlags, '--security-opt', 'no-new-privileges', '--no-healthcheck',
      '--pids-limit', '512', '--ipc', 'private', '--shm-size', '256m', '--log-driver', podman ? 'k8s-file' : 'local',
      '--mount', `type=bind,src=${scratch}/source,dst=/input,readonly`,
      '--tmpfs', podman ? '/work:rw,nosuid,nodev,exec,size=1g,mode=1777' : '/work:rw,nosuid,nodev,exec,size=1g,mode=0755,uid=65534,gid=65534',
      '--tmpfs', '/tmp:rw,nosuid,nodev,size=512m,mode=1777', '--workdir', '/work',
      '--env', 'HOME=/tmp', '--env', 'TMPDIR=/tmp', '--env', 'CI=1', '--env', `CODEBOOK_PROOF_COMMIT=${options.commit}`,
      '--entrypoint', '/bin/sh', image, '-c', COMMAND, 'codebook-proof', options.line, staged.attempt])
    if (created.exitCode !== 0 || created.isStdoutTruncated || !CONTAINER_ID.test(created.stdout.trim())) throw new Error()
    container = created.stdout.trim()

    failure = `${engineName} could not confirm that the local command started.`
    startTime = await $.clock.now()
    const started = await client(['start', container], Math.min(CONTROL_MS, limitMs))
    if (started.exitCode !== 0) throw new Error()
    const prefix = `CODEBOOK_STARTED_${staged.attempt}\n`
    const initial = await client(['logs', container], Math.min(CONTROL_MS, Math.max(1, limitMs - ((await $.clock.now()) - startTime))))
    if (initial.exitCode === 0 && initial.stdout.startsWith(prefix)) {
      result.started = true
      void options.onStart?.().catch(() => {})
    }
    failure = `The local container started, but ${engineName} could not confirm its exit status.`
    // The plugin host limits a single process call. Reattach the wait command until the saved command deadline.
    while (result.exitCode === null) {
      const remaining = limitMs - ((await $.clock.now()) - startTime)
      if (remaining <= 0) { result.isTimedOut = true; break }
      const waitMs = Math.min(remaining, MAX_WAIT_MS)
      const waitStart = await $.clock.now()
      let waited
      try {
        waited = await client(['wait', container], waitMs)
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
      failure = `The local command reached its time limit. ${engineName} could not confirm that it stopped.`
      if ((await client(['kill', container])).exitCode !== 0) throw new Error()
    }
    result.ms = Math.max(0, (await $.clock.now()) - startTime)
    failure = `${engineName} could not retrieve the local command output.`
    const logs = await client(['logs', container])
    if (logs.exitCode !== 0) throw new Error()
    failure = result.started
      ? 'The container started, but its complete marked command output is unavailable.'
      : 'Check did not start. The isolated container could not prepare the approved checkout, or its start marker is unavailable.'
    if (!logs.stdout.startsWith(prefix)) throw new Error()
    if (!result.started) void options.onStart?.().catch(() => {})
    result.started = true
    // COMMAND already combined its streams inside the container. CLI stderr belongs to the engine.
    result.output = logs.stdout.slice(prefix.length)
    result.isTruncated = logs.isStdoutTruncated
  } catch {
    result.error = failure
    result.exitCode = null
    if (startTime !== null) result.ms = Math.max(0, (await $.clock.now()) - startTime)
  } finally {
    if (guestSubmitted && !guestFinal && guest) {
      try {
        // stop waits for the service finalizer. A lost reply never causes another submit.
        const cancelled = await guest('/usr/bin/bash ' + scratch + '/guest.sh cancel')
        if (cancelled.exitCode !== 0) throw new Error()
        if (!(guestReplied && !cancelled.isStdoutTruncated && cancelled.stdout.trim() === 'absent')) {
          const receipt = await run(['/bin/cat', scratch + '/final.json'])
          if (receipt.exitCode !== 0 || receipt.isStdoutTruncated || JSON.parse(receipt.stdout).cleanupConfirmed !== true) throw new Error()
        }
      } catch {
        cleanupErrors.push('Guest Bubblewrap cleanup is unconfirmed. Its independent service deadline remains in force.')
      }
    }
    // If create's reply was lost, recover only this attempt's unpredictable label. Never prune other resources.
    if (createAttempted) {
      try {
        if (!container) {
          const found = await client(['container', 'ls', '--all', '--quiet', '--no-trunc', '--filter', 'label=' + attemptLabel])
          if (found.exitCode !== 0 || found.isStdoutTruncated || (found.stdout.trim() && !CONTAINER_ID.test(found.stdout.trim()))) throw new Error()
          container = found.stdout.trim()
        }
        if (container && (await client(['rm', '--force', '--volumes', container])).exitCode !== 0) throw new Error()
      } catch {
        cleanupErrors.push(`${engineName} cleanup is unconfirmed for ${container || attemptLabel}.`)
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
