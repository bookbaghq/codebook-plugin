#!/usr/bin/env python3
"""Observe a CodeBook workflow and wake its dedicated, signed-in local Codex manager."""
import argparse
import contextlib
import json
import os
from pathlib import Path
import queue
import re
import signal
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import parse_qs, urlsplit

# runpy-based local hosts load the script without adding its directory to sys.path.
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
import paired_git
import native_usage
import codex_usage
import codex_helpers
import command_receipts

IDENT = re.compile(r"[A-Za-z0-9_-]{1,70}")
# A project at GitLab can lie in groups within groups.
REPOSITORY = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,99}(?:/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}){1,20}")
STORY = re.compile(r"(?:#[1-9][0-9]{0,9}|[A-Za-z0-9_-]{1,70})")
DECISION_UUID = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
INTERVAL = 30
RECONCILE = 180
MAX_ATTEMPTS = 3
CLAIM_TOOL = "factory_station_claim"


class Hold(Exception):
    pass


class OwnerQuestion(Hold):
    """A guarded call answered OWNER_APPROVAL_REQUIRED: CodeBook wrote the owner's yes/no question for exactly this call;
    the owner's yes runs it as them, so the supervisor never repeats the call."""

    def __init__(self, message, question=None, proposed_action=None):
        super().__init__(message)
        self.question = question if type(question) is int and question > 0 else None
        self.proposed_action = proposed_action if isinstance(proposed_action, dict) else None


class ProposalPaused(Hold):
    """CodeBook explicitly refused the confirmation before creating any stories."""


class Refused(Hold):
    pass


class MonitorReadFailed(Hold):
    """An observer read failed, independently of any live station on this host."""


class IncompleteInbox(MonitorReadFailed):
    """A read could not establish which questions are open."""


class ConnectorInterrupted(Refused):
    """The connector did not confirm an RPC. The worker process may still be healthy."""


def validated(value, pattern=IDENT):
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise ValueError("Invalid factory, workflow or story identifier.")
    return value


def read(path, default):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return default


def save(path, data):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as out:
        json.dump(data, out)
        out.flush()
        os.fsync(out.fileno())
    os.replace(out.name, path)


