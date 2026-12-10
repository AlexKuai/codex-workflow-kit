import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beginReview, saveReview, updateTask } from '../.agents/skills/kit/scripts/store.mjs';
import { compactOutput, contextView } from '../.agents/skills/kit/scripts/output-view.mjs';

const contract = { kind: 'modify', deliverables: [{ id: 'D1', description: '导出中文表格' }],
  allowedChanges: ['export.js'], excludedChanges: ['db'], acceptanceCriteria: ['保留列顺序'] };
const credentials = ({ taskId, draftId, draftRevision, baseVersion }) => ({ taskId, draftId, draftRevision, baseVersion });

function install(t) {
  const root = mkdtempSync(join(tmpdir(), 'kit-output-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const kit = join(root, '.agents', 'skills', 'kit');
  cpSync(new URL('../.agents/skills/kit', import.meta.url), kit, { recursive: true });
  function call(action, data = {}, compact = true) {
    const input = Buffer.from(JSON.stringify(data));
    const args = [join(kit, 'scripts', 'kit.mjs'), action, ...(compact ? ['--compact'] : []), '--stdin'];
    const p = spawnSync(process.execPath, args, { cwd: root, input, maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, CODEX_THREAD_ID: 'budget-test', CODEX_KIT_CHILD: '' } });
    assert.equal(p.status, 0, p.stderr?.toString());
    return { value: JSON.parse(p.stdout), input: input.length, output: p.stdout.length };
  }
  return { root, call };
}

test('long plan revisions transmit one paragraph and retain the original decisions', t => {
  const { root, call } = install(t);
  const first = call('new', { requestId: 'long-plan', title: '导出', requirement: '导出时保留原列顺序' }).value;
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
});

test('a large active review keeps its ticket, warnings, pending question and complete details on demand', t => {
  const { root, call } = install(t);
  const task = call('new', { requestId: 'large', title: '覆盖清单', requirement: '检查'.repeat(9000) }).value;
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

test('host write receipts keep plan scope and retrieve only the active round of a repeated fix', t => {
  const { root, call } = install(t);
  const task = call('new', { requestId: 'host-budget', requirement: '按原始顺序导出记录。'.repeat(200) }).value;
  const [question] = call('ask', { questions: [{ id: 'encoding', question: '导出编码？' }] }).value;
  const answered = call('answer', { answers: [{ id: question.id, answer: 'UTF-8' }] }).value;
  const lines = Array.from({ length: 720 }, (_, i) => '步骤 ' + (i + 1) + '：读取原始记录并核对顺序和重复项。');
  const scoped = { ...contract, allowedChanges: ['records/'], acceptanceCriteria: ['核对逐项导出顺序。'.repeat(500)] };
  call('save-plan', { ...credentials(answered.draft), markdown: lines.join('\n'), contract: scoped });
  saveReview(root, task.taskId, 'plan', beginReview(root, task.taskId, 'plan'),
    { status: 'passed', markdown: '已核对记录顺序和范围。'.repeat(200), findings: [] });
  const files = Array.from({ length: 240 }, (_, i) => 'records/' + String(i).padStart(3, '0') + '.txt');
  const report = { outcome: 'completed', markdown: '已写入导出记录',
    deliverables: [{ id: 'D1', status: 'completed', evidence: files[0] }],
    verification: [{ description: '核对记录顺序', status: 'passed', evidence: files[0] }], unfinished: [] };
  const measured = [];
  // The previous --compact writer emitted the complete recovery object as one JSON line.
  const bytes = value => Buffer.byteLength(JSON.stringify(value) + '\n');
  function measure(started) {
    const old = call('resume', {}, false).value.recovery;
    assert.equal(old.runId, started.value.runId);
    assert.ok(started.output < 3000 && started.output < bytes(old) / 10);
    measured.push({ action: started.value.action, before: bytes(old), after: started.output });
  }
  const started = call('implement');
  measure(started);
  const { detail } = started.value;
  assert.equal(started.value.planVersion, 1);
  assert.equal(started.value.contract.acceptanceCount, 1);
  const read = (pointer, part, options = {}) => call('context', { ...pointer, part, ...options }).value;
  assert.deepEqual(call('context', started.value.contract.detail).value, scoped);
  assert.deepEqual(read(detail, 'plan-lines', { start: 718, count: 3 }).items, lines.slice(717));
  assert.equal(read(detail, 'decisions', { id: question.id }).answer, 'UTF-8');
  assert.throws(() => read({ ...detail, taskId: 'other' }, 'decisions'), /运行或批准范围/);
  mkdirSync(join(root, 'records'));
  for (const file of files) writeFileSync(join(root, file), '记录');
  const resumed = call('resume');
  assert.equal(resumed.value.recovery.changedFileCount, 240);
  assert.equal(resumed.value.recovery.changedFiles.length, 10);
  assert.deepEqual(read(detail, 'changes', { start: 231, count: 10 }).changedFiles.items, files.slice(230));
  const fullResume = call('resume', {}, false).value;
  const previousResume = { ...resumed.value, recovery: fullResume.recovery };
  assert.ok(resumed.output < bytes(previousResume) / 5);
  measured.push({ action: 'resume', before: bytes(previousResume), after: resumed.output });
  const [pending] = call('ask', { runId: detail.runId, phase: 'implement',
    questions: [{ id: 'duplicates', question: '保留重复项？', options: ['保留', '过滤'] }] }).value;
  const waiting = call('resume').value;
  assert.equal(waiting.pending[0].id, pending.id);
  assert.deepEqual(waiting.pending[0].options, pending.options);
  call('answer', { answers: [{ id: pending.id, answer: '保留' }] });
  assert.equal(read(detail, 'decisions', { id: pending.id }).answer, '保留');
  call('finish-write', { runId: started.value.runId, report });

  let previous = detail;
  for (const round of [1, 2]) {
    const token = beginReview(root, task.taskId, 'result');
    const id = 'S' + round;
    const finding = { id, kind: 'suggestion', blocking: false, description: '调整第 ' + round + ' 项',
      evidence: files[round], approval: { inScope: true, userRequest: '调整该记录', deliverableId: 'D1', scopeEvidence: files[round] } };
    const other = { id: 'unselected', kind: 'suggestion', blocking: false, description: '其他建议', evidence: files[10] };
    updateTask(root, task.taskId, s => { s.run = { id: 'reader-' + round, action: 'review-result', status: 'running',
      hostThreadId: 'budget-test', threadId: 'reader', model: 'm', actualModel: 'm', effort: 'high', actualEffort: 'high',
      resultReviewTicket: token }; });
    saveReview(root, task.taskId, 'result', token, { status: 'passed', markdown: '核对逐项记录。', findings: [finding, other],
      coverage: files.map(path => ({ path, fileRole: 'non-code', status: 'reviewed', evidence: '已读 ' + path })) }, { receiptSource: 'child-response' });
    updateTask(root, task.taskId, s => { s.run = null; });
    const list = call('context', { section: 'result-findings', count: 1 });
    assert.ok(list.output < 1000);
    assert.equal(list.value.findings.items[0].id, id);
    assert.equal(list.value.reviewToken, token.token);
    const fix = call('fix', { ids: [id], reviewToken: token.token });
    measure(fix);
    assert.deepEqual(fix.value.ids, [id]);
    assert.deepEqual(fix.value.approvedSuggestionIds, [id]);
    assert.equal(fix.value.reviewToken, token.token);
    const stateFile = join(task.taskDir, 'state.json'), beforeReads = readFileSync(stateFile);
    assert.deepEqual(read(fix.value.detail, 'findings', { id }), finding);
    assert.throws(() => read(fix.value.detail, 'findings', { id: 'unselected' }), /当前范围内没有/);
    assert.throws(() => read(previous, 'findings'), /运行或批准范围/);
    const coverage = read(fix.value.detail, 'coverage', { start: 240, count: 1 });
    assert.equal(coverage.total, 240);
    assert.equal(coverage.items[0].path, files.at(-1));
    assert.deepEqual(readFileSync(stateFile), beforeReads);
    writeFileSync(join(root, files[round]), '修复 ' + round);
    call('finish-write', { runId: fix.value.runId, report });
    previous = fix.value.detail;
  }
  assert.throws(() => read(previous, 'contract'), /运行或批准范围/);
  assert.throws(() => call('context', { ...previous, part: 'contract' }, false), /运行或批准范围/);
  t.diagnostic(JSON.stringify(measured));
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
