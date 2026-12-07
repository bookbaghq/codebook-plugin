import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('MCP operator controls plugin guidance preserves approval boundaries', async () => {
  const reference = 'references/factory-tools.md';
  const skill = new URL('../skills/factory-manager/SKILL.md', import.meta.url);
  assert.ok((await readFile(skill, 'utf8')).includes(`(${reference})`));
  const guide = (await readFile(new URL(reference, skill), 'utf8')).split('## Operator decisions')[1];
  const section = label => guide.split(`- **${label}.**`)[1].split('\n- **')[0];
  // Since 7 Dec 2026 a milestone is done on the manager's judgement: no check again, no pass by hand, no proof settings.
  assert.match(guide, /done when you judge all its stories done/);
  for (const gone of ['Check again', 'Pass by hand', 'Proof settings']) assert.ok(!guide.includes(`- **${gone}.**`), gone);
  const close = section('Mark Done');
  assert.deepEqual(Object.keys(JSON.parse(close.match(/`(\{".*?\})`/)[1])).sort(), ['factory', 'order', 'status']);
  assert.match(close, /"status":"done"/);
  assert.match(close, /Coolify separately/);
  assert.match(guide, /tools\/list[\s\S]+older servers[\s\S]+website control/);
});

test('Manager guidance follows the live decision owner and reuses exact approval', async () => {
  const base = new URL('../skills/factory-manager/', import.meta.url);
  const read = file => readFile(new URL(file, base), 'utf8');
  const [entry, policy, review] = await Promise.all([
    read('SKILL.md'), read('references/operating-policy.md'), read('references/review-and-recovery.md'),
  ]);
  // One owner question path (#391): no decision modes, the owner's yes to the exact call.
  assert.match(entry, /ask_person \{ question, proposed_action \}[\s\S]*answer_question \{ approve \}/);
  assert.doesNotMatch(entry + policy, /settings\.decision_mode|In `(?:off|ask|delegated)` mode/);
  assert.match(policy, /OWNER_APPROVAL_REQUIRED, ask_person with its proposed_action[\s\S]*not retried/);
  assert.doesNotMatch(policy, /routine-proof authority|_proof_definition/);
  assert.match(review, /story_status\.done[\s\S]*needs_you[\s\S]*publication provenance[\s\S]*branch prefix proves no ownership/);
});
