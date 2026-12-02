import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export const APP = '953a7a6850310c465cd0a62e26dd7b4964b15b6e';
export const CONTROL = '4091c68de9cd994746cf5fb3fff9a966583ab56b';
export const FIXED = 'c0f250b14607d3e9083c6d6ebc1b07c8ee27b331';
export const branch = 'codebook/sd16';
export const owner = 'codebook-sd16-fixture';
export const held = owner + '/held';
export const unrelated = owner + '/unrelated';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function run(command, args, options = {}) {
    const result = spawnSync(command, args, { encoding: 'utf8', ...options });
    assert.equal(result.status, 0, command + ' ' + args[0] + ' failed: ' + (result.error?.message || result.stderr?.trim()));
    return result.stdout.trim();
}

export async function waitFor(label, fn, ms = 45000) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
        const value = await fn();
        if (value) return value;
        await sleep(200);
    }
    throw new Error('Timed out waiting for ' + label);
}

function listen(server) {
    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + server.address().port));
    });
}

const defaultEnv = () => ({
    PATH: process.env.PATH,
    HOME: os.homedir(),
    LANG: 'en_US.UTF-8',
    SHELL: '/bin/bash',
    TMPDIR: os.tmpdir(),
    NEXT_TELEMETRY_DISABLED: '1',
});

export function gitFixture(root) {
    const bareRoot = path.join(root, 'bare');
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    fs.mkdirSync(path.join(bareRoot, owner), { recursive: true });
    const manager = path.join(root, 'manager');
    const worktree = manager + '-1';
    const other = path.join(root, 'unrelated');
    const git = (repo, ...args) => run('git', ['-C', repo, ...args]);
    const bare = slug => path.join(bareRoot, slug + '.git');
    for (const slug of [held, unrelated]) run('git', ['init', '--bare', '--initial-branch=main', bare(slug)]);
    const init = (dir, slug) => {
        run('git', ['init', '--initial-branch=main', dir]);
        git(dir, 'config', 'user.name', 'CodeBook fixture');
        git(dir, 'config', 'user.email', 'fixture@example.test');
        git(dir, 'config', 'core.hooksPath', path.join(root, 'empty-hooks'));
        fs.writeFileSync(path.join(dir, 'proof.sh'), [
            '#!/bin/bash',
            'set -eu',
            'printf "fixture_commit=%s\\n" "$(git rev-parse HEAD)"',
            'printf "fixture_root=%s\\n" "$(git rev-parse --show-toplevel)"',
            'test "$(git show HEAD:marker.txt 2>/dev/null)" = "codebook-sd16-marker"',
            'printf "fixture_marker=committed\\n"',
            '',
        ].join('\n'));
        git(dir, 'add', 'proof.sh');
        git(dir, 'commit', '--no-gpg-sign', '-m', 'Add proof fixture at base');
        git(dir, 'remote', 'add', 'origin', 'git@github.com:' + slug + '.git');
        // The guard reads a normal GitHub-shaped SSH remote. This fixture transport
        // preserves that namespace and accepts just these two disposable repositories.
        git(dir, 'config', 'core.sshCommand', 'bash ' + path.join(bin, 'ssh-fixture'));
        git(dir, 'config', 'ssh.variant', 'simple');
        git(dir, 'push', '-u', 'origin', 'main');
        assert.equal(git(dir, 'remote', 'get-url', '--push', 'origin'), 'git@github.com:' + slug + '.git');
    };
    const quotedBare = "'" + bareRoot.replaceAll("'", "'\\''") + "'";
    fs.writeFileSync(path.join(bin, 'ssh-fixture'), [
        '#!/bin/bash',
        'set -eu',
        '[[ $# = 2 && "$1" = git@github.com ]] || exit 64',
        'case "$2" in',
        ...[held, unrelated].flatMap(slug => ['git-upload-pack', 'git-receive-pack'].map(command =>
            '  "' + command + " '" + slug + ".git'\"|\"" + command + " '/" + slug + ".git'\") exec " + command + ' ' + quotedBare + '/' + slug + '.git ;;')),
        '  *) exit 64 ;;',
        'esac',
        '',
    ].join('\n'), { mode: 0o700 });
    init(manager, held);
    init(other, unrelated);
    git(manager, 'worktree', 'add', '-b', branch, worktree);
    const a = git(manager, 'rev-parse', 'HEAD');
    assert.equal(git(worktree, 'rev-parse', 'HEAD'), a);
    assert.equal(git(bare(held), 'rev-parse', 'refs/heads/main'), a);
    assert.throws(() => git(manager, 'cat-file', '-e', 'HEAD:marker.txt'));
    fs.writeFileSync(path.join(worktree, 'marker.txt'), 'codebook-sd16-marker\n');
    assert.equal(git(worktree, 'status', '--porcelain'), '?? marker.txt');
    return { bin, manager, worktree, other, a, git, bare };
}

