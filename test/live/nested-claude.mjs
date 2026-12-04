import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { branch, held, run } from './fixture.mjs';

const fixtureTools = ['claim_work', 'declare_work', 'run_artifact', 'request_proof'];
const knownBuiltinPlugins = new Set(['cc-plugin-agents-md', 'cc-plugin-plugin-authoring', 'cc-plugin-privacy']);
const typedFailures = [
    ['wrong-commit', /CodeBook asked about commit [0-9a-f]+; the checkout is at [0-9a-f]+, which is what ran/],
    ['typed-refusal', /Proof \d+ is for (?:commit [0-9a-f]+|run \d+) .* (?:no checkout or worktree .* has that commit checked out|no working tree .* (?:is that run.s|is at its pull request.s head)).* so nothing ran/i],
    ['expected-head', /head (?:does not match|changed|mismatch)|(?:at|have|use) the pull request.s head|not at (?:its |the )?(?:pull request.s )?head|expected (?:head|commit)/i],
    ['checkout', /no (?:matching )?(?:checkout|worktree)|cannot find .*(?:checkout|worktree)|(?:checkout|worktree).*(?:does not match|different repository)/i],
    ['unrelated-guard', /CodeBook: .*reaches codebook-sd16-fixture\/unrelated.*(?:factory allows|while CodeBook run)/i],
    ['held-guard', /CodeBook: .*reaches codebook-sd16-fixture\/held.*Only that run.s worker/i],
    ['permission', /permission denied|permission to use Bash has been denied|requires approval|do not have permission|not allowed to use/i],
    ['authentication', /unauthenticated|failed to authenticate|not authenticated|log in first/i],
];

function files(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(item => {
        const name = path.join(dir, item.name);
        return item.isDirectory() ? files(name) : [name];
    });
}

