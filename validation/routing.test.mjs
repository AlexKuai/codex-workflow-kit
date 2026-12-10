import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as store from '../.agents/skills/kit/scripts/store.mjs';

function fixture(t, kind = 'modify') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-routing-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = store.createTask(root, 'Inspect the greeting', 'routing');
  const dir = store.taskDir(root, id);
  const contract = { kind, deliverables: [{ id: 'D1', description: 'Greeting' }],
    allowedChanges: kind === 'investigate' ? [] : ['app.txt'], excludedChanges: [], acceptanceCriteria: ['Greeting checked'] };
  store.savePlan(root, id, { markdown: 'Inspect greeting', contract });
  const state = () => store.readTask(root, id);
  const advice = getWorkspace => store.resultPlanningAdvice(root, state(), getWorkspace);
  const write = (name, value) => fs.writeFileSync(path.join(root, name), value);
  function deliver({ outcome = 'completed', edit, action = 'implement' } = {}) {
    const runId = randomUUID();
    const before = store.snapshot(root);
    edit?.();
    const after = store.snapshot(root);
    const delivery = { id: runId, planVersion: 1, action, outcome, beforeHash: before.hash, afterHash: after.hash,
      beforeFile: runId + '.before.json', afterFile: runId + '-' + randomUUID() + '.after.json',
      changesDetected: before.hash !== after.hash, artifact: runId + '.md', markdown: 'Evidence from this run' };
    fs.writeFileSync(path.join(dir, delivery.beforeFile), JSON.stringify(before));
    fs.writeFileSync(path.join(dir, delivery.afterFile), JSON.stringify(after));
    fs.writeFileSync(path.join(dir, delivery.artifact), delivery.markdown);
    store.updateTask(root, id, s => { s.delivery = delivery; (s.runs ??= []).push({ action, delivery }); });
    return delivery;
  }
  function review(report = {}) {
    const draft = store.beginReview(root, id, 'result', { draft: true, returnDraft: true });
    const coverage = draft.coverage.files.map(file => ({ path: file.path, fileRole: 'non-code', status: 'reviewed', evidence: 'Read the change' }));
    return store.saveReview(root, id, 'result', draft.ticket, { status: 'passed', markdown: 'Report', findings: [], coverage, ...report });
  }
  const plan = (focus, options) => store.continuePlan(root, id, focus, options);
  return { root, id, dir, contract, state, advice, write, deliver, review, plan };
}

const skip = ({ deliveryId, choiceKey }) => ({ skipResultReview: true, deliveryId, choiceKey });

function verifiedSummary(p) {
  const state = p.state();
  const gates = store.statusGates(p.root, p.id, state);
  return store.taskSummary(state, p.id, { ...gates,
    planReview: store.verifiedPlanReviewStatus(p.root, state, gates.currentHash) });
}

test('plan guidance preserves material dependencies through review and prioritizes a blocking verdict', t => {
  const p = fixture(t);
  const input = { request: '请提供本月统计表', howToProvide: '直接上传表格', alternative: '可粘贴每项合计' };
  store.updateTask(p.root, p.id, state => { state.plan.awaitingInput = input; });
  const unreviewed = verifiedSummary(p);
  assert.equal(unreviewed.nextActions[0].kind, 'provide-input');
  assert.equal(unreviewed.nextActions[0].command, null);
  for (const value of Object.values(input)) assert.ok(unreviewed.nextMessage.includes(value));
  assert.ok(unreviewed.nextActions.some(a => a.command === '$kit-review-plan'));
  assert.match(unreviewed.nextActions.find(a => a.kind === 'implement').condition, /材料.*本次跳过/);
  const review = report => store.saveReview(p.root, p.id, 'plan', store.beginReview(p.root, p.id, 'plan'), report);
  review({ status: 'passed', markdown: 'Reviewed', findings: [] });
  const passed = verifiedSummary(p);
  assert.equal(passed.nextActions[0].kind, 'provide-input');
  assert.match(passed.nextActions.find(a => a.kind === 'implement').condition, /材料已补齐/);
  review({ status: 'changes-requested', markdown: 'Revise', findings: [
    { id: 'R1', kind: 'defect', blocking: true, description: 'Missing step', evidence: 'Plan' }] });
  const blocked = verifiedSummary(p);
  assert.equal(blocked.nextActions[0].command, '$kit-revise-plan');
  assert.ok(!blocked.nextActions.some(a => a.kind === 'implement'));
});

