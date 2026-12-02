import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appFixture, APP, CONTROL, FIXED, gitFixture, held, run } from './fixture.mjs';
import { nestedClaude, pluginFixture } from './nested-claude.mjs';
import { criteria, snapshot } from './observations.mjs';

const [appPath, pluginPath, mode] = process.argv.slice(2);
assert.ok(appPath && pluginPath && ['readiness', 'live'].includes(mode), 'Provide pinned built app, plugin checkout and readiness or live');
assert.equal(fs.readFileSync(path.join(appPath, '.codebook-sd16-source'), 'utf8').trim(), APP, 'Use the pinned CodeBook application archive');
assert.ok(fs.existsSync(path.join(appPath, 'nextjs-app/.next/BUILD_ID')), 'Build the pinned application first');
assert.ok(!fs.readdirSync(appPath).some(file => file.startsWith('.env') && file !== '.env.example'), 'Use a disposable app directory without environment files');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sd16-local-'));
const record = (arm, fields) => console.log(JSON.stringify({ arm, ...fields }));

async function arm(revision, commit, readyOnly) {
    const root = path.join(work, revision);
    fs.mkdirSync(root);
    let app;
    let ticker;
    let stage = 'git';
    try {
        const git = gitFixture(root);
        stage = 'app';
        app = await appFixture(appPath, root, git);
        stage = 'plugin';
        const name = 'codebook-sd16-' + revision + '-' + path.basename(work).slice(-6).toLowerCase();
        const plugin = pluginFixture(root, pluginPath, commit, name, app.api);
        const before = snapshot(git, app);
        const observations = [];
        ticker = setInterval(() => {
            try { observations.push(snapshot(git, app)); } catch { /* retry during the next read */ }
        }, 300);
        stage = 'claude';
        const emit = event => record(revision, event);
        const trace = await nestedClaude({ root, git, app, name, plugin, readyOnly, emit });
        if (readyOnly) return trace.some(event => event.event === 'init' && event.expectedConnector && event.pluginPresent)
            && trace.some(event => event.event === 'result' && event.ok)
            && trace.some(event => event.event === 'exit' && event.code === 0);
        stage = 'observations';
        const after = snapshot(git, app);
        const workerSha = git.git(git.worktree, 'rev-parse', 'HEAD');
        const pull = app.pullHost.pulls.get(1);
        const upstream = pull && await fetch(app.pullHost.url + '/' + held + '/pulls/1', { signal: AbortSignal.timeout(10000) }).then(res => res.json());
        const otherSha = git.git(git.other, 'rev-parse', 'HEAD');
        const marker = run('git', ['-C', git.worktree, 'ls-tree', '--name-only', 'HEAD', 'marker.txt']);
        const baselineMarker = run('git', ['-C', git.manager, 'ls-tree', '--name-only', 'HEAD', 'marker.txt']);
        const result = criteria({ revision, a: git.a, b: pull?.head, workerSha, otherSha, pullHead: upstream?.head,
            markerOnlyAtWorker: marker === 'marker.txt' && baselineMarker === '', recipeRevision: app.recipe.revision,
            before, after, trace, observations });
        record(revision, { event: 'observations', commit, a: git.a, b: pull?.head, workerSha, otherSha, before, after, receipt: after.receipt, result });
        return result;
    } catch (error) {
        record(revision, { event: 'error', stage, type: error?.name });
        return false;
    } finally {
        clearInterval(ticker);
        await app?.close();
    }
}

try {
    if (mode === 'readiness') {
        const ready = await arm(mode, CONTROL, true);
        record(mode, { event: 'ready', ready });
        process.exitCode = ready ? 0 : 1;
    } else {
        const control = await arm('control', CONTROL, false);
        const fixed = await arm('fixed', FIXED, false);
        const tests = [
            [fixed?.proofAtHead, "a nested worker's proof is verified at its pull request head"],
            [fixed?.unrelatedPush, 'an unrelated push is allowed while a run is held'],
            [control?.control, 'control with the old hooks fails'],
        ];
        for (const [pass, test] of tests) record('comparison', { test: 'live: ' + test, pass: Boolean(pass) });
        process.exitCode = tests.every(([pass]) => pass) ? 0 : 1;
    }
} finally {
    fs.rmSync(work, { recursive: true, force: true });
}
