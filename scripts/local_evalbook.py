"""Execute already authorized, local EvalBook proofs from the signed-in CodeBook connector."""
import os
from pathlib import Path
import pwd
import re
import shutil
import subprocess
from urllib.parse import urlsplit


PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
ORIGIN = "https://evalbook.bookbag.ai"
REPOSITORY = re.compile(r"[\w.-]+/[\w.-]+", re.ASCII)
STORY = re.compile(r"[\w-]{1,70}", re.ASCII)
RUNNER = Path(__file__).resolve().with_name("codex-evalbook-program.mjs")


class ConnectorFailure(Exception):
    pass


class Prerequisite(Exception):
    pass


def env():
    clean = {k: os.environ[k] for k in ("LANG", "LC_ALL", "TMPDIR", "XDG_RUNTIME_DIR", "DISPLAY",
                                          "WAYLAND_DISPLAY", "DBUS_SESSION_BUS_ADDRESS") if k in os.environ}
    return {**clean, "PATH": PATH, "HOME": pwd.getpwuid(os.getuid()).pw_dir}


def scope_queue(host, scope):
    rows = host.tool("local_proofs", **scope).get("proofs")
    if not isinstance(rows, list):
        raise Prerequisite("Update the CodeBook connector to discover local EvalBook proofs.")
    return {(row["story"], row["proof"]) for row in rows if isinstance(row, dict)
            and isinstance(row.get("story"), str) and STORY.fullmatch(row["story"])
            and type(row.get("proof")) is int and row["proof"] > 0}


def trusted_origin():
    endpoint = os.environ.get("CODEBOOK_EVALBOOK_ORIGIN", ORIGIN).rstrip("/")
    try:
        u = urlsplit(endpoint)
        u.port  # Reject malformed host ports even when the scheme is valid.
    except ValueError as error:
        raise Prerequisite("Set the trusted EvalBook service origin on this host.") from error
    if not u.hostname or u.username or u.password or u.path or u.query or u.fragment or (
            u.scheme != "https" and not (u.scheme == "http" and u.hostname in ("localhost", "127.0.0.1", "::1"))):
        raise Prerequisite("Set the trusted EvalBook service origin on this host.")
    return endpoint


def actions(result, proof):
    if result.get("proof") != proof or result.get("finished") is not False or (
            result.get("where"), result.get("executor")) != ("here", "evalbook"):
        return []
    repo, steps = result.get("repository"), result.get("local_actions")
    if not isinstance(repo, str) or not REPOSITORY.fullmatch(repo) or not isinstance(steps, list):
        raise Prerequisite("Refresh the local EvalBook receipt for its repository and actions.")
    endpoint, ids, checked = trusted_origin(), set(), []
    for row in steps:
        if not isinstance(row, dict):
            raise Prerequisite("Refresh the local EvalBook receipt.")
        key, project, program = row.get("proof_id"), row.get("project_id"), row.get("program")
        if (row.get("kind") != "evalbook_local_command" or row.get("repository") != repo or
                row.get("url") != endpoint or not isinstance(key, str) or not re.fullmatch(r"fp_[\w-]{32}", key, re.ASCII) or
                key in ids or type(project) not in (str, int) or not re.fullmatch(r"[A-Za-z0-9][\w.-]{0,127}", str(project), re.ASCII)
                or (type(project) is int and project <= 0)):
            raise Prerequisite("Review the EvalBook receipt. Its repository, project, action or service origin is invalid.")
        if program is not None and (not isinstance(program, dict) or program.get("url") != endpoint + "/api/v1/runner/program" or
                                    not isinstance(program.get("sha256"), str) or not re.fullmatch("[0-9a-f]{64}", program["sha256"])):
            raise Prerequisite("Refresh the EvalBook program receipt and update the plugin.")
        ids.add(key)
        checked.append((key, str(project), repo, endpoint, (program or {}).get("sha256", "")))
    return checked


