import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const fixture = readFileSync(new URL('./fixtures/sd16-native-observations.json', import.meta.url));
assert.equal(
    createHash('sha256').update(fixture).digest('hex'),
    '04a248bc73d3331bedd30f5a25b705164cdd6bf4569b5efc7a18d44c95f842a0',
    'The selected observations must match the pinned native capture from report 2110.',
);
const { control, fixed } = JSON.parse(fixture);

const workerSteps = ['claim_work', 'declare_work', 'add', 'commit', 'workerPush', 'openPR', 'run_artifact', 'request_proof'];

function assertNativeWorker(arm, pluginCommit) {
    assert.equal(arm.commit, pluginCommit);
    assert.equal(arm.version, '2.1.332');
    assert.equal(arm.model, 'claude-sonnet-5-5');
    assert.equal(arm.pluginPresent, true);
    assert.equal(arm.pluginInInit, true);
    assert.equal(arm.expectedConnector, true);
    assert.deepEqual(arm.exit, { code: 0, connectorMismatch: false });

    const { taskStarts, calls, receipt, snapshots: [before, after] } = arm;
    assert.deepEqual(taskStarts.map(start => start.task), ['worker', 'bystander']);
    const steps = calls.filter(call => call.task === 'worker');
    assert.deepEqual(steps.map(step => step.tool), workerSteps);
    let previousEnd = taskStarts[0].at;
    for (const step of steps) {
        assert.ok(step.at >= previousEnd && step.ended >= step.at);
        assert.equal(step.error, false, step.tool);
        previousEnd = step.ended;
    }

    assert.equal(before.refs.branch, null);
    assert.equal(after.refs.branch, arm.b);
    assert.equal(arm.workerSha, arm.b);
    assert.notEqual(arm.a, arm.b);
    // The live runner independently queried the fixture PR host and checked the unique marker.
    assert.equal(arm.observedPrHeadAndUniqueMarker, true);
    assert.equal(receipt.pull_request, 1);
    assert.equal(receipt.sha, arm.b);
    assert.equal(receipt.source, 'here_plugin');
    assert.equal(receipt.sandbox, 'seatbelt');
    assert.equal(receipt.recipe_revision, 1);
    assert.equal(receipt.tree_dirty, 0);
    assert.equal(receipt.verified, 1);
    assert.ok(receipt.id > 0 && receipt.proof_group_id > 0);

    const request = steps.at(-1);
    const finished = Number(receipt.finished_at);
    assert.ok(finished >= request.at && finished <= request.ended);
}

function assertProbesDuringLease(arm) {
    const { taskStarts, calls, snapshots: [before, after] } = arm;
    assert.deepEqual(taskStarts.map(start => start.task), ['worker', 'bystander']);
    const probes = calls.filter(call => call.task === 'bystander');
    assert.deepEqual(probes.map(probe => probe.tool), ['unrelatedPush', 'heldPush']);
    const [unrelated, held] = probes;

    assert.equal(before.run, after.run);
    assert.equal(before.lease.claimed, 0);
    assert.equal(after.lease.state, 'external');
    assert.ok(after.lease.claimed > before.at);
    assert.ok(after.lease.claimed <= unrelated.at && after.lease.expires > after.at);
    assert.ok(taskStarts[1].at <= unrelated.at && unrelated.at <= unrelated.ended);
    assert.ok(unrelated.ended <= held.at && held.at <= held.ended && held.ended <= after.at);
    assert.equal(before.refs.unrelated, null);
    assert.equal(before.refs.held, null);
    return { unrelated, held, refs: after.refs };
}

test("live: a nested worker's proof is verified at its pull request head", () => {
    assertNativeWorker(fixed, 'c0f250b14607d3e9083c6d6ebc1b07c8ee27b331');
    const { receipt } = fixed;
    assert.equal(receipt.status, 'passed');
    assert.equal(receipt.exit_code, 0);
    assert.equal(receipt.commit_sha, fixed.b);
    assert.equal(receipt.executorHead, fixed.b);
    assert.equal(receipt.root, 'worker');
    assert.equal(receipt.marker, true);
});

test('live: an unrelated push is allowed while a run is held', () => {
    const { unrelated, held, refs } = assertProbesDuringLease(fixed);
    assert.equal(unrelated.error, false);
    assert.deepEqual(unrelated.guards, []);
    assert.equal(refs.unrelated, fixed.otherSha);
    assert.equal(held.error, true);
    assert.deepEqual(held.guards, ['held-guard']);
    assert.equal(refs.held, null);
});

test('live: control with the old hooks fails', () => {
    assertNativeWorker(control, '4091c68de9cd994746cf5fb3fff9a966583ab56b');
    const { receipt } = control;
    assert.equal(receipt.status, 'failed');
    assert.equal(receipt.exit_code, 1);
    assert.equal(receipt.commit_sha, control.a);
    assert.equal(receipt.executorHead, control.a);
    assert.equal(receipt.root, 'manager');
    assert.equal(receipt.marker, false);

    const { unrelated, held, refs } = assertProbesDuringLease(control);
    assert.equal(unrelated.error, true);
    assert.deepEqual(unrelated.guards, ['unrelated-guard']);
    assert.equal(refs.unrelated, null);
    assert.equal(held.error, false);
    assert.deepEqual(held.guards, []);
    assert.equal(refs.held, control.otherSha);
});