async function createPullHost(root, git, onOpen) {
    const pulls = new Map();
    let url;
    const server = http.createServer(async (req, res) => {
        try {
            if (req.method === 'POST' && req.url === '/repositories/' + held + '/pulls') {
                let raw = '';
                for await (const chunk of req) {
                    raw += chunk;
                    if (raw.length > 2048) throw new Error('Request body too large');
                }
                const body = JSON.parse(raw);
                assert.equal(body.branch, branch);
                assert.equal(body.base, 'main');
                assert.equal(body.draft, true);
                assert.equal(pulls.size, 0, 'this arm opens one pull request');
                const head = git.git(git.bare(held), 'rev-parse', 'refs/heads/' + branch);
                const pr = { number: 1, branch, head, draft: true, title: 'Proof fixture', url: url + '/' + held + '/pulls/1' };
                await onOpen(pr);
                pulls.set(1, pr);
                res.writeHead(201, { 'content-type': 'application/json' }).end(JSON.stringify(pr));
            } else if (req.method === 'GET' && req.url === '/' + held + '/pulls/1' && pulls.has(1)) {
                res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(pulls.get(1)));
            } else res.writeHead(404).end();
        } catch (e) {
            res.writeHead(400).end(String(e.message).slice(0, 240));
        }
    });
    url = await listen(server);
    const gh = `#!${process.execPath}
const args = process.argv.slice(2);
if (args.join(' ') === 'alias list' || args.join(' ') === 'extension list') process.exit(0);
if (args.join(' ') !== ${JSON.stringify('pr create --repo ' + held + ' --head ' + branch + ' --base main --draft --title Proof-fixture --body fixture')}) process.exit(64);
(async () => {
    const res = await fetch(${JSON.stringify(url + '/repositories/' + held + '/pulls')}, { method: 'POST', signal: AbortSignal.timeout(10000), body: JSON.stringify({ branch: ${JSON.stringify(branch)}, base: 'main', draft: true }) });
    if (!res.ok) throw new Error((await res.text()).slice(0, 250));
    console.log((await res.json()).url);
})().catch(error => { console.error(error.message); process.exitCode = 1; });
`;
    fs.writeFileSync(path.join(git.bin, 'gh'), gh, { mode: 0o700 });
    return { url, close: () => server.close(), pulls };
}

