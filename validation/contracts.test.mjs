import assert from 'node:assert/strict';
import { reviewText } from './fixtures/review-input.mjs';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { renderPlan, validateContract } from '../.agents/skills/kit/scripts/goal-contract.mjs';
import { assessReviewCarry } from '../.agents/skills/kit/scripts/plan-decisions.mjs';
import { execute } from '../.agents/skills/kit/scripts/runner.mjs';
import { beginReview, createTask, gate, readTask, savePlan, saveReview, taskDir, updateTask } from '../.agents/skills/kit/scripts/store.mjs';

function goal(kind = 'investigate') {
  return {
    kind, deliverables: [{ id: 'D1', description: 'Explain the failure' }],
    allowedChanges: kind === 'investigate' ? [] : ['note.txt'],
    excludedChanges: ['Deployment'], acceptanceCriteria: ['Identify the cause with evidence'],
  };
}

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'kit-goal-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const id = createTask(root, 'Investigate the failure', 'host');
  return { root, id };
}

test('goal shape records explicit authority for all three task types', () => {
  for (const kind of ['investigate', 'modify', 'investigate-and-modify']) {
    assert.deepEqual(validateContract(goal(kind)), goal(kind));
  }
  for (const invalid of [
    undefined, { ...goal(), excludeChanges: ['typo'] }, { ...goal(), kind: 'other' }, { ...goal(), allowedChanges: ['note.txt'] },
    { ...goal('modify'), allowedChanges: [] }, { ...goal(), excludedChanges: [null] },
    { ...goal(), acceptanceCriteria: [] }, { ...goal(), deliverables: [] },
    { ...goal(), deliverables: [...goal().deliverables, ...goal().deliverables] },
  ]) assert.throws(() => validateContract(invalid));
});

test('saving a plan embeds the goal in the reviewed artifact and exposes consistent legacy fields', t => {
  const { root, id } = project(t);
  assert.throws(() => savePlan(root, id, { markdown: 'Investigate', scope: ['*'], contract: goal() }), /scope/);
  const plan = savePlan(root, id, { markdown: 'Read the failing test.', contract: goal() });
  assert.deepEqual(plan.scope, []);
  assert.deepEqual(plan.acceptance, plan.contract.acceptanceCriteria);
  assert.deepEqual(plan.deliverables, plan.contract.deliverables);
  const markdown = readFileSync(join(taskDir(root, id), plan.artifact), 'utf8');
  for (const part of ['investigate', 'D1', 'Deployment', 'Identify the cause with evidence', 'Read the failing test.']) {
    assert.ok(markdown.includes(part));
  }
});

test('required copy checks name acceptance obligations and changes invalidate carried plan reviews', () => {
  const item = { id: 'install', requirement: 'Confirm installation from a clean copy' };
  const previous = goal();
  const next = validateContract({ ...previous, requiredCopyChecks: [item] });
  assert.deepEqual(next.requiredCopyChecks, [item]);
  assert.match(renderPlan(next, 'Read the result'), /install · Confirm installation from a clean copy/);
  assert.deepEqual(validateContract({ ...previous, requiredCopyChecks: [] }), previous);
  const review = { status: 'passed', findings: [] };
  assert.equal(assessReviewCarry({ contract: previous }, next, review).carry, false);
  assert.equal(assessReviewCarry({ contract: next }, previous, review).carry, false);
  assert.equal(assessReviewCarry({ contract: next }, next, review).carry, true);
  for (const requiredCopyChecks of [null, {}, [item, item], [{ ...item, id: 'invalid id' }],
    [{ ...item, commands: [['node', '--version']] }], [{ ...item, requirement: ' ' }]]) {
    assert.throws(() => validateContract({ ...previous, requiredCopyChecks }));
  }
});