def matches_checkout(path, repository):
    if not isinstance(path, str) or not os.path.isabs(path) or path == "/" or not os.path.isdir(path):
        return False
    try:
        result = subprocess.run(["/usr/bin/git", "-C", path, "remote", "get-url", "origin"],
                                cwd="/", env=env(), capture_output=True, text=True, timeout=5)
        value = result.stdout.strip().lower().removesuffix(".git")
        return result.returncode == 0 and value in {prefix + repository.lower() for prefix in
                ("https://github.com/", "git@github.com:", "ssh://git@github.com/")}
    except (OSError, subprocess.TimeoutExpired, ValueError):
        return False


def checkout(host, config, repository):
    route = config.get("development_routes", {}).get(repository.lower(), {})
    for candidate in (route.get("checkout"), config.get("cwd")):
        if matches_checkout(candidate, repository):
            return os.path.realpath(candidate)
    offset = 0
    while True:
        page = host.tool("setup_guide", checkout_offset=offset)
        for row in page.get("saved_checkouts", []):
            if row.get("repository", "").lower() == repository.lower() and matches_checkout(row.get("checkout_path"), repository):
                return os.path.realpath(row["checkout_path"])
        cursor = page.get("next_checkout_offset")
        if type(cursor) is not int or cursor <= offset:
            break
        offset = cursor
    raise Prerequisite("Connect a local GitHub checkout of " + repository + " to this CodeBook account.")


def selected_vm(binary, clean):
    # A selected SSH connection may be remote. Require a local machine and its actual SSH port.
    def query(*args):
        try:
            result = subprocess.run([binary, *args], cwd="/", env=clean, capture_output=True, text=True, timeout=6)
            return result.stdout.strip() if result.returncode == 0 else ""
        except (OSError, subprocess.TimeoutExpired):
            return ""
    rows = query("system", "connection", "list", "--format", "{{.Name}} {{.Default}} {{.URI}}")
    for line in rows.splitlines():
        parts = line.split()
        if len(parts) != 3 or parts[1] != "true" or not re.fullmatch(r"[A-Za-z0-9][a-zA-Z0-9_.-]{0,126}", parts[0]):
            continue
        try:
            uri = urlsplit(parts[2])
            if uri.scheme != "ssh" or uri.hostname not in ("localhost", "127.0.0.1", "::1") or not uri.port:
                continue
        except ValueError:
            continue
        candidates = [parts[0]]
        if parts[0].endswith("-root"):
            candidates.append(parts[0][:-5])
        for name in candidates:
            value = query("machine", "inspect", "--format", "{{.Name}} {{.State}} {{.SSHConfig.Port}}", name)
            if value.split() == [name, "stopped", str(uri.port)]:
                return name
    return None


def runtime(group, save, retry):
    node = shutil.which("node", path=PATH)
    clean = env()
    if node:
        try:
            version = subprocess.run([node, "--version"], cwd="/", env=clean, capture_output=True, text=True, timeout=5)
            if version.returncode or int(version.stdout.lstrip("v").split(".")[0]) < 20:
                node = None
        except (OSError, ValueError, subprocess.TimeoutExpired):
            node = None
    if not node:
        raise Prerequisite("Install Node.js 20 or newer on the local proof host.")
    for name in ("podman", "docker"):
        binary = shutil.which(name, path=PATH)
        if binary:
            try:
                probe = subprocess.run([binary, "info"], cwd="/", env=clean, stdout=subprocess.DEVNULL,
                                       stderr=subprocess.DEVNULL, timeout=6)
                if probe.returncode == 0:
                    return node
            except (OSError, subprocess.TimeoutExpired):
                pass
    podman = shutil.which("podman", path=PATH)
    machine = selected_vm(podman, clean) if podman else None
    if machine:
        if group.get("vm_start") != machine or retry:
            group["vm_start"] = machine
            save()
            try:
                start = subprocess.run([podman, "machine", "start", machine], cwd="/", env=clean, stdin=subprocess.DEVNULL,
                                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=90)
                if start.returncode == 0 and subprocess.run([podman, "info"], cwd="/", env=clean, capture_output=True,
                                                           timeout=6).returncode == 0:
                    return node
            except (OSError, subprocess.TimeoutExpired):
                pass
        raise Prerequisite("Start the selected Podman VM " + machine + " or run proofs --retry-held to retry its startup.")
    raise Prerequisite("Start the configured Docker or Podman engine on the local proof host. The manager checks again automatically.")