@contextlib.contextmanager
def locked(path):
    import fcntl
    with path.open("a+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def running(folder):
    import fcntl
    with (folder / "owner.lock").open("a+") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return True
        return False


def development_options(route):
    options = ["-c", "features.network_proxy=true"]
    name = route.get("config_profile")
    if not name:
        return options
    # app-server rejects the runtime CLI's -p option. Pass only the selected permission table.
    try:
        import tomllib
        config_home = Path(os.environ.get("CODEX_HOME", Path.home()/".codex"))
        with (config_home/(validated(name) + ".config.toml")).open("rb") as stream:
            profile = tomllib.load(stream)["permissions"][validated(route["permissions"])]
        filesystem, network = profile["filesystem"], profile["network"]
        if (set(profile) - {"description", "filesystem", "network"}
                or set(network) - {"enabled", "allow_local_binding", "domains"}
                or not all(isinstance(value, str) for value in filesystem.values())
                or network.get("enabled") is not True or not isinstance(network.get("domains"), dict)):
            raise ValueError
        # A single TOML inline table preserves literal filesystem paths and dotted domain names.
        def inline(value):
            if isinstance(value, dict):
                return "{" + ", ".join(json.dumps(k, ensure_ascii=False) + " = " + inline(v) for k,v in value.items()) + "}"
            if not isinstance(value, (str, bool)):
                raise ValueError
            return json.dumps(value, ensure_ascii=False)
        table = inline({"filesystem": filesystem, "network": network})
        options += ["-c", "permissions." + route["permissions"] + "=" + table,
                    "-c", "default_permissions=" + json.dumps(route["permissions"])]
    except (ImportError, OSError, ValueError, TypeError, KeyError, AttributeError) as error:
        raise Hold("Cannot load the selected filesystem and domain permission table from the local overlay (Python 3.11+ required).") from error
    return options


class Host:
    """Use Codex's own OAuth transport. Only the app server receives credentials."""
    def __init__(self, cwd, development=None):
        env = dict(os.environ)
        for key in ("OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL"):
            env.pop(key, None)
        argv = ["codex"] + (development_options(development) if development else [])
        self.proc = subprocess.Popen(argv + ["app-server", "--stdio"], cwd=cwd, env=env,
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                     stderr=subprocess.DEVNULL, text=True, bufsize=1)
        self.answers = queue.Queue()
        self.git_requests = queue.Queue()
        self.accept_git = bool(development and development.get("git_pairing"))
        self.serial = 0
        self.startup = {}
        self.startup_lock = threading.Lock()
        self.approval_threads = set()
        threading.Thread(target=self.listen, daemon=True).start()

    def send(self, message):
        self.proc.stdin.write(json.dumps(message) + "\n")
        self.proc.stdin.flush()

    def listen(self):
        try:
            for line in self.proc.stdout:
                message = json.loads(line)
                if message.get("method") == "mcpServer/startupStatus/updated":
                    params = message.get("params") or {}
                    connection = native_usage.server_result(params)
                    if connection:
                        with self.startup_lock:
                            if len(self.startup) >= 128 and params["threadId"] not in self.startup:
                                self.startup.pop(next(iter(self.startup)))
                            events = self.startup.setdefault(params["threadId"], [])
                            if len(events) < 64:
                                events.append(connection)
                    continue
                if (message.get("method") == "item/tool/call" and "id" in message and ((message.get("params") or {}).get("tool") == CLAIM_TOOL
                        or (self.accept_git and (message.get("params") or {}).get("tool") in paired_git.TOOLS))):
                    self.git_requests.put(message)
                elif "id" in message:
                    self.answers.put(message)
        finally:
            self.answers.put(None)

    def call(self, method, params):
        self.serial += 1
        self.send({"id": self.serial, "method": method, "params": params})
        # Allow both one-minute admission queues, execution and transport overhead.
        # Wait for the original reply, never send a second request on timeout.
        connector = method == "mcpServer/tool/call" and params.get("server") == "codebook"
        end = time.monotonic() + (210 if connector else 30)
        while time.monotonic() < end:
            try:
                msg = self.answers.get(timeout=max(0, end-time.monotonic()))
            except queue.Empty:
                break
            if msg is None:
                raise Hold("Codex app server disconnected.")
            if "method" in msg:
                # This unattended transport never answers approval, elicitation or tool requests for a person.
                self.approval_threads.add((msg.get("params") or {}).get("threadId"))
                self.send({"id": msg["id"], "error": {"code": -32603, "message": "Operator interaction required."}})
            elif msg.get("id") == self.serial:
                if "error" in msg:
                    if connector:
                        # The upstream error can contain request data. Report only fixed guidance.
                        raise ConnectorInterrupted("Codex could not complete a CodeBook MCP call. Check the connection with "
                                      "scripts/check-codex-tools.py. If OAuth has expired, run codex mcp login codebook. "
                                      "Check the station receipt before retrying.")
                    raise Refused(f"Codex refused {method} (RPC {msg['error'].get('code')}); inspect the dedicated thread.")
                if (method == "mcpServer/tool/call" and params.get("server") == "codebook"
                        and params.get("tool") in ("claim_work", "complete_work", "heartbeat_work", "run_note", "run_artifact", "run_tasks", "declare_work")
                        and getattr(self, "observer", None) and params.get("threadId") == self.observer
                        and os.environ.get("CODEX_TOOL_CALL_ID")):
                    try:
                        command_receipts.observe(params, msg["result"])
                    except Exception:
                        # A local journal failure must never cause a second tool invocation.
                        print("CodeBook could not retain a local usage marker.", file=sys.stderr)
                return msg["result"]
        if connector:
            raise ConnectorInterrupted("CodeBook MCP response timed out. Check the station receipt before retrying.")
        raise Hold(f"Codex timed out during {method}.")

    def open(self, cwd, observe=True):
        self.call("initialize", {"clientInfo": {"name": "codebook_local_manager", "version": "1"},
                                 "capabilities": {"experimentalApi": True}})
        self.send({"method": "initialized", "params": {}})
        account = self.call("account/read", {"refreshToken": False}).get("account") or {}
        if account.get("type") != "chatgpt":
            raise Hold("Sign in to Codex using ChatGPT before starting this manager.")
        if observe:
            self.observer = self.call("thread/start", {"ephemeral": True, "cwd": cwd, "sandbox": "read-only",
                                                      "approvalPolicy": "on-request"})["thread"]["id"]

    def tool(self, name, /, **args):
        return self.tool_in(self.observer, name, **args)

    def tool_in(self, thread, name, /, **args):
        result = self.call("mcpServer/tool/call", {"threadId": thread, "server": "codebook",
                                                  "tool": name, "arguments": args})
        if name == "needs_you" and (not isinstance(result, dict) or not isinstance(result.get("content", []), list)):
            raise IncompleteInbox("Missing CodeBook inbox response.")
        data = result.get("structuredContent")
        if not isinstance(data, dict):
            text = next((part.get("text") for part in result.get("content", []) if isinstance(part, dict) and part.get("type") == "text"), None)
            try:
                data = json.loads(text) if isinstance(text, str) else None
            except ValueError:
                data = None
        if result.get("isError"):
            error = data.get("error") if isinstance(data, dict) else None
            if (name == "needs_you" and isinstance(error, dict)
                    and error.get("code") in ("TIMEOUT", "UNAVAILABLE", "SSO_UNAVAILABLE", 502, 503, 504)):
                raise IncompleteInbox("CodeBook inbox temporarily unavailable.")
            if name == "use_connection" and isinstance(error, dict) and error.get("code") in ("RATE_LIMIT", "RATE_LIMITED", "TOO_MANY_REQUESTS", 429):
                return {"ok": False, "error": {"code": error["code"]}}
            if name == "confirm_stories" and isinstance(error, dict) and error.get("code") == "CONFLICT":
                if error.get("factory_paused") is True:
                    raise ProposalPaused("The factory is paused. Waiting for resume and current readiness.")
            if isinstance(error, dict) and error.get("code") == "OWNER_APPROVAL_REQUIRED":
                asked = error.get("ask_person") if isinstance(error.get("ask_person"), dict) else {}
                raise OwnerQuestion(f"{name} waits for the owner's answer in chat.", error.get("question"),
                                    asked.get("proposed_action"))
        if result.get("isError") or not isinstance(data, dict):
            monitoring = (thread == getattr(self, "observer", None) and thread is not None and name in {
                "factory_events", "factory_guide", "factory_operations", "list_my_work", "story_status", "needs_you"})
            failure = MonitorReadFailed if monitoring else Hold
            if result.get("isError"):
                raise failure(f"CodeBook refused {name}; check OAuth access and the selected scope.")
            if name == "needs_you":
                raise IncompleteInbox("Unreadable CodeBook inbox response.")
            raise failure(f"CodeBook returned an unsupported response for {name}.")
        return data

    def close(self):
        self.proc.terminate()
        try:
            self.proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.proc.kill()
            self.proc.wait()


def read_events(host, scope, cursor):
    result = host.tool("factory_events", **scope, **({"after": cursor} if cursor else {}), limit=50)
    last = result.get("last_event")
    if last is not None and (type(last) is not int or last < 0):
        raise Hold("Unexpected CodeBook event cursor.")
    return max(cursor, last or 0), result.get("events", [])


def hosted_here(status):
    """Whether the story's runs are this person's: since 12 Dec 2026 every station is worked by a connected session."""
    location = status.get("run_location")
    if isinstance(location, dict):
        return location.get("where") == "here" and (location.get("person") or {}).get("is_you") is True
    return location == "here"


def scoped_story_status(host, scope, story, statuses):
    if story not in statuses:
        try:
            status = host.tool("story_status", **scope, story=story, limit=1)
        except (Hold, OSError):
            status = {}
        identities = {**scope, "story": story}
        statuses[story] = status if all(
            isinstance(status.get(field), dict) and status[field].get(field) == expected
            for field, expected in identities.items()
        ) else None
    return statuses[story]


def verify_inbox(data, factory, workflow):
    """Reject partial snapshots before a caller replaces the last confirmed questions."""
    if not isinstance(data, dict):
        raise IncompleteInbox("Missing personal inbox.")
    if data.get("error") or data.get("view") not in (None, "person"):
        raise MonitorReadFailed("CodeBook refused the personal inbox or returned a different view.")
    rows, counts = data.get("items"), data.get("counts")
    if data.get("view") != "person" or not isinstance(rows, list) or not isinstance(counts, dict):
        raise IncompleteInbox("Missing personal inbox fields.")
    for row in rows:
        if (not isinstance(row, dict) or type(row.get("on_you")) is not bool
                or not isinstance(row.get("factory"), dict) or not isinstance(row.get("kind"), str)):
            raise IncompleteInbox("Incomplete personal inbox entry.")
        board = row.get("workflow")
        if (row["factory"].get("factory") != factory or
                (workflow is not None and board is not None and
                 (not isinstance(board, dict) or board.get("workflow") != workflow))):
            raise MonitorReadFailed("CodeBook returned a different inbox scope.")
        if row.get("story") is not None and (not isinstance(board, dict) or not board.get("workflow")
                                             or not isinstance(row["story"], dict) or not row["story"].get("story")):
            raise IncompleteInbox("Incomplete inbox story.")
        if row["on_you"] and row["kind"] == "question" and (
                type(row.get("question_id")) is not int or row["question_id"] <= 0
                or not isinstance(row.get("question"), str) or not row["question"].strip()):
            raise IncompleteInbox("Incomplete personal question.")
    for value, expected in ((data.get("total"), len(rows)), (counts.get("for_person"), len(rows)),
                            (data.get("on_you"), sum(row["on_you"] for row in rows))):
        if type(value) is not int or value != expected:
            raise IncompleteInbox("Inconsistent personal inbox counts.")


def read_inbox(host, *, factory, workflow=None, retry=True):
    """Only this read can repeat. Never substitute a cached result for current authority."""
    scope = {"factory": factory, "view": "person"}
    if workflow is not None:
        scope["workflow"] = workflow
    for attempt in range(2):
        try:
            data = host.tool("needs_you", **scope)
            verify_inbox(data, factory, workflow)
            return data
        except (ConnectorInterrupted, IncompleteInbox, OSError) as error:
            if not retry or attempt:
                raise IncompleteInbox("Inbox unverified. Check the connection and read needs_you again.") from error
            time.sleep(1)


def personal_items(needs):
    if not isinstance(needs, dict):
        return None
    rows = needs.get("items") if needs.get("view") == "person" else needs.get("for_person")
    return rows if isinstance(rows, list) else None


def story_link(card, scope):
    # Only link to this exact card on this workflow. Never use a supplied redirect or action URL.
    workflow = re.fullmatch(r"wf([1-9][0-9]*)", scope["workflow"])
    story = card["story"]
    link = None
    if workflow and IDENT.fullmatch(scope["factory"]) and IDENT.fullmatch(story):
        expected = (f"https://app.codebook.work/factories/{scope['factory']}/board"
                    f"?card={story}&board={workflow[1]}")
        if card.get("url") == expected:
            link = expected
    return link


def retry_notice(item, scope):
    """Render the current CodeBook limit message, never the supervisor's own retry limit."""
    card = item["story"]
    station = item.get("station")
    if not isinstance(station, str) or not re.fullmatch(r"[\w -]{1,60}", station):
        station = ""
    why = item.get("why")
    match = re.fullmatch(r'"' + re.escape(station) + r'" has worked this story (once|([1-9][0-9]{0,5}) times), '
                         r'the most it may before a person decides\.(?: Nothing more is tried until they do\.)?',
                         why if isinstance(why, str) else "")
    count = int(match[2] or 1) if match else None
    label = f" {station}" if station else ""
    limit = (f"its {count} permitted{label} attempt{'s' if count != 1 else ''}" if count
             else f"all permitted{label} attempts")
    ref = card.get("reference")
    title = f"story {ref}" if isinstance(ref, str) and re.fullmatch(r"#[1-9][0-9]*", ref) else "story"
    link = story_link(card, scope)
    subject = f"[Open {title}]({link})" if link else f"Review {title} in CodeBook."
    return {"question": f"The factory exhausted {limit} and is waiting for your approval to retry. {subject}",
            "retry": {"attempts": count, "story_url": link}}


def changed_questions(previous, current):
    # Older records can lack the redundant top-level answer_args.
    fields = ("question", "answer", "proposed_action", "review", "retry_link")
    return [row for key, row in current.items() if any(previous.get(key, {}).get(f) != row.get(f) for f in fields)]


def notify_changes(notify, changes):
    # Keep card URLs, station names and owner questions off the lock screen.
    if len(changes) == 1 and "retry" in changes[0]:
        count = changes[0]["retry"]["attempts"]
        attempts = f"{count} permitted attempt{'s' if count != 1 else ''}" if count else "all permitted attempts"
        notify(f"The factory exhausted {attempts}. Open your manager chat for the story link and retry approval.")
    else:
        notify()


def followed(row, stories):
    """Whether a run is of one of these stories. A parallel check runs on a card of its own; check_of names its story."""
    split = row.get("check_of") if isinstance(row.get("check_of"), dict) else {}
    return any(name in stories for name in (row.get("story"), row.get("reference"), split.get("story"), split.get("reference")) if name)


def owns_story(card, owned, manage_ready):
    story = card.get("story") if isinstance(card, dict) else None
    return isinstance(story, str) and STORY.fullmatch(story) and (manage_ready or followed(card, owned))


def declined(item):
    """An owner question already answered no (or deferred) is never surfaced or retried again."""
    return (item.get("approved") is False or item.get("approve") is False
            or item.get("status") in ("declined", "deferred", "answered", "resolved"))


def owner_question(item, question, arguments, **fields):
    """The one record for an owner question: what to ask, and the answer_question call that carries their words."""
    record = {**fields, "question": question, "answer": {"tool": "answer_question", "arguments": arguments}}
    action = item.get("proposed_action")
    if isinstance(action, dict) and isinstance(action.get("tool"), str) and isinstance(action.get("args"), dict):
        record["proposed_action"] = {"tool": action["tool"], "args": action["args"]}
    return record


def development_route(config, brief):
    """The checkout of the factory's one repository. A host assignment never authorizes an unrelated checkout."""
    repositories = brief.get("repositories") or []
    if len(repositories) != 1:
        return None, "The factory has no repository CodeBook can use."
    repo = str(repositories[0].get("name") or "").lower()
    # The brief says on which server it is: github.com, a GitHub Enterprise server or GitLab.
    address = str(repositories[0].get("url") or "").lower().removesuffix(".git")
    if (repositories[0].get("writable") is not True or not REPOSITORY.fullmatch(repo)
            or not re.fullmatch(r"https://[a-z0-9.-]+(?::[0-9]+)?/" + re.escape(repo), address)):
        return None, "The factory's repository is unavailable for writes in this workflow."
    route = config.get("development_routes", {}).get(repo)
    if not route:
        return None, f"Configure a Development route for {repo} or hand this run to an eligible host."
    route = {**route, "address": address}
    binding = config.get("git_pairings", {}).get(repo)
    if binding:
        route["git_pairing"] = binding
        try:
            paired_git.match_binding(route, binding, brief)
        except paired_git.Unavailable as error:
            return route, str(error)
    return route, None


# Run through command/exec inside the exact worker permissions. Print only an exit code.
GIT_PROBE = r"""
set -eu
root=$(pwd -P)
top=$(git rev-parse --show-toplevel) || exit 2
test "$(cd "$top" && pwd -P)" = "$root" || exit 2
common=$(git rev-parse --path-format=absolute --git-common-dir) || exit 2
gitdir=$(cd "$common" && pwd -P) || exit 2
case "$gitdir/" in "$root/"*) ;; *) exit 2 ;; esac
origin=$(git remote get-url origin | tr '[:upper:]' '[:lower:]') || exit 2
case "$origin" in "$1"|"$1.git") ;; *) exit 2 ;; esac
# A fetch of a cached head may never write the object store. Check its real path, too.
for dir in "$root" "$gitdir" "$gitdir/objects" "$gitdir/objects/pack" "$gitdir/refs/heads" "$gitdir/refs/remotes/origin" "$gitdir/worktrees"; do
    # Origin refs and worktree administration may legitimately be created for the first time below.
    test -d "$dir" || continue
    physical=$(cd "$dir" && pwd -P) || exit 3
    case "$physical/" in "$root/"*) ;; *) exit 2 ;; esac
    tmp=$(mktemp "$dir/.codebook-preflight-XXXXXXXX") || exit 3
    rm -f "$tmp" || exit 3
done
scratch=$(mktemp -d "$root/.codebook-preflight-XXXXXXXX") || exit 3
name=${scratch##*/}
name=${name#.}
branch="codebook/$name"
tracked="refs/remotes/origin/$name"
localref="refs/heads/$branch"
if git show-ref --verify --quiet "$tracked" || git show-ref --verify --quiet "$localref"; then
    rmdir "$scratch"
    exit 3
fi
commit=
cleanup() {
    result=$?
    trap - EXIT
    if test -e "$scratch/tree/.git"; then
        git -c core.hooksPath=/dev/null worktree remove --force "$scratch/tree" >/dev/null 2>&1 || result=3
    fi
    # Remove only the private refs at the object fetched by this invocation.
    if test -n "$commit"; then
        if git show-ref --verify --quiet "$localref"; then
            git update-ref -d "$localref" "$commit" >/dev/null 2>&1 || result=3
        fi
        git update-ref -d "$tracked" "$commit" >/dev/null 2>&1 || result=3
    fi
    rmdir "$scratch" || result=3
    exit "$result"
}
trap cleanup EXIT
trap 'exit 3' HUP INT TERM
# Perform the worker's actual fetch. The isolated clone retains the fetched state for its worker.
if test "$2" = paired; then
    commit=$(git rev-parse --verify 'HEAD^{commit}') || exit 3
elif ! diagnostic=$(git fetch --no-tags --no-recurse-submodules origin 2>&1); then
    case "$diagnostic" in
        *"FETCH_HEAD"*|*"cannot lock ref"*|*"unable to update"*|*"repository database"*|*"insufficient permission"*|*"unable to create temporary file"*|*"unable to write"*|*"cannot store"*) exit 3 ;;
        *uthenticat*|*"could not read Username"*|*"could not read Password"*|*"terminal prompts disabled"*|*eychain*|*securityd*|*"epository not found"*|*"ccess denied"*) exit 5 ;;
        *) exit 4 ;;
    esac
else
    commit=$(git rev-parse --verify 'FETCH_HEAD^{commit}') || exit 3
fi
# Even an up-to-date origin must permit a tracking-ref write for new work.
git update-ref "$tracked" "$commit" "" || exit 3
# Use Git's own branch, reflog, and worktree registration paths for the factory branch namespace.
git -c core.hooksPath=/dev/null worktree add --quiet --no-checkout -b "$branch" "$scratch/tree" "$commit" || exit 3
"""


def preflight(host, route, scope=None):
    # Both the command sandbox and subsequent worker use this process's approved overlay and named permissions.
    def enabled(method, params, field, identifier, flag):
        while True:
            page = host.call(method, params)
            if any(row.get(field) == identifier and row.get(flag) is True for row in page["data"]):
                return True
            cursor = page.get("nextCursor")
            if not cursor or cursor == params.get("cursor"):
                return False
            params = {**params, "cursor": cursor}
    if not enabled("experimentalFeature/list", {}, "name", "network_proxy", "enabled"):
        raise Hold("Codex has not enabled the network proxy for this Development host.")
    if not enabled("permissionProfile/list", {"cwd": route["checkout"]}, "id", route["permissions"], "allowed"):
        raise Hold("Codex does not allow the selected Development permissions profile.")
    binding = route.get("git_pairing")
    if binding:
        protected = [Path(__file__).resolve().parent, Path(scope["state_directory"]).resolve()]
        writable = [Path(scope["cwd"]).resolve(), *[Path(r["checkout"]).resolve() for r in scope["development_routes"].values()]]
        if any(p == root or root in p.parents for root in writable for p in protected):
            raise Hold("Run the installed supervisor and keep its state outside the worker workspace and configured clones.")
        public = paired_git.device("public", scope, route)
        paired_git.require(paired_git.public_fields(route, public) == binding, "The operator's protected clone key differs.")
        paired_git.isolated_key(host, scope, route)
        host.paired_isolated = True
    result = host.call("command/exec", {"command": ["/bin/sh", "-c", GIT_PROBE, "codebook-git-probe", route["address"],
                                                   "paired" if binding else "direct"],
                      "cwd": route["checkout"], "permissionProfile": route["permissions"], "timeoutMs": 15000,
                      "outputBytesCap": 256, "env": {"GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never"}})
    code = result.get("exitCode")
    if code != 0:
        reasons = {2: "The isolated clone or its HTTPS origin does not match the assigned repository.",
                   3: "The selected profile cannot write the isolated checkout, Git object store, FETCH_HEAD, branch, remote-tracking ref or worktree metadata.",
                   4: "The selected profile cannot reach the assigned HTTPS Git remote.",
                   5: "Git authentication or private repository access failed. Use an approved repository-scoped credential or another eligible host."}
        raise Hold(reasons.get(code, "The sandboxed Development capability check did not pass."))


COMPUTER_FILE = "~/.codebook/your-computer.json"
RUNS_DEFAULT, RUNS_MAX = 3, 8


def local_computer():
    """What the person keeps for CodeBook on this computer only (the CodeBook plugin's hooks/computer/local.ts writes it)."""
    path = Path(os.environ.get("CODEBOOK_COMPUTER_FILE") or COMPUTER_FILE).expanduser()
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def local_runs_at_once(factory, name=None):
    """Runs at once on this computer in one factory: 1-8, 3 unless the person changed it (/factory computer)."""
    factories = local_computer().get("factories")
    factories = factories if isinstance(factories, dict) else {}
    entry = factories.get(factory)
    if not isinstance(entry, dict) and isinstance(name, str):
        entry = next((one for one in factories.values() if isinstance(one, dict)
                      and str(one.get("name") or "").lower() == name.lower()), None)
    count = (entry or {}).get("runs_at_once")
    return count if type(count) is int and 1 <= count <= RUNS_MAX else RUNS_DEFAULT


def eligible(host, config, adopted, only=None, statuses=None, access=None, on_brief=None):
    scope = {k: config[k] for k in ("factory", "workflow")}
    if statuses is None:
        statuses = {}
    allowed = set(config["stories"]) | set(adopted)
    brief = host.tool("factory_guide", **scope)
    if (brief.get("factory", {}).get("factory") != scope["factory"]
            or brief.get("workflow", {}).get("workflow") != scope["workflow"]
            or brief.get("you", {}).get("may_run_here") is not True):
        return [], "The signed-in person cannot run this workflow locally."
    if on_brief is not None:
        on_brief(brief)
    if not allowed and not config["manage_ready"]:
        return [], "Observing only; assign a story or opt into manager-ready drawer work."
    snapshot = host.tool("factory_operations", factory=scope["factory"])["snapshot"]
    control = snapshot["control"]
    if control["paused"]:
        return [], "The factory is paused."
    # Runs at once on this computer: the person's own number, kept by the CodeBook plugin on this computer
    # (~/.codebook/your-computer.json); CodeBook no longer counts them. A run held here counts against it.
    work = host.tool("list_my_work", factory=scope["factory"])["work"]
    limit = local_runs_at_once(scope["factory"], (brief.get("factory") or {}).get("name"))
    working = sum(1 for row in work if row.get("where") == "here" and (row.get("claimed_by_you") is True or (
        row.get("claimed") is True and row.get("claimed_by_you") is None))
        and (row.get("factory") or {}).get("factory") == scope["factory"])
    if working >= limit:
        return [], "The local worker capacity is full."
    if access is not None:
        access["may_work"] = True
    candidates = []
    for row in work:
        if not followed(row, allowed) and not config["manage_ready"]:
            continue
        if (row.get("where") != "here" or row.get("claimed") is not False
                or row.get("factory", {}).get("factory") != scope["factory"]
                or row.get("workflow", {}).get("workflow") != scope["workflow"]):
            continue
        run = row.get("run")
        if type(run) is int and run > 0:
            candidates.append((validated(row["story"]), run, None, None))
    name = brief["workflow"]["name"]
    page = brief.get("backlog") or {}
    offset = 0
    while True:
        for row in page.get("stories", []):
            proposal = row.get("proposal") or {}
            if (config["manage_ready"] and row.get("ready") is True and row.get("workflow") == name
                    and isinstance(proposal.get("proposal"), str) and IDENT.fullmatch(proposal["proposal"])
                    and type(proposal.get("item")) is int and proposal["item"] > 0):
                action = 'confirm_stories { proposal: "%s", stories: [%d] }' % (proposal["proposal"], proposal["item"])
                if row.get("start_with") == action:
                    candidates.append((validated(row["story"]), 0, proposal["proposal"], proposal["item"]))
        following = page.get("next_offset")
        if following is None:
            break
        if type(following) is not int or following <= offset:
            raise Hold("CodeBook returned a repeated readiness page.")
        offset = following
        page = host.tool("factory_guide", **scope, backlog_offset=offset)["backlog"]
    ready = []
    for story, run, proposal, item in dict.fromkeys(candidates):
        if only and (story, proposal, item) != (only["story"], only["proposal"], only["item"]):
            continue
        status = scoped_story_status(host, scope, story, statuses)
        if status is None or not hosted_here(status):
            continue
        waiting = status.get("waiting") or {}
        if run:
            current = status.get("run") or {}
            if (status.get("finished") or status.get("in_backlog") or status.get("question")
                    or current.get("run") != run or current.get("finished_at")
                    or waiting.get("on") != "runner" or waiting.get("run") != run or waiting.get("on_you") is not True
                    or waiting.get("claimed") is not False):
                continue
        elif not status.get("in_backlog") or status.get("run"):
            continue
        key = f"{story}:{run}" if run else f"{story}:{proposal}:{item}"
        candidate = {"key": key, "story": story, "run": run, "proposal": proposal, "item": item}
        if run:
            station = status.get("station") or {}
            worker = station.get("worker") or {}
            if worker.get("type") != "agent":
                continue
            for field, label in (("station", station.get("name")), ("agent", worker.get("name"))):
                candidate[field] = label if isinstance(label, str) and re.fullmatch(r"[A-Za-z][A-Za-z0-9 ._-]{0,47}", label) else field
            uri = urlsplit(status.get("url") or "")
            board = parse_qs(uri.query).get("board", [""])[0]
            if (uri.scheme == "https" and uri.netloc == "app.codebook.work"
                    and uri.path == "/factories/" + config["factory"] + "/board"
                    and parse_qs(uri.query).get("card") == [story] and board.isascii() and board.isdecimal()):
                candidate["url"] = "https://app.codebook.work" + uri.path + "?card=" + story + "&board=" + board
        if candidate.get("station") == "Development":
            route, problem = development_route(config, brief)
            candidate.update(development=True, route=route, capability_problem=problem)
        ready.append(candidate)
    return ready, "Waiting for fresh eligible local work in this scope."


def marker(key):
    return "[CodeBook local wake " + key + "]"


def prompt(scope, item, receipt=None):
    route = item.get("route") or {}
    paired = bool(route.get("git_pairing"))
    routing = ""
    if paired:
        routing = ("The supervisor has verified the paired clone for " + route["repository"] +
                   ". Create your per-run worktree on a local base inside this clone, declare its exact branch and path "
                   "to CodeBook, then call factory_git_fetch. Use the fetched origin refs for your base. "
                   "Publish only the declared feature branch with factory_git_push. These tools take no arguments. ")
    elif route:
        routing = ("Your current directory is the isolated clone for " + route["repository"] +
                   ". The supervisor just ran git fetch --no-tags --no-recurse-submodules origin in this profile. Use the fetched refs, "
                   "create a per-run worktree within this clone and leave its checked-out branch in place. ")
    from station_host import station_guidance
    routing += station_guidance(receipt)
    return (f"{marker(item['key'])}\nYou are the independently assigned {item['agent']} station worker at "
            f"{item['station']}. Your only assignment is CodeBook run {item['run']} on story {item['story']}, "
            f"factory {scope['factory']}, workflow {scope['workflow']}. "
            + (f"Card: {item['url']}. " if item.get("url") else "") +
            routing + "This worker already holds the station lease. Use the attached CodeBook claim receipt, frozen brief "
            "and exact fence, heartbeating during work. Start with the server PR records and investigate only actual gaps, "
            "and finish using complete_work with your valid fence. Follow brief.factory_decisions and the live server response. "
            "For each posted inline PR finding use run_note with the brief's review comment fields and confirm the TokenFox receipt in story_status. "
            'When decided_by: "manager", route to the manager. A confirmed request_person wait for either audience ends the claim. Stop that run and claim afresh after the answer when eligible. '
            'Use the true reserved reason (e.g. spending). '
            'An asked: false can be a duplicate. For an ambiguous or lost result read story_status for this story '
            'and match its run/question to needs_you for this factory before retrying or surfacing it. '
            "Only a confirmed personal wait goes to that person. "
            "When the brief supports a draft_publication_blocked blocker and publishing a pushed branch is blocked, "
            "return complete_work with outcome blocked and that blocker with the full pushed head_sha. "
            'Preserve the confirmed personal approval or question, and continue independent work. '
            "If a call answers OWNER_APPROVAL_REQUIRED, CodeBook has written the owner's question: report the story, "
            "its question id and proposed_action for the interactive manager, who presents this existing ask_person question in chat and passes "
            "their exact words to answer_question. Never answer for the owner and never repeat a declined call. "
            "Respect the approved scope and human gates. "
            "Inspect governance on claim, declare_work and heartbeat_work. Absent or not_asked governance approves nothing. Tell the manager about changed rules, "
            "recheck actual paths before publication and stop a blocked publication. "
            "Work one task at a time. Reproduce the failure first, then rerun the same check with a control. "
            "Before creating files save a run_note with run and fence, one line per file in the form "
            "New file: relative/path | Why this needs its own file. Wait for the comment receipt. "
            "After declare_work, write your plan as tasks with run_tasks (3-8 short steps). "
            "Use your run and fence, the full plan and batched done updates by ID or exact title. Reuse unchanged titles on retry. "
            "Leave other authors' tasks untouched. These are your steps, not acceptance criteria or proof. "
            "In those calls use describe [{task, description}] for requirements and checks, status [{task, status: 'inprogress'}] "
            "for the active step and note [{task, text}] for findings. Send only plan and done when these fields are unsupported, "
            "never on a lease or permission refusal. Read back uncertain writes before retrying. "
            "Finish or drop remaining steps before reporting. Check available tools first and when run_tasks is absent carry on without it. "
            "Use the assigned execution skill for each acceptance criterion, with a throwaway database and never production. "
            "Tell the manager through complete_work what you tested and what remains unverified. "
            "Project knowledge is CodeBook's: start from the frozen brief and make no knowledge call when it answers. "
            "For one missing fact, read one authorized reference by its handle with retrieve_run_knowledge in pages of "
            "at most 8192 bytes, stop when it is answered and cite only the version you read. The brief's memory lists "
            "what this factory has learned: read one with factory_memory when its title fits your work. When it has skills, they "
            "say how to use the factory's plugins: open the one for an app before you use that app. They give no permission. When this run taught "
            "you something the next agent should know, call suggest_memory before you complete it. When a knowledge tool is "
            "absent, name it, record what you learned with run_note and continue. MadeBook supplies only configured policy and approvals, TokenFox "
            "measures, and Manager memory is not worker guidance. "
            "When the brief has feature_flags, follow its steps in order, starting before you write the change: when flagbook.json is missing "
            "first download FlagBook's SDK as add_sdk says and keep its files as they are, never write your own (a refused download is a "
            "blocked run). Look for a flag to use again with find_flags, else make one with create_flag, write the if/else with its key, test "
            "it on and off, and send every place that asks it with save_flag_code. For a change nobody can notice give no_flag_because "
            "to complete_work. A pass refused with FEATURE_FLAG recorded nothing: do what it says and finish again. "
            "When the brief says the factory sends its runs to TokenFox, report each inline pull request comment you post "
            "with run_note as the brief says: the finding as text, with the comment's pull_request_url, comment_url, path and line. "
            "For a factory publication, give the manager the run, frozen brief.card key, reference and risk.level "
            "(or missing), and matching factory_publications receipt. Only the manager answers MadeBook story risk requests. "
            "Never send the full brief, a fence or credentials in the handoff. "
            "After complete_work, read story_status and report that run's evalbook_trace line (its station in stations); "
            "never ask the person to look at TokenFox to confirm it. "
            "Do not run another station or manager, self-QA, merge or change settings.")


def exact_confirmation(result, target):
    created = result.get("created")
    if ((result.get("proposal") or {}).get("proposal") != target["proposal"]
            or not isinstance(created, list) or len(created) != 1):
        return False
    row = created[0]
    return (isinstance(row, dict) and row.get("story") == target["story"] and row.get("item") == target["item"]
            and row.get("run_location") == "here" and row.get("from_backlog") is True and row.get("moved_by_hand") is False)


def run_holds(state):
    # Older checkpoints attached their holds to individual lease generations.
    if "run_holds" not in state:
        held = {}
        for key, entry in state.get("notices", {}).items():
            since = entry.get("operator_hold")
            if since:
                run = key.partition(":expiry:")[0]
                held[run] = max(since, held.get(run, 0))
        state["run_holds"] = held
    return state["run_holds"]


def station_run_ended(run):
    finished_at = run.get("finished_at")
    return (isinstance(finished_at, str) and bool(finished_at)
            and run.get("state") in ("passed", "failed", "blocked", "cancelled", "superseded", "sent_back"))


def operator_hold_ended(status, held):
    current = status.get("run")
    if current is not None:
        if not isinstance(current, dict) or type(current.get("run")) is not int:
            return False
        if current["run"] == held:
            return station_run_ended(current)
    waiting = status.get("waiting")
    if waiting is not None and (not isinstance(waiting, dict) or waiting.get("run") == held):
        return False
    if current is not None and current["run"] > held:
        return True
    if current is None and waiting is None and status.get("finished") in ("done", "dropped"):
        return True
    # The current station can have no run while a previous station records the exact run's end.
    stations = status.get("stations")
    if not isinstance(stations, list):
        return False
    exact = [run for run in stations if isinstance(run, dict) and type(run.get("run")) is int and run["run"] == held]
    return bool(exact) and all(station_run_ended(run) for run in exact)


def notify_manager_question(message="Your Factory manager has a question for you. Continue your connected Codex or ChatGPT manager chat to see it."):
    if sys.platform == "darwin":
        command = ["osascript", "-e", 'on run argv', "-e", 'display notification (item 1 of argv) with title "CodeBook"',
                   "-e", 'end run', "--", message]
    elif sys.platform.startswith("linux"):
        command = ["notify-send", "CodeBook", message]
    else:
        return
    try:
        subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, timeout=3, check=False)
    except (OSError, subprocess.TimeoutExpired):
        pass  # A headless host still delivers the question through manager status.


