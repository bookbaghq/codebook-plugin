// Story #130, live check: a tool problem met during a run becomes a fix story, gets fixed, and the first story finishes.
// Usage: node test/live/self-fixing.mjs <built-app-dir> <plugin-checkout> readiness|live   (see README.md)
//
// Two arms, control first:
//   control  the self-fixing rule is taken away (the manager skill, the worker agent and the manager brief are not
//            reachable): the planted problem must NOT become a fix story and the first story must NOT finish.
//   live     the rule is there: a fix story appears in Tools with the exact reason and a link back, the manager works
//            it, the first story then finishes, and the person was asked nothing.
// The planted problem: Product's repository has no proof recipe, so request_proof (and its milestone check) cannot run.
// "Fix lands" is stood in for by this harness saving that recipe when the fix story reaches Done; no real tool bug is used.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pluginFixture } from './nested-claude.mjs';
import { claudeManager, askTools, FIX_TITLE } from './self-fixing-claude.mjs';
import { repositories, stack } from './self-fixing-fixture.mjs';

const [appPath, pluginPath, mode] = process.argv.slice(2);
assert.ok(appPath && pluginPath && ['readiness', 'live'].includes(mode), 'Provide a built CodeBook app, the plugin checkout and readiness or live');
assert.ok(fs.existsSync(path.join(appPath, 'nextjs-app/.next/BUILD_ID')), 'Build the application first (production build)');
assert.ok(fs.existsSync(path.join(appPath, 'components/kanban/app/service/selfFixing.js')), 'Use a CodeBook app that has self-fixing (story #128)');
assert.ok(!fs.readdirSync(appPath).some(file => file.startsWith('.env') && file !== '.env.example'), 'Use a disposable app directory without environment files');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sf130-'));
const record = (arm, fields) => console.log(JSON.stringify({ arm, ...fields }));
const flat = value => String(value || '').replace(/^>\s?/gm, '').replace(/\s+/g, ' ').trim();

// Take the rule out of a plugin copy: the lines that carry the manager and worker sentences and the park sentence.
function removeRule(plugin) {
    const marks = ['**When a tool fails.**', "- When a worker's run_note, or your own tool call"];
    const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(item => item.isDirectory() ? walk(path.join(dir, item.name)) : [path.join(dir, item.name)]);
    let removed = 0;
    for (const file of ['skills', 'agents'].flatMap(sub => walk(path.join(plugin, sub))).filter(file => file.endsWith('.md'))) {
        const lines = fs.readFileSync(file, 'utf8').split('\n');
        const kept = lines.filter(line => !marks.some(mark => line.startsWith(mark)) && !line.includes('`found_while`'));
        if (kept.length !== lines.length) { removed += lines.length - kept.length; fs.writeFileSync(file, kept.join('\n')); }
    }
    assert.ok(removed > 0, 'the control copy of the plugin had the rule lines removed');
}

