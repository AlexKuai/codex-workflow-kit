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

test('only a blocked or partial writing plan with verified zero changes can use the execution report', t => {
  for (const kind of ['modify', 'investigate-and-modify', 'investigate']) {
    for (const [outcome, changed] of [['blocked', false], ['partial', true], ['completed', false]]) {
      const p = fixture(t, kind);
      const d = p.deliver({ outcome, edit: changed ? () => p.write('app.txt', 'partial') : undefined });
      const advice = p.advice();
      const eligible = kind !== 'investigate' && outcome === 'blocked';
      assert.equal(!!advice.noChanges, eligible);
      const summary = store.taskSummaries(p.root)[0];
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
  const summary = store.taskSummaries(p.root)[0];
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

test('read files awaiting classification or engineering checks resume review even with a confirmed defect', t => {
  const p = fixture(t);
  p.deliver({ edit: () => p.write('app.txt', 'Hello') });
  const findings = [{ id: 'R1', kind: 'defect', blocking: true, description: 'Wrong greeting', evidence: 'app.txt:1' }];
  for (const [fileRole, hint] of [['unknown', '1 个已读文件待确认用途'], ['code', '13 项工程维度待补评']]) {
    p.review({ status: 'changes-requested', findings,
      coverage: [{ path: 'app.txt', status: 'reviewed', evidence: 'Read the change', fileRole }] });
    const summary = store.taskSummaries(p.root)[0];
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
  const hint = store.taskSummaries(p.root)[0];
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
  const task = store.taskSummaries(p.root)[0];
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
