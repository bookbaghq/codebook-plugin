// Story #130 fixture: a local CodeBook stack with two factories, each working its own local Git repository.
//   Product  works codebook-sf130/product. It has NO proof recipe: this is the planted tool problem (its proof and
//            milestone check cannot run until a recipe exists).
//   Tools    works codebook-sf130/tools, a stand-in "tools" repository.
// Both factories let the manager go alone: their manager agent holds the rule allow confirm_stories(decided_by=manager)
// (the app's managerRules.js since 7 Dec 2026). The model is scripted: the nested `claude -p`
// session follows a fixed prompt (self-fixing-claude.mjs); the stack itself needs no outside model.
// Nothing here touches production, GitHub or a real account.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { run, waitFor } from './fixture.mjs';

export const owner = 'codebook-sf130';
export const productSlug = owner + '/product';
export const toolsSlug = owner + '/tools';

export function repositories(root) {
    const bareRoot = path.join(root, 'bare');
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    fs.mkdirSync(path.join(bareRoot, owner), { recursive: true });
    const git = (repo, ...args) => run('git', ['-C', repo, ...args]);
    const bare = slug => path.join(bareRoot, slug + '.git');
    const quoted = "'" + bareRoot.replaceAll("'", "'\\''") + "'";
    fs.writeFileSync(path.join(bin, 'ssh-fixture'), [
        '#!/bin/bash', 'set -eu', '[[ $# = 2 && "$1" = git@github.com ]] || exit 64', 'case "$2" in',
        ...[productSlug, toolsSlug].flatMap(slug => ['git-upload-pack', 'git-receive-pack'].map(command =>
            '  "' + command + " '" + slug + ".git'\"|\"" + command + " '/" + slug + ".git'\") exec " + command + ' ' + quoted + '/' + slug + '.git ;;')),
        '  *) exit 64 ;;', 'esac', '',
    ].join('\n'), { mode: 0o700 });
    const checkouts = {};
    for (const [key, slug, files] of [
        ['product', productSlug, { 'hello.txt': 'hello\n', 'proof.sh': '#!/bin/bash\nset -eu\ntest -f hello.txt\n' }],
        ['tools', toolsSlug, { 'README.md': 'Stand-in tools repository.\n' }],
    ]) {
        run('git', ['init', '--bare', '--initial-branch=main', bare(slug)]);
        const dir = path.join(root, key);
        run('git', ['init', '--initial-branch=main', dir]);
        git(dir, 'config', 'user.name', 'CodeBook fixture');
        git(dir, 'config', 'user.email', 'fixture@example.test');
        git(dir, 'config', 'core.hooksPath', path.join(root, 'empty-hooks'));
        for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body, { mode: name.endsWith('.sh') ? 0o755 : 0o644 });
        git(dir, 'add', '.');
        git(dir, 'commit', '--no-gpg-sign', '-m', 'Base');
        git(dir, 'remote', 'add', 'origin', 'git@github.com:' + slug + '.git');
        git(dir, 'config', 'core.sshCommand', 'bash ' + path.join(bin, 'ssh-fixture'));
        git(dir, 'config', 'ssh.variant', 'simple');
        git(dir, 'push', '-u', 'origin', 'main');
        checkouts[key] = dir;
    }
    return { bin, git, bare, ...checkouts };
}

const listen = server => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + server.address().port));
});

