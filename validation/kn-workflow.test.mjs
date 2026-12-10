import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transition } from '../.agents/skills/kn/scripts/workflow.mjs';

function fixture() {
  const state = { id: 'task', requirement: 'Original requirement', plans: [], deliveries: [], reviews: [] };
  let files = { 'app.js': 'original', 'old.js': 'old' };
  const snapshot = () => ({ hash: JSON.stringify(files), files: { ...files } });
  const ctx = { thread: 'main', now: '2026-01-01T00:00:00Z', snapshot };
  const run = (action, input = {}) => transition(state, action, input, ctx);
  const plan = () => {
    const { ticket } = run('plan');
    return run('save-plan', { ticket, content: 'Plan with scope and acceptance criteria' });
  };
  const approve = (target, verdict = 'pass', findings = []) => {
    const version = (target === 'plan' ? state.plans : state.deliveries).at(-1).version;
    state.reviews.push({ target, version, verdict, findings, snapshotHash: snapshot().hash, reviewer: 'reviewer' });
  };
  const submit = ticket => run('save-delivery', { ticket, summary: 'Edited files', verification: [] });
  return { run, state, ctx, plan, approve, submit, edit: next => { files = next; } };
}

test('draft and question survive resumption, and retries preserve a single confirmed decision and plan', () => {
  const { state, run } = fixture();
  const { ticket } = run('plan', { requirement: state.requirement });
  run('save-draft', { ticket, content: 'partial plan' });
  assert.equal(run('plan', { requirement: 'More detail' }).draft, 'partial plan');
  const { questionId } = run('ask', { ticket, question: 'Which format?', options: ['A', 'B'] });
  assert.equal(run('status').pendingQuestion.id, questionId);
  assert.throws(() => run('save-plan', { ticket, content: 'invalid while pending' }));
  assert.throws(() => run('answer', { ticket, questionId: 'stale', answer: 'A' }));
  run('answer', { ticket, questionId, answer: 'B' });
  run('answer', { ticket, questionId, answer: 'B' });
  assert.throws(() => run('answer', { ticket, questionId, answer: 'A' }));
  const payload = { ticket, content: 'use B' };
  assert.equal(run('save-plan', payload).version, 1);
  assert.equal(run('save-plan', payload).version, 1);
  assert.throws(() => run('save-plan', { ...payload, content: 'use A' }));
  assert.equal(state.plans.length, 1);
  assert.deepEqual(state.plans[0].supplements, ['More detail']);
  assert.equal(state.plans[0].decisions.length, 1);
  assert.equal(state.active, null);
  assert.equal(run('status').nextCommand, '$kn-review plan');
});

test('only an unreviewed current plan may use explicit skip and the choice is pinned to its delivery', () => {
  const { run, state, plan, approve, submit } = fixture();
  plan();
  assert.throws(() => run('implement', { planVersion: 0, skipReview: true }));
  assert.throws(() => run('implement', { planVersion: 1 }));
  approve('plan', 'changes', [{ id: 'P1', severity: 'issue' }]);
  assert.throws(() => run('implement', { planVersion: 1, skipReview: true }));
  plan();
  const { ticket } = run('implement', { planVersion: 2, skipReview: true });
  submit(ticket);
  assert.equal(state.deliveries[0].skipReview, true);
  assert.equal(state.deliveries[0].planVersion, 2);
  assert.equal(run('status').nextCommand, '$kn-review delivery');
  assert.throws(() => run('implement', { planVersion: 2, skipReview: true }));
});

test('interrupted writes retain original baseline, list modified and deleted files and cannot be replaced by a new plan', () => {
  const { state, run, edit, plan, approve, submit } = fixture();
  plan();
  approve('plan');
  const { ticket } = run('implement', { planVersion: 1 });
  edit({ 'app.js': 'edited', 'test.js': 'new' });
  assert.deepEqual(run('status').changedPaths, ['app.js', 'old.js', 'test.js']);
  const resumed = run('implement', { planVersion: 1 });
  assert.equal(resumed.ticket, ticket);
  assert.deepEqual(resumed.changedPaths, ['app.js', 'old.js', 'test.js']);
  assert.throws(() => run('plan'));
  submit(ticket);
  submit(ticket);
  assert.equal(state.deliveries.length, 1);
  assert.deepEqual(state.deliveries[0].paths, ['app.js', 'old.js', 'test.js']);
  assert.equal(run('status').nextCommand, '$kn-review delivery');
});

test('fix selects issues by default and suggestions by explicit ID, blocked plan defects route to planning', () => {
  const { state, run, plan, approve, submit } = fixture();
  plan();
  submit(run('implement', { planVersion: 1, skipReview: true }).ticket);
  const findings = [{ id: 'F1', severity: 'issue' }, { id: 'S1', severity: 'suggestion' }];
  approve('delivery', 'changes', findings);
  assert.equal(run('status').nextCommand, '$kn-fix');
  assert.throws(() => run('fix', { deliveryVersion: 1, findings: ['missing'] }));
  const fix = run('fix', { deliveryVersion: 1 });
  assert.deepEqual(fix.selectedFindings.map(f => f.id), ['F1']);
  submit(fix.ticket);
  approve('delivery', 'pass', [findings[1]]);
  assert.equal(run('status').nextCommand, null);
  assert.throws(() => run('fix', { deliveryVersion: 2 }));
  submit(run('fix', { deliveryVersion: 2, findings: ['S1'] }).ticket);
  approve('delivery', 'plan-defect', [findings[0]]);
  assert.equal(run('status').nextCommand, '$kn-plan');
  assert.throws(() => run('fix', { deliveryVersion: 3 }));
  assert.equal(state.deliveries.length, 3);
});

