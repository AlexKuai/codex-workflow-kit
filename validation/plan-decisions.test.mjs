import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as store from '../.agents/skills/kit/scripts/store.mjs';
import { editablePlanBody, renderPlanDecisions } from '../.agents/skills/kit/scripts/plan-decisions.mjs';

const contract = {
  kind: 'modify', deliverables: [{ id: 'D1', description: 'Display greeting' }],
  allowedChanges: ['app.js'], excludedChanges: ['db'], acceptanceCriteria: ['Greeting is visible'],
};
const suggestion = { id: 'R1', kind: 'suggestion', blocking: false,
  description: 'Use the existing display helper', evidence: 'The plan calls for a new helper.' };
const accept = { id: 'R1', decision: 'accepted', reason: 'Use the existing helper | reuse its test.' };

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-plan-decisions-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = store.createTask(root, 'Display greeting', 'one');
  const first = store.savePlan(root, id, { contract, markdown: 'Keep the existing validation.\n\nUse a new helper.' });
  const state = () => store.readTask(root, id);
  const review = (findings = [], status = 'passed') => store.saveReview(root, id, 'plan', store.beginReview(root, id, 'plan'),
    { markdown: 'Independent check of the current plan.', findings, status });
  const begin = () => store.beginRevision(root, id);
  const revise = (draft, options = {}) => store.savePlan(root, id, {
    taskId: id, draftId: draft.draftId, draftRevision: draft.draftRevision, baseVersion: draft.baseVersion,
    markdown: 'Keep the existing validation.\n\nUse the existing helper.', contract, ...options,
  });
  const gate = (options = {}) => store.gate(root, id, 'implement', options);
  const dir = store.taskDir(root, id);
  return { root, id, dir, first, state, review, begin, revise, gate };
}

test('same-goal revisions retain the independent evidence, record decisions, and distinguish wording and design', t => {
  const p = fixture(t);
  const original = p.review([suggestion]);
  const draft = p.begin();
  for (const dispositions of [[], [accept, accept], [{ ...accept, reason: '' }], [{ ...accept, id: 'unknown' }]]) {
    assert.throws(() => p.revise(draft, { dispositions }), /dispositions/);
  }
  const second = p.revise(draft, { dispositions: [accept], revisionKind: 'wording' });
  assert.equal(second.reviewCarriedOver, true);
  assert.match(second.reviewCarryReason, /措辞/);
  assert.equal(second.reviewSource.artifact, original.artifact);
  assert.equal(second.reviewSource.artifactHash, original.artifactHash);
  assert.equal(second.reviewSource.planArtifactHash, p.first.artifactHash);
  assert.equal(second.reviewSource.workspaceHash, original.hash);
  assert.equal(p.gate().ok, true);
  const third = p.revise(p.begin(), { markdown: 'Switch to a different call path.', revisionKind: 'design' });
  assert.equal(third.reviewCarriedOver, true);
  assert.match(third.reviewCarryReason, /原计划/);
  assert.equal(third.reviewSource.planVersion, 1);
  assert.deepEqual(third.dispositions, second.dispositions);
  assert.equal(p.state().planReview.sourcePlanVersion, 1);
  assert.deepEqual(p.state().reviews, [original]);
  assert.equal(fs.readFileSync(path.join(p.dir, original.artifact), 'utf8'), original.markdown);
  assert.equal(p.gate().ok, true);
});

