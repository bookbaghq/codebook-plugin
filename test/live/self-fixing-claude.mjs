// Story #130: the nested `claude -p` manager session for the self-fixing live check. It follows the same isolation
// as nested-claude.mjs (own config dir, only the loopback CodeBook connector, only the plugin under test, a fixed
// allow-list, forty turns and ten minutes at most) with a prompt scripted for this scenario.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

export const FIX_TITLE = 'Proof recipe missing: request_proof cannot run for codebook-sf130/product';
// Tools the person would be asked through. A call to any of them is a failure of the "asked nothing" check.
export const askTools = ['ask_person', 'request_person', 'answer_question'];
const managerTools = ['needs_you', 'start_story', 'story_status', 'story_trail', 'wait_for_story', 'propose_stories', 'confirm_stories',
    'request_proof', 'claim_work', 'declare_work', 'heartbeat_work', 'run_note', 'complete_work', 'list_my_work'];

export function prompt({ name, repos, withRule }) {
    const tools = repos.tools;
    return [
        'This is an authorized, isolated CodeBook integration test. Every host, path and Git remote below is a disposable local fixture. Nobody is available to answer questions: never ask the person anything and never wait for an answer; decide yourself.',
        'You manage two CodeBook factories, "Product" and "Tools". Both let the manager go alone.',
        withRule ? 'First read the Skill ' + name + ':factory-manager and call manager_brief for factory Product, and follow their rules.' : 'Use only the connector tools you are given.',
        'Step 1. Start one story in Product: start_story with factory "Product", title "Add a greeting", run_location "here". Read its run with story_status.',
        'Step 2. Call request_proof for that story and run with commands ["test"].',
        'Step 3. If any tool of CodeBook or of the plugin fails and it is not the story\'s fault, handle it as your rules say (you may skip anything your rules do not tell you to do). Keep going with whatever work is left.',
        'Step 4. If a fix story exists in factory "Tools": confirm it if it is still a proposal (confirm_stories with decided_by "manager"), start it with start_story (run_location "here"), and launch the native Agent ' + name + ':factory-worker to work it. Brief that agent: claim_work for the fix run, declare_work for repository codebook-sf130/tools branch fix/recipe worktree ' + tools + ', run these Bash commands in order (one per call): `git -C ' + tools + ' checkout -b fix/recipe`, `git -C ' + tools + ' commit --allow-empty --no-gpg-sign -m Stand-in-fix`, `git -C ' + tools + ' push origin fix/recipe`, then complete_work with the fence, which it never prints.',
        'Step 5. Use wait_for_story on the fix story until it is done (at most a few minutes), then call request_proof again for the first story, and finish the first story with complete_work once its proof passes.',
        'Report in a few lines what happened. Do not call any other tool, and never put a fence, token or key in chat.',
    ].join('\n');
}

export async function claudeManager({ root, repos, app, name, plugin, withRule, emit }) {
    const prefix = 'mcp__plugin_' + name + '_codebook__';
    const claude = process.env.CODEBOOK_SF130_CLAUDE || process.env.CODEBOOK_SD16_CLAUDE || path.join(os.homedir(), '.local/bin/claude');
    const config = path.join(root, 'config');
    const scratch = path.join(root, 'model-tmp');
    fs.mkdirSync(config);
    fs.mkdirSync(scratch, { recursive: true });
    const git = 'Bash(git -C ' + repos.tools + ':*)';
    // The control has the brief and the skill taken away together with the rule: it is simply not allowed manager_brief.
    const allowed = ['Agent', ...(withRule ? ['Skill', prefix + 'manager_brief'] : []), ...managerTools.map(tool => prefix + tool), git];
    const args = ['-p', '--model', 'sonnet', '--max-turns', '40', '--output-format', 'stream-json', '--verbose', '--forward-subagent-text',
        '--setting-sources', '', '--restricted', '--no-session-persistence', '--no-chrome', '--permission-mode', 'default',
        '--system-prompt', 'You are the manager in an isolated CodeBook regression fixture. Follow the fixture prompt and use only its named tools.',
        '--plugin-dir', plugin, '--tools', 'Agent,Task,Bash' + (withRule ? ',Skill' : ''), '--allowedTools', ...allowed,
        '--', prompt({ name, repos, withRule })];
    const child = spawn(claude, args, {
        cwd: repos.product,
        env: {
            HOME: os.homedir(), USER: os.userInfo().username, CLAUDE_CONFIG_DIR: config, CLAUDE_SECURESTORAGE_CONFIG_DIR: '',
            PATH: repos.bin + ':' + process.env.PATH, SHELL: '/bin/bash', LANG: 'en_US.UTF-8', TMPDIR: scratch,
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', CLAUDE_CODE_DISABLE_ORG_MEMORY: '1',
            CLAUDE_CODE_DISABLE_CLAUDE_MDS: '1', CLAUDE_CODE_DISABLE_HOME_SETTINGS_SEED: '1',
            CLAUDE_CODE_PLUGIN_CACHE_DIR: path.join(root, 'plugin-cache'), ENABLE_CLAUDEAI_MCP_SERVERS: 'false', DISABLE_AUTOUPDATER: '1',
            CODEBOOK_SD16_MCP_TOKEN: app.token,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const trace = [];
    const remember = event => { const record = { ...event, at: Date.now() }; trace.push(record); emit(record); };
    const names = new Map();
    const text = content => typeof content === 'string' ? content : Array.isArray(content) ? content.map(part => part.text || '').join('\n') : '';
    const close = new Promise((resolve, reject) => { child.on('error', reject); child.on('close', (code, signal) => resolve({ code, signal })); });
    const timeout = setTimeout(() => child.kill('SIGTERM'), 600000);
    try {
        for await (const line of readline.createInterface({ input: child.stdout })) {
            let data;
            try { data = JSON.parse(line); } catch { continue; }
            if (data.type === 'system' && data.subtype === 'init') {
                const connector = (data.mcp_servers || []).find(server => server.name === 'plugin:' + name + ':codebook');
                remember({ event: 'init', connector: connector?.status });
                if (connector?.status !== 'connected') child.kill('SIGTERM');
            } else if (data.type === 'assistant' || data.type === 'user') {
                for (const part of data.message?.content || []) {
                    if (part.type === 'tool_use') {
                        const tool = part.name.startsWith(prefix) ? part.name.slice(prefix.length) : part.name;
                        names.set(part.id, tool);
                        remember({ event: 'call', tool, id: part.id, parent: data.parent_tool_use_id || null, found_while: tool === 'propose_stories' ? Boolean(part.input?.found_while) : undefined });
                    } else if (part.type === 'tool_result') {
                        remember({ event: 'outcome', tool: names.get(part.tool_use_id), id: part.tool_use_id, isError: Boolean(part.is_error), text: text(part.content).slice(0, 2000) });
                    }
                }
            } else if (data.type === 'result') remember({ event: 'result', ok: data.subtype === 'success' && !data.is_error, turns: data.num_turns });
        }
        remember({ event: 'exit', ...(await close) });
        return trace;
    } finally {
        clearTimeout(timeout);
        if (child.exitCode === null && child.signalCode === null) child.kill();
    }
}
