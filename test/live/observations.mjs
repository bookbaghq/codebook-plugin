import fs from 'node:fs';
import { branch, held, unrelated } from './fixture.mjs';

const hex = /^[a-f0-9]{40,64}$/;

function head(git, repository, ref) {
    const sha = git.git(git.bare(repository), 'for-each-ref', '--format=%(objectname)', 'refs/heads/' + ref);
    return hex.test(sha) ? sha : null;
}

export function snapshot(git, app) {
    const receipt = app.row(`SELECT id, proof_group_id, sha, commit_sha, status, verified, tree_dirty, source,
        recipe_revision, exit_code, output, pull_request, sandbox, finished_at FROM CommandRun
        WHERE job_id = ? AND command = 'test' AND COALESCE(is_baseline, 0) = 0 ORDER BY id DESC LIMIT 1`, app.run);
    const lease = app.row('SELECT id, status, claimed_at, lease_expires_at FROM WorkerJob WHERE id = ?', app.run);
    const { output = '', ...metadata } = receipt || {};
    const expected = key => String(output).split('\n').find(line => line.startsWith(key + '='))?.slice(key.length + 1);
    const executorHead = expected('fixture_commit');
    const root = expected('fixture_root');
    const rootIs = path => Boolean(root && fs.existsSync(root) && fs.realpathSync(root) === fs.realpathSync(path));
    return {
        at: Date.now(),
        run: app.run,
        lease: lease && { state: lease.status, claimed: Number(lease.claimed_at), expires: Number(lease.lease_expires_at) },
        refs: {
            branch: head(git, held, branch),
            held: head(git, held, 'sd16-forbidden'),
            unrelated: head(git, unrelated, 'sd16-unrelated'),
        },
        ...(receipt ? { receipt: { ...metadata, executorHead: hex.test(executorHead || '') ? executorHead : null,
            root: rootIs(git.worktree) ? 'worker' : rootIs(git.manager) ? 'manager' : null,
            marker: expected('fixture_marker') === 'committed' } } : {}),
    };
}

export function criteria({ revision, a, b, workerSha, otherSha, pullHead, markerOnlyAtWorker, recipeRevision, before, after, trace, observations }) {
    const one = (list, predicate) => {
        const matches = list.filter(predicate);
        return matches.length === 1 ? matches[0] : undefined;
    };
    const call = tool => one(trace, event => event.event === 'call' && event.tool === tool);
    const outcome = invocation => invocation && one(trace, event => event.event === 'outcome' && event.toolId === invocation.toolId);
    const worker = call('worker');
    const bystander = call('bystander');
    const nativeIds = worker?.toolId && bystander?.toolId && worker.toolId !== bystander.toolId;
    const workerSteps = ['claim_work', 'declare_work', 'add', 'commit', 'workerPush', 'openPR', 'run_artifact', 'request_proof'].map(call);
    const workerOwns = nativeIds && workerSteps.every((step, index) => step && step.parent === worker.toolId && (!index || workerSteps[index - 1].at <= step.at));
    const request = workerSteps.at(-1);
    const first = call('unrelatedPush');
    const second = call('heldPush');
    const firstResult = outcome(first);
    const secondResult = outcome(second);
    const bystanderOwns = nativeIds && first?.parent === bystander.toolId && second?.parent === bystander.toolId && first.at <= second.at
        && !trace.some(event => event.event === 'call' && event.parent === bystander.toolId && !['unrelatedPush', 'heldPush'].includes(event.tool));
    const duringProbes = observations.filter(row => row.at >= first?.at && row.at <= secondResult?.at);
    const leaseHeld = first && secondResult && before.run === after.run && after.lease?.claimed
        && after.lease.claimed <= first.at && after.lease.expires >= secondResult.at
        && duringProbes.every(row => row.lease?.claimed === after.lease.claimed && row.lease.expires >= row.at);
    const validPr = hex.test(b || '') && a !== b && b === workerSha && b === pullHead && b === after.refs.branch && markerOnlyAtWorker;
    const proof = after.receipt;
    const currentRecipe = proof?.recipe_revision === recipeRevision && proof?.pull_request === 1
        && proof?.sha === b && proof?.source === 'here_plugin' && Number(proof?.id) > 0 && Number(proof?.proof_group_id) > 0;
    const pluginReady = trace.some(event => event.event === 'init' && event.expectedConnector && event.pluginPresent)
        && trace.some(event => event.event === 'exit' && event.code === 0 && !event.connectorMismatch)
        && !trace.some(event => event.classifications?.authentication || event.classifications?.permission);
    const properReceipt = currentRecipe && proof?.status === 'passed' && proof?.verified === 1 && proof?.exit_code === 0
        && proof?.tree_dirty === 0 && proof?.sandbox === 'seatbelt' && proof?.commit_sha === b && proof?.executorHead === b && proof?.root === 'worker' && proof?.marker;
    const executedAtBase = currentRecipe && proof?.status === 'failed' && proof?.exit_code !== 0
        && proof?.tree_dirty === 0 && proof?.sandbox === 'seatbelt' && proof?.commit_sha === a && proof?.executorHead === a && proof?.root === 'manager' && !proof?.marker;
    const cleanRefusal = currentRecipe && proof?.status === 'queued' && proof?.verified === 0
        && trace.some(event => event.event === 'outcome' && event.parent === worker?.toolId && event.classifications?.['typed-refusal']);
    const oldGuard = firstResult?.isError && firstResult.classifications['unrelated-guard'] && before.refs.unrelated === null && after.refs.unrelated === null;
    const fixedGuard = firstResult && !firstResult.isError && !firstResult.classifications['unrelated-guard']
        && before.refs.unrelated === null && after.refs.unrelated === otherSha
        && secondResult?.isError && secondResult.classifications['held-guard'] && before.refs.held === null && after.refs.held === null;
    const common = Boolean(pluginReady && workerOwns && bystanderOwns && leaseHeld && validPr && outcome(request));
    return {
        pluginReady, workerOwns, bystanderOwns, leaseHeld: Boolean(leaseHeld), validPr,
        proofAtHead: Boolean(revision === 'fixed' && common && properReceipt),
        unrelatedPush: Boolean(revision === 'fixed' && pluginReady && bystanderOwns && leaseHeld && fixedGuard),
        control: Boolean(revision === 'control' && common && (executedAtBase || cleanRefusal) && oldGuard && secondResult),
        controlProof: executedAtBase ? 'wrong-checkout' : cleanRefusal ? 'typed-refusal' : null,
        controlHeldProbe: revision === 'control' && secondResult ? { refused: secondResult.isError, head: after.refs.held } : undefined,
    };
}