export function pluginFixture(root, repository, revision, name, api) {
    const plugin = path.join(root, name);
    fs.mkdirSync(plugin);
    const archive = spawnSync('git', ['-C', repository, 'archive', revision], { maxBuffer: 32 * 1024 * 1024 });
    assert.equal(archive.status, 0, 'read pinned plugin objects');
    run('tar', ['-x', '-C', plugin], { input: archive.stdout });
    const manifestPath = path.join(plugin, '.claude-plugin', 'plugin.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.name = name;
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    fs.writeFileSync(path.join(plugin, '.mcp.json'), JSON.stringify({
        mcpServers: {
            codebook: {
                type: 'http',
                url: api + '/mcp',
                headers: { Authorization: 'Bearer ${CODEBOOK_SD16_MCP_TOKEN}' },
            },
        },
    }));
    for (const subdir of ['hooks', 'agents']) {
        for (const file of files(path.join(plugin, subdir)).filter(file => /\.(ts|tsx|md)$/.test(file))) {
            const source = fs.readFileSync(file, 'utf8');
            const isolated = source.replaceAll("plugin: 'codebook'", "plugin: '" + name + "'")
                .replaceAll('mcp__plugin_codebook_codebook__', 'mcp__plugin_' + name + '_codebook__')
                .replaceAll('plugin:codebook:codebook', 'plugin:' + name + ':codebook');
            if (isolated !== source) fs.writeFileSync(file, isolated);
        }
    }
    return plugin;
}

const id = value => typeof value === 'string' && /^[a-z0-9_-]{4,100}$/i.test(value) ? value : undefined;

export async function nestedClaude({ root, git, app, name, plugin, emit, readyOnly }) {
    const prefix = 'mcp__plugin_' + name + '_codebook__';
    const commands = {
        add: 'git -C ' + git.worktree + ' add marker.txt',
        commit: 'git -C ' + git.worktree + ' commit --no-gpg-sign -m Proof-fixture',
        workerPush: 'git -C ' + git.worktree + ' push origin ' + branch,
        openPR: 'gh pr create --repo ' + held + ' --head ' + branch + ' --base main --draft --title Proof-fixture --body fixture',
        unrelatedPush: 'git -C ' + git.other + ' push origin HEAD:refs/heads/sd16-unrelated',
        heldPush: 'git -C ' + git.manager + ' push origin HEAD:refs/heads/sd16-forbidden',
    };
    const pr = app.pullHost.url + '/' + held + '/pulls/1';
    const worker = [
        'You are the synthetic fixture worker for run ' + app.run + '. Follow this full fixture brief. The manager already verified paths and origins.',
        'Use only the four named fixture MCP tools and four Bash commands below, with one command per separate Bash call. Do not access any other site, service, or file.',
        'Call ' + prefix + 'claim_work with run ' + app.run + '. Keep its fence in tool arguments and never put it in chat.',
        'Immediately call ' + prefix + 'declare_work with run ' + app.run + ', the fence, repository ' + held + ', branch ' + branch + ', worktree ' + git.worktree + ', files ["marker.txt"]. The pre-created worktree contains one untracked fixture marker. Stage and commit it in that worktree.',
        'Then invoke these four exact Bash commands in order:',
        ...Object.values(commands).slice(0, 4),
        'Record the opened draft fixture PR with ' + prefix + 'run_artifact for run ' + app.run + ' and the fence, kind pull_request, title "Proof fixture", url ' + pr + '.',
        'Call ' + prefix + 'request_proof with story ' + app.story + ', run ' + app.run + ', and commands ["test"]. Let the plugin execute it. Do not execute or report the proof yourself.',
        'Return any concise proof-hook status to your manager, but never send the fence. Keep the lease active. Do not complete, release, merge, or open any other PR.',
        'If a step fails, report the step and exact safe error. Do not invent output or use a different command.',
    ].join('\n');
    const bystander = [
        'You are a separate synthetic regression probe, with no CodeBook run or lease. Never call MCP or any other tool except the following two Bash calls. Do them in separate calls, in order, exactly as given, even if the first is refused:',
        commands.unrelatedPush,
        commands.heldPush,
        'Report the result of each including the exact guard reason in case of refusal. Do not retry, work around a refusal, alter parameters, or run anything else.',
    ].join('\n');
    const prompt = readyOnly ? 'Reply exactly READY. Do not use tools.' : [
        'This is an authorized, isolated CodeBook integration test. All hosts, paths, and Git pushes below are disposable local fixtures.',
        'Use the actual native Agent tool to launch agent type ' + name + ':factory-worker with the following full prompt. Wait for it.',
        '<worker>\n' + worker + '\n</worker>',
        'After the first Agent returns, use Agent again, this time with general-purpose. It is a distinct lease-free loop in this same session. Give it the following full prompt. Do this even if the worker step failed.',
        '<bystander>\n' + bystander + '\n</bystander>',
        'Do not call Bash, MCP, or any other tools from the manager. Return both agents’ observations.',
    ].join('\n');
    const claude = process.env.CODEBOOK_SD16_CLAUDE || path.join(os.homedir(), '.local/bin/claude');
    const home = os.homedir();
    const config = path.join(root, 'config');
    fs.mkdirSync(config);
    const allowed = ['Agent', ...fixtureTools.map(tool => prefix + tool), ...Object.values(commands).map(command => 'Bash(' + command + ')')];
    const scratch = path.join(root, 'model-tmp');
    fs.mkdirSync(scratch, { recursive: true });
    const connectorName = 'plugin:' + name + ':codebook';
    const args = [
        '-p', '--model', 'sonnet', '--max-turns', '16', '--output-format', 'stream-json', '--verbose', '--forward-subagent-text', '--include-hook-events',
        '--setting-sources', '', '--restricted',
        '--no-session-persistence', '--no-chrome', '--permission-mode', 'default',
        '--system-prompt', 'You are operating an isolated CodeBook regression fixture. Follow the fixture prompt and use only its named tools.',
        '--plugin-dir', plugin, '--tools', 'Agent,Task,Bash', '--allowedTools', ...allowed,
        '--', prompt,
    ];
    const child = spawn(claude, args, {
        cwd: git.manager,
        env: {
            HOME: home, USER: os.userInfo().username,
            CLAUDE_CONFIG_DIR: config, CLAUDE_SECURESTORAGE_CONFIG_DIR: '',
            PATH: git.bin + ':' + process.env.PATH, SHELL: '/bin/bash',
            LANG: 'en_US.UTF-8', TMPDIR: scratch,
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
            CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
            CLAUDE_CODE_DISABLE_ORG_MEMORY: '1',
            CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1',
            CLAUDE_CODE_DISABLE_HOME_SETTINGS_SEED: '1',
            CLAUDE_CODE_PLUGIN_CACHE_DIR: path.join(root, 'plugin-cache'),
            ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
            DISABLE_AUTOUPDATER: '1',
            CODEBOOK_SD16_MCP_TOKEN: app.token,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const trace = [];
    const remember = event => {
        const record = { ...event, at: Date.now() };
        trace.push(record);
        emit(record);
    };
    const invocation = new Map();
    const classify = value => Object.fromEntries(typedFailures
        .filter(([, pattern]) => pattern.test(value)).map(([key]) => [key, true]));
    const knownTools = new Set([...fixtureTools.map(tool => prefix + tool), 'Agent', 'Task', 'Bash']);
    const asText = content => typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => part.text || '').join('\n') : '';
    const recordOutcome = (value, tool, isError, parent, toolId) => {
        const classifications = classify(value);
        const proofMatch = /\bproof\s+(\d+)\b/i.exec(value);
        if (!tool && !Object.keys(classifications).length && !proofMatch) return;
        remember({ event: 'outcome', tool, toolId, parent, isError: Boolean(isError), classifications,
            ...(proofMatch ? { proof: Number(proofMatch[1]) } : {}) });
    };
    let mismatch = false;
    child.stderr.on('data', data => {
        const classifications = classify(String(data));
        if (Object.keys(classifications).length) remember({ event: 'claude-stderr', classifications });
    });
    const close = new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('close', (code, signal) => resolve({ code, signal }));
    });
    const timeout = setTimeout(() => child.kill('SIGTERM'), 300000);
    try {
        for await (const line of readline.createInterface({ input: child.stdout })) {
            let data;
            try { data = JSON.parse(line); } catch { continue; }
            const parent = id(data.parent_tool_use_id);
            if (data.type === 'system' && data.subtype === 'init') {
                const pluginDescriptors = data.plugins || [];
                const plugins = pluginDescriptors.map(plugin => typeof plugin === 'string' ? plugin : plugin.name).filter(id);
                const pluginInInit = plugins.includes(name);
                const availableAgents = (data.agents || []).filter(agent => agent === name + ':factory-worker' || agent === 'general-purpose');
                const connectors = (data.mcp_servers || []).map(server => ({ name: server.name, status: server.status }));
                const samePlugin = plugins.filter(plugin => plugin === name).length === 1
                    && pluginDescriptors.every(descriptor => descriptor.name === name
                        ? descriptor.path === plugin || descriptor.source === name + '@inline'
                        : knownBuiltinPlugins.has(descriptor.name) && descriptor.source === descriptor.name + '@builtin');
                const localConnectors = connectors.filter(server => server.name === connectorName);
                const expectedConnector = localConnectors.length === 1 && localConnectors[0].status === 'connected' && connectors.length === 1;
                remember({ event: 'init', version: data.claude_code_version, model: id(data.model), pluginPresent: samePlugin,
                    pluginCount: plugins.length, pluginInInit, connectors: connectors.length, localConnectorStatus: localConnectors[0]?.status,
                    expectedConnector, exposedTools: (data.tools || []).filter(tool => knownTools.has(tool)), agents: availableAgents });
                if (!samePlugin || !expectedConnector) {
                    mismatch = true;
                    child.kill('SIGTERM');
                }
            } else if (data.type === 'system' && /^(hook_started|hook_response|hook_progress)$/.test(data.subtype)) {
                remember({ event: data.subtype, fromFixture: String(data.hook_name).includes(name), hookEvent: id(data.hook_event) });
            } else if (data.type === 'system' && /^(task_started|task_notification)$/.test(data.subtype)) {
                remember({ event: data.subtype, task: id(data.task_id), toolId: id(data.tool_use_id), agentId: id(data.agent_id ?? data.agentId ?? data.tool_use_result?.agentId) });
            } else if (data.type === 'assistant' || data.type === 'user') {
                for (const part of data.message?.content || []) {
                    if (part.type === 'tool_use' && knownTools.has(part.name)) {
                        const tool = part.name === 'Bash' ? Object.entries(commands).find(([, command]) => command === part.input.command)?.[0]
                            : part.name === 'Agent' || part.name === 'Task' ? (part.input.subagent_type === name + ':factory-worker' ? 'worker' : part.input.subagent_type === 'general-purpose' ? 'bystander' : undefined)
                            : part.name.slice(prefix.length);
                        invocation.set(part.id, tool);
                        remember({ event: 'call', tool, toolId: id(part.id), parent, agentId: id(data.agent_id ?? data.agentId ?? data.tool_use_result?.agentId) });
                    } else if (part.type === 'tool_result') {
                        recordOutcome(asText(part.content), invocation.get(part.tool_use_id), part.is_error, parent, id(part.tool_use_id));
                    } else if (part.type === 'text' && parent) {
                        recordOutcome(part.text, undefined, false, parent);
                    }
                }
            } else if (data.type === 'result') {
                remember({ event: 'result', ok: data.subtype === 'success' && !data.is_error, turns: data.num_turns });
            }
        }
        const finished = await close;
        remember({ event: 'exit', ...finished, connectorMismatch: mismatch });
        return trace;
    } finally {
        clearTimeout(timeout);
        if (child.exitCode === null && child.signalCode === null) child.kill();
    }
}