test('replanning keeps edited paths and outstanding review obligations in subsequent work', () => {
  const { ctx, state, run, plan, approve, edit, submit } = fixture();
  plan();
  const first = run('implement', { planVersion: 1, skipReview: true });
  edit({ 'app.js': 'version 1', 'old.js': 'old' });
  submit(first.ticket);
  approve('delivery', 'plan-defect', [{ id: 'R1', severity: 'issue', detail: 'Missing edge case' }]);
  const replan = run('plan', { requirement: 'retain old clients' });
  assert.equal(replan.obligations.findings[0].id, 'R1');
  run('save-plan', { ticket: replan.ticket, content: 'revised' });
  const second = run('implement', { planVersion: 2, skipReview: true });
  edit({ 'app.js': 'version 1', 'old.js': 'old', 'test.js': 'new' });
  submit(second.ticket);
  assert.deepEqual(state.deliveries[1].paths, ['app.js', 'test.js']);
  assert.equal(state.deliveries[1].obligations.findings[0].id, 'R1');
  assert.equal(state.deliveries[1].snapshot.hash, ctx.snapshot().hash);
});

test('project drift invalidates a plan approval and its skip option', () => {
  const { run, plan, approve, edit } = fixture();
  plan();
  approve('plan');
  assert.equal(run('status').nextCommand, '$kn-implement');
  edit({ 'app.js': 'new external work' });
  assert.equal(run('status').nextCommand, '$kn-review plan');
  assert.throws(() => run('implement', { planVersion: 1, skipReview: true }));
});

test('status returns review evidence gaps, bound reviewer and checked artifact after terminal loss', () => {
  const { run, state, plan } = fixture();
  plan();
  state.active = { kind: 'review', ticket: 'r1', target: 'plan', version: 1, reviewer: 'independent',
    partial: { verdict: 'incomplete', gaps: ['Missing caller'], findings: [] } };
  const status = run('status');
  assert.equal(status.nextCommand, '$kn-review plan');
  assert.deepEqual(status.review, {
    target: 'plan', version: 1, reviewer: 'independent', verdict: 'incomplete',
    gaps: ['Missing caller'], findings: []
  });
});

test('delivery cannot remove or silently replace browser acceptance criteria pinned by its plan', () => {
  const { run, state } = fixture();
  const scene = { id: 'keyboard', scenario: 'Press Enter', paths: ['src/index.js'] };
  run('save-plan', { ticket: run('plan').ticket, content: 'support keyboard', browserImpact: true,
    browserScenarios: [scene] });
  const { ticket } = run('implement', { planVersion: 1, skipReview: true });
  const submission = { ticket, summary: 'implementation', verification: [] };
  assert.throws(() => run('save-delivery', { ...submission, browserScenarios: [{ ...scene, scenario: 'different' }] }));
  run('save-delivery', { ...submission, browserImpact: false, browserScenarios: [] });
  assert.equal(state.deliveries[0].browserImpact, true);
  assert.deepEqual(state.deliveries[0].browserScenarios, [scene]);
});

test('a delayed answer without an ID cannot answer a later question on the same ticket', () => {
  const { run, state } = fixture();
  const { ticket } = run('plan');
  const first = run('ask', { ticket, question: 'Which format?' }).questionId;
  run('answer', { ticket, questionId: first, answer: 'HTML' });
  const second = run('ask', { ticket, question: 'Which locale?' }).questionId;
  assert.throws(() => run('answer', { ticket, answer: 'HTML' }));
  assert.equal(state.pendingQuestion.id, second);
  run('answer', { ticket, questionId: second, answer: 'English' });
});

test('delivery accepts a Markdown report loaded from a file and retains verification separately', () => {
  const { run, state, plan } = fixture();
  plan();
  const { ticket } = run('implement', { planVersion: 1, skipReview: true });
  const content = '# Changed the search route\n\nVerified locally.';
  run('save-delivery', { ticket, content, verification: [{ command: 'node --test', result: 'exit 0' }] });
  assert.equal(state.deliveries[0].content, content);
  assert.equal(state.deliveries[0].summary, '# Changed the search route');
});

test('a completed recheck clears the previous plan findings from the next planning session', () => {
  const { run, plan, approve, submit } = fixture();
  plan();
  approve('plan', 'changes', [{ id: 'P1', severity: 'issue' }]);
  plan();
  submit(run('implement', { planVersion: 2, skipReview: true }).ticket);
  approve('delivery', 'pass');
  assert.deepEqual(run('plan').obligations.findings, []);
});

test('status identifies a review whose frozen snapshot changed while waiting for evidence', () => {
  const { run, state, ctx, edit, plan } = fixture();
  plan();
  state.active = { kind: 'review', ticket: 'r', target: 'plan', version: 1, reviewer: 'reviewer',
    snapshot: ctx.snapshot() };
  edit({ 'app.js': 'new state' });
  const status = run('status');
  assert.equal(status.needsReviewRestart, true);
  assert.equal(status.nextCommand, '$kn-review plan');
  assert.deepEqual(status.changedPaths, ['app.js', 'old.js']);
});