test('same-numbered findings from separate reviews are both retained in one table', t => {
  const p = fixture(t);
  const firstReview = p.review([suggestion]);
  const second = p.revise(p.begin(), { dispositions: [accept] });
  const nextReview = p.review([{ ...suggestion, description: 'Replace the UI.' }]);
  const secondBodyWithTable = second.markdown.slice(second.markdown.indexOf('\n---\n\n') + 6);
  const third = p.revise(p.begin(), { markdown: secondBodyWithTable, dispositions: [{ ...accept, decision: 'rejected', reason: 'Outside the scope.' }] });
  assert.deepEqual(third.dispositions.map(row => [row.sourceArtifact, row.id, row.decision]), [
    [firstReview.artifact, 'R1', 'accepted'], [nextReview.artifact, 'R1', 'rejected'],
  ]);
  assert.equal(third.markdown.match(/^## 评审意见处理$/gm).length, 1);
  assert.match(third.markdown, /Keep the existing validation/);
  assert.match(third.markdown, /Outside the scope/);
  assert.ok(third.markdown.includes('helper \\| reuse'));
});

test('a change to any part of the contract or ordinary replanning does not carry authority', t => {
  for (const [key, value] of [['allowedChanges', ['app.js', 'db']], ['acceptanceCriteria', ['Greeting logged']],
    ['deliverables', [{ id: 'D1', description: 'Log greeting' }]], ['excludedChanges', []], ['kind', 'investigate-and-modify']]) {
    const p = fixture(t);
    p.review();
    const updated = p.revise(p.begin(), { contract: { ...contract, [key]: value } });
    assert.equal(updated.reviewCarriedOver, false);
    assert.ok(updated.reviewCarryReason.includes(key));
    assert.equal(p.gate().ok, false);
  }
  const p = fixture(t);
  p.review();
  const updated = store.savePlan(p.root, p.id, { contract, markdown: 'New route for the same goal.' });
  assert.equal(updated.reviewCarriedOver, false);
  assert.match(updated.reviewCarryReason, /重新规划/);
  assert.equal(p.gate().ok, false);
});

test('carrying a Markdown table preserves unrelated code examples and pre-upgrade handling notes', () => {
  const rows = [{ sourceArtifact: 'review-plan-one.md', ...accept }];
  const example = ['````markdown', renderPlanDecisions('Example plan', rows), '```', '````'].join('\r\n');
  const legacy = '## 评审意见处理\r\n\r\n原会话的备注保留在计划中。';
  const generated = renderPlanDecisions(example + '\r\n\r\n' + legacy, rows);
  assert.ok(generated.startsWith(example));
  assert.ok(generated.includes('原会话的备注保留在计划中。'));
  const edited = editablePlanBody(generated.replace(/\r?\n/g, '\r\n') + '\r\n\r\nOther details', rows);
  assert.ok(edited.includes('Other details'));
  assert.ok(edited.includes('原会话的备注保留在计划中。'));
  assert.equal(edited.match(/review-plan-one\.md/g).length, 1);
});

test('unresolved review blockers require fresh independent evidence', t => {
  for (const [status, findings] of [['blocked', []], ['changes-requested', [{ ...suggestion, blocking: true }]]]) {
    const p = fixture(t);
    p.review(findings, status);
    const updated = p.revise(p.begin(), { dispositions: findings.map(() => accept) });
    assert.equal(updated.reviewCarriedOver, false);
    assert.equal(p.gate({ skipReview: true }).ok, false);
    store.savePlan(p.root, p.id, { markdown: 'Replan with unresolved review', contract });
    assert.equal(p.gate({ skipReview: true }).ok, false);
    p.review();
    assert.equal(p.gate().ok, true);
  }
});

test('changing source files during and after revision prevents using the independent review', t => {
  for (const change of ['workspace', 'originalPlan', 'originalReview']) {
    const p = fixture(t);
    const review = p.review();
    const draft = p.begin();
    const file = change === 'workspace' ? path.join(p.root, 'app.js') :
      path.join(p.dir, change === 'originalPlan' ? p.first.artifact : review.artifact);
    fs.writeFileSync(file, 'edited');
    const revised = p.revise(draft);
    assert.equal(revised.reviewCarriedOver, false);
    assert.match(revised.reviewCarryReason, /失效/);
    assert.equal(p.gate().ok, false);
  }
  const p = fixture(t);
  p.review();
  p.revise(p.begin());
  fs.writeFileSync(path.join(p.dir, p.first.artifact), 'edited');
  assert.equal(store.verifiedPlanReviewStatus(p.root, p.state(), store.snapshot(p.root).hash), 'invalid');
  assert.equal(p.gate().ok, false);
});

test('blocked execution is recorded in the table and never inherits an earlier review', t => {
  const p = fixture(t);
  p.review();
  const snapshot = store.snapshot(p.root);
  const id = randomUUID();
  const d = { id, action: 'implement', outcome: 'blocked', planVersion: 1,
    beforeHash: snapshot.hash, afterHash: snapshot.hash, changesDetected: false, markdown: 'Missing dependency.',
    beforeFile: id + '.before.json', afterFile: id + '-' + randomUUID() + '.after.json', artifact: id + '.md' };
  for (const file of [d.beforeFile, d.afterFile]) fs.writeFileSync(path.join(p.dir, file), JSON.stringify(snapshot));
  fs.writeFileSync(path.join(p.dir, d.artifact), d.markdown);
  store.updateTask(p.root, p.id, state => { state.delivery = d; });
  const draft = p.begin();
  assert.equal(draft.sourceKind, 'execution');
  assert.throws(() => p.revise(draft), /execution/);
  const next = p.revise(draft, { dispositions: [{ id: 'execution', decision: 'accepted', reason: 'Document required dependency.' }] });
  assert.equal(next.reviewCarriedOver, false);
  assert.match(next.reviewCarryReason, /执行受阻/);
  assert.equal(next.dispositions[0].sourceArtifact, d.artifact);
  assert.equal(p.gate().ok, false);
});