test('result actions require matching review evidence and keep completion ahead of approved suggestions', t => {
  const p = fixture(t);
  p.deliver({ edit: () => p.write('app.txt', 'Hello') });
  p.review({ status: 'incomplete', coverage: [] });
  const incomplete = verifiedSummary(p);
  assert.equal(incomplete.nextActions[0].command, '$kit-review-result');
  assert.ok(!incomplete.nextActions.some(a => a.kind === 'fix'));
  p.review({ status: 'incomplete', coverage: [], findings: [
    { id: 'R1', kind: 'defect', blocking: true, description: 'Fix greeting', evidence: 'app.txt' }] });
  assert.deepEqual(verifiedSummary(p).nextActions.map(a => a.command), ['$kit-review-result', '$kit-fix R1']);
  p.deliver({ action: 'fix', edit: () => p.write('app.txt', 'Revised greeting') });
  p.review({ checks: [{ description: '复核 R1', status: 'passed', evidence: 'Read revised app.txt' }], findings: [
    { id: 'S1', kind: 'suggestion', blocking: false, description: 'Polish greeting', evidence: 'app.txt',
      approval: { inScope: true, userRequest: 'Polish it', deliverableId: 'D1', scopeEvidence: 'app.txt' } }] });
  const passed = verifiedSummary(p);
  assert.equal(passed.nextActions[0].kind, 'finish');
  assert.equal(passed.nextActions[0].command, null);
  assert.ok(passed.nextActions.some(a => a.command === '$kit-fix S1'));
  p.write('app.txt', 'changed');
  assert.ok(!verifiedSummary(p).nextActions.some(a => ['finish', 'fix'].includes(a.kind)));
});

test('unanswered decisions, approvals and interrupted writes expose only the matching recovery actions', t => {
  const p = fixture(t);
  store.updateTask(p.root, p.id, s => {
    s.run = { action: 'implement', status: 'interrupted' };
    s.questions.push({ id: 'Q1', prompt: 'Continue?', answer: null });
  });
  let actions = verifiedSummary(p).nextActions;
  assert.deepEqual(actions.map(a => a.command), [null, '$kit-resume']);
  assert.equal(actions[0].kind, 'answer');
  store.updateTask(p.root, p.id, s => { s.questions[0].answer = 'Yes'; });
  actions = verifiedSummary(p).nextActions;
  assert.deepEqual(actions.map(a => a.command), ['$kit-resume']);
  assert.match(actions[0].outcome, /原运行.*文件改动/);
  store.updateTask(p.root, p.id, s => Object.assign(s.run, { status: 'waiting', threadId: 'child-id', hostThreadId: 'host-id',
    pendingApprovals: [{ status: 'pending', kind: 'command' }] }));
  assert.equal(verifiedSummary(p).nextActions[0].command, 'codex resume --remote unix:// child-id');
});

test('only a blocked or partial writing plan with verified zero changes can use the execution report', t => {
  for (const kind of ['modify', 'investigate-and-modify', 'investigate']) {
    for (const [outcome, changed] of [['blocked', false], ['partial', true], ['completed', false]]) {
      const p = fixture(t, kind);
      const d = p.deliver({ outcome, edit: changed ? () => p.write('app.txt', 'partial') : undefined });
      const advice = p.advice();
      const eligible = kind !== 'investigate' && outcome === 'blocked';
      assert.equal(!!advice.noChanges, eligible);
      const summary = store.taskSummaries(p.root, p.id)[0];
      if (eligible) {
        assert.equal(summary.nextCommand, '$kit-revise-plan');
        const draft = store.beginRevision(p.root, p.id);
        assert.equal(draft.sourceKind, 'execution');
        assert.equal(draft.sourceArtifact, d.artifact);
      } else {
        assert.equal(summary.nextCommand, '$kit-review-result');
        assert.throws(() => store.beginRevision(p.root, p.id), /当前计划的有效评审/);
      }
    }
  }
});

test('start planning checks the same delivery and scan under lock without publishing a choice prompt', t => {
  const p = fixture(t);
  assert.equal(p.advice().status, 'unavailable');
  p.deliver();
  const before = p.state();
  const { advice } = p.plan('New requirement');
  assert.equal(advice.status, 'none');
  assert.deepEqual(p.state(), before);
  p.write('note.txt', 'New material');
  assert.throws(() => p.plan('New requirement', skip(advice)), /选择已变化/);
  const rescanned = p.plan().advice;
  p.deliver({ action: 'fix' });
  assert.throws(() => p.plan('New requirement', skip(rescanned)), /选择已变化/);
  const current = p.plan().advice;
  assert.equal(p.plan('New requirement', skip(current)).focus, 'New requirement');
  assert.equal(p.state().delivery.reviewAtPlanning.skipped, true);
  assert.deepEqual(p.state().runs.at(-1).delivery.reviewAtPlanning, p.state().delivery.reviewAtPlanning);
  assert.equal(p.plan('More context').phase, 'plan');
});