export async function stack(app, root, repos, { plantRecipe = false } = {}) {
    const require = createRequire(path.join(app, 'package.json'));
    const Database = require('better-sqlite3');
    const { startFakeSso } = await import(pathToFileURL(path.join(app, 'test/support/fake-sso.mjs')));
    const database = path.join(root, 'codebook.sqlite3');
    const env = {
        PATH: process.env.PATH, HOME: os.homedir(), LANG: 'en_US.UTF-8', SHELL: '/bin/bash', TMPDIR: os.tmpdir(), NEXT_TELEMETRY_DISABLED: '1',
        master: 'testing', NODE_ENV: 'test', MR_SILENT_MIGRATIONS: 'true', MR_POOL_IDLE_MS: '0',
        MASTERRECORD_CONNECTION_OVERRIDE: JSON.stringify({ type: 'sqlite', connection: database }),
        OPENBOOK_ENCRYPTION_KEY: crypto.randomBytes(32).toString('hex'),
    };
    for (const step of [['scripts/bootstrap-codebook.mjs', 'testing'], ['scripts/ensure-required-indexes.mjs'], ['scripts/fresh-database-baseline.mjs']]) run(process.execPath, step, { cwd: app, env });
    const db = new Database(database);
    db.pragma('busy_timeout = 5000');
    const now = Date.now();
    const rows = (sql, ...args) => db.prepare(sql).all(...args);
    const row = (sql, ...args) => db.prepare(sql).get(...args);
    const insert = (table, values) => {
        const record = { created_at: now, updated_at: now, ...values };
        const columns = Object.keys(record);
        return Number(db.prepare(`INSERT INTO "${table}" (${columns.map(c => '"' + c + '"').join(',')}) VALUES (${columns.map(() => '?').join(',')}) RETURNING id`).get(...Object.values(record)).id);
    };
    const auth = insert('Auth', { email: 'fixture@example.test', sso_sub: '3', login_counter: 1, status: 'active' });
    const user = insert('User', { auth_id: auth });
    const session = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO "AuthSession" ("auth_id","token","sso_sid","user_agent","created_at") VALUES (?,?,?,?,?)').run(auth, session, 'sid-3', 'fixture browser', now);
    const space = insert('Space', { public_id: 'codebooksf130fixture', organization_id: 1, name: 'Fixtures', description: '', visibility: 'certain', created_by: user });
    insert('Member', { space_id: space, user_id: user, email: 'fixture@example.test', read_permission: 1, write_permission: 1, admin_permission: 1, is_owner: 1, is_guest: 0 });
    const section = insert('Section', { space_id: space, name: 'Factories', position: 0, collapsed: 0 });
    const worker = insert('Worker', { owner_user_id: user, space_id: space, name: 'Builder', specialty: 'Software Engineer', skill: 'Follow the scripted task.', active: 1, revision: 1 });
    // The factories' manager agent. Its rule, not a factory setting, lets it confirm the stories it wrote.
    const manager = insert('Worker', { owner_user_id: user, space_id: space, name: 'Manager', specialty: 'Manager', skill: 'Manage the scripted factory.', active: 1, revision: 1 });
    insert('AgentRule', { worker_id: manager, decision: 'allow', tool: 'confirm_stories', matcher: 'decided_by=manager', origin: 'person', created_by_user_id: user });
    const factory = (name, slug, position, proof) => {
        const room = insert('Room', { public_id: 'sf130' + name.toLowerCase(), space_id: space, type: 4, user_id: user, name, visibility: 'everyone', section_id: section, position, archived: 0 });
        const board = insert('KanbanBoard', { room_id: room, name: 'Delivery', is_public: 0, api_enabled: 1, public_show_descriptions: 0, public_show_assignees: 0, public_show_dates: 0 });
        const group = insert('KanbanGroup', { board_id: board, name: 'Workflow', position: 0, collapsed: 0 });
        const build = insert('KanbanColumn', { board_id: board, group_id: group, title: 'Build', position: 0 });
        const done = insert('KanbanColumn', { board_id: board, group_id: group, title: 'Done', position: 1, outcome: 'done' });
        insert('WorkerStage', { column_id: build, board_id: board, worker_id: worker, owner_user_id: user, worker_type: 'ai', allow_repository_write: 1, on_move: 1, on_create: 0, max_retries: 2, revision: 1, success_column_id: done, instructions: 'Do the scripted task.', proof_required: proof ? 1 : 0 });
        insert('WorkflowSupervisor', { board_id: board, worker_id: manager, enabled: 1, revision: 1 });
        insert('FactoryControl', { room_id: room, paused: 0, revision: 1 });
        const [repoOwner, repoName] = slug.split('/');
        const repository = insert('GitRepository', { organization_id: 1, provider: 'gitea', owner: repoOwner, name: repoName, full_name: slug, default_branch: 'main', html_url: 'http://127.0.0.1:9/' + slug, is_private: 1, sync_status: 'never' });
        db.prepare('INSERT INTO "BoardRepository" ("board_id","repository_id","position","created_at") VALUES (?,?,?,?)').run(board, repository, 0, now);
        return { name, room, board, build, done, repository };
    };
    const product = factory('Product', productSlug, 0, true);
    const tools = factory('Tools', toolsSlug, 1, false);

    const sso = await startFakeSso({
        organizations: [{ id: 1, public_id: 'org-fixture', name: 'Fixture' }],
        people: [{ sub: '3', email: 'fixture@example.test', name: 'Fixture Owner', roles: { 1: 'owner' } }],
        oauth: true, setEnv: false,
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
    const close = async () => { server.kill(); await sso.close(); db.close(); };
    try {
        await waitFor('CodeBook startup', async () => {
            if (server.exitCode !== null) throw new Error('CodeBook exited: ' + logs.join('').split('\n').filter(line => !/token|secret|password|key/i.test(line)).slice(-8).join('\n'));
            return (await fetch(api + '/workspace/api/peers').catch(() => null))?.ok;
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
            if (!res.ok || parsed.result?.isError || !parsed.result?.structuredContent) throw new Error(name + ' failed: ' + String(parsed.result?.structuredContent?.error?.message || parsed.error?.message || res.status).slice(0, 280));
            return parsed.result.structuredContent;
        };
        // The planted problem: Product has no recipe. `saveRecipe` is how the person (or a landed tool fix) gives it one.
        const saveRecipe = async () => {
            const res = await fetch(api + '/kanban/api/proof/saveRecipe', {
                method: 'POST', headers: { 'content-type': 'application/json', cookie: 'codebook_login=' + session },
                body: JSON.stringify({ room_id: product.room, repository_id: product.repository, recipe: { test: 'bash ./proof.sh' } }),
            });
            assert.ok(res.ok, 'save recipe: ' + res.status);
        };
        if (plantRecipe) await saveRecipe();
        assert.equal(rows('SELECT id FROM "RepositoryRecipe" WHERE repository_id = ?', product.repository).length, plantRecipe ? 1 : 0, 'the product repository starts without a proof recipe');
        return { api, token, call, rows, row, product, tools, saveRecipe, close };
    } catch (error) {
        await close();
        throw error;
    }
}