export async function appFixture(app, root, git) {
    const require = createRequire(path.join(app, 'package.json'));
    const Database = require('better-sqlite3');
    const { startFakeSso } = await import(pathToFileURL(path.join(app, 'test/support/fake-sso.mjs')));
    const database = path.join(root, 'codebook.sqlite3');
    const env = {
        ...defaultEnv(),
        master: 'testing',
        NODE_ENV: 'test',
        MASTERRECORD_CONNECTION_OVERRIDE: JSON.stringify({ type: 'sqlite', connection: database }),
        MR_SILENT_MIGRATIONS: 'true',
        MR_POOL_IDLE_MS: '0',
        OPENBOOK_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
    };
    for (const step of [
        ['scripts/bootstrap-codebook.mjs', 'testing'],
        ['scripts/ensure-required-indexes.mjs'],
        ['scripts/fresh-database-baseline.mjs'],
    ]) run(process.execPath, step, { cwd: app, env });

    const db = new Database(database);
    db.pragma('busy_timeout = 5000');
    const now = Date.now();
    const row = (sql, ...args) => db.prepare(sql).get(...args);
    const insert = (table, values) => {
        const record = { created_at: now, updated_at: now, ...values };
        const columns = Object.keys(record);
        return Number(db.prepare(`INSERT INTO "${table}" (${columns.map(c => '"' + c + '"').join(',')})
            VALUES (${columns.map(() => '?').join(',')}) RETURNING id`).get(...Object.values(record)).id);
    };
    const auth = insert('Auth', { email: 'fixture@example.test', sso_sub: '3', login_counter: 1, status: 'active' });
    const user = insert('User', { auth_id: auth });
    const session = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO "AuthSession" ("auth_id","token","sso_sid","user_agent","created_at") VALUES (?,?,?,?,?)').run(auth, session, 'sid-3', 'fixture browser', now);
    const space = insert('Space', { public_id: 'codebooksd16fixture', organization_id: 1, name: 'Fixtures', description: '', visibility: 'certain', created_by: user });
    insert('Member', { space_id: space, user_id: user, email: 'fixture@example.test', read_permission: 1, write_permission: 1, admin_permission: 1, is_owner: 1, is_guest: 0 });
    const section = insert('Section', { space_id: space, name: 'Fixture', position: 0, collapsed: 0 });
    const title = 'Nested proof fixture';
    const room = insert('Room', { public_id: 'codebooksd16factory', space_id: space, type: 4, user_id: user, name: title, visibility: 'everyone', section_id: section, position: 0, archived: 0 });
    const board = insert('KanbanBoard', { room_id: room, name: 'Delivery', is_public: 0, api_enabled: 1, public_show_descriptions: 0, public_show_assignees: 0, public_show_dates: 0 });
    const group = insert('KanbanGroup', { board_id: board, name: 'Workflow', position: 0, collapsed: 0 });
    const col = (name, position, outcome = null) => insert('KanbanColumn', { board_id: board, group_id: group, title: name, position, outcome });
    const build = col('Development', 0);
    const review = col('Review', 1);
    col('Done', 2, 'done');
    const worker = insert('Worker', { owner_user_id: user, space_id: space, name: 'Alex', specialty: 'Software Engineer', skill: 'Follow the synthetic task prompt.', active: 1, revision: 1, autonomy: 'full' });
    insert('WorkerStage', { column_id: build, board_id: board, worker_id: worker, owner_user_id: user, worker_type: 'ai', allow_repository_write: 1, on_move: 1, on_create: 0, max_retries: 2, revision: 1, success_column_id: review, instructions: 'Run the fixture task.', proof_required: 1 });
    insert('WorkerStage', { column_id: review, board_id: board, owner_user_id: user, worker_type: 'human', human_user_id: user, on_move: 1, on_create: 0, max_retries: 1, failure_column_id: build });
    let repo;
    const pullHost = await createPullHost(root, git, pr => {
        // Mirror the host's independently observed ref, with the same shape as a
        // synchronized PR. The product's run_artifact handler creates the link.
        insert('PullRequest', { repository_id: repo, number: pr.number, title: pr.title, state: 'open', is_draft: 1, head_branch: pr.branch, base_branch: 'main', head_sha: pr.head, html_url: pr.url });
    });
    repo = insert('GitRepository', { organization_id: 1, provider: 'gitea', owner, name: 'held', full_name: held, default_branch: 'main', html_url: pullHost.url + '/' + held, is_private: 1, sync_status: 'never' });
    db.prepare('INSERT INTO "BoardRepository" ("board_id","repository_id","position","created_at") VALUES (?,?,?,?)').run(board, repo, 0, now);
    insert('BoardGitSetting', { board_id: board, reference_prefix: 'SD', merge_moves_card: 1, open_moves_card: 0, link_by_convention: 1 });
    const sso = await startFakeSso({
        organizations: [{ id: 1, public_id: 'org-fixture', name: 'Fixture' }],
        people: [{ sub: '3', email: 'fixture@example.test', name: 'Fixture Owner', roles: { 1: 'owner' } }],
        oauth: true,
        setEnv: false,
    });
    const socket = net.createServer();
    const api = await listen(socket);
    const port = new URL(api).port;
    await new Promise(resolve => socket.close(resolve));
    const server = spawn(process.execPath, ['server.js'], {
        cwd: app,
        env: { ...env, HTTP_PORT: port, SSO_ORIGIN: sso.url, SSO_APP_TOKEN: sso.clientSecret, SYNC_INTERVAL_MS: '3600000', CODEBOOK_PUBLIC_URL: api },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const logs = [];
    server.stdout.on('data', buf => logs.push(String(buf)));
    server.stderr.on('data', buf => logs.push(String(buf)));
    const close = async () => {
        server.kill();
        await sso.close();
        pullHost.close();
        db.close();
    };
    try {
        await waitFor('CodeBook startup', async () => {
            if (server.exitCode !== null) throw new Error('CodeBook exited: ' + logs.join('').split('\n').filter(line => !/token|secret|password|key/i.test(line)).slice(-8).join('\n'));
            const res = await fetch(api + '/workspace/api/peers').catch(() => null);
            return res?.ok;
        }, 90000);
        const token = sso.oauth.mintAccessToken({ sub: '3', aud: api + '/mcp', clientName: 'Claude Code' });
        let rpc = 0;
        const call = async (name, args) => {
            const res = await fetch(api + '/mcp', {
                method: 'POST',
                headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer ' + token, 'user-agent': 'claude-code/2.1.332' },
                body: JSON.stringify({ jsonrpc: '2.0', id: ++rpc, method: 'tools/call', params: { name, arguments: args } }),
            });
            const parsed = await res.json();
            if (!res.ok || parsed.result?.isError || !parsed.result?.structuredContent) {
                const code = parsed.result?.structuredContent?.error?.code || parsed.error?.code;
                throw new Error(name + ' failed with ' + res.status + ' ' + (code || '') + ' ' + String(parsed.result?.structuredContent?.error?.message || parsed.error?.message || '').slice(0, 280));
            }
            return parsed.result.structuredContent;
        };
        const save = await fetch(api + '/kanban/api/proof/saveRecipe', {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: 'codebook_login=' + session },
            body: JSON.stringify({ room_id: room, repository_id: repo, recipe: { test: 'bash ./proof.sh' } }),
        });
        assert.ok(save.ok, 'save recipe: ' + save.status + ' ' + await save.clone().text());
        const recipe = row('SELECT id, revision FROM "RepositoryRecipe" WHERE repository_id = ?', repo);
        const story = (await call('start_story', { factory: title, title: 'Prove the nested checkout', run_location: 'here' })).story.story;
        const started = await waitFor('a run waiting for the local runner', async () => {
            const status = await call('story_status', { story });
            return status.waiting?.on === 'runner' && status.run?.where === 'here' && status.run;
        });
        return { api, token, call, story, run: started.run, pullHost, recipe, row, close };
    } catch (error) {
        await close();
        throw error;
    }
}