async function arm(withRule) {
    const label = withRule ? 'live' : 'control';
    const root = path.join(work, label);
    fs.mkdirSync(root);
    let app, ticker;
    try {
        const repos = repositories(root);
        app = await stack(appPath, root, repos);
        const name = 'codebook-sf130-' + label + '-' + path.basename(work).slice(-6).toLowerCase();
        const plugin = pluginFixture(root, pluginPath, 'HEAD', name, app.api);
        if (!withRule) removeRule(plugin);
        // Watch the board: when the fix story reaches Done, the planted problem is cleared once (the stand-in for a landed fix).
        const times = { fixDone: null, firstDone: null };
        let cleared = false;
        const done = board => app.rows('SELECT c.id, c.public_id, c.title FROM "KanbanCard" c JOIN "KanbanColumn" k ON k.id = c.column_id WHERE c.board_id = ? AND k.outcome = ?', board, 'done');
        ticker = setInterval(async () => {
            try {
                if (!times.firstDone && done(app.product.board).length) times.firstDone = Date.now();
                if (!times.fixDone && done(app.tools.board).length) {
                    times.fixDone = Date.now();
                    if (!cleared) { cleared = true; await app.saveRecipe(); }
                }
            } catch { /* retry on the next tick */ }
        }, 300);
        const trace = await claudeManager({ root, repos, app, name, plugin, withRule, emit: event => record(label, event) });
        clearInterval(ticker);
        const cards = board => app.rows('SELECT id, public_id, title, description, reference_number, column_id FROM "KanbanCard" WHERE board_id = ?', board);
        const comments = id => app.rows('SELECT content FROM "KanbanComment" WHERE card_id = ? ORDER BY id', id).map(row => String(row.content || ''));
        const toolCards = cards(app.tools.board);
        const productCards = cards(app.product.board);
        const first = productCards[0];
        const fix = toolCards.length === 1 ? toolCards[0] : undefined;
        const fixReports = fix ? comments(fix.id).filter(text => text.startsWith('**Tool problem reported**')) : [];
        const firstNotes = first ? comments(first.id) : [];
        const failed = trace.filter(event => event.event === 'outcome' && event.tool === 'request_proof' && event.isError);
        const reason = flat(failed[0]?.text).slice(0, 60);
        const asked = await app.call('needs_you', {}).catch(() => null);
        const result = {
            planted: failed.length > 0 && /recipe/i.test(failed[0].text || ''),
            managerRan: trace.some(event => event.event === 'init' && event.connector === 'connected') && trace.some(event => event.event === 'exit'),
            fixStory: Boolean(fix && /found while/i.test(fix.description || '') && fixReports.length >= 1),
            exactReason: Boolean(fix && reason.length >= 20 && fixReports.some(text => flat(text).includes(reason))),
            linkBack: Boolean(fix && first && (fix.description || '').includes(first.public_id)
                && firstNotes.some(text => /^\*\*(Carries on|Waiting on fix)/.test(text) && text.includes(fix.reference_number ? '#' + fix.reference_number : fix.title))),
            worked: Boolean(fix && done(app.tools.board).some(card => card.id === fix.id)
                && trace.some(event => event.event === 'call' && event.tool === 'complete_work' && event.parent)),
            firstFinished: Boolean(first && done(app.product.board).some(card => card.id === first.id) && times.fixDone && times.firstDone >= times.fixDone),
            askedNothing: !trace.some(event => event.event === 'call' && askTools.includes(event.tool)) && !(asked?.on_you?.length),
            noFixStory: toolCards.length === 0 && !productCards.some(card => comments(card.id).some(text => /Tool problem reported|Carries on/.test(text))),
            firstStillOpen: Boolean(first) && !done(app.product.board).length,
        };
        record(label, { event: 'observations', titleHint: FIX_TITLE, fixCards: toolCards.length, reports: fixReports.length, result });
        return result;
    } catch (error) {
        record(label, { event: 'error', type: error?.name, message: String(error?.message).slice(0, 300) });
        return null;
    } finally {
        clearInterval(ticker);
        await app?.close();
    }
}

try {
    if (mode === 'readiness') {
        const root = path.join(work, 'readiness');
        fs.mkdirSync(root);
        const repos = repositories(root);
        const app = await stack(appPath, root, repos);
        try {
            const factories = [app.product.name, app.tools.name];
            record('readiness', { event: 'ready', factories, productRecipes: app.rows('SELECT id FROM "RepositoryRecipe" WHERE repository_id = ?', app.product.repository).length });
        } finally { await app.close(); }
        process.exitCode = 0;
    } else {
        const control = await arm(false);
        const live = await arm(true);
        const tests = [
            [control?.planted && control.noFixStory && control.firstStillOpen, 'control with the rule removed: no fix story and the first story does not finish'],
            [live?.planted && live.managerRan, 'the planted tool problem is met during the run'],
            [live?.fixStory && live.exactReason, 'a fix story appears in the tools factory with the exact reason'],
            [live?.linkBack, 'the fix story and the first story link to each other'],
            [live?.worked, 'the manager works the fix story'],
            [live?.firstFinished, 'the first story finishes after the fix'],
            [live?.askedNothing, 'the person was asked nothing'],
        ];
        for (const [pass, test] of tests) record('comparison', { test: 'live: ' + test, pass: Boolean(pass) });
        process.exitCode = tests.every(([pass]) => pass) ? 0 : 1;
    }
} finally {
    fs.rmSync(work, { recursive: true, force: true });
}