def plugin_version():
    try:
        return read(Path(__file__).resolve().parents[1] / ".codex-plugin/plugin.json", {}).get("version")
    except (ValueError, OSError):
        return None


def health(state, installed):
    pending = list(state.get("usage_pending", {}).values())
    unavailable = sum(bool(entry.get("unavailable")) for entry in pending)
    version = state.get("manager_version")
    return {"manager_version": version, "installed_version": installed,
            "version_match": version == installed if version and installed else None,
            "observation": state.get("observation"), "last_read": state.get("last_read"),
            "inbox": state.get("inbox", "unverified"), "inbox_last_success": state.get("inbox_last_success"),
            "pending_decisions": len(state.get("settings_questions", {})),
            "usage_waiting": len(pending) - unavailable, "usage_unavailable": unavailable}


class Manager:
    def __init__(self, folder, config, host, notify_question=None):
        self.folder, self.config, self.host = folder, config, host
        self.notify_question = notify_question
        self.state = read(folder / "status.json", {"cursor": 0, "notices": {}})
        self.state["manager_version"] = plugin_version()
        self.state.setdefault("adopted", [])
        self.state.setdefault("lease_events", {})
        self.state.setdefault("workers", {})
        self.state.setdefault("settings_questions", {})
        self.state["inbox"] = "unverified"
        self.next_settings_read = 0
        self.holds = run_holds(self.state)
        # Preserve trial receipts and uncertain operations from older installations.
        # They apply to the original worker only. A gross total never gates own-plan dispatch.
        if "budget_stop" in self.state or "budget_turns" in self.state:
            trial = self.state["previous_token_trial"] = {
                "stop": self.state.pop("budget_stop", None), "turns": self.state.pop("budget_turns", {})}
            for turns in trial["turns"].values():
                for meter in turns.values():
                    if meter.get("pending") and meter.get("wake"):
                        self.holds.setdefault(meter["wake"].partition(":expiry:")[0], time.time_ns())
        self.refresh_interaction()
        self.next_hold_read = 0
        self.last_held_story = ""
        self.state.update(pid=os.getpid(), phase="starting", observation="connecting")
        self.last_scan = 0
        self.immediate = False
        self.supports_approval_questions = False
        self.worker = None
        self.development_hosts = {}
        self.usage_thread = None
        self.usage_results = queue.Queue()
        self.capability_holds = self.state.setdefault("development_holds", {})

        # A dead app server may leave its last turn without a terminal event.
        # These threads were created under the supervisor owner lock and never
        # shared. Replay only the exact station pointers persisted before exit.
        self.recover_usage()

    def recover_usage(self):
        workers = [*self.state["workers"].values(), self.state.get("active") or {}]
        for worker in workers:
            if (worker.get("native_usage_version") == 1 and worker.get("agent_monitoring") is True
                    and worker.get("native_fence") and worker.get("turn") and worker.get("thread")):
                self.queue_usage(worker, {"id": worker["turn"]})

    def refresh_interaction(self):
        self.state["interaction_required"] = bool(self.holds or self.state["settings_questions"]
                                                  or self.state.get("inbox_failures", 0) >= 2)

    def observe_settings_questions(self, needs=None):
        """Hand current, chat-delivered questions to the interactive manager without answering them."""
        now = time.monotonic()
        if needs is None and now < self.next_settings_read:
            return
        scope = {k: self.config[k] for k in ("factory", "workflow")}
        try:
            # Include factory-wide decisions. Do not block live workers on a second long RPC.
            if needs is None:
                needs = read_inbox(self.host, factory=scope["factory"], retry=False)
            rows = personal_items(needs)
            if rows is None:
                raise IncompleteInbox("Missing personal inbox.")
        except (Hold, OSError) as error:
            self.next_settings_read = time.monotonic() + INTERVAL
            self.state["inbox"] = "unavailable" if isinstance(error, IncompleteInbox) else "refused"
            failures = self.state.get("inbox_failures", 0) + 1
            self.state["inbox_failures"] = failures
            self.refresh_interaction()
            self.record("Inbox unverified. Keeping the last confirmed questions until the next read.")
            if failures == 2 and self.notify_question:
                self.notify_question("CodeBook cannot check for questions. Check the connection in your manager chat.")
            return
        self.next_settings_read = now + RECONCILE
        self.state.update(inbox="current", inbox_last_success=int(time.time()), inbox_failures=0)
        questions = self.scoped_questions(self.host, scope, rows, set(self.config["stories"]) | set(self.state["adopted"]),
                                          self.config["manage_ready"])
        new_question = changed_questions(self.state["settings_questions"], questions)
        self.state["settings_questions"] = questions
        self.refresh_interaction()
        if new_question and self.notify_question:
            self.record("The Factory manager has a question for you.")
            watcher = self.folder / "questions"
            if not watcher.is_dir() or not running(watcher) or read(watcher / "status.json", {}).get("phase") != "watching":
                notify_changes(self.notify_question, new_question)

    @staticmethod
    def scoped_questions(host, scope, rows, owned, manage_ready):
        questions, statuses = {}, {}
        for item in rows:
            if (not isinstance(item, dict) or not isinstance(item.get("factory"), dict)
                    or item["factory"].get("factory") != scope["factory"] or item.get("on_you") is not True
                    or item.get("delivery") != "chat"):
                continue
            first = item.get("story") or {}
            workflow = item.get("workflow")
            same_workflow = isinstance(workflow, dict) and workflow.get("workflow") == scope["workflow"]
            if not isinstance(first, dict):
                continue
            story = first.get("story")
            story_in_scope = same_workflow and owns_story(first, owned, manage_ready)
            answers = item.get("answer_with") or []
            kind, run = item.get("kind"), item.get("run")
            binding = item.get("answer_args")
            if binding is not None:
                # Current needs_you binds a factory question to its factory, never a synthetic story.
                # A malformed binding must not fall through to the legacy unbound path.
                if not isinstance(binding, dict) or binding.get("kind") not in ("run", "escalation"):
                    continue
                question_id, question = item.get("question_id"), item.get("question")
                question_kind = binding["kind"]
                if (item.get("for") != "person" or type(question_id) is not int or question_id <= 0
                        or type(binding.get("question")) is not int or not isinstance(question, str)
                        or not question.strip() or declined(item)):
                    continue
                if item.get("story") is None:
                    if (kind == "question" and run is None and (workflow is None or same_workflow)
                            and binding == {"kind": "escalation", "factory": scope["factory"], "question": question_id}):
                        key = f"question:{scope['factory']}:escalation:{question_id}"
                        questions[key] = owner_question(item, question, binding, question_id=question_id, answer_args=binding)
                    continue
                if (story_in_scope and binding == {"kind": question_kind, "story": story, "question": question_id}
                        and (type(run) is int and run == question_id if question_kind == "run" else run is None)):
                    key = f"question:{story}:{question_kind}:{question_id}"
                    questions[key] = owner_question(item, question, binding, story=story, question_id=question_id,
                                                    answer_args=binding)
                    proposal = questions[key].get("proposed_action") or {}
                    args = proposal.get("args") or {}
                    if (question_kind == "escalation" and proposal.get("tool") == "start_card"
                            and all(args.get(k) == v for k, v in {**scope, "story": story}.items())):
                        link = story_link(first, scope)
                        if link:
                            questions[key]["retry_link"] = f'[Open story]({link}) and choose **Yes** under **Question for you** to retry.'
                    if item.get("situation") == "manager_blocker":
                        questions[key]["situation"] = "manager_blocker"
                continue
            blocked = kind == "blocked" and item.get("reserved") in ("spending", "person_approval") and (
                item.get("failure_code") in ("budget", "crew_budget") or str(item.get("failure_code", "")).startswith("governance_"))
            retry = (kind == "blocked" and item.get("failure_code") == "retries_exhausted"
                     and item.get("for") == "person" and item.get("reserved") == "person_approval")
            if kind == "person" or blocked or retry:
                if declined(item) or not isinstance(answers, list):
                    continue
                actions = ("start_card", "move_card") if blocked or retry else ("approve_station", "send_back")
                if story_in_scope and type(run) is int and run > 0 and any(action in answers for action in actions):
                    question = (item.get("why") or "Which next action do you authorize?") if blocked else (
                        f"How should {first.get('reference') or story} proceed at {item.get('station') or 'this station'}?")
                    notice = retry_notice(item, scope) if retry else {"question": question}
                    key = "station" if kind == "person" else "blocked"
                    questions[f"{key}:{story}:{run}"] = {"story": story, "run": run, **notice,
                        "review": {"tool": "story_status", "arguments": {**scope, "story": story, "limit": 1}}}
                continue
            if kind != "question":
                continue
            # One path for every owner question (CodeBook's ask_person): the interactive manager asks it in chat and
            # passes the owner's exact words to answer_question; a yes runs its proposed_action as the owner.
            question_id, question = item.get("question_id"), item.get("question")
            if (not isinstance(answers, list) or "answer_question" not in answers or type(question_id) is not int
                    or question_id <= 0 or not isinstance(question, str) or not question.strip() or declined(item)):
                continue
            if first:
                if story_in_scope and isinstance(story, str) and story and (
                        item.get("for") == "person" or (item.get("for") is None and item.get("reserved"))):
                    questions[f"question:{story}:{question_id}"] = owner_question(
                        item, question, {"story": story, "kind": "escalation", "question": question_id},
                        story=story, question_id=question_id)
            elif workflow is None or same_workflow:
                # A factory-wide question (a setting, the factory's own limit) is the owner's whoever's stories these are.
                questions[f"question:{scope['factory']}:escalation:{question_id}"] = owner_question(
                    item, question, {"factory": scope["factory"], "kind": "escalation", "question": question_id},
                    question_id=question_id)
        return questions

    def record(self, reason):
        self.state["reason"] = reason
        save(self.folder / "status.json", self.state)

    @staticmethod
    def route_key(route):
        return (route["repository"], route.get("address"), route["checkout"], route["permissions"], route.get("config_profile"), route.get("revision"),
                (route.get("git_pairing") or {}).get("fingerprint"))

    def host_for(self, route):
        if not route:
            return self.host
        key = self.route_key(route)
        process = getattr(self.development_hosts.get(key), "proc", None)
        if process and process.poll() is not None:
            del self.development_hosts[key]
        if key not in self.development_hosts:
            host = Host(route["checkout"], development=route)
            try:
                host.open(route["checkout"], observe=False)
            except Exception:
                host.close()
                raise
            self.development_hosts[key] = host
        return self.development_hosts[key]

    def worker_thread(self, previous=None, route=None):
        host = self.host_for(route)
        if previous and previous == self.worker:
            return previous
        params = {"cwd": route["checkout"] if route else self.config["cwd"],
                  "approvalPolicy": "on-request", "modelProvider": "openai"}
        if route:
            params.update(permissions=route["permissions"], runtimeWorkspaceRoots=[route["checkout"]])
        else:
            params["sandbox"] = "workspace-write"
        if previous:
            info = host.call("thread/resume", {**params, "threadId": previous})
        else:
            if route and route.get("git_pairing"):
                params["dynamicTools"] = [{"type": "function", "name": name, "description": desc,
                                           "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False}}
                                          for name, desc in paired_git.TOOLS.items() if name != "factory_git_claim"]
            # Compact only this station thread; global account and model selection remain the operator's.
            params["config"] = {"model_auto_compact_token_limit": 64000}
            info = host.call("thread/start", {**params, "allowProviderModelFallback": False})
        self.worker = self.state["thread"] = info["thread"]["id"]
        self.record("Connected to the independent station worker thread.")
        return self.worker

    def approvals(self):
        sessions = {**self.state["workers"]}
        active = self.state.get("active")
        if active:
            sessions[active["key"]] = active
        for host_key, host in [(None, self.host), *self.development_hosts.items()]:
            if not host or not host.approval_threads:
                continue
            assigned = {}
            for key, details in sessions.items():
                route = details.get("route") or (details.get("item") or {}).get("route")
                if (self.route_key(route) if route else None) == host_key:
                    assigned[key] = details.get("thread")
            for thread in host.approval_threads:
                for key, worker_thread in assigned.items():
                    if worker_thread == thread or (thread is None and len(assigned) == 1):
                        self.hold_for_operator(key)
            host.approval_threads.clear()

    def handle_failure(self, error, failures):
        self.state["phase"] = "held"
        reason = str(error) if isinstance(error, Hold) else "Local host or CodeBook response unavailable (" + type(error).__name__ + ")."
        # The observer shares its app server with non-Development workers.
        # Closing it (and all the isolated Development hosts) here used to
        # abort unrelated turns, leaving live leases until they expired.
        live = self.state.get("workers") or (self.state.get("active") or {}).get("turn")
        if isinstance(error, (ConnectorInterrupted, MonitorReadFailed)) and live:
            self.approvals()
            self.last_scan = 0
            self.record(reason + " Keeping station workers running while monitoring reconnects.")
            if isinstance(error, MonitorReadFailed):
                return INTERVAL
            return min(INTERVAL, 5 * 2**(failures-1))
        self.record(reason)
        self.close_host()
        return min(300, INTERVAL * 2**failures)

    def close_host(self):
        if self.host:
            try:
                # An interrupt or a failed final RPC can receive an approval before its reply.
                # Attribute the denial while this host and its worker-to-thread mapping still exist.
                self.approvals()
            finally:
                self.host.close()
                self.host = None
                for host in self.development_hosts.values():
                    host.close()
                self.development_hosts.clear()

    def queue_usage(self, worker, turn):
        # Keep recovery pointers in the existing private supervisor state. No transcript is copied.
        if worker.get("agent_monitoring") is not True or worker.get("usage_queued"):
            return
        target = worker.get("item") or worker
        thread = worker["thread"]
        trial = self.state.get("previous_token_trial", {}).get("turns", {})
        if trial.get(thread, {}).get(turn["id"], {}).get("settled"):
            return
        pending = self.state.setdefault("usage_pending", {})
        key = f"{thread}:{turn['id']}"
        if key in pending or (pending.get(thread) or {}).get("turn") == turn["id"]:
            return
        pending[key] = {
            "queued_at": int(time.time()),
            "run": target["run"], "thread": thread, "turn": turn["id"],
            "fence": worker.get("native_fence") or (worker.get("git") or {}).get("fence") or native_usage.completion_fence(turn, target["run"]),
        }

        if worker.get("native_usage_version") == 1:
            worker["usage_queued"] = True
            pending[key].update(native_usage_version=1, expires=worker.get("expires"))
        extended = worker.get("reporting_version") == 2
        decisions = []
        activity = pending[key]["activity"] = native_usage.station_activity(turn, extended, decisions)
        if extended:
            if decisions:
                pending[key]["reply_decisions"] = decisions
            pending[key]["reporting_v2"] = True
            switches = codex_usage.measurement_switches(worker.get("activity_measurements"))
            if switches and worker.get("native_usage_version") == 1:
                pending[key]["activity_measurements"] = switches
            if worker.get("activity_cost_source") is True:
                pending[key]["activity_cost_source"] = True
            host = self.development_hosts.get(self.route_key(target["route"])) if target.get("route") else self.host
            if getattr(host, "startup_lock", None):
                with host.startup_lock:
                    connections = host.startup.pop(thread, [])
                if connections:
                    activity["connections"] = connections


    def deliver_usage(self, entry):
        # Separate read-only observer transport. Slow disk, OAuth or network cannot hold a station.
        host = None
        try:
            host = Host(self.config["cwd"])
            host.open(self.config["cwd"])
            thread = entry["thread"]
            if not entry.get("fence"):
                turns = host.call("thread/turns/list", {"threadId": thread, "itemsView": "full", "limit": 3})
                turn = next((t for t in turns["data"] if t["id"] == entry["turn"]), {})
                entry["fence"] = native_usage.completion_fence(turn, entry["run"])
            if not entry.get("usage"):
                info = host.call("thread/read", {"threadId": thread, "includeTurns": False})["thread"]
                if info.get("id") == thread and not info.get("forkedFromId") and info.get("path"):
                    activity = dict(entry["activity"]) if entry.get("activity") is not None else None
                    def resolve_helper(child):
                        # Only locally spawned descendants in the supervisor's own working directory.
                        try:
                            metadata = host.call("thread/read", {"threadId": child, "includeTurns": False})["thread"]
                        except Hold:
                            return
                        home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex").resolve()
                        if metadata.get("id") == child and info.get("cwd") and metadata.get("path"):
                            path = codex_helpers.session_file(home, child, metadata["path"])
                            if path:
                                return path, lambda cwd: cwd == info["cwd"], command_receipts.markers(
                                    Path.home() / ".local/state/codebook/codex-usage", child)

                    entry["usage"] = native_usage.turn_usage(info["path"], thread, entry["turn"], activity,
                            entry.get("reporting_v2", False), entry.get("reply_decisions"),
                            attempt=entry if entry.get("native_usage_version") == 1 else None,
                            supports_cost=entry.get("activity_cost_source") is True, resolve_helper=resolve_helper)
                    if entry["usage"] is not None and activity is not None:
                        entry["activity"] = activity
            if not entry.get("fence") or entry.get("usage") is None:
                raise Hold("Final native usage or claim receipt unavailable.")
            extra = {"activity": entry["activity"]} if entry.get("activity") else {}
            if entry.get("native_usage_version") == 1:
                if not entry.get("measured_at") or not entry.get("activity"):
                    raise Hold("Missing confirmed station measurement.")
                extra["measured_at"] = entry["measured_at"]
            result = host.tool("report_native_usage", run=entry["run"], fence=entry["fence"], usage=entry["usage"], **extra)
            if result.get("recorded") is not True or result.get("run") != entry["run"]:
                raise Hold("Native usage delivery is awaiting a receipt.")
            entry["delivered"] = True
        except (Hold, OSError, KeyError, TypeError, ValueError):
            attempts = entry["attempts"] = entry.get("attempts", 0) + 1
            entry["next"] = int(time.time()) + min(3600, 30 * 2 ** min(attempts, 7))
            # An offline laptop can miss eight attempts in a few hours.
            # Keep retrying a fully measured, fenced run within the ingest window.
            complete = entry.get("usage") is not None and entry.get("fence")
            if attempts >= 8 and (not complete or entry.get("queued_at", 0) <= time.time() - 31 * 86400):
                entry["unavailable"] = True
                entry["reason"] = "No server receipt within retry window" if complete else "Missing native measurement or claim"
        finally:
            self.usage_results.put(entry)
            if host:
                host.close()

    def report_usage(self):
        pending = self.state.setdefault("usage_pending", {})
        # The worker queues exactly one answer before it exits. Consume it before
        # selecting a retry, even if it finishes between supervisor ticks.
        if self.usage_thread and self.usage_thread.is_alive():
            return
        try:
            answered = self.usage_results.get_nowait()
        except queue.Empty:
            pass
        else:
            key = f"{answered['thread']}:{answered['turn']}"
            if key not in pending:
                key = answered["thread"]  # Entries persisted before per-turn keys.
            existing = pending.get(key)
            matching = existing and (existing["turn"], existing["run"]) == (answered["turn"], answered["run"])
            if matching and answered.get("delivered"):
                # Count only a server-acknowledged receipt and persist its removal with the total.
                self.state["local_tokens_used"] = self.state.get("local_tokens_used", 0) + answered["usage"]["total_tokens"]
                del pending[key]
            elif matching:
                pending[key] = answered
        for entry in pending.values():
            if int(time.time()) >= entry.get("next", 0) and not entry.get("unavailable"):
                self.usage_thread = threading.Thread(target=self.deliver_usage, args=(dict(entry),), daemon=True)
                self.usage_thread.start()
                break

    def note_station_result(self, key, turn):
        # A new lease gets a new wake key. It must not reset the empty-turn
        # limit for the same station run. A partial host view proves nothing.
        items = turn.get("items")
        ident = turn.get("id")
        if (not isinstance(items, list) or not isinstance(ident, str) or not ident
                or turn.get("status") not in {"failed", "completed", "interrupted"}):
            return
        base = key.partition(":expiry:")[0]
        streaks = self.state.setdefault("empty_station_turns", {})
        if any(item.get("type") != "userMessage" for item in items):
            streaks.pop(base, None)
            return
        seen = streaks.setdefault(base, [])
        if ident in seen or base in self.holds:
            return
        seen.append(ident)
        if len(seen) >= MAX_ATTEMPTS:
            del streaks[base]
            self.hold_for_operator(base)
        elif len(streaks) > 128:
            del streaks[next(iter(streaks))]

    def observe_workers(self):
        for key, worker in list(self.state["workers"].items()):
            try:
                query = {"threadId": worker["thread"], "limit": 1}
                if worker.get("agent_monitoring"):
                    query["itemsView"] = "full"
                page = self.host_for(worker.get("route")).call("thread/turns/list", query)
            except Refused:
                continue
            except (OSError, Hold):
                if worker.get("route"):
                    continue
                raise
            ended = next((t for t in page["data"] if t["id"] == worker["turn"] and t["status"] != "inProgress"), None)
            if ended:
                self.queue_usage(worker, ended)
                if worker.get("agent_monitoring"):
                    self.note_station_result(key, ended)
                self.approvals()
                del self.state["workers"][key]

    def reconcile(self):
        active = self.state.get("active")
        if not active:
            return False
        if active.get("dispatch") == "claiming":
            # turn/start was never submitted. Eligibility and lease expiry govern this run.
            self.state.pop("active")
            self.last_scan = 0
            self.record("Recovered an interrupted station claim before model startup.")
            return False
        route = active["item"].get("route")
        self.state["phase"] = "awaiting_receipt"
        previous = active.get("thread") or self.state.get("thread")
        if not previous:
            raise Hold("The pending wake has no recorded worker thread. Inspect its receipt.")
        thread = self.worker_thread(previous, route)
        page = self.host_for(route).call("thread/turns/list", {"threadId": thread, "limit": 3, "itemsView": "full"})
        for turn in page["data"]:
            found = turn["id"] == active.get("turn") or any(
                i.get("type") == "userMessage" and any(t.get("type") == "text" and
                t.get("text", "").startswith(marker(active["key"])+"\n") for t in i.get("content", []))
                for i in turn.get("items", []))
            if not found:
                continue
            active["turn"] = turn["id"]
            active["result"] = turn["status"]
            target = active["item"]
            status = self.host.tool("story_status", factory=self.config["factory"], workflow=self.config["workflow"],
                                    story=target["story"], limit=1)
            waiting = status.get("waiting") or {}
            current = status.get("run") or {}
            self.approvals()
            if turn["status"] == "inProgress":
                lease = waiting.get("lease") or {}
                if (target["run"] and current.get("run") == target["run"] and waiting.get("claimed") is True
                        and type(lease.get("fence")) is int and lease["fence"] > 0 and lease.get("expired") is False
                        and lease["fence"] == active.get("native_fence", lease["fence"])):
                    self.state["workers"][active["key"]] = {"thread": thread, "turn": turn["id"], "run": target["run"],
                            "story": target["story"], "route": target.get("route"), "git": active.get("git", {}), "native_fence": active.get("native_fence"),
                            "native_usage_version": active.get("native_usage_version"), "expires": active.get("expires"),
                            "usage_queued": active.get("usage_queued", False),
                            "agent_monitoring": active.get("agent_monitoring", False), "reporting_version": active.get("reporting_version"),
                            "activity_measurements": active.get("activity_measurements"),
                            "activity_cost_source": active.get("activity_cost_source") is True}
                    self.state["notices"][active["key"]]["done"] = True
                    self.state.pop("active")
                    self.last_scan = 0
                    self.record("The station run has a live fence. The independent worker is continuing.")
                    return False
                self.state["phase"] = "working"
                self.record("Waiting for the independently dispatched worker's live station claim.")
                return True
            if target.get("run"):
                self.queue_usage(active, turn)
                if active.get("agent_monitoring") and current.get("run") == target["run"]:
                    self.note_station_result(active["key"], turn)
            # A pre-upgrade backlog turn cannot establish ownership from a model transcript.
            progressed = (current.get("run") != target["run"] or waiting.get("claimed") is True
                          or current.get("status") in {"completed", "blocked", "failed", "cancelled", "waiting_human"}
                          or status.get("finished") or status.get("question"))
            self.state.pop("active")
            if progressed:
                self.state["notices"][active["key"]]["done"] = True
            self.last_scan = 0
            self.record("Server confirmed a transition or hold." if progressed else "No station transition; bounded retry pending.")
            return False
        if active.get("turn"):
            raise Hold("An accepted turn is temporarily unavailable. Waiting for its recorded outcome.")
        # May have lost the acknowledgement. Give history time to materialize before rechecking eligibility.
        if time.time() - active["at"] < 60:
            return True
        if (active.get("git") or {}).get("claim") == "awaiting_receipt" or active.get("claim") == "awaiting_receipt":
            self.record("Waiting for the recorded station claim receipt.")
            return True
        self.state.pop("active")
        self.last_scan = 0
        self.record("The unacknowledged wake will be checked against current eligibility.")
        return False

    def hold_for_operator(self, key):
        self.holds[key.partition(":expiry:")[0]] = time.time_ns()
        self.state["interaction_required"] = True
        self.record("An operator decision is required for " + key + "; retry that story explicitly after resolution.")

    def reconcile_operator_holds(self, scope, statuses):
        """Retire old host decisions only after CodeBook confirms the run has ended."""
        now = time.monotonic()
        if not self.holds or now < self.next_hold_read:
            return
        self.next_hold_read = now + INTERVAL
        by_story = {}
        for key in self.holds:
            story, _, number = key.partition(":")
            if STORY.fullmatch(story) and re.fullmatch(r"[1-9][0-9]{0,18}", number):
                by_story.setdefault(story, []).append((key, int(number)))
        # Rotate a small batch. A live hold or an unavailable story cannot starve the others.
        stories = sorted(by_story, key=lambda story: (story <= self.last_held_story, story))
        for story in stories[:4]:
            self.last_held_story = story
            status = scoped_story_status(self.host, scope, story, statuses)
            if status is None:
                continue
            for key, held in by_story[story]:
                if operator_hold_ended(status, held):
                    del self.holds[key]
        self.refresh_interaction()

    def confirm(self, item, entry):
        """Caller holds the control fence; record intent before the single allowed MCP mutation."""
        if not self.config["manage_ready"]:
            return
        fresh, _ = eligible(self.host, self.config, self.state["adopted"], only=item, on_brief=self.note_brief)
        if not any(row["key"] == item["key"] and not row["run"] for row in fresh):
            return
        entry["confirmation"] = "awaiting_receipt"
        self.record("Submitting one manager-authorized local backlog confirmation for " + item["key"] + ".")
        # A lost reply or crash retains the intent. A later snapshot alone cannot establish our ownership.
        try:
            reply = self.host.tool("confirm_stories", factory=self.config["factory"], proposal=item["proposal"],
                                   stories=[item["item"]], run_location="here", start=True)
        except ProposalPaused as pause:
            del entry["confirmation"]
            self.record(str(pause))
            return
        if exact_confirmation(reply, item):
            entry["confirmation"] = "confirmed"
            if item["story"] not in self.state["adopted"]:
                self.state["adopted"].append(item["story"])
        else:
            entry["confirmation"] = "no_matching_receipt"
        entry["done"] = True
        self.last_scan = 0
        self.immediate = True
        self.record("Received " + entry["confirmation"] + " for " + item["key"] + ".")

    def development_ready(self, item, base):
        route = item.get("route")
        retry = self.config.get("retries", {}).get(item["story"], 0)
        signature = [route.get("revision") if route else None, retry, item.get("capability_problem")]
        old = self.capability_holds.get(base, {})
        if old.get("signature") == signature:
            return False
        try:
            if item.get("capability_problem"):
                raise Hold(item["capability_problem"])
            preflight(self.host_for(route), route, {**self.config, "state_directory": str(self.folder)})
        except (Hold, OSError, paired_git.Unavailable) as error:
            message = str(error) if isinstance(error, (Hold, paired_git.Unavailable)) else "The configured isolated checkout or local host is unavailable."
            self.capability_holds[base] = {"signature": signature, "reason": message}
            self.record(f"Development hold {base}: {message}")
            return False
        self.capability_holds.pop(base, None)
        return True

    def service_git(self):
        for host_key, host in [(None, self.host), *self.development_hosts.items()]:
            pending = getattr(host, "git_requests", None)
            for _ in range(8):
                if not pending:
                    break
                try:
                    request = pending.get_nowait()
                except queue.Empty:
                    break
                try:
                    receipt = self.worker_git(host_key, host, request.get("params") or {})
                    success = True
                except (paired_git.Unavailable, Hold, ValueError, KeyError, OSError, subprocess.SubprocessError) as error:
                    success = False
                    receipt = {"outcome": "held", "reason": str(error) if isinstance(error, (paired_git.Unavailable, Hold))
                               else "The local Git or device operation could not be verified."}
                host.send({"id": request["id"], "result": {"success": success,
                           "contentItems": [{"type": "inputText", "text": json.dumps(receipt)}]}})

    def paired_status(self, host, route, scope, story, run):
        verify = paired_git.require
        binding = route["git_pairing"]
        if not getattr(host, "paired_isolated", False):
            paired_git.isolated_key(host, {**scope, "state_directory": str(self.folder)}, route)
            host.paired_isolated = True
        # Re-read local revocations even during a multi-request smart HTTP exchange.
        control = read(self.folder/"control.json", {})
        verify(control.get("running") and control.get("git_pairings", {}).get(route["repository"]) == binding
               and control.get("development_routes", {}).get(route["repository"]) == {k:v for k,v in route.items() if k not in ("git_pairing", "address")},
               "The operator stopped or changed this Development route.")
        brief = self.host.tool("factory_guide", **scope)
        verify((brief.get("you") or {}).get("may_run_here") is True
               and (brief.get("factory") or {}).get("factory") == scope["factory"]
               and (brief.get("workflow") or {}).get("workflow") == scope["workflow"], "The workflow is no longer available locally.")
        paired_git.match_binding(route, binding, brief)
        status = self.host.tool("story_status", **scope, story=story, limit=1)
        verify((status.get("story") or {}).get("story") == story and (status.get("run") or {}).get("run") == run
               and (status.get("factory") or {}).get("factory") == scope["factory"]
               and (status.get("workflow") or {}).get("workflow") == scope["workflow"]
               and (status.get("station") or {}).get("name") == "Development" and hosted_here(status),
               "The assigned local Development station changed.")
        return status

    def claim_for_turn(self, host, thread, item, scope):
        route = item.get("route") or {}
        if route.get("git_pairing"):
            status = self.paired_status(host, route, scope, item["story"], item["run"])
            waiting = status.get("waiting") or {}
            paired_git.require(waiting.get("on") == "runner" and waiting.get("on_you") is True
                               and waiting.get("run") == item["run"] and waiting.get("claimed") is False,
                               "The paired station is no longer available.")
        receipt = host.tool_in(thread, "claim_work", run=item["run"])
        lease, brief = receipt.get("lease"), receipt.get("brief")
        if (receipt.get("run") != item["run"] or receipt.get("story") != item["story"] or receipt.get("where") != "here"
                or not isinstance(lease, dict) or type(lease.get("fence")) is not int or lease["fence"] < 1
                or lease.get("expired") is True or not isinstance(brief, dict) or not brief.get("station")
                or (item["station"] != "station" and brief["station"] != item["station"])):
            raise Hold("Missing exact station claim receipt.")
        return receipt

    def worker_git(self, host_key, host, params):
        verify = paired_git.require
        thread, turn = params.get("threadId"), params.get("turnId")
        name, call = params.get("tool"), params.get("callId")
        verify((name == CLAIM_TOOL or name in paired_git.TOOLS) and params.get("arguments") == {} and not params.get("namespace")
               and isinstance(call, str) and len(call) <= 160 and bool(call) and thread and turn,
               "Invalid native station operation.")
        sessions = dict(self.state["workers"])
        active = self.state.get("active")
        if active:
            sessions[active["key"]] = active
        matches = [(k, row) for k, row in sessions.items() if row["thread"] == thread and row.get("turn") == turn]
        verify(len(matches) == 1, "This request has no current assigned worker.")
        key, worker = matches[0]
        prior_turn = self.state.get("previous_token_trial", {}).get("turns", {}).get(thread, {}).get(turn, {})
        verify(not prior_turn.get("pending") or key.partition(":expiry:")[0] not in self.holds,
               "The prior station operation is awaiting its recorded outcome.")
        item = worker.get("item") or worker
        route, story, run = item.get("route"), item["story"], item["run"]
        if name == CLAIM_TOOL:
            verify((self.route_key(route) if route else None) == host_key and not (route or {}).get("git_pairing"),
                   "This claim does not belong to this worker host.")
            verify(read(self.folder/"control.json", {}) == self.config and self.config.get("running"),
                   "The operator changed or stopped this worker.")
            verify(not worker.get("native_fence"), "This worker already holds a native station claim.")
            receipt = host.tool_in(thread, "claim_work", run=run)
            fence = (receipt.get("lease") or {}).get("fence")
            verify(receipt.get("run") == run and receipt.get("where") == "here" and type(fence) is int and fence > 0,
                   "CodeBook did not confirm the assigned local claim.")
            worker["agent_monitoring"] = receipt.get("agent_monitoring") is True
            worker["reporting_version"] = receipt.get("reporting_version")
            worker["activity_cost_source"] = receipt.get("activity_cost_source") is True
            worker["activity_measurements"] = codex_usage.measurement_switches(receipt.get("activity_measurements"))
            worker["native_fence"] = fence
            self.record("Recorded this native thread's station claim.")
            return receipt
        binding = route.get("git_pairing")
        verify(binding and self.route_key(route) == host_key, "This worker has no paired Development route.")
        scope = {field: self.config[field] for field in ("factory", "workflow")}
        assignment = {**scope, "run": run, "story": story}
        def live():
            return self.paired_status(host, route, scope, story, run)

        status = live()
        journal = worker.setdefault("git", {})
        if name == "factory_git_claim":
            waiting = status.get("waiting") or {}
            verify(not journal.get("claim") and waiting.get("on") == "runner" and waiting.get("run") == run
                   and waiting.get("on_you") is True and waiting.get("claimed") is False,
                   "This station already has a holder or an unresolved claim attempt.")
            journal["claim"] = "awaiting_receipt"
            self.record("Submitting the assigned station worker's fenced claim.")
            receipt = host.tool_in(thread, "claim_work", run=run)
            fence = (receipt.get("lease") or {}).get("fence")
            verify(receipt.get("run") == run and receipt.get("story") == story and receipt.get("where") == "here"
                   and type(fence) is int and fence > 0 and (receipt.get("brief") or {}).get("station") == "Development",
                   "CodeBook did not return this station worker's exact claim receipt.")
            worker["agent_monitoring"] = receipt.get("agent_monitoring") is True
            worker["reporting_version"] = receipt.get("reporting_version")
            worker["activity_cost_source"] = receipt.get("activity_cost_source") is True
            worker["activity_measurements"] = codex_usage.measurement_switches(receipt.get("activity_measurements"))
            journal.update(claim="held", fence=fence)
            self.record("Recorded the paired worker's station fence.")
            return receipt
        verify(journal.get("claim") == "held", "Only the station worker that received the native claim may transfer Git.")
        fence = journal["fence"]
        bound = paired_git.declaration(status, assignment, fence, route)
        verify(not journal.get("calls", {}).get(call), "This native Git call was already accepted.")
        action = "fetch" if name == "factory_git_fetch" else "push"
        if action == "push" and journal.get("pending_push"):
            verify(self.config.get("retries", {}).get(story, 0) > journal["pending_push"],
                   "The prior push has an uncertain outcome. Inspect the branch and explicitly retry the story.")
        public = paired_git.device("public", scope, route)
        verify(paired_git.public_fields(route, public) == binding, "The protected device key differs from its enrollment.")
        def transfer(op, body):
            verify(paired_git.declaration(live(), assignment, fence, route) == bound, "The declared Git operation changed.")
            if op == "push_pack":
                journal["pending_push"] = time.time_ns()
                self.record("Awaiting the upstream's exact assigned-branch update receipt.")
            return paired_git.exchange(scope, route, binding, bound, op, body,
                                       lambda **args: host.tool_in(thread, "prepare_run_here_git", **args), public)
        try:
            receipt = paired_git.perform(action, bound, paired_git.git_runner(route, bound, development_options(route)), transfer)
        except Exception:
            if action == "push" and journal.get("pending_push"):
                self.hold_for_operator(key)
            raise
        if action == "push":
            journal.pop("pending_push", None)
        journal["calls"] = dict(list({**journal.get("calls", {}), call: True}.items())[-32:])
        self.state["last_git_receipt"] = receipt
        self.record("Verified the paired station worker's Git receipt.")
        return receipt

    def observe_events(self, scope):
        previous = self.state["cursor"]
        cursor, events = read_events(self.host, scope, previous)
        # Both an expired claim and a person answering a paused station can reopen
        # the SAME job. A plain comment or the initial external offer is not a release.
        # Keep the event generation with the cursor and only act after re-reading the current unclaimed state.
        for event in events:
            card = event.get("card") or {}
            story, run, event_id = card.get("key"), event.get("run"), event.get("id")
            answered = event.get("kind") == "human.commented" and event.get("outcome") == "answered_question"
            if (not isinstance(story, str) or not IDENT.fullmatch(story) or type(run) is not int or run < 1
                    or type(event_id) is not int or not previous < event_id <= cursor):
                continue
            if answered or event.get("kind") == "run.needs_person":
                # Refresh the real inbox on this tick, even if its periodic read is not due.
                self.next_settings_read = 0
            if not answered and event.get("kind") != "run.claim_expired":
                continue
            base = f"{story}:{run}"
            if base in self.state["notices"] or base in self.state["lease_events"]:
                self.state["lease_events"][base] = max(event_id, self.state["lease_events"].get(base, 0))
        self.state["last_read"] = int(time.time())
        self.state["cursor"] = cursor
        return previous != cursor

    def note_brief(self, brief):
        """What factory_guide says about owner questions. The supervisor registers nothing with CodeBook: since
        12 Dec 2026 a station is worked by whichever connected session claims it, so there is no connection to select."""
        self.supports_approval_questions = "answer_question" in (brief.get("tools") or {}).get("people", [])
        if self.supports_approval_questions and (self.config["manage_ready"] or self.config["stories"] or self.state["adopted"]):
            self.observe_settings_questions()

    def observe(self):
        """Read one scoped event page, a batch of held stories and one owned order."""
        scope = {k: self.config[k] for k in ("factory", "workflow")}
        error = None
        try:
            changed = self.observe_events(scope)
            self.state["observation"] = "watching"
        except (Hold, OSError) as failure:
            error, changed = failure, False
            self.state["observation"] = "events_unavailable"
        statuses = {}
        self.reconcile_operator_holds(scope, statuses)
        if self.supports_approval_questions and (self.config["manage_ready"] or self.config["stories"] or self.state["adopted"]):
            self.observe_settings_questions()
        if error is not None:
            # Keep independent receipts; the supervisor persists them and reconnects.
            raise error
        return changed, statuses

    def tick(self):
        if not self.config["running"]:
            return
        # Process queued native requests and durable receipts before a slow
        # monitoring read. Each Git call still checks the current live lease.
        self.approvals()
        self.service_git()
        self.observe_workers()
        self.report_usage()
        changed, statuses = self.observe()
        scope = {k: self.config[k] for k in ("factory", "workflow")}
        if self.reconcile():
            self.record(self.state.get("reason", "Waiting for the manager receipt."))
            return
        self.state["phase"] = "observing"
        if not changed and self.last_scan and time.monotonic() - self.last_scan < RECONCILE:
            self.record(self.state.get("reason", "Waiting for a CodeBook event."))
            return
        self.last_scan = time.monotonic()
        try:
            ready, reason = eligible(self.host, self.config, self.state["adopted"], statuses=statuses, on_brief=self.note_brief)
        except ConnectorInterrupted:
            # On startup the guide can be interrupted before it advertises question support.
            # A scoped personal read is independent. Never infer permission to dispatch.
            if not self.supports_approval_questions and (self.config["manage_ready"] or self.config["stories"] or self.state["adopted"]):
                self.observe_settings_questions()
            self.last_scan = 0
            raise
        for item in ready:
            # Keep the persisted suffix for both kinds of lease release so existing
            # deduplication, operator holds and receipt recovery share one identity.
            release = self.state["lease_events"].get(item["key"])
            if item["run"] and release:
                item["key"] += f":expiry:{release}"
        keys = {item["key"] for item in ready}
        notices = self.state["notices"]
        # Keep all currently eligible keys. Discard superseded terminal identities to bound storage.
        for key in list(notices):
            if key not in keys and len(notices) > 128:
                del notices[key]
        for base in list(self.state["lease_events"]):
            if not any(key == base or key.startswith(base + ":expiry:") for key in notices):
                del self.state["lease_events"][base]
        for item in ready:
            entry = notices.setdefault(item["key"], {"attempts": 0})
            if entry.get("done") or entry.get("confirmation"):
                continue
            held_run = item["key"].partition(":expiry:")[0]
            if held_run in self.holds:
                retry = self.config.get("retries", {}).get(item["story"], 0)
                if retry <= self.holds[held_run]:
                    reason = "Operator decision pending for " + item["key"] + "; other eligible work can continue."
                    continue
                del self.holds[held_run]
                entry.update(attempts=0, next=0)
                self.refresh_interaction()
            if entry["attempts"] >= MAX_ATTEMPTS:
                reason = "Wake retry limit reached for " + item["key"] + "; inspect the dedicated thread."
                continue
            if time.time() < entry.get("next", 0):
                reason = "Waiting for the bounded retry of " + item["key"] + "."
                continue
            with locked(self.folder / "control.lock"):
                current = read(self.folder / "control.json", {})
                if current != self.config or not current.get("running"):
                    return
                if not item["run"]:
                    self.confirm(item, entry)
                    return
                if item.get("development") and not self.development_ready(item, held_run):
                    reason = f"Development hold {held_run}: " + self.capability_holds[held_run]["reason"]
                    continue
                # The attempt starts with worker creation. Persist it before either host RPC.
                entry["attempts"] += 1
                entry["next"] = int(time.time()) + min(900, 60 * 2**(entry["attempts"]-1))
                self.record("Starting an independent station thread for " + item["key"] + ".")
                try:
                    thread = self.worker_thread(route=item.get("route"))
                except Refused:
                    self.last_scan = 0
                    self.record("Codex refused worker startup for " + item["key"] + "; bounded retry pending.")
                    return
                active = self.state["active"] = {"key": item["key"], "item": item, "thread": thread,
                                                 "at": int(time.time()), "dispatch": "claiming"}
                self.record("Claiming the assigned station before starting its model.")
                host = self.host_for(item.get("route"))
                try:
                    receipt = self.claim_for_turn(host, thread, item, scope)
                except (Hold, OSError, paired_git.Unavailable):
                    self.state.pop("active")
                    reason = "No confirmed claim for " + item["key"] + ". Skipped model startup."
                    self.record(reason)
                    continue
                active.update(native_fence=receipt["lease"]["fence"], dispatch="submitting",
                              native_usage_version=receipt.get("native_usage_version"),
                              expires=native_usage.unix_ms(receipt["lease"].get("expires_at")),
                              activity_measurements=codex_usage.measurement_switches(receipt.get("activity_measurements")),
                              activity_cost_source=receipt.get("activity_cost_source") is True,
                              agent_monitoring=receipt.get("agent_monitoring") is True, reporting_version=receipt.get("reporting_version"))
                if (item.get("route") or {}).get("git_pairing"):
                    active["git"] = {"claim": "held", "fence": active["native_fence"]}
                self.record("Submitting a model turn for the confirmed station lease.")
                try:
                    turn = host.call("turn/start", {"threadId": thread, "input": [
                        {"type": "text", "text": prompt(scope, item, receipt)},
                        {"type": "text", "text": json.dumps(receipt, ensure_ascii=False, separators=(",", ":"))}]})
                except Refused:
                    self.approvals()
                    self.state.pop("active")
                    self.last_scan = 0
                    self.record("Codex rejected the wake. Bounded retry pending; check account limits or access.")
                    return
                self.state["active"]["turn"] = turn["turn"]["id"]
                self.state["phase"] = "working"
                self.record("Dedicated manager turn accepted.")
            return
        uncertain = [k for k, n in notices.items() if n.get("confirmation") == "awaiting_receipt"]
        if uncertain:
            reason += " Confirmation receipt missing for " + ", ".join(uncertain[:3]) + "; a later station must independently qualify in this workflow."
        self.record(reason)


def supervise(folder):
    stop = threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: stop.set())
    manager = Manager(folder, read(folder / "control.json", {}), None, notify_question=notify_manager_question)
    failures = 0
    try:
        while not stop.is_set():
            config = read(folder / "control.json", {})
            if not config.get("running"):
                break
            if config != manager.config:
                manager.config, manager.last_scan = config, 0
            try:
                if manager.host is None:
                    manager.host = Host(config["cwd"])
                    manager.host.open(config["cwd"])
                    manager.worker = None
                    manager.last_scan = 0
                manager.tick()
                manager.approvals()
                failures = 0
                delay = 0 if manager.immediate else INTERVAL
            except (OSError, Hold, ValueError, KeyError, TypeError) as error:
                failures = min(failures+1, 5)
                delay = manager.handle_failure(error, failures)
            manager.immediate = False
            # Recheck local controls promptly without polling CodeBook or a model.
            for _ in range(delay):
                if (stop.wait(1) or read(folder / "control.json", {}) != config
                        or any(not h.git_requests.empty() for h in manager.development_hosts.values())):
                    break
    finally:
        try:
            active = manager.state.get("active") or {}
            workers = list(manager.state["workers"].values()) + [active]
            # Journal the exact turn before interrupting it. No completion is synthesized.
            manager.recover_usage()
            manager.record("Saving interrupted station receipts.")
            for worker in workers:
                thread = worker.get("thread") or manager.state.get("thread")
                if manager.host and worker.get("turn") and thread:
                    route = worker.get("route") or (worker.get("item") or {}).get("route")
                    manager.host_for(route).call("turn/interrupt", {"threadId": thread, "turnId": worker["turn"]})
        except (OSError, Hold):
            pass
        finally:
            manager.close_host()
            manager.state.update(phase="stopped", observation="stopped")
            manager.record("The local manager is stopped.")


