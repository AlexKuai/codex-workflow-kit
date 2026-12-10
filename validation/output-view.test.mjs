import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beginReview, saveReview, updateTask } from '../.agents/skills/kit/scripts/store.mjs';
import { reviewerFixture, textReview } from './fixtures/reviewer.mjs';
import { compactOutput, contextView } from '../.agents/skills/kit/scripts/output-view.mjs';

const contract = { kind: 'modify', deliverables: [{ id: 'D1', description: '导出中文表格' }],
  allowedChanges: ['export.js'], excludedChanges: ['db'], acceptanceCriteria: ['保留列顺序'] };
const credentials = ({ taskId, draftId, draftRevision, baseVersion }) => ({ taskId, draftId, draftRevision, baseVersion });

function install(t, independent = false) {
  const root = mkdtempSync(join(tmpdir(), 'kit-output-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const kit = join(root, '.agents', 'skills', 'kit');
  cpSync(new URL('../.agents/skills/kit', import.meta.url), kit, { recursive: true });
  const reviewer = independent && reviewerFixture(t, root);
  function call(action, data = {}, compact = true, expectedExit = 0) {
    const input = Buffer.from(JSON.stringify(data));
    const args = [join(kit, 'scripts', 'kit.mjs'), action, ...(compact ? ['--compact'] : []),
      ...(typeof data === 'string' ? ['--text', data] : ['--stdin'])];
    const p = spawnSync(process.execPath, args, { cwd: root, input, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, CODEX_THREAD_ID: 'budget-test', CODEX_KIT_CHILD: '', ...(reviewer && reviewer.env) } });
    assert.equal(p.status, expectedExit, p.stderr?.toString());
    if (expectedExit) return { value: JSON.parse(p.stderr.toString().trim().split('\n').at(-1)) };
    return { value: JSON.parse(p.stdout), input: input.length, output: p.stdout.length };
  }
  return { root, call, reviewer };
}

test('long plan revisions transmit one paragraph and retain the original decisions', t => {
  const { root, call } = install(t);
  const first = call('new', { requestId: 'long-plan', suggestedTask: 'export-columns', title: '导出', requirement: '导出时保留原列顺序' }).value;
  const [q] = call('ask', { questions: [{ id: 'encoding', question: '文件编码？', options: ['UTF-8', '其他'] }] }).value;
  const answered = call('answer', { answers: [{ id: q.id, answer: 'UTF-8' }] }).value;
  const paragraphs = Array.from({ length: 720 }, (_, i) => '步骤 ' + (i + 1) + '：读取原列，按映射写入中文数据，并验证输出顺序。');
  const markdown = paragraphs.join('\n');
  const initial = call('save-plan', { ...credentials(answered.draft), markdown, contract });
  assert.equal(initial.value.artifactPath, join(first.taskDir, initial.value.artifact));
  const finding = { id: 'R1', kind: 'suggestion', blocking: false, description: '补充验证', evidence: '核对导出顺序' };
  const review = saveReview(root, first.taskId, 'plan', beginReview(root, first.taskId, 'plan'),
    { status: 'passed', markdown: '检查导出规则。', findings: [finding] });
  const disposition = { id: 'R1', decision: 'accepted', reason: '保留原列并核对 UTF-8。' };
  const measurements = [];
  for (const [round, line] of [361, 620].entries()) {
    const opened = call('revise-plan');
    const window = call('context', { section: 'draft-lines', start: line, count: 1 });
    assert.deepEqual(window.value.lines, [paragraphs[line - 1]]);
    assert.equal(window.value.totalLines, paragraphs.length);
    const oldText = window.value.lines[0], newText = oldText + ' 核对空列。';
    const changed = call('checkpoint-plan', { ...credentials(opened.value), edits: [{ oldText, newText }] });
    const request = { ...credentials(changed.value), fromDraft: true, ...(round ? {} : { dispositions: [disposition] }) };
    const saved = call('save-plan', request);
    const replay = call('save-plan', request, false);
    paragraphs[line - 1] = newText;
    assert.equal(replay.value.body, paragraphs.join('\n'));
    assert.equal(replay.value.dispositions.length, 1);
    assert.equal(replay.value.dispositions[0].sourceArtifact, review.artifact);
    assert.equal(saved.value.artifact, replay.value.artifact);
    assert.equal(saved.value.reviewCarriedOver, true);
    assert.equal(saved.value.dispositionCount, 1);
    assert.ok(!('markdown' in saved.value));
    const steps = [opened, window, changed, saved];
    const input = steps.reduce((n, s) => n + s.input, 0), output = steps.reduce((n, s) => n + s.output, 0);
    assert.ok(input < 1500 && output < 5000, JSON.stringify({ input, output }));
    measurements.push({ round: round + 1, input, output, fullSaveOutput: replay.output });
  }
  const options = call('context', { section: 'decisions' }).value;
  assert.equal(options.answers[0].answer, 'UTF-8');
  assert.equal(options.dispositions[0].reason, disposition.reason);
  const state = readFileSync(join(first.taskDir, 'state.json'));
  const summary = call('context');
  assert.equal(summary.value.plan.version, 3);
  assert.ok(summary.output < 5000);
  assert.deepEqual(readFileSync(join(first.taskDir, 'state.json')), state);
  assert.equal(call('context', {}, false).value.state.plans.length, 3);
  t.diagnostic(JSON.stringify({ initialInput: initial.input, initialOutput: initial.output, measurements, context: summary.output }));
});

test('stage entries reopen the same unanswered choice and run only after the real selection', t => {
  for (const optionNumber of [1, 2]) {
    const { root, call, reviewer } = install(t, true);
    const task = call('new', { requestId: 'choose', suggestedTask: 'export-columns', requirement: '导出中文表格' }).value;
    call('save-plan', { ...credentials(task.draft), markdown: '保留列顺序', contract });
    const [q] = call('ask', { phase: 'implement', questions: [{ id: 'review-choice', question: '实施前先评审？',
      options: [{ label: '先评审', description: '读取当前计划' }, '本次跳过'] }] }).value;
    const stateFile = join(task.taskDir, 'state.json'), before = readFileSync(stateFile);
    for (const [action, compact] of [['review-plan', false], ['implement', true], ['review-plan', true]]) {
      const result = call(action, {}, compact).value;
      assert.deepEqual(result.pending, [q]);
      assert.equal(result.receiptStatus, 'waiting-for-answer');
      assert.equal(result.runId, null);
      assert.equal(result.newRunStarted, false);
      assert.equal(result.nextActions[0].kind, 'answer');
      assert.equal(result.nextActions[0].command, null);
      assert.equal(result.nextMessage, call('status').value.nextMessage);
    }
    assert.deepEqual(readFileSync(stateFile), before);
    call('answer', { answers: [{ id: q.id, optionNumber }] });
    if (optionNumber === 1) {
      reviewer.reply({ markdown: '已核对导出范围。', status: 'passed', findings: [] });
      const report = call('review-plan', { reviewScope: 'full' }).value;
      assert.equal(report.receiptStatus, 'recorded');
      const receipt = call('status').value.planReviewReceipt;
      assert.equal(receipt.runId, report.runId);
      assert.equal(receipt.archived, true);
      assert.equal(receipt.artifact, report.artifact);
    } else {
      reviewer.write({ outcome: 'completed', markdown: '导出完成', unfinished: [],
        deliverables: [{ id: 'D1', status: 'completed', evidence: 'export.js' }],
        verification: [{ description: '核对列顺序', status: 'passed', evidence: '已读取 export.js' }] }, { 'export.js': 'export {};' });
      assert.equal(call('implement', { skipReview: true }).value.outcome, 'completed');
    }
    const state = JSON.parse(readFileSync(stateFile));
    assert.equal(state.questions[0].answer, optionNumber === 1 ? '先评审' : '本次跳过');
    assert.equal(state.runs.length, 1);
    assert.equal(state.runs[0].action, optionNumber === 1 ? 'review-plan' : 'implement');
  }
});

test('explicit independent re-review starts a new run with the recovered scope and feedback', t => {
  const { root, call, reviewer } = install(t, true);
  const task = call('new', { requestId: 'repeat-review', requirement: 'Review the project plan' }).value;
  call('save-plan', { ...credentials(task.draft), markdown: 'Check the sources.', contract });
  reviewer.reply({ status: 'passed', markdown: 'First independent review.', findings: [] });
  const first = call('review-plan', '重新独立评审').value;
  assert.equal(first.reviewScope, 'full');

  const request = { reviewScope: 'partial', focus: 'Only the export file' };
  reviewer.reply({ status: 'passed', markdown: 'Checked the export.', findings: [], unreviewed: ['Printing'] });
  const previous = call('review-plan', request).value;
  updateTask(root, task.taskId, state => { state.runs.at(-1).recovery = { archivedReceipt: true }; });
  const recovered = call('review-plan', request).value;
  assert.equal(recovered.newRunStarted, false);
  assert.equal(recovered.freshReviewRunId, previous.runId);
  assert.equal(recovered.focus, request.focus);
  assert.equal(recovered.reviewScope, request.reviewScope);
  assert.match(recovered.nextStep, /\$kit-review-plan 重新独立评审/);
  assert.equal(recovered.nextActions.at(-1).command, '$kit-review-plan 重新独立评审');
  assert.ok(recovered.nextMessage.includes(recovered.nextActions.at(-1).command));
  const waited = call('wait', { runId: previous.runId }).value;
  assert.equal(waited.event, 'finished');
  assert.deepEqual(waited.nextActions, waited.report.nextActions);
  assert.equal(waited.nextMessage, call('status').value.nextMessage);

  const fresh = call('review-plan', '重新独立评审').value;
  assert.notEqual(fresh.runId, previous.runId);
  const state = JSON.parse(readFileSync(join(task.taskDir, 'state.json')));
  assert.equal(state.runs.length, 3);
  assert.equal(state.runs.at(-1).reviewScope, request.reviewScope);
  assert.equal(state.runs.at(-1).focus, request.focus);
});

test('reopening a live child question preserves its answering session and original run', t => {
  const { root, call } = install(t);
  const task = call('new', { requestId: 'live-review', requirement: 'Review current sources' }).value;
  call('save-plan', { ...credentials(task.draft), markdown: 'Review files.', contract });
  const owner = 'original-owner', runId = 'live-review-run';
  const q = { id: 'ec9b9cec-f4f2-47db-8f9b-c978c002d83f', phase: 'review-plan', runId, prompt: 'Review which file?',
    options: ['one', 'two'], answer: null };
  updateTask(root, task.taskId, state => {
    state.run = { id: runId, action: 'review-plan', status: 'waiting', pid: process.pid, hostThreadId: owner, planVersion: 1 };
    state.questions.push(q);
  });
  const file = join(task.taskDir, 'state.json'), before = readFileSync(file);
  for (const stage of ['implement', 'review-plan']) {
    const result = call(stage).value;
    assert.equal(result.runId, runId);
    assert.equal(result.answerHostSessionId, owner);
    assert.deepEqual(result.pending, [q]);
    assert.equal(result.newRunStarted, false);
  }
  assert.deepEqual(readFileSync(file), before);
});

test('CLI receipt errors include the failing run and agree with its subsequent status', t => {
  for (const [raw, code, receiptStatus, compact] of [
    ['', 'KIT_EMPTY_PLAN_RECEIPT', 'no-final-reply', true],
    ['{"status":', 'KIT_INVALID_PLAN_RECEIPT', 'invalid-reply', false],
  ]) {
    const { call, reviewer } = install(t, true);
    const task = call('new', { requestId: 'bad-reply', requirement: 'Review the plan' }).value;
    call('save-plan', { ...credentials(task.draft), markdown: 'Review the sources.', contract });
    writeFileSync(join(reviewer.env.CODEX_HOME, 'review.json'), raw);
    const error = call('review-plan', {}, compact, 1).value;
    assert.equal(error.code, code);
    assert.equal(error.receiptStatus, receiptStatus);
    assert.equal(error.archived, false);
    const status = call('status').value;
    assert.equal(error.runId, status.run.id);
    assert.equal(status.planReviewReceipt.runId, error.runId);
    assert.equal(status.planReviewReceipt.receiptStatus, receiptStatus);
  }
});

test('status attributes receipt errors to the current plan review and distinguishes archived attempts', t => {
  const { root, call } = install(t);
  const task = call('new', { requestId: 'failed-review', requirement: 'Review this plan' }).value;
  call('save-plan', { ...credentials(task.draft), markdown: 'Review files.', contract });
  const run = { id: 'failed-plan-review', action: 'review-plan', status: 'interrupted', planVersion: 1 };
  for (const [archived, error, receiptStatus] of [
    [false, 'Codex completed the turn without a final answer.', 'no-final-reply'],
    [true, 'Unexpected end of JSON input', 'invalid-reply'],
  ]) {
    updateTask(root, task.taskId, state => {
      state.run = archived ? null : { ...run, error };
      state.runs = archived ? [{ ...run, error }] : [];
    });
    const receipt = call('status').value.planReviewReceipt;
    assert.equal(receipt.receiptStatus, receiptStatus);
    assert.equal(receipt.runId, run.id);
    assert.equal(receipt.archived, archived);
  }
  updateTask(root, task.taskId, state => {
    state.runs = [{ ...run, planVersion: 0, error: 'Unexpected end of JSON input' },
      { ...run, action: 'fix', error: 'Unexpected end of JSON input' }];
  });
  assert.equal(call('status').value.planReviewReceipt, undefined);
});

test('status and poll keep a legacy archive distinct from an attributable write receipt', t => {
  const { root, call } = install(t);
  const task = call('new', { requestId: 'legacy-execution', requirement: 'Write a note' }).value;
  call('save-plan', { ...credentials(task.draft), markdown: 'Save the note', contract });
  for (const outcome of ['completed', 'blocked']) {
    updateTask(root, task.taskId, state => {
      const delivery = { id: 'old', planVersion: 1, action: 'implement', outcome, changesDetected: true,
        childExecution: { status: 'completed', receiptSource: 'child-response' } };
      state.delivery = delivery;
      state.runs = [{ id: 'old', threadId: 'old-writer', action: 'implement', status: 'completed', delivery }];
    });
    const expected = outcome === 'blocked' ? 'blocked' : 'unverified';
    for (const compact of [false, true]) {
      const status = call('status', {}, compact).value;
      const run = call('poll', { runId: 'old' }, compact).value.run;
      assert.equal(status.childExecution.status, expected);
      assert.equal(status.delivery, expected);
      assert.equal(status.latestRun.status, expected);
      assert.equal(run.childExecution.receiptSource, null);
      assert.equal(run.status, expected);
    }
  }
});

test('installed status and poll expose pending native approval scopes and the same safe attach command', t => {
  const { root, call } = install(t);
  const task = call('new', { requestId: 'approval-status', requirement: 'Write a note' }).value;
  const pendingApprovals = [{ requestId: '1', kind: 'command', scope: 'project command', status: 'pending' },
    { requestId: '2', kind: 'file-change', scope: 'one file', status: 'pending' }];
  updateTask(root, task.taskId, state => {
    state.draft = null;
    state.run = { id: 'run', threadId: 'child-thread', hostThreadId: 'budget-test', action: 'fix',
      status: 'waiting', pid: process.pid, pendingApprovals };
  });
  for (const action of ['status', 'poll', 'resume']) {
    const run = call(action).value.run;
    assert.deepEqual(run.pendingApprovals, pendingApprovals);
    assert.equal(run.childExecution.status, 'waiting-approval');
    assert.deepEqual(run.approvalCommand, ['codex', 'resume', '--remote', 'unix://', 'child-thread']);
  }
  for (const compact of [true, false]) {
    const wait = call('wait', { runId: 'run' }, compact).value;
    assert.equal(wait.event, 'approval');
    assert.equal(wait.nextActions[0].kind, 'approval');
    assert.equal(wait.nextActions[0].command, wait.approvalCommand.join(' '));
    assert.equal(wait.nextMessage, call('status', {}, compact).value.nextMessage);
  }
});

test('configuration diagnostics replace blocked stage choices in receipts and status', t => {
  const { root, call } = install(t);
  const task = call('new', { requestId: 'invalid-checks', requirement: 'Write a note' }).value;
  const plan = { ...credentials(task.draft), markdown: 'Write the note.', contract,
    awaitingInput: { request: 'Provide the source note', howToProvide: 'Paste it in the current conversation' } };
  call('save-plan', plan);
  mkdirSync(join(root, '.codex'), { recursive: true });
  writeFileSync(join(root, '.codex', 'kit.json'), '{"checks":"invalid"}');
  for (const compact of [true, false]) {
    const saved = call('save-plan', plan, compact).value;
    assert.equal(saved.nextCommand, '$kit-doctor');
    assert.deepEqual(saved.nextActions.map(item => item.command), ['$kit-doctor']);
    assert.match(saved.nextMessage, /\$kit-doctor/);
    assert.doesNotMatch(saved.nextMessage, /\$kit-(review-plan|implement)/);
    assert.equal(call('status', {}, compact).value.nextMessage, saved.nextMessage);
  }
  writeFileSync(join(root, '.codex', 'kit.json'), '{"transport":"invalid"}');
  const status = call('status').value;
  assert.equal(status.nextActions[0].kind, 'provide-input');
  assert.equal(status.nextActions.at(-1).command, '$kit-doctor');
  assert.doesNotMatch(status.nextMessage, /\$kit-(review-plan|implement)/);
  const revised = call('plan', { focus: 'Use the note supplied in chat.' }).value;
  const saved = call('save-plan', { ...credentials(revised), markdown: 'Use the supplied note.', contract }).value;
  assert.equal(saved.nextActions[0].command, '$kit-doctor');
  assert.ok(saved.nextActions.some(item => item.kind === 'plan'));
  assert.doesNotMatch(saved.nextMessage, /\$kit-(review-plan|implement)/);
});

test('a large active review keeps its ticket, warnings, pending question and complete details on demand', t => {
  const { root, call } = install(t);
  const task = call('new', { requestId: 'large', suggestedTask: 'review-coverage', title: '覆盖清单', requirement: '检查'.repeat(9000) }).value;
  call('save-plan', { ...credentials(task.draft), markdown: '检查文件', contract });
  const question = { id: 'q1', prompt: '范围'.repeat(600), options: ['甲'.repeat(500), '乙'], answer: null };
  const notes = '核对文档表格和渲染。'.repeat(1500);
  const deliveries = Array.from({ length: 240 }, (_, i) => ({ path: 'docs/' + i + '.md',
    status: i % 3 ? 'reviewed' : 'unread', evidence: '记录'.repeat(150) }));
  deliveries[1].fileRole = 'unknown';
  const token = 'large-review';
  updateTask(root, task.taskId, state => {
    const ticket = { taskId: state.id, kind: 'result', token, deliveryId: 'first', version: 1 };
    state.draft = { ticket, phase: 'review', baseVersion: 1, coverage: { files: deliveries, complete: false, issues: ['缺少旧快照'] } };
    state.delivery = { id: 'first', planVersion: 1, outcome: 'partial', markdown: notes, contractWarnings: ['核对变化'] };
    state.reviewTickets.result = ticket;
    state.reviewNotes = { [token]: { ticket, revision: 4, markdown: notes } };
    state.questions.push({ ...question, phase: 'review', reviewToken: token, history: [] });
  });
  const stateFile = join(task.taskDir, 'state.json'), before = readFileSync(stateFile);
  const full = call('resume', {}, false);
  for (const action of ['status', 'help', 'resume']) {
    const result = call(action);
    const status = action === 'help' ? result.value.task : result.value;
    assert.ok(result.output < 18000 && result.output < full.output / 10, action + ': ' + result.output);
    assert.equal(status.draft.ticket.token, token);
    assert.equal(status.draft.coverage.remaining, 81);
    assert.deepEqual(status.draft.coverage.issues, ['缺少旧快照']);
    assert.deepEqual(status.contractWarnings, ['核对变化']);
    assert.equal(status.pending[0].prompt, question.prompt);
    assert.deepEqual(status.pending[0].options, question.options);
    assert.deepEqual(status.contract, contract);
  }
  assert.equal(call('context', { section: 'draft' }).value.coverage.files.length, deliveries.length);
  assert.equal(call('context', { section: 'reviewNotes' }).value.markdown, notes);
  assert.equal(call('context', { section: 'requirement' }).value.requirement.length, 18000);
  assert.equal(full.value.reviewNotes.markdown, notes);
  assert.deepEqual(readFileSync(stateFile), before);
});

test('completed stage and reconciliation receipts omit embedded reports and preserve outcomes and provenance', () => {
  const report = { id: 'run-1', markdown: 'x'.repeat(50000), artifact: 'result.md', unfinished: ['核对'],
    contractWarnings: ['需判断修改范围'], status: 'needs-review', outcome: 'partial', findings: [{ id: 'R1' }] };
  for (const action of ['review-result', 'review-plan', 'finish-write']) {
    const receipt = compactOutput(action, report);
    assert.equal(receipt.markdown, undefined);
    assert.equal(receipt.findingCount, 1);
    assert.deepEqual(receipt.contractWarnings, report.contractWarnings);
    assert.equal(receipt.outcome, 'partial');
    assert.equal(receipt.artifact, 'result.md');
  }
  assert.deepEqual(compactOutput('reconcile', { next: 'review', delivery: report }).delivery, compactOutput('finish-write', report));
});

test('compact child delivery and host review page a large inventory across notes, replay and fix', t => {
  const { call, reviewer } = install(t, true);
  const task = call('new', { requestId: 'host-budget', requirement: 'Export in source order.'.repeat(200) }).value;
  call('save-plan', { ...credentials(task.draft), markdown: 'Check 240 ordered records.', contract });
  reviewer.reply({ status: 'passed', markdown: 'Checked the ordered export.', findings: [] });
  call('review-plan');
  const files = Array.from({ length: 240 }, (_, i) => 'records/' + String(i).padStart(3, '0') + '.txt');
  const report = { outcome: 'completed', markdown: 'Wrote ordered records.',
    deliverables: [{ id: 'D1', status: 'completed', evidence: files[0] }],
    verification: [{ description: 'Order', status: 'passed', evidence: files[0] }], unfinished: [] };
  reviewer.write(report, Object.fromEntries(files.map(file => [file, 'record'])));
  const started = call('implement');
  assert.equal(started.value.outcome, 'completed');
  assert.equal(started.value.changedFileCount, files.length);
  assert.equal(started.value.changedFiles.length, 10);
  assert.equal(started.value.childExecution.receiptSource, 'child-response');

  const opened = call('review-result'), { ticket, detail } = opened.value;
  assert.equal(opened.value.coverage.total, files.length);
  assert.equal(opened.value.executor, 'host');
  assert.equal(opened.value.planArtifact, 'plan-v1.md');
  assert.deepEqual(call('context', { section: 'plan-lines', version: 1, start: 1, count: 1 }).value.lines, ['Check 240 ordered records.']);
  assert.ok(opened.output < 4000);
  const page = call('context', { ...detail, start: 231, count: 10 }).value;
  assert.deepEqual(page.items.map(item => item.path), files.slice(230));
  assert.throws(() => call('context', { ...detail, token: 'stale' }));
  const note = call('review-notes', { ticket, notesRevision: 0, markdown: 'Read the first 20 files.' });
  assert.equal(note.value.revision, 1);
  assert.equal(call('resume').value.recovery.review.ticket.token, ticket.token);
  assert.equal(call('context', { section: 'reviewNotes', token: ticket.token }).value.markdown, 'Read the first 20 files.');
  const coverage = files.map(path => ({ path, relatedPaths: [], status: 'reviewed', fileRole: 'non-code', evidence: 'Compared ' + path }));
  const finding = { id: 'R1', severity: 'medium', kind: 'defect', blocking: true, paths: [files[0]],
    description: 'The first record is out of order.', evidence: files[0] + ':1' };
  const input = { ticket, ...textReview(coverage), status: 'changes-requested', findings: [finding] };
  const saved = call('save-review', input);
  assert.equal(saved.value.reviewerThreadId, reviewer.id);
  assert.equal(saved.value.receiptSource, 'host-review');
  assert.equal(saved.value.openFindings[0].id, finding.id);
  assert.equal(saved.value.coverage.remaining, 0);
  assert.ok(saved.output < 4000);
  assert.equal(call('save-review', { ticket }).value.token, ticket.token);
  assert.throws(() => call('save-review', { ...input, markdown: 'different report' }));
  reviewer.write(report, { [files[0]]: 'first record' });
  const fix = call('fix', { ids: ['R1'], reviewToken: ticket.token });
  assert.equal(fix.value.outcome, 'completed');
  assert.deepEqual(fix.value.changedFiles, [files[0]]);
  const next = call('review-result').value;
  assert.notEqual(next.ticket.token, ticket.token);
  assert.equal(next.coverage.recheck.mode, 'incremental');
  assert.deepEqual(call('context', { ...next.detail, part: 'recheck' }).value.items, [files[0]]);
  assert.throws(() => call('context', { ...detail, start: 1 }));
});

test('ordinary compact blockers give the host a complete brief and truncated blockers support direct lookup', () => {
  const f = { id: 'R1', kind: 'defect', blocking: true, severity: 'high', description: 'Breaks reopen',
    evidence: 'readStore rejects old files', blockingBasis: [{ requirement: 'preserve files', failureScenario: 'reopen old file', closesWhen: 'original file can reopen' }] };
  const report = { kind: 'plan', token: 'ticket', findings: [f] };
  const compact = compactOutput('review-plan', report);
  assert.equal(compact.findingsTruncated, false);
  assert.equal(compact.openFindings[0].severity, f.severity);
  assert.equal(compact.openFindings[0].evidence, f.evidence);
  assert.equal(compact.openFindings[0].closesWhen, f.blockingBasis[0].closesWhen);
  const long = { ...report, findings: [{ ...f, evidence: 'X'.repeat(600) }] };
  const clipped = compactOutput('review-plan', long);
  assert.equal(clipped.findingsTruncated, true);
  const detail = contextView({ planReview: long }, '.', { ...clipped.findingDetail, id: 'R1' });
  assert.equal(detail.findings.evidence.length, 600);
  assert.throws(() => contextView({ planReview: report }, '.', { ...clipped.findingDetail, token: 'stale', id: 'R1' }));
});