test('explicitly abandoning an open review preserves the exact ticket and its decisions', t => {
  const p = fixture(t);
  p.deliver();
  const original = store.beginReview(p.root, p.id, 'result', { draft: true, returnDraft: true });
  const originalChoice = p.plan().advice;
  assert.equal(originalChoice.status, 'in-progress');
  p.write('notes.txt', 'Additional observations while reviewing');
  assert.throws(() => p.plan('', skip(originalChoice)), /选择已变化/);
  const choiceBeforeRefresh = p.plan().advice;
  const refreshed = store.beginReview(p.root, p.id, 'result', { draft: true, refresh: true, returnDraft: true });
  assert.throws(() => p.plan('', skip(choiceBeforeRefresh)), /选择已变化/);
  assert.notEqual(refreshed.ticket.token, original.ticket.token);
  store.updateTask(p.root, p.id, s => s.questions.push(
    { id: 'q', phase: 'review', reviewToken: refreshed.ticket.token, prompt: 'Browser evidence?', answer: null },
    { id: 'other', phase: 'model', prompt: 'Effort?', answer: null }));
  assert.throws(() => p.plan(), /unanswered/);
  store.updateTask(p.root, p.id, s => { s.questions[1].answer = 'high'; });
  const { advice } = p.plan();
  assert.equal(p.state().questions[0].closed, undefined);
  p.plan('Replan', skip(advice));
  const s = p.state();
  assert.equal(s.questions[0].closedReason, 'review-superseded');
  assert.equal(s.questions[1].closed, undefined);
  assert.deepEqual(s.delivery.abandonedReview.draft, refreshed);
  assert.equal(s.delivery.abandonedReview.decisions[0].prompt, 'Browser evidence?');
  assert.deepEqual(s.runs.at(-1).delivery.abandonedReview, s.delivery.abandonedReview);
  assert.deepEqual(s.reviewTickets, {});
});

test('addition-only advice compares the reviewed inventory, including edits after execution', t => {
  const p = fixture(t);
  p.write('untouched.txt', 'original');
  p.deliver({ edit: () => p.write('app.txt', 'changed') });
  p.write('between.txt', 'After the run, before review');
  p.review();
  assert.equal(p.advice().status, 'current');
  assert.equal(p.advice().needsChoice, false);
  p.write('input.txt', 'New planning material');
  const added = p.plan().advice;
  assert.equal(added.recommended, 'continue');
  assert.deepEqual(added.onlyAdded, ['input.txt']);
  p.write('untouched.txt', 'Changed after review');
  assert.equal(p.advice().recommended, 'review');
  assert.throws(() => p.plan('', skip(added)), /选择已变化/);
});

test('incomplete, changed artifacts and failed scans retain distinct planning routes', t => {
  const p = fixture(t);
  p.deliver({ edit: () => p.write('app.txt', 'Hello') });
  const finding = { id: 'R1', kind: 'defect', blocking: true, description: 'Wrong greeting', evidence: 'app.txt:1' };
  const report = p.review({ status: 'incomplete', coverage: [], findings: [finding] });
  assert.equal(p.advice().status, 'incomplete');
  const summary = store.taskSummaries(p.root, p.id)[0];
  assert.equal(summary.nextCommand, '$kit-review-result');
  assert.match(summary.nextStep, /1 个文件待补读.*\$kit-fix R1/u);
  assert.equal(p.advice(() => { throw Error('scan failed'); }).status, 'unknown');
  assert.equal(store.gate(p.root, p.id, 'fix').ok, true);
  const snapshotFile = path.join(p.dir, report.snapshotFile);
  const original = fs.readFileSync(snapshotFile);
  fs.writeFileSync(snapshotFile, '{}');
  assert.equal(p.advice().status, 'invalid');
  assert.equal(store.gate(p.root, p.id, 'fix').ok, false);
  fs.writeFileSync(snapshotFile, original);
  fs.writeFileSync(path.join(p.dir, report.artifact), 'Altered');
  assert.equal(p.advice().status, 'invalid');
  assert.equal(store.gate(p.root, p.id, 'fix').ok, false);
});