def start_observer(folder, action, config):
    import fcntl
    # The child inherits the ownership lock before the caller releases the control lock.
    with (folder / "owner.lock").open("a+") as owner, (folder / "manager.log").open("a") as log:
        fcntl.flock(owner, fcntl.LOCK_EX | fcntl.LOCK_NB)
        save(folder / "control.json", config)
        child = subprocess.Popen([sys.executable, str(Path(__file__).resolve()), action, str(folder), str(owner.fileno())],
                                 stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True,
                                 pass_fds=(owner.fileno(),))
        return child.pid


def question_config(folder):
    config = read(folder / "control.json", {})
    if (config.get("factory") != folder.parent.name or config.get("workflow") != folder.name
            or not config.get("cwd") or not Path(config["cwd"]).is_dir()):
        raise Hold("An existing manager with a valid checkout is required for this factory and workflow.")
    return config


def watch_retries(host, scope, watches, questions, owned, manage_ready):
    """Read-only. A closed question is never evidence of approval or a restart."""
    pending, resumed, statuses = {}, [], {}
    for entry in questions.values():
        if "retry" not in entry and "retry_link" not in entry:
            continue
        story = entry["story"]
        # Record the exact blocked run and station. Keep watching when CodeBook
        # replaces the hold with the approval question on the same card.
        previous = watches.get(story)
        if previous and entry.get("run", previous["run"]) == previous["run"]:
            pending[story] = previous
            continue
        status = scoped_story_status(host, scope, story, statuses) or {}
        run = status.get("run") or {}
        station = (status.get("station") or {}).get("station")
        if (run.get("status") == "blocked" and type(run.get("run")) is int and station
                and entry.get("run", run["run"]) == run["run"]):
            pending[story] = {"run": run["run"], "station": station,
                              "reference": status["story"].get("reference")}
    for story, watch in watches.items():
        if story in pending or not owns_story({**watch, "story": story}, owned, manage_ready):
            continue
        status = scoped_story_status(host, scope, story, statuses)
        if status is None:
            pending[story] = watch
            continue
        run = status.get("run") or {}
        if ((status.get("station") or {}).get("station") != watch["station"]
                or type(run.get("run")) is not int or run["run"] <= watch["run"]):
            continue
        activity = run.get("activity") or {}
        if activity.get("active") is True:
            resumed.append({"story": story, "run": run["run"], "station": watch["station"]})
        elif activity.get("state") in ("queued", "waiting_agent"):
            pending[story] = watch
    return pending, resumed


