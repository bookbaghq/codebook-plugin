// Fixed operator code. It runs in a separate, network-disabled native sandbox before the repository is allowed to execute.
// It checks that the checkout is the commit alone, copies the commit's tracked files out of Git, and makes the
// dependencies ready: the run's own node_modules when npm's install record shows it is the lockfile's (read in place,
// never copied or changed), else packages rebuilt from the content-addressed npm cache. Modes: stage, build, check.
export const lockedDependencySource = String.raw`"""Run only the plugin's fixed preparation steps. No project or package code is imported."""
import base64
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import platform
import re
import shutil
import stat
import subprocess
import sys
import tarfile
LIMIT_SOURCE = 384 << 20
LIMIT_TARBALL = 160 << 20
LIMIT_EXPANDED = 3 << 30
REGISTRY = re.compile('https://registry\\.npmjs\\.org/(?:@[A-Za-z0-9._-]+/)?[A-Za-z0-9._-]+/-/[A-Za-z0-9._+-]+\\.tgz')
MOD = '(?:@[a-zA-Z0-9_~-][a-zA-Z0-9._~-]*/)?[a-zA-Z0-9_~-][a-zA-Z0-9._~-]*'
PACKAGE = re.compile('node_modules/' + MOD + '(?:/node_modules/' + MOD + ')*')
LOCKS = {'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb', 'uv.lock', 'poetry.lock', 'Cargo.lock', 'go.sum', 'Gemfile.lock', 'composer.lock'}
SQLITE = 'sha512-8VYKM3MjCa9WcaSAI3hzwhmyHVlH8tiGFwf0RlTsZPWJ1I5MkzjiudCo4KC4DxOaL/53A5B1sI/IbldNFDbsKA=='

class Wait(Exception):

    def __init__(self, code, detail, final=False):
        self.code, self.detail, self.final = (code, detail, final)

def stop(code, detail):
    raise Wait(code, detail)

def end(code, detail):
    # Waiting cannot change this answer: the proof ends with the reason instead of staying queued.
    raise Wait(code, detail, True)

def shown(raw):
    text = raw.decode('utf8', 'replace') if isinstance(raw, bytes) else str(raw)
    return ''.join((c if 32 <= ord(c) < 127 else '?' for c in text))[:120]

def git_env():
    return {**os.environ, 'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_NO_REPLACE_OBJECTS': '1', 'GIT_TERMINAL_PROMPT': '0'}

def git_args(repo):
    return ['git', '--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-C', str(repo)]

def clean(repo, *, all_untracked=False):
    # The checkout must be the commit alone. Git's ignore rules decide what may sit beside it: an ignored
    # folder is never copied or shown to the check; anything Git would report ends the proof.
    env, git = (git_env(), git_args(repo))
    flags = run(git + ['ls-files', '--cached', '-v', '-z'], env=env).split(b'\x00')
    if len(flags) > 80001 or flags[-1] != b'' or any((not f.startswith(b'H ') for f in flags[:-1])):
        end('dirty', 'The index marks tracked files that Git does not compare with the checkout (assume-unchanged or skip-worktree).')
    status_args = ['status', '--porcelain', '-z'] + (['--untracked-files=all', '--ignore-submodules=all'] if all_untracked else [])
    changed = [entry for entry in run(git + status_args, env=env).split(b'\x00') if entry]
    if changed:
        first = changed[0]
        kind = 'an untracked file that Git does not ignore' if first[:2] == b'??' else 'a changed tracked file'
        more = ' and ' + str(len(changed) - 1) + ' more' if len(changed) > 1 else ''
        end('dirty', 'The checkout has ' + kind + ': ' + shown(first[3:]) + more + '.')

def plain(path, limit):
    # An ordinary bounded file, never a link.
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), 'rb') as stream:
        if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
            raise OSError('not an ordinary file')
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise OSError('too large')
    return data

def safe_parts(name, archive=False):
    parts = name.rstrip('/').split('/')
    if archive:
        parts = [part for part in parts if part != '.']
    if not parts or len(name) > 1024 or any((not p or p in {'.', '..'} or p.lower() == '.git' or ('\\' in p) or any((ord(c) < 32 or ord(c) == 127 for c in p)) for p in parts)):
        stop('unsupported', 'An archive or Git tree contains a non-portable path.')
    return parts

def run(args, **options):
    return subprocess.run(args, check=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, **options).stdout

def runtime():
    js = 'JSON.stringify({node:process.versions.node,abi:process.versions.modules,platform:process.platform,arch:process.arch,exec:process.execPath})'
    # Node uses argv[0] for execPath on hosts without procfs. Keep it absolute for native header lookup.
    node = shutil.which('node')
    if not node: stop('runtime_mismatch', 'Node is unavailable in the sandbox.')
    return json.loads(run([node, '-p', js]))

def source_tree(repo, sha, source, expected_head=None):
    env = {**os.environ, 'GIT_CONFIG_NOSYSTEM': '1', 'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_NO_REPLACE_OBJECTS': '1', 'GIT_TERMINAL_PROMPT': '0'}
    git = ['git', '--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-C', str(repo)]
    if run(git + ['rev-parse', 'HEAD'], env=env).decode().strip() != (expected_head or sha):
        stop('lock_mismatch', 'The selected checkout changed commit. Restore the requested commit.')
    entries = run(git + ['ls-tree', '-rz', '--full-tree', sha], env=env)
    if len(entries) > 32 << 20:
        stop('unsupported', 'The tracked source inventory exceeds 32 MiB.')
    files = []
    for entry in entries.split(b'\x00'):
        if not entry:
            continue
        meta, raw = entry.split(b'\t', 1)
        mode, kind, oid = meta.split()
        if not re.fullmatch(b'[0-9a-f]{40}|[0-9a-f]{64}', oid) or kind != b'blob' or mode not in [b'100644', b'100755']:
            stop('unsupported', 'The pinned Git tree contains a symlink, submodule or unsupported entry.')
        name = raw.decode('utf8')
        parts = safe_parts(name)
        if 'node_modules' in parts:
            stop('unsupported', 'The pinned source contains a dependency directory.')
        files.append((name, oid.decode(), mode == b'100755'))
    if len(files) > 80000:
        stop('unsupported', 'The tracked source inventory exceeds 80,000 files.')
    cat = subprocess.Popen(git + ['cat-file', '--batch'], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env)
    total = 0
    try:
        for name, oid, executable in files:
            cat.stdin.write((oid + '\n').encode())
            cat.stdin.flush()
            fields = cat.stdout.readline(150).split()
            if len(fields) != 3 or fields[:2] != [oid.encode(), b'blob']:
                stop('lock_mismatch', 'Git could not supply the pinned source object.')
            size = int(fields[2])
            total += size
            if size > 96 << 20 or total > LIMIT_SOURCE:
                stop('unsupported', 'The pinned Git source exceeds the preparation size limit.')
            target = source / name
            target.parent.mkdir(parents=True, exist_ok=True)
            blob = cat.stdout.read(size)
            if len(blob) != size or cat.stdout.read(1) != b'\n':
                stop('lock_mismatch', 'The pinned source object was incomplete.')
            obj = hashlib.new('sha1' if len(oid) == 40 else 'sha256')
            obj.update(('blob ' + str(size) + '\x00').encode())
            obj.update(blob)
            if obj.hexdigest() != oid:
                stop('lock_mismatch', 'The pinned source object did not match its Git ID.')
            with target.open('xb') as out:
                out.write(blob)
            target.chmod(493 if executable else 420)
    finally:
        cat.stdin.close()
        cat.stdout.close()
        cat.wait()
    return [name for name, _, _ in files if PurePosixPath(name).name in LOCKS]

def platform_applies(values, current):
    if not values:
        return True
    if not isinstance(values, list) or not all((isinstance(v, str) for v in values)):
        stop('unsupported', 'Unsupported npm platform selector.')
    return '!' + current not in values and (current in values or all((v.startswith('!') for v in values)))

def extract(cache, where, entry, budget):
    integrity = entry.get('integrity', '')
    if not re.fullmatch('sha512-[A-Za-z0-9+/]{86}==', integrity) or not REGISTRY.fullmatch(entry.get('resolved', '')):
        stop('unsupported', 'Only HTTPS npm registry packages pinned by SHA512 can be prepared offline.')
    digest = base64.b64decode(integrity[7:], validate=True)
    hexid = digest.hex()
    obj = cache / hexid[:2] / hexid[2:4] / hexid[4:]
    if not obj.is_file():
        stop('missing', 'Missing offline package ' + entry['label'] + ' (' + hexid[:16] + '). Populate the trusted npm cache for this lockfile.')
    if obj.resolve() != obj or obj.stat().st_size > LIMIT_TARBALL:
        stop('unsupported', 'The package cache entry is not a bounded ordinary file.')
    where.mkdir(parents=True, exist_ok=True)
    with os.fdopen(os.open(obj, os.O_RDONLY | os.O_NOFOLLOW), 'rb') as source:
        if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
            stop('unsupported', 'The cache object must be an ordinary file.')
        import io
        # Hash the exact in-memory bytes that will be extracted, even if the external cache entry changes.
        data = source.read(LIMIT_TARBALL + 1)
        if hashlib.sha512(data).digest() != digest:
            stop('lock_mismatch', 'The cached archive for ' + entry['label'] + ' differs from locked SHA512 ' + hexid[:16] + '.')
        prefix = None
        with tarfile.open(fileobj=io.BytesIO(data), mode='r|gz') as tar:
            for member in tar:
                parts = safe_parts(member.name, archive=True)
                if prefix is None:
                    prefix = parts[0]
                if parts[0] != prefix:
                    stop('unsupported', 'The registry package has multiple archive roots.')
                if len(parts) == 1 and member.isdir():
                    continue
                if len(parts) < 2 or parts[1].lower() == 'node_modules' or (not (member.isdir() or member.isreg())):
                    stop('unsupported', 'Unsupported link, special entry or bundled modules in ' + entry['label'] + '.')
                target = where.joinpath(*parts[1:])
                budget[0] += member.size
                budget[1] += 1
                if member.size > 160 << 20 or budget[0] > LIMIT_EXPANDED or budget[1] > 220000:
                    stop('unsupported', 'The registry package extraction exceeds the local proof limit.')
                if member.isdir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                if target.exists():
                    if target.is_symlink() or not target.is_file() or target.stat().st_size != member.size:
                        stop('unsupported', 'Conflicting duplicate file in the locked archive.')
                    if hashlib.sha256(target.read_bytes()).digest() != hashlib.sha256(tar.extractfile(member).read()).digest():
                        stop('unsupported', 'Duplicate archive entries have different content.')
                    continue
                with target.open('xb') as out:
                    shutil.copyfileobj(tar.extractfile(member), out)
                target.chmod(493 if member.mode & 73 else 420)
    # Resolve executable links from the verified package manifest, inside its own immutable node_modules.
    manifest = json.loads((where / 'package.json').read_bytes())
    if manifest.get('version') != entry.get('version'):
        stop('lock_mismatch', 'The package manifest version differs for ' + entry['label'] + '.')
    bins = manifest.get('bin') or {}
    if isinstance(bins, str):
        bins = {str(manifest['name']).split('/')[-1]: bins}
    modules = where.parent.parent if where.parent.name.startswith('@') else where.parent
    for name, rel in bins.items():
        if not re.fullmatch('[\\w.-]+', name) or name in {'.', '..'}:
            stop('unsupported', 'Unsupported npm binary name.')
        rel = rel[2:] if rel.startswith('./') else rel
        target = where.joinpath(*safe_parts(rel))
        if not target.is_file():
            continue
        bin_dir = modules / '.bin'
        bin_dir.mkdir(exist_ok=True)
        dest = bin_dir / name
        if not dest.is_symlink():
            dest.symlink_to(os.path.relpath(target, bin_dir))

def modules_of(repo, rel):
    return repo.joinpath(*PurePosixPath(rel).parent.parts) / 'node_modules'

def installed(repo, rel, lock):
    """The run's own node_modules for one lockfile, accepted only as the set npm recorded for exactly that lockfile.

    npm writes node_modules/.package-lock.json when it installs. It must name every package of the committed
    lockfile with the same version, source and integrity, and nothing else; each package's own manifest must carry
    that version. This shows which packages are installed. It does not hash their files against the registry.
    """
    modules = modules_of(repo, rel)
    label = str(PurePosixPath(rel).parent / 'node_modules')
    again = ' Install again from ' + rel + ' (npm ci) in the worktree of the run.'
    if not stat.S_ISDIR(os.lstat(modules).st_mode):
        end('unsupported', label + ' is a link or a file, not an installed folder.' + again)
    try:
        raw = plain(modules / '.package-lock.json', 32 << 20)
        have = json.loads(raw).get('packages')
    except (OSError, ValueError, AttributeError):
        have = None
    if not isinstance(have, dict):
        end('unsupported', label + ' has no npm install record (.package-lock.json).' + again)
    real = {str(modules)}
    def folder(name):
        at = modules.parent
        for part in name.split('/'):
            at = at / part
            if str(at) not in real:
                try:
                    is_folder = stat.S_ISDIR(os.lstat(at).st_mode)
                except OSError:
                    is_folder = False
                if not is_folder:
                    end('lock_mismatch', name + ' is not an installed folder in ' + label + '.' + again)
                real.add(str(at))
        return at
    tops = {}
    count = 0
    for name, entry in sorted(lock['packages'].items()):
        if not name:
            continue
        if not PACKAGE.fullmatch(name) or not isinstance(entry, dict) or entry.get('link'):
            end('unsupported', 'File and linked dependencies are unavailable in ' + rel + '.')
        got = have.get(name)
        if got is None:
            # npm leaves out an optional package that does not fit this platform.
            if entry.get('optional') is True:
                continue
            end('lock_mismatch', name + ' from ' + rel + ' is not installed.' + again)
        fields = ['version', 'inBundle'] if entry.get('inBundle') else ['version', 'resolved', 'integrity']
        if not isinstance(got, dict) or not isinstance(entry.get('version'), str) or any((entry.get(f) != got.get(f) for f in fields)):
            end('lock_mismatch', 'Installed ' + name + ' differs from ' + rel + '.' + again)
        if not entry.get('inBundle') and not isinstance(entry.get('integrity'), str):
            end('unsupported', name + ' has no integrity in ' + rel + ', so its installed copy cannot be matched.')
        try:
            version = json.loads(plain(folder(name) / 'package.json', 8 << 20)).get('version')
        except (OSError, ValueError, AttributeError):
            version = None
        if version != entry['version']:
            end('lock_mismatch', 'The installed files of ' + name + ' are not version ' + shown(entry['version']) + ' of ' + rel + '.' + again)
        parts = name.split('/')
        tops.setdefault(parts[1], set()).add(parts[2] if parts[1].startswith('@') else '')
        count += 1
    for name in have:
        if name not in lock['packages']:
            end('lock_mismatch', 'Installed ' + shown(name) + ' is not in ' + rel + '.' + again)
    # Anything else in the folder (a build cache, a stray copy) is not a dependency: the check may not read it.
    hidden = []
    def hide(item):
        hidden.append([item.path, 'dir' if item.is_dir(follow_symlinks=False) else 'file'])
    for item in os.scandir(modules):
        if item.name in {'.bin', '.package-lock.json'}:
            continue
        if item.name not in tops:
            hide(item)
        elif item.name.startswith('@'):
            for member in os.scandir(item.path):
                if member.name not in tops[item.name]:
                    hide(member)
    if len(hidden) > 64:
        end('unsupported', label + ' holds more than 64 entries that are not packages of ' + rel + '.' + again)
    return ({'lock': rel, 'modules': str(modules), 'record': hashlib.sha256(raw).hexdigest(), 'packages': count}, hidden)

def stage(repo, sha, root, cache):
    clean(repo)
    source = root / 'source'
    source.mkdir()
    (root / 'work').mkdir()
    locks = sorted(source_tree(repo, sha, source))
    # Dependencies the run already installed are used as they are, once shown to be the lockfile's. With none
    # installed, the packages are rebuilt from the content-addressed npm cache.
    own = [rel for rel in locks if PurePosixPath(rel).name == 'package-lock.json' and os.path.lexists(modules_of(repo, rel))]
    try:
        return prepare(repo, source, locks, own, cache)
    except Wait as err:
        err.final = err.final or bool(own)
        raise

def prepare(repo, source, locks, own, cache):
    native = []
    identity = []
    used = []
    absent = []
    hidden = []
    rt = runtime()
    budget = [0, 0]
    for rel in locks:
        if PurePosixPath(rel).name != 'package-lock.json':
            stop('unsupported', 'Provide a supported npm v3 lockfile in place of ' + rel + '.')
        lock_path = source / rel
        data = lock_path.read_bytes()
        lock = json.loads(data)
        if lock.get('lockfileVersion') not in ([2, 3] if own else [3]) or not isinstance(lock.get('packages'), dict):
            stop('unsupported', rel + ' must use npm lockfile version 3.')
        if len(lock['packages']) > 3000:
            stop('unsupported', 'The npm lock exceeds 3,000 packages.')
        identity.append([rel, hashlib.sha256(data).hexdigest()])
        if own:
            if rel in own:
                one, extra = installed(repo, rel, lock)
                (lock_path.parent / 'node_modules').symlink_to(one['modules'])
                used.append(one)
                hidden += extra
            else:
                absent.append(rel)
            continue
        skipped = []
        for name, entry in sorted(lock['packages'].items(), key=lambda item: (item[0].count('/'), item[0])):
            if not name:
                continue
            if not PACKAGE.fullmatch(name) or entry.get('link'):
                stop('unsupported', 'File and linked dependencies are unavailable in ' + rel + '.')
            if any((name.startswith(s + '/') for s in skipped)):
                continue
            if not platform_applies(entry.get('os'), rt['platform']) or not platform_applies(entry.get('cpu'), rt['arch']):
                if not entry.get('optional'):
                    stop('runtime_mismatch', 'Required package ' + name + ' does not support ' + rt['platform'] + '/' + rt['arch'] + '.')
                skipped.append(name)
                continue
            entry = {**entry, 'label': name + '@' + str(entry.get('version', ''))}
            pkg = lock_path.parent / name
            try:
                extract(cache, pkg, entry, budget)
            except Wait as err:
                stop(err.code, err.detail + ' [' + rel + ', ' + name + ']')
            except OSError as err:
                stop('unsupported', 'Could not materialize ' + name + ' in ' + rel + ' (' + type(err).__name__ + ': ' + Path(err.filename or '').name[:80] + ').')
            if name.endswith('/better-sqlite3'):
                if entry.get('integrity') != SQLITE:
                    stop('unsupported', 'No verified offline native build recipe exists for ' + entry['label'] + '.')
                native.append(str(pkg.relative_to(source)))
    return {'runtime': rt, 'locks': identity, 'native': native, 'installed': used, 'absent': absent, 'hidden': hidden}

def check(repo, sha, provenance):
    # After the check ran: the checkout is still that commit alone, and npm's install record is the one accepted.
    clean(repo)
    if run(git_args(repo) + ['rev-parse', 'HEAD'], env=git_env()).decode().strip() != sha:
        end('dirty', 'The checkout changed commit while the check ran.')
    for one in provenance['installed']:
        try:
            same = hashlib.sha256(plain(Path(one['modules']) / '.package-lock.json', 32 << 20)).hexdigest() == one['record']
        except OSError:
            same = False
        if not same:
            end('lock_mismatch', 'The installed dependencies of ' + one['lock'] + ' changed while the check ran.')

def build(root, provenance):
    if runtime() != provenance['runtime']:
        stop('runtime_mismatch', 'The Node runtime or ABI changed after validation. Restore the recorded runtime.')
    for rel, expected in provenance['locks']:
        if hashlib.sha256((root / 'source' / rel).read_bytes()).hexdigest() != expected:
            stop('lock_mismatch', rel + ' differs from the staged lockfile digest.')
    for relative in provenance['native']:
        pkg = root / 'source' / relative
        rt = provenance['runtime']
        headers = Path(rt['exec']).resolve().parent.parent / 'include' / 'node'
        if not (headers / 'node_version.h').is_file():
            stop('missing', 'Install matching system Node headers for the offline better-sqlite3 build.')
        version = (headers / 'node_version.h').read_text()
        v = [re.search('#define NODE_' + s + '_VERSION\\s+(\\d+)', version) for s in ['MAJOR', 'MINOR', 'PATCH']]
        if not all(v) or '.'.join((m.group(1) for m in v)) != rt['node']:
            stop('runtime_mismatch', 'System Node headers differ from Node ' + rt['node'] + '.')
        # An exact registry digest selects this fixed build. No lifecycle script, gyp action or package program is run.
        cc = shutil.which('clang') or shutil.which('cc')
        cxx = shutil.which('clang++') or shutil.which('c++')
        if not cc or not cxx:
            stop('missing', 'Install the system C and C++ toolchain for the offline native addon.')
        sqlite = pkg / 'deps/sqlite3'
        out = pkg / 'build/Release'
        out.mkdir(parents=True)
        flags = re.findall("'([A-Z][A-Z0-9_]*(?:=-?[0-9]+)?)'", (pkg / 'deps/defines.gypi').read_text())
        obj = out / 'sqlite.o'
        includes = ['-I' + str(sqlite), '-I' + str(headers)]
        sdk = ['-isysroot', '/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk'] if rt['platform'] == 'darwin' else []
        shared = ['-bundle', '-undefined', 'dynamic_lookup'] if rt['platform'] == 'darwin' else ['-shared', '-ldl', '-pthread']
        try:
            run([cc, '-fPIC', '-O0', *sdk, *['-D' + x for x in flags], '-c', str(sqlite / 'sqlite3.c'), '-o', str(obj)], timeout=90)
            run([cxx, '-fPIC', '-O0', '-std=c++20', *sdk, '-DNODE_GYP_MODULE_NAME=better_sqlite3', *includes, str(pkg / 'src/better_sqlite3.cpp'), str(obj), *shared, '-o', str(out / 'better_sqlite3.node')], timeout=90)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            stop('unsupported', 'The fixed offline better-sqlite3 build could not complete with this Node SDK and system toolchain.')
        obj.unlink()
try:
    mode, repo, sha, temp, cache = sys.argv[1:]
    root = Path(temp)
    if mode == 'snapshot':
        # The last argument is the approved checkout HEAD; sha can be the saved comparison commit.
        # Only Git blobs, without local dependency or configuration files, cross the container mount.
        repo = Path(repo)
        # The snapshot uses only local objects. Git must not invoke a configured external filter
        # while checking a tracked file or contact a promisor remote for a missing object.
        os.environ.update(GIT_NO_LAZY_FETCH='1', GIT_ALLOW_PROTOCOL='')
        os.umask(0o022)  # The non-root container can traverse the staged tree inside its read-only mount.
        filters = subprocess.run(git_args(repo) + ['config', '--get-regexp', '^filter\\..*\\.(clean|process)$'],
                                 env=git_env(), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if filters.returncode != 1:
            stop('unsupported', 'The checkout has external Git filters or its configuration could not be checked.')
        if run(git_args(repo) + ['rev-parse', '--verify', sha + '^{commit}'], env=git_env()).decode().strip() != sha:
            stop('lock_mismatch', 'Git could not verify the requested commit.')
        source = root / 'source'
        source.mkdir()
        clean(repo, all_untracked=True)
        source_tree(repo, sha, source, expected_head=cache)
        clean(repo, all_untracked=True)
        if run(git_args(repo) + ['rev-parse', 'HEAD'], env=git_env()).decode().strip() != cache:
            end('dirty', 'The checkout changed commit while staging the proof.')
        (root / 'config').mkdir(mode=0o700)
        print(json.dumps({'ready': True, 'commit': sha, 'attempt': os.urandom(16).hex()}))
        sys.exit(0)
    receipt = root / 'provenance.json'
    if mode == 'stage':
        result = stage(Path(repo), sha, root, Path(cache))
        receipt.write_text(json.dumps(result, sort_keys=True))
    elif mode == 'build':
        result = json.loads(receipt.read_bytes())
        build(root, result)
    elif mode == 'check':
        result = json.loads(receipt.read_bytes())
        check(Path(repo), sha, result)
    else:
        stop('unsupported', 'Unknown dependency preparation stage.')
    rt = result['runtime']
    runtime_label = 'Node ' + rt['node'] + ' ABI ' + rt['abi'] + ' ' + rt['platform'] + '/' + rt['arch']
    print(json.dumps({'ready': True, 'identity': hashlib.sha256(receipt.read_bytes()).hexdigest(), 'runtime':runtime_label, 'locks':result['locks'],
                      'installed': result.get('installed', []), 'absent': result.get('absent', []), 'hidden': result.get('hidden', [])}))
except Wait as err:
    print(json.dumps({'code': err.code, 'detail': err.detail, **({'final': True} if err.final else {})}))
except Exception as err:
    print(json.dumps({'code': 'unsupported', 'detail': 'Offline dependency preparation was unavailable (' + type(err).__name__ + ').'}))
`