def execute(node, step, path, on_device):
    key, project, _, origin, digest = step
    clean = env()
    for name in ("EVALBOOK_API_KEY", "EVALBOOK_API_KEY_FILE"):
        if name in os.environ:
            clean[name] = os.environ[name]
    with subprocess.Popen([node, str(RUNNER), origin, key, project, path, digest], cwd="/", env=clean,
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True) as process:
        for line in process.stdout:
            device = re.fullmatch(r"device ([A-Za-z0-9_-]{10})\n", line)
            if device:
                on_device(device[1])
        return process.wait()


def drain(host, scope, config, records, save, scoped_status, retry=False, notify=None):
    """The per-workflow lock is held by the caller. Persist attempts before crossing into EvalBook."""
    pending = scope_queue(host, scope)
    statuses = {}
    outstanding = {(group["story"], int(key)) for key, group in records.items() if not group.get("finished")}
    for story, proof in sorted(pending | outstanding):
        if not scoped_status(host, scope, story, statuses):
            continue
        group = records.setdefault(str(proof), {"story": story, "attempts": {}})
        def hold(message):
            if group.get("hold") != message:
                group["hold"] = message
                save(records)
                if notify:
                    notify()
        try:
            args = {"factory": scope["factory"], "story": story, "proof": proof, "wait_ms": 0}
            result = host.tool("proof_result", **args)
            if result.get("proof") != proof:
                raise Prerequisite("Refresh the CodeBook proof receipt for this story.")
            if (story, proof) not in pending and result.get("finished") is not True and not group["attempts"]:
                records.pop(str(proof))
                continue
            steps = actions(result, proof) if (story, proof) in pending else []
            for step in steps:
                key, _, repository, _, _ = step
                prior = group["attempts"].get(key)
                if prior and (not retry or prior == "submitted"):
                    if prior == "started":
                        hold("The previous host stopped before recording submission. Read the proof result, then run proofs --retry-held.")
                    continue
                path = checkout(host, config, repository)
                pins = (RUNNER.parent.parent / "hooks" / "evalbook-program.ts").read_text().splitlines()
                if step[4] and f"export const programSha256 = '{step[4]}'" not in pins:
                    raise Prerequisite("Update the plugin to match the signed EvalBook runner program.")
                node = runtime(group, lambda: save(records), retry)
                group.pop("hold", None)
                group["attempts"][key] = "started"
                save(records)
                rc = execute(node, step, path, lambda ident: hold("Confirm device " + ident + " in the signed-in EvalBook window."))
                if rc == 0:
                    group["attempts"][key] = "submitted"
                    group.pop("hold", None)
                else:
                    group["attempts"][key] = "held"
                    detail = {20: "Update the plugin to match the signed EvalBook runner program.",
                              21: "Check access to the pinned EvalBook program and its private local cache."}.get(rc)
                    if not detail and "hold" not in group:
                        detail = "Check the local EvalBook device and execution service."
                    hold((detail or group["hold"]) + " Then run proofs --retry-held.")
                save(records)
            if steps and any(v == "submitted" for v in group["attempts"].values()):
                result = host.tool("proof_result", **args)
            if result.get("proof") == proof:
                group["finished"] = result.get("finished") is True
                group["commands"] = [{"status": c["status"], "verified": c.get("verified") is True,
                                      "exit_code": c.get("exit_code") if type(c.get("exit_code")) is int else None}
                                     for c in result.get("commands", []) if isinstance(c, dict)
                                     and isinstance(c.get("status"), str) and re.fullmatch("[a-z_]{1,32}", c["status"])]
                if group["finished"]:
                    group.pop("hold", None)
        except (Prerequisite, ConnectorFailure) as error:
            hold(str(error) if isinstance(error, Prerequisite) else "Check access to this story’s CodeBook proof receipt.")
        save(records)
    completed = sorted((int(key) for key, group in records.items() if group.get("finished")), reverse=True)
    for key in completed[20:]:
        records.pop(str(key))
    save(records)
    return records
