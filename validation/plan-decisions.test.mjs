import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as store from '../.agents/skills/kit/scripts/store.mjs';
import { execute } from '../.agents/skills/kit/scripts/runner.mjs';
import { answerQuestions, promptDecisions, questionView } from '../.agents/skills/kit/scripts/questions.mjs';
import { reviewIndex, reviewText } from './fixtures/review-input.mjs';
import { editablePlanBody, planLineDelta, planReportStatus, renderPlanDecisions } from '../.agents/skills/kit/scripts/plan-decisions.mjs';

const contract = {
  kind: 'modify', deliverables: [{ id: 'D1', description: 'Display greeting' }],
  allowedChanges: ['app.js'], excludedChanges: ['db'], acceptanceCriteria: ['Greeting is visible'],
};
const suggestion = { id: 'R1', kind: 'suggestion', blocking: false,
  description: 'Use the existing display helper', evidence: 'The plan calls for a new helper.' };
const accept = { id: 'R1', decision: 'accepted', reason: 'Use the existing helper | reuse its test.' };
const blocker = { id: 'R1', kind: 'defect', blocking: true, severity: 'high',
  description: 'Existing caller would lose the greeting.', evidence: 'app.js calls display(name).',
  blockingBasis: [{ requirement: 'Display greeting', failureScenario: 'display(name) no longer prints a greeting.',
    closesWhen: 'Existing callers still display the greeting.' }] };

function independent(t, p) {
  const original = process.env.CODEX_THREAD_ID;
  process.env.CODEX_THREAD_ID = 'plan-author';
  t.after(() => { if (original === undefined) delete process.env.CODEX_THREAD_ID; else process.env.CODEX_THREAD_ID = original; });
  const inspect = async () => ({ models: [{ id: 'm', efforts: ['low'] }], hostSettings: { model: 'm', effort: 'low' } });
  return async (status, findings, options = {}) => {
    let prompt;
    const review = await execute(p.root, p.id, 'review-plan', options, { inspect, transport: async o => {
      prompt = o.prompt;
      const threadId = randomUUID(), model = 'm', effort = 'low';
      await o.onThread(threadId, { model, effort });
      return { model, effort, threadId, text: JSON.stringify({ status, findings, markdown: 'Independent review of greeting.' }) };
    } });
    return { review, index: reviewIndex(prompt), brief: JSON.parse(reviewText(prompt, '@brief')) };
  };
}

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

test('optional feedback permits implementation and isolated environment failures route back to review', async t => {
  const p = fixture(t), review = independent(t, p);
  await review('changes-requested', [{ ...suggestion, severity: 'low', blockingBasis: [] }]);
  assert.equal(p.gate().ok, true);
  store.updateTask(p.root, p.id, state => { state.supplements.push('Show it in the inline preview.'); });
  assert.equal(store.verifiedPlanReviewStatus(p.root, p.state(), store.snapshot(p.root).hash), 'stale');
  assert.equal(p.gate().ok, false);
  const environment = { ...blocker, kind: 'environment', evidence: 'The isolated reader lacks access to required sources.' };
  assert.equal((await review('changes-requested', [environment])).review.status, 'blocked');
  assert.equal(store.nextCommand(p.state(), { planReview: 'blocked' }), '$kit-review-plan');
  assert.equal((await review('blocked', [environment, { ...blocker, id: 'R2' }])).review.status, 'changes-requested');
  assert.equal(p.gate({ skipReview: true }).ok, false);
  await assert.rejects(review('changes-requested', [{ ...blocker, blockingBasis: [] }]), /阻塞项/);
});

test('separated plan edits omit the retained section and every blocker cites a user requirement', () => {
  assert.deepEqual(planLineDelta('Old first\nKeep this\nOld last', 'New first\nKeep this\nNew last'), { hunks: [
    { startLine: 1, oldStartLine: 1, removedLines: ['Old first'], changedLines: ['New first'] },
    { startLine: 3, oldStartLine: 3, removedLines: ['Old last'], changedLines: ['New last'] },
  ] });
  assert.throws(() => planReportStatus({ status: 'changes-requested', findings: [blocker] }, ['Unrelated request']), /原话/);
});

test('a repeated disputed blocker produces one scope card, persists the answer and still needs independent closure', async t => {
  const p = fixture(t), review = independent(t, p);
  const first = await review('changes-requested', [blocker]);
  assert.ok(first.brief.plan.body.includes('Keep the existing validation'));
  assert.equal(first.index.sections.includes('planDelta'), false);
  assert.equal(first.review.receiptSource, 'child-response');
  assert.equal(first.review.runId, p.state().runs.at(-1).id);
  assert.equal(first.review.reviewerThreadId, p.state().runs.at(-1).threadId);
  p.revise(p.begin(), { dispositions: [{ ...accept, decision: 'rejected', reason: 'Caller believed to be out of scope.' }] });
  const second = await review('changes-requested', [{ ...blocker, id: 'R9' }]);
  assert.ok(second.index.sections.includes('planDelta'));
  assert.equal(second.brief.plan.body, undefined);
  assert.deepEqual(second.brief.planDelta.priorFindings, [blocker]);
  assert.equal(JSON.stringify(second.brief.planDelta).includes('Keep the existing validation'), false);
  assert.deepEqual(p.state().runs.map(r => r.planReviewMode), ['full', 'incremental']);
  const { pending } = questionView(p.state());
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, second.review.scopeQuestionId);
  assert.match(pending[0].prompt, /R9.*Display greeting/);
  answerQuestions(p.root, p.id, { answers: [{ id: pending[0].id, answer: 'Preserve that caller.' }] });
  assert.equal(p.gate({ skipReview: true }).ok, false);
  p.revise(p.begin(), { dispositions: [{ ...accept, id: 'R9' }] });
  const third = await review('passed', []);
  assert.equal(third.index.sections.includes('planDelta'), false);
  assert.ok(third.brief.decisions.some(q => q.answer === 'Preserve that caller.'));
  assert.equal(promptDecisions(p.state()).find(q => q.id === pending[0].id).answer, 'Preserve that caller.');
  assert.equal(p.gate().ok, true);
});

test('contract, workspace, or previous evidence changes require the full plan on re-review', async t => {
  const p = fixture(t), review = independent(t, p);
  await review('changes-requested', [blocker]);
  p.revise(p.begin(), { dispositions: [accept], contract: { ...contract, acceptanceCriteria: ['Greeting can be heard.'] } });
  const contractCheck = await review('changes-requested', [blocker]);
  assert.ok(!contractCheck.index.sections.includes('planDelta'));
  p.revise(p.begin(), { dispositions: [accept], contract: p.state().plan.contract });
  fs.writeFileSync(path.join(p.root, 'app.js'), 'new source');
  const workspaceCheck = await review('changes-requested', [blocker]);
  assert.ok(!workspaceCheck.index.sections.includes('planDelta'));
  p.revise(p.begin(), { dispositions: [accept], contract: p.state().plan.contract });
  fs.appendFileSync(path.join(p.dir, workspaceCheck.review.artifact), 'changed');
  assert.ok(!(await review('passed', [])).index.sections.includes('planDelta'));
});
