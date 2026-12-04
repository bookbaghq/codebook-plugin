// Only a trusted controller ever sees the machine connection, rootfs mount, or receipt directory.
// The service and its finalizer survive disconnects from the Mac.
export const guestController = String.raw`#!/usr/bin/bash
set -euo pipefail
umask 077
export PATH=/usr/bin:/bin
unset CONTAINER_HOST CONTAINER_CONNECTION SSH_AUTH_SOCK BASH_ENV CDPATH
here=$(cd -- "$(dirname -- "$0")" && pwd -P)
mode=$1
if [[ $mode == submit || $mode == cancel ]]; then
  stage=$here
  [[ $stage =~ ^/private/tmp/codebook-container-[a-zA-Z0-9]{8}$ ]]
  attempt=$(cat "$stage/share-token")
  [[ $attempt =~ ^[0-9a-f]{32}$ ]]
  uid=$(id -u)
  [[ $uid != 0 ]]
  unit=codebook-proof-$attempt
  runtime=/run/user/$uid/$unit
  if [[ $mode == cancel ]]; then
    state=$(systemctl --user show "$unit.service" --property=LoadState --value)
    if [[ $state != not-found ]]; then systemctl --user stop "$unit.service"; fi
    # A completed SSH submission which left neither a unit nor an owned object can be reconciled.
    owned=$(/usr/bin/podman --remote=false ps -aq --filter "label=com.codebook.proof-attempt=$attempt")
    if [[ ! -e $runtime && -z $owned ]]; then printf 'absent\n'; fi
    exit 0
  fi
  # Fail before submitting if any required guest control tool is missing.
  for tool in /usr/bin/{podman,bash,bwrap,setpriv,systemctl,systemd-run}; do test -x "$tool"; done
  mkdir -m 700 "$runtime"
  # Until systemd accepts the unit, every file in this freshly created directory is ours.
  trap 'rm -rf -- "$runtime"' EXIT
  cp -- "$stage/guest.sh" "$runtime/guest.sh"
  cp -- "$stage/config/"{image,line,commit,timeout} "$runtime/"
  printf '%s' "$stage" >"$runtime/stage"
  printf '%s' "$attempt" >"$runtime/attempt"
  timeout=$(cat "$runtime/timeout")
  [[ $timeout =~ ^[1-9][0-9]*$ ]]
  # From this point the reply can be ambiguous; allow the independently owned unit to finish.
  trap - EXIT
  if ! systemd-run --user --quiet --collect --service-type=exec --unit="$unit" \
      -p "RuntimeDirectory=$unit" -p RuntimeDirectoryMode=0700 \
      -p "RuntimeMaxSec=$timeout" -p KillMode=control-group -p KillSignal=SIGKILL -p TimeoutStopSec=15s \
      -p TasksMax=512 -p MemoryMax=2G -p "ExecStopPost=/usr/bin/bash $runtime/guest.sh finish" \
      /usr/bin/bash "$runtime/guest.sh" run; then
    # An ambiguous submit may already own this directory. Only remove it if the unit was never loaded.
    if [[ $(systemctl --user show "$unit.service" --property=LoadState --value) == not-found ]]; then
      rm -rf -- "$runtime"
    fi
    exit 1
  fi
  exit 0
fi

runtime=$here
stage=$(cat "$runtime/stage")
attempt=$(cat "$runtime/attempt")
unit=codebook-proof-$attempt
image=$(cat "$runtime/image")
label=com.codebook.proof-attempt=$attempt
case "$mode" in
  run)
    # Create a stopped, per-attempt writable layer, mounted read-only into the proof. No OCI
    # process or image entrypoint runs. Concurrent checks of the same image have independent mounts.
    /usr/bin/podman --remote=false create --pull=never --name "$unit" --label "$label" --network=none \
      --entrypoint=/bin/sh "$image" -c : >/dev/null
    status=0
    /usr/bin/podman --remote=false unshare /usr/bin/bash "$runtime/guest.sh" inside 2>&1 \
      | /usr/bin/bash "$runtime/guest.sh" receive || status=$?
    printf '%u' "$status" >"$runtime/status"
    ;;
  receive)
    # This dedicated shell has its own errexit. A write failure or an interrupted stream cannot
    # be mistaken for the saved command's exit status. Only bounded output reaches the Mac.
    IFS= read -r -n 96 first || true
    if [[ $first != CODEBOOK_STARTED_"$attempt" ]]; then cat >/dev/null; exit 1; fi
    touch "$runtime/started"
    touch "$stage/started"
    head -c 65536 >"$runtime/output"
    head -c 1 >"$runtime/overflow"
    cat >/dev/null
    touch "$runtime/capture.complete"
    ;;
  inside)
    mount=$(/usr/bin/podman --remote=false mount "$unit")
    [[ $mount == /* && -d $mount ]]
    line=''
    IFS= read -r -d '' line <"$runtime/line" || true
    commit=$(cat "$runtime/commit")
    # Start with an empty environment and empty private /run, /dev, /dev/shm and /tmp.
    # setpriv sets no_new_privs before the approved shell or any checkout program runs.
    exec /usr/bin/setpriv --no-new-privs -- /usr/bin/bwrap \
      --unshare-all --die-with-parent --new-session --cap-drop ALL --uid 65534 --gid 65534 \
      --ro-bind "$mount" / --proc /proc --dev /dev --tmpfs /dev/shm --tmpfs /tmp --tmpfs /run \
      --ro-bind "$stage/source" /tmp/input --clearenv --setenv HOME /tmp/home --setenv TMPDIR /tmp \
      --setenv PATH /usr/local/bin:/usr/bin:/bin --setenv CI 1 --setenv LANG C.UTF-8 \
      --setenv CODEBOOK_PROOF_COMMIT "$commit" --chdir /tmp /bin/sh -ec \
      'mkdir -p /tmp/home /tmp/work; cp -R /tmp/input/. /tmp/work/; cd /tmp/work; printf "CODEBOOK_STARTED_%s\n" "$2"; exec /bin/sh -c "$1"' \
      codebook-proof "$line" "$attempt"
    ;;
  finish)
    clean=true
    owned=$(/usr/bin/podman --remote=false ps -aq --no-trunc --filter "label=$label") || clean=false
    if [[ -n $owned ]]; then
      if [[ $owned =~ ^[0-9a-f]{64}$ ]]; then
        /usr/bin/podman --remote=false rm --force --volumes "$owned" >/dev/null || clean=false
      else
        clean=false
      fi
    fi
    # systemd removes the private RuntimeDirectory when this finalizer exits, even if the Mac is gone.
    # Only publish results if the original, randomly authenticated host stage still exists.
    [[ -f $stage/share-token && $(cat "$stage/share-token") == "$attempt" ]] || exit 0
    started=false; timed=false; truncated=false; status=null; error=null
    if [[ -f $runtime/started ]]; then started=true; fi
    if [[ -s $runtime/overflow ]]; then truncated=true; fi
    if [[ $SERVICE_RESULT == timeout ]]; then
      timed=true
      if [[ $started == false ]]; then error='"Check did not start. The saved time limit expired during guest setup."'; fi
    elif [[ $started == false ]]; then
      error='"Check did not start. Guest Bubblewrap could not prepare the isolated checkout."'
    elif [[ $SERVICE_RESULT != success ]]; then
      error='"Guest service ended without a confirmed command status."'
    elif [[ -f $runtime/status && -f $runtime/capture.complete && -f $runtime/output && -f $runtime/overflow ]]; then
      status=$(cat "$runtime/status")
      [[ $status =~ ^[0-9]{1,3}$ && $status -le 255 ]]
    else
      error='"Guest service could not confirm complete command output and exit status."'
    fi
    if [[ $clean == false ]]; then error='"Guest container cleanup is unconfirmed."'; status=null; fi
    if [[ -f $runtime/output ]]; then cp -- "$runtime/output" "$stage/output"; else : >"$stage/output"; fi
    printf '{"started":%s,"isTimedOut":%s,"exitCode":%s,"isTruncated":%s,"cleanupConfirmed":%s,"error":%s}\n' \
      "$started" "$timed" "$status" "$truncated" "$clean" "$error" >"$stage/final.tmp"
    mv -- "$stage/final.tmp" "$stage/final.json"
    ;;
  *) exit 1 ;;
esac
`