def watch_questions(watcher):
    folder = watcher.parent
    scope = {"factory": folder.parent.name, "workflow": folder.name}
    state = read(watcher / "status.json", {})
    state.update(pid=os.getpid(), phase="connecting")
    save(watcher / "status.json", state)
    stop = threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: stop.set())
    host = None
    try:
        while not stop.is_set() and read(watcher / "control.json", {}).get("running"):
            try:
                config = question_config(folder)
                if host is None:
                    host = Host(config["cwd"])
                    host.open(config["cwd"])
                rows = read_inbox(host, **scope)["items"]
                station = read(folder / "status.json", {})
                owned = set(config.get("stories", [])) | set(station.get("adopted", []))
                questions = Manager.scoped_questions(host, scope, rows, owned, config.get("manage_ready", False))
                previous = state.get("settings_questions", {})
                new_questions = changed_questions(previous, questions)
                watches, resumed = watch_retries(host, scope, state.get("retry_watches", {}), questions,
                                                 owned, config.get("manage_ready", False))
                state.update(phase="watching", settings_questions=questions, retry_watches=watches,
                             last_read=int(time.time()))
                if resumed:
                    state["last_retries"] = resumed
                state.pop("reason", None)
                save(watcher / "status.json", state)
                if new_questions:
                    notify_changes(notify_manager_question, new_questions)
                if resumed:
                    notify_manager_question("The factory started a new attempt. Open your manager chat for details.")
            except (OSError, Hold) as error:
                if host:
                    host.close()
                    host = None
                state.update(phase="waiting", reason=str(error) if isinstance(error, Hold) else "Codex is unavailable.")
                save(watcher / "status.json", state)
            for _ in range(INTERVAL if state["phase"] == "waiting" else RECONCILE):
                if stop.wait(1) or not read(watcher / "control.json", {}).get("running"):
                    break
    finally:
        if host:
            host.close()
        state["phase"] = "stopped"
        save(watcher / "status.json", state)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["start", "status", "stop", "follow", "retry", "route", "git-enroll", "git-status",
                                          "questions-start", "questions-stop"])
    parser.add_argument("--factory", required=True, type=validated)
    parser.add_argument("--workflow", required=True, type=validated)
    parser.add_argument("--cwd", type=Path)
    parser.add_argument("--repo", type=lambda value: validated(value, REPOSITORY).lower())
    parser.add_argument("--checkout", type=Path)
    parser.add_argument("--permissions", type=validated)
    parser.add_argument("--config-profile", type=validated)
    parser.add_argument("--manage-ready", action="store_true", help="also manage server-authorized local agent runs and ready drawer items in this workflow")
    parser.add_argument("--story", action="append", type=lambda x: validated(x, STORY), default=[])
    args = parser.parse_args()
    if args.action == "route":
        if not (args.repo and args.checkout and args.permissions):
            parser.error("route requires --repo, --checkout and --permissions")
    elif args.action in ("git-enroll", "git-status"):
        if not args.repo or any((args.checkout, args.permissions, args.config_profile)):
            parser.error("git-enroll/git-status require --repo and an existing Development route")
    elif any((args.repo, args.checkout, args.permissions, args.config_profile)):
        parser.error("repository routes must be configured with the route command")
    if args.action in ("follow", "retry") and not args.story:
        parser.error("follow/retry requires --story")
    if args.story and args.action not in ("follow", "start", "retry"):
        parser.error("--story is valid on start, follow or retry")
    if args.manage_ready and args.action != "start":
        parser.error("--manage-ready is an option for start")
    if args.cwd and args.action != "start":
        parser.error("--cwd is only valid on start")
    os.umask(0o077)
    state_root = Path(os.environ.get("XDG_STATE_HOME") or Path.home()/".local/state")
    folder = state_root / "codebook/codex-manager" / args.factory / args.workflow
    folder.mkdir(parents=True, mode=0o700, exist_ok=True)
    watcher = folder / "questions"
    if args.action in ("questions-start", "questions-stop"):
        watcher.mkdir(mode=0o700, exist_ok=True)
        with locked(watcher / "control.lock"):
            if args.action == "questions-stop":
                save(watcher / "control.json", {"running": False})
                print("Question watcher stop recorded. Check status for process exit.")
                return
            try:
                question_config(folder)
            except Hold as error:
                parser.error(str(error))
            if running(watcher):
                parser.error("a question watcher already owns this workflow")
            pid = start_observer(watcher, "_questions", {"running": True})
            print(f"Started CodeBook question watcher {pid}. State: {watcher}")
        return
    if args.action == "status":
        state = read(folder/"status.json", {})
        config = read(folder/"control.json", {})
        print(json.dumps({**state, "health": health(state, plugin_version()), "running": running(folder), "enabled": config.get("running", False),
                          "stories": config.get("stories", []), "development_routes": config.get("development_routes", {}),
                          "git_pairings": config.get("git_pairings", {}),
                          "manage_ready": config.get("manage_ready", False),
                          "question_watcher": {**read(watcher / "status.json", {}), "running": watcher.is_dir() and running(watcher)},
                          "questions_in_chat": {"tool": "needs_you", "arguments": {
                              "factory": args.factory, "workflow": args.workflow, "view": "person"}},
                          "state_directory": str(folder)}, indent=2))
        return
    with locked(folder/"control.lock"):
        config = read(folder/"control.json", {})
        if args.action == "git-status":
            route = config.get("development_routes", {}).get(args.repo)
            binding = config.get("git_pairings", {}).get(args.repo)
            if not route or not binding:
                print(json.dumps({"repository": args.repo, "state": "not_enrolled"}))
                return
            scope = {"factory": args.factory, "workflow": args.workflow}
            host = None
            try:
                public = paired_git.device("public", scope, route)
                paired_git.require(paired_git.public_fields(route, public) == binding, "The protected device key differs.")
                cwd = config.get("cwd") or route["checkout"]
                host = Host(cwd)
                host.open(cwd)
                paired_git.match_binding(route, binding, host.tool("factory_guide", **scope))
                result = {"state": "paired"}
            except (OSError, Hold, paired_git.Unavailable) as error:
                result = {"state": "unavailable", "reason": str(error) if isinstance(error, (Hold, paired_git.Unavailable))
                          else "The local Codex host is unavailable."}
            finally:
                if host:
                    host.close()
            print(json.dumps({**binding, **result}, indent=2))
            return
        if args.action == "git-enroll":
            route = config.get("development_routes", {}).get(args.repo)
            if not route:
                parser.error("configure the repository route before enrolling its device key")
            try:
                public = paired_git.device("enroll", {"factory": args.factory, "workflow": args.workflow}, route)
                binding = paired_git.public_fields(route, public)
            except paired_git.Unavailable as error:
                parser.error(str(error))
            save(folder/"control.json", {**config, "git_pairings": {**config.get("git_pairings", {}), args.repo: binding}})
            print(json.dumps({**binding, "state": "awaiting_person_pairing"}, indent=2))
            return
        if args.action == "route":
            if not args.checkout.is_absolute() or not args.checkout.is_dir():
                parser.error("provide the absolute path of an existing isolated checkout")
            checkout = str(args.checkout.resolve(strict=True))
            routes = dict(config.get("development_routes", {}))
            if any(r["checkout"] == checkout and name != args.repo for name, r in routes.items()):
                parser.error("each repository must have its own isolated checkout")
            if args.repo not in routes and len(routes) >= 64:
                parser.error("use at most 64 routes per workflow")
            routes[args.repo] = {"repository": args.repo, "checkout": checkout, "permissions": args.permissions,
                                 "config_profile": args.config_profile, "revision": time.time_ns()}
            save(folder/"control.json", {**config, "development_routes": routes})
            print("Development route recorded. The supervisor verifies the repository and probes the selected sandbox before dispatch.")
            return
        if args.action == "stop":
            save(folder/"control.json", {**config, "running": False})
            print("Stop recorded. Check status for process exit.")
            return
        if args.action == "retry":
            # The status display provides the opaque story ID embedded in each recorded wake.
            state = read(folder/"status.json", {})
            held = {run.split(":")[0] for run in (*run_holds(state), *state.get("development_holds", {}))}
            if not set(args.story).issubset(held):
                parser.error("retry requires the opaque story ID of a recorded operator or capability hold")
            retries = {**config.get("retries", {}), **{story: time.time_ns() for story in args.story}}
            save(folder/"control.json", {**config, "retries": retries})
            print("Retry recorded for the held story. Local eligibility will be checked again.")
            return
        if args.action == "follow":
            if not running(folder) or not config.get("running"):
                parser.error("start the local manager before assigning a story")
            stories = sorted(set(config["stories"] + args.story))
            if len(stories) > 64:
                parser.error("use at most 64 explicitly owned stories per workflow")
            save(folder/"control.json", {**config, "stories": stories})
            print("Story ownership recorded. The manager will recheck live eligibility.")
            return
        if running(folder):
            parser.error("a manager already owns this workflow; use status or follow")
        cwd = str((args.cwd or Path(config.get("cwd", os.getcwd()))).resolve(strict=True))
        if not Path(cwd).is_dir() or (config.get("cwd") and config["cwd"] != cwd):
            parser.error("use the same dedicated checkout when resuming this manager")
        stories = sorted(set(args.story or config.get("stories", [])))
        if len(stories) > 64:
            parser.error("use at most 64 explicitly owned stories per workflow")
        config = {**config, "factory": args.factory, "workflow": args.workflow, "cwd": cwd, "stories": stories, "retries": config.get("retries", {}), "development_routes": config.get("development_routes", {}), "manage_ready": args.manage_ready or config.get("manage_ready", False), "running": True}
        config.pop("local_token_budget", None)  # Upgrade the saved control without changing its scope.
        pid = start_observer(folder, "_observe", config)
        print(f"Started local CodeBook manager {pid}. State: {folder}")


if __name__ == "__main__":
    import fcntl
    if len(sys.argv) == 4 and sys.argv[1] in ("_observe", "_questions"):
        # Holding this inherited descriptor for the process lifetime is the ownership fence.
        fd = int(sys.argv[3])
        folder = Path(sys.argv[2])
        if not os.path.samestat(os.fstat(fd), (folder/"owner.lock").stat()):
            sys.exit("Missing local ownership lock.")
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if sys.argv[1] == "_questions":
            watch_questions(folder)
        else:
            supervise(folder)
    else:
        main()