test('a completed delivery identifies the copy evidence still blocking its review', t => {
  const p = fixture(t);
  p.deliver({ edit: () => p.write('app.txt', 'Hello') });
  const review = p.review({ status: 'incomplete', verificationOutcomes: [
    { name: '库存回放', receiptHash: 'pending', status: 'blocked', exitCode: null },
  ] });
  assert.equal(review.deliveryOutcome, 'completed');
  assert.match(verifiedSummary(p).nextMessage, /交付已完成.*成果评审.*库存回放/u);
});

test('read files awaiting classification or engineering checks resume review even with a confirmed defect', t => {
  const p = fixture(t);
  p.deliver({ edit: () => p.write('app.txt', 'Hello') });
  const findings = [{ id: 'R1', kind: 'defect', blocking: true, description: 'Wrong greeting', evidence: 'app.txt:1' }];
  for (const [fileRole, hint] of [['unknown', '1 个已读文件待确认用途'], ['code', '13 项工程维度待补评']]) {
    p.review({ status: 'changes-requested', findings,
      coverage: [{ path: 'app.txt', status: 'reviewed', evidence: 'Read the change', fileRole }] });
    const summary = store.taskSummaries(p.root, p.id)[0];
    assert.equal(summary.nextCommand, '$kit-review-result');
    assert.ok(summary.nextStep.includes(hint));
    assert.doesNotMatch(summary.nextStep, /待补读/u);
    assert.match(summary.nextStep, /\$kit-fix R1/u);
  }
});

test('a planning choice keeps the original command through review recovery and receipt replay', t => {
  const p = fixture(t);
  p.deliver({ edit: () => p.write('app.txt', 'Hello') });
  const command = '$kit plan  按新方案调整\n保留图例和备注';
  const choice = () => ({ command, choiceKey: p.plan().advice.choiceKey });
  const open = options => store.beginReview(p.root, p.id, 'result', { draft: true, returnDraft: true, ...options });
  assert.throws(() => open({ fromPlan: { command, choiceKey: 'expired' } }), /选择已变化/);
  const original = open({ fromPlan: choice() });
  assert.equal(open({ fromPlan: choice() }).ticket.token, original.ticket.token);
  const { ticket } = open({ refresh: true });
  const report = { status: 'changes-requested', markdown: 'Checked greeting',
    coverage: [{ path: 'app.txt', fileRole: 'non-code', status: 'reviewed', evidence: 'Read greeting' }],
    findings: [{ id: 'R1', kind: 'defect', blocking: true, description: 'Wrong greeting', evidence: 'app.txt' }] };
  store.saveReview(p.root, p.id, 'result', ticket, report);
  const before = p.state();
  const hint = store.taskSummaries(p.root, p.id)[0];
  assert.equal(hint.nextCommand, '$kit-fix');
  assert.match(hint.nextStep, /先修旧成果.*重发.*旧成果不能再单独修复/u);
  assert.ok(hint.nextStep.endsWith(command));
  assert.deepEqual(p.state(), before);
  const standalone = open({});
  assert.equal(standalone.returnToPlan, undefined);
});

test('an environment finding routes back to result review after the environment recovers', t => {
  const p = fixture(t);
  p.deliver({ edit: () => p.write('app.txt', 'Hello') });
  p.review({ status: 'changes-requested', findings: [{ id: 'R1', kind: 'environment', blocking: true,
    description: 'Service not ready', evidence: 'Health check failed' }] });
  const task = store.taskSummaries(p.root, p.id)[0];
  assert.equal(task.nextCommand, '$kit-review-result');
  assert.match(task.nextStep, /恢复环境/);
});

test('a fabricated zero-change flag, damaged report or later edit cannot authorize report-based revision', t => {
  const p = fixture(t);
  const d = p.deliver({ outcome: 'partial' });
  p.write('late.txt', 'An edit after the run');
  assert.equal(p.advice().noChanges, undefined);
  assert.throws(() => store.beginRevision(p.root, p.id));
  fs.unlinkSync(path.join(p.root, 'late.txt'));
  fs.writeFileSync(path.join(p.dir, d.artifact), 'Rewritten report');
  assert.equal(p.advice().status, 'invalid');
  assert.throws(() => store.beginRevision(p.root, p.id), /执行报告/);
  fs.writeFileSync(path.join(p.dir, d.artifact), d.markdown);
  fs.writeFileSync(path.join(p.dir, d.beforeFile), '{}');
  assert.equal(p.advice().status, 'invalid');
  assert.throws(() => store.beginRevision(p.root, p.id), /快照/);
});