// Confine Podman's machine-SSH client to the machine's loopback connection. In particular, ignore
// the operator's OpenSSH config, which can redirect localhost or enable proxying and agent forwarding.
export const prepareMachineStage = String.raw`
import json, os, sys
from pathlib import Path
stage, attempt, controller, request = sys.argv[1:]
stage = Path(stage)
(stage / "share-token").write_text(attempt)
ssh = stage / "config/ssh"
ssh.write_text('#!/bin/sh\nexec /usr/bin/ssh -F /dev/null -o BatchMode=yes -o IdentityAgent=none -o ForwardAgent=no -o ClearAllForwardings=yes "$@"\n')
ssh.chmod(0o700)
if controller:
    (stage / "guest.sh").write_text(controller)
    (stage / "request.json").write_text(request)
    for name, value in json.loads(request).items():
        if name in ("image", "line", "commit", "timeout"):
            (stage / "config" / name).write_text(str(value))
`

// Polling the private Mac-side receipt files never re-submits an ambiguous guest command.
export const observeMachineJob = String.raw`
import sys, time
from pathlib import Path
stage = Path(sys.argv[1])
watch_start = sys.argv[2] == 'start'
deadline = time.monotonic() + int(sys.argv[3]) / 1000
while True:
    if (stage / "final.json").exists():
        print((stage / "final.json").read_text())
        break
    if watch_start and (stage / "started").exists():
        print("started")
        break
    if time.monotonic() >= deadline:
        print("pending")
        break
    time.sleep(.05)
`