test('legacy plans and review history remain readable and skip-review cannot confer missing authority', t => {
  const { root, id } = project(t);
  savePlan(root, id, { contract: goal('modify'), markdown: 'Work' });
  const review = saveReview(root, id, 'plan', beginReview(root, id, 'plan'), { markdown: 'OK', findings: [] });
  updateTask(root, id, state => { delete state.plan.contract; delete state.plans[0].contract; });
  for (const action of ['implement', 'fix']) {
    assert.match(gate(root, id, action, { skipReview: true }).reason, /contract/);
  }
  assert.equal(readTask(root, id).planReview.token, review.token);
  assert.throws(() => savePlan(root, id, { markdown: 'Work', deliverables: goal().deliverables, scope: ['*'], acceptance: ['OK'] }), /contract/);
  assert.equal(savePlan(root, id, { contract: goal(), markdown: 'Investigate', baseVersion: 1 }).version, 2);
  assert.equal(readTask(root, id).reviews[0].token, review.token);
});

test('a changed goal cannot inherit the authority of the saved plan artifact', t => {
  const { root, id } = project(t);
  savePlan(root, id, { contract: goal(), markdown: 'Investigate only.' });
  updateTask(root, id, state => { state.plan.contract = goal('modify'); });
  assert.match(gate(root, id, 'implement', { skipReview: true }).reason, /目标与保存的计划/);
});

const inspect = async () => ({ hostSettings: { model: 'm', effort: 'low' }, models: [{ id: 'm', efforts: ['low'] }] });
const report = {
  outcome: 'completed', markdown: 'Report', unfinished: [],
  deliverables: [{ id: 'D1', status: 'completed', evidence: 'Observed the failure' }],
  verification: [{ description: 'Inspect the failing test', status: 'passed', evidence: 'Failure matches trace' }],
};

test('plan review receives requirements, supplements and decisions for mapping to deliverables', async t => {
  const { root, id } = project(t);
  updateTask(root, id, state => {
    state.supplements.push('Include the trace');
    state.questions.push({ id: 'q', prompt: 'Which trace?', answer: 'First trace' },
      { id: 'old', answer: 'Superseded decision', closed: true });
  });
  savePlan(root, id, { markdown: 'Investigate', contract: goal() });
  await execute(root, id, 'review-plan', {}, { inspect, transport: async options => {
    assert.equal(options.writing, false);
    assert.match(options.prompt, /对应关系/);
    assert.match(reviewText(options.prompt, 'requirement'), /Investigate the failure/);
    assert.match(reviewText(options.prompt, 'supplements'), /Include the trace/);
    assert.match(reviewText(options.prompt, 'decisions'), /First trace/);
    assert.doesNotMatch(reviewText(options.prompt, 'decisions'), /Superseded decision/);
    assert.match(reviewText(options.prompt, 'plan.contract.deliverables'), /D1/);
    return { model: 'm', effort: 'low', threadId: 'reviewer',
      text: JSON.stringify({ status: 'passed', findings: [], markdown: 'All requirements map to D1' }) };
  } });
});

for (const [kind, changeFile, warned] of [
  ['investigate', false, false], ['investigate', true, true],
  ['modify', false, true], ['investigate-and-modify', true, false],
]) {
  test(`${kind} with changed files=${changeFile} uses the contracted sandbox and checks the snapshot`, async t => {
    const { root, id } = project(t);
    savePlan(root, id, { markdown: 'Collect evidence', contract: goal(kind) });
    const delivery = await execute(root, id, 'implement', { skipReview: true }, { inspect, transport: async options => {
      assert.equal(options.writing, kind !== 'investigate');
      if (changeFile) writeFileSync(join(root, 'note.txt'), 'changed');
      return { model: 'm', effort: 'low', threadId: 'worker', text: JSON.stringify(report) };
    } });
    assert.equal(delivery.changesDetected, changeFile);
    assert.equal(Boolean(delivery.contractWarnings.length), warned);
    const coverage = changeFile ? [{ path: 'note.txt', fileRole: 'non-code', status: 'reviewed', evidence: 'Verified note contents' }] : [];
    const result = { status: 'passed', findings: [], markdown: 'Reviewed', coverage };
    const first = saveReview(root, id, 'result', beginReview(root, id, 'result'), result);
    assert.equal(first.status, warned ? 'incomplete' : 'passed');
    if (warned) {
      const reviewed = saveReview(root, id, 'result', beginReview(root, id, 'result'), {
        ...result, changeAssessment: 'Checked the file history and matched the delivery to existing evidence.',
      });
      assert.equal(reviewed.status, 'passed');
      assert.ok(reviewed.markdown.includes(reviewed.changeAssessment));
    }
  });
}
