import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { test } from 'node:test';
import { beginReview, saveReview, updateTask, claimRunSession, createTask, nextCommand, readTask, savePlan, taskSummary, useTask } from '../.agents/skills/kit/scripts/store.mjs';
import { askHost, answerQuestions } from '../.agents/skills/kit/scripts/questions.mjs';
import * as writer from '../.agents/skills/kit/scripts/host-write.mjs';

const contract = { kind: 'modify', deliverables: [{ id: 'D1', description: 'note' }], allowedChanges: ['note.md'],
  excludedChanges: [], acceptanceCriteria: ['note exists'] };
const report = { outcome: 'completed', markdown: 'Wrote note.md', deliverables: [{ id: 'D1', status: 'completed', evidence: 'note.md' }],
  verification: [{ description: 'read note', status: 'passed', evidence: 'text confirmed' }], unfinished: [] };

function setup(t) {
  const previous = process.env.CODEX_THREAD_ID;
  process.env.CODEX_THREAD_ID = 'author';
  t.after(() => { if (previous === undefined) delete process.env.CODEX_THREAD_ID; else process.env.CODEX_THREAD_ID = previous; });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-host-write-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = createTask(root, 'Write note');
  savePlan(root, id, { baseVersion: 0, markdown: 'Write note.md', contract });
  return { root, id };
}

test('author starts before editing, recovers the original scope, and submits one actual delivery', t => {
  const { root, id } = setup(t);
  assert.throws(() => writer.startHostWrite(root, id, 'implement'), /review/i);
  const { runId } = writer.startHostWrite(root, id, 'implement', { skipReview: true });
  assert.equal(taskSummary(readTask(root, id)).hostExecution.status, 'running');
  assert.throws(() => writer.startHostWrite(root, id, 'implement', { skipReview: true }));
  fs.writeFileSync(path.join(root, 'note.md'), 'finished');
  const resumed = writer.resumeHostWrite(root, id);
  assert.equal(resumed.runId, runId);
  assert.deepEqual(resumed.plan.contract, contract);
  assert.deepEqual(resumed.changedFiles, ['note.md']);
  const request = { runId, report };
  const delivery = writer.finishHostWrite(root, id, request);
  assert.equal(delivery.hostExecution.executor, 'host');
  assert.equal(delivery.hostExecution.receiptSource, 'host-report');
  assert.equal(delivery.childExecution, undefined);
  assert.deepEqual(delivery.changedFiles, ['note.md']);
  const state = readTask(root, id);
  assert.equal(state.run, null);
  assert.equal(state.runs.length, 1);
  assert.deepEqual(taskSummary(state).hostExecution, delivery.hostExecution);
  assert.equal(taskSummary(state).childExecution, undefined);
  assert.equal(nextCommand(state), '$kit-review-result');
  assert.deepEqual(writer.finishHostWrite(root, id, request), delivery);
  assert.equal(readTask(root, id).revision, state.revision);
  assert.throws(() => writer.finishHostWrite(root, id, { runId, report: { ...report, markdown: 'different receipt' } }));
});

test('stopping a host write archives observed changes and settles the open question', t => {
  const { root, id } = setup(t);
  const { runId } = writer.startHostWrite(root, id, 'implement', { skipReview: true });
  askHost(root, id, { phase: 'implement', runId, questions: [{ id: 'wording', question: 'Which wording?' }] });
  fs.writeFileSync(path.join(root, 'note.md'), 'partial');
  assert.throws(() => writer.finishHostWrite(root, id, { runId: 'wrong' }, { cancel: true }));
  const delivery = writer.finishHostWrite(root, id, { runId }, { cancel: true });
  assert.equal(delivery.outcome, 'partial');
  assert.equal(delivery.cancelled, true);
  assert.deepEqual(delivery.changedFiles, ['note.md']);
  assert.ok(readTask(root, id).questions.every(q => q.closed));
  assert.deepEqual(writer.finishHostWrite(root, id, { runId }, { cancel: true }), delivery);
});

test('a new host must claim the same run before resuming or saving, and a second task cannot write', t => {
  const { root, id } = setup(t);
  const { runId } = writer.startHostWrite(root, id, 'implement', { skipReview: true });
  process.env.CODEX_THREAD_ID = 'second';
  const other = createTask(root, 'other');
  savePlan(root, other, { baseVersion: 0, markdown: 'other', contract });
  assert.throws(() => writer.startHostWrite(root, other, 'implement', { skipReview: true }), /writing run/);
  useTask(root, id);
  assert.throws(() => writer.resumeHostWrite(root, id));
  assert.throws(() => writer.finishHostWrite(root, id, { runId, report }));
  claimRunSession(root, id, runId);
  assert.equal(writer.resumeHostWrite(root, id).runId, runId);
  process.env.CODEX_THREAD_ID = 'author';
  assert.throws(() => writer.finishHostWrite(root, id, { runId, report }));
  process.env.CODEX_THREAD_ID = 'second';
  const delivery = writer.finishHostWrite(root, id, { runId, report });
  assert.equal(delivery.hostExecution.startedBy, 'author');
  assert.equal(delivery.hostExecution.hostThreadId, 'second');
});

test('host write decisions and named checks remain attached to the active run', t => {
  const { root, id } = setup(t);
  fs.mkdirSync(path.join(root, '.codex'));
  fs.writeFileSync(path.join(root, '.codex', 'kit.json'), JSON.stringify({ checks: [{ name: 'test', command: ['npm', 'test'] }] }));
  const { runId } = writer.startHostWrite(root, id, 'implement', { skipReview: true });
  const [question] = askHost(root, id, { phase: 'implement', runId, questions: [{ id: 'title', question: 'Title?' }] });
  assert.equal(question.runId, runId);
  assert.throws(() => writer.finishHostWrite(root, id, { runId, report }));
  answerQuestions(root, id, { answers: [{ id: question.id, answer: 'A' }] });
  assert.throws(() => writer.finishHostWrite(root, id, { runId, report: { ...report, deliverables: [] } }));
  const delivery = writer.finishHostWrite(root, id, { runId, report });
  assert.equal(delivery.outcome, 'partial');
  assert.ok(delivery.unfinished.length);
  assert.ok(readTask(root, id).questions.find(q => q.id === question.id).submittedAt);
  assert.deepEqual(writer.finishHostWrite(root, id, { runId, report }), delivery);
});

test('fixes require independent review evidence and select only approved findings from the pinned ticket', t => {
  const { root, id } = setup(t);
  const { runId } = writer.startHostWrite(root, id, 'implement', { skipReview: true });
  fs.writeFileSync(path.join(root, 'note.md'), 'v1');
  writer.finishHostWrite(root, id, { runId, report });
  const ticket = beginReview(root, id, 'result', { browserRequired: true });
  assert.equal(ticket.browserReview, true);
  const finding = { id: 'R1', kind: 'suggestion', blocking: false, description: 'Refine note',
    evidence: 'note.md', approval: { inScope: true, userRequest: 'Refine note', deliverableId: 'D1', scopeEvidence: 'note.md' } };
  const assessment = { status: 'passed', markdown: 'Checked note.md', findings: [finding],
    coverage: [{ path: 'note.md', status: 'reviewed', evidence: 'read v1' }],
    browser: { required: true, status: 'passed' } };
  const receipt = { receiptSource: 'child-response' };
  assert.throws(() => saveReview(root, id, 'result', ticket, assessment));
  updateTask(root, id, s => { s.run = { id: 'review-run', action: 'review-result', status: 'running',
    hostThreadId: 'other', threadId: 'author', model: 'm', actualModel: 'm', effort: 'high', actualEffort: 'high', resultReviewTicket: ticket }; });
  assert.throws(() => saveReview(root, id, 'result', ticket, assessment, receipt));
  updateTask(root, id, s => { s.run.threadId = 'reviewer'; });
  assert.throws(() => saveReview(root, id, 'result', ticket, assessment));
  assert.throws(() => saveReview(root, id, 'result', ticket, assessment, { ...receipt, recoveredRunId: 'wrong' }));
  const review = saveReview(root, id, 'result', ticket, assessment, receipt);
  assert.equal(review.reviewerThreadId, 'reviewer');
  assert.equal(review.stageModel.source, 'child');
  updateTask(root, id, s => { s.run = null; });
  assert.throws(() => writer.startHostWrite(root, id, 'fix', { ids: ['R1'] }));
  assert.throws(() => writer.startHostWrite(root, id, 'fix', { focus: 'note', reviewToken: ticket.token }));
  assert.throws(() => writer.startHostWrite(root, id, 'fix', { ids: ['R1'], reviewToken: 'old' }));
  const fix = writer.startHostWrite(root, id, 'fix', { ids: ['R1'], reviewToken: ticket.token });
  assert.deepEqual(fix.selectedFindings, [finding]);
  fs.writeFileSync(path.join(root, 'note.md'), 'v2');
  assert.deepEqual(writer.finishHostWrite(root, id, { runId: fix.runId, report }).changedFiles, ['note.md']);
  const recheck = beginReview(root, id, 'result');
  assert.equal(recheck.browserRequired, true);
});

test('recovery publishes the original staged receipt after state publication fails', t => {
  const { root, id } = setup(t);
  const { runId } = writer.startHostWrite(root, id, 'implement', { skipReview: true });
  fs.writeFileSync(path.join(root, 'note.md'), 'finished');
  const rename = fs.renameSync;
  const failure = t.mock.method(fs, 'renameSync', (from, to) => {
    if (path.basename(to) === 'state.json') throw Object.assign(Error('cannot publish state'), { code: 'EIO' });
    return rename(from, to);
  });
  assert.throws(() => writer.finishHostWrite(root, id, { runId, report }), /cannot publish state/);
  failure.mock.restore();
  fs.writeFileSync(path.join(root, 'later.md'), 'post-delivery change');
  assert.throws(() => writer.finishHostWrite(root, id, { runId, report: { ...report, markdown: 'replacement' } }));
  const recovery = writer.resumeHostWrite(root, id);
  assert.deepEqual(recovery.delivery.changedFiles, ['note.md']);
  assert.deepEqual(writer.finishHostWrite(root, id, { runId, report }), recovery.delivery);
  const state = readTask(root, id);
  assert.equal(state.runs.length, 1);
  assert.equal(state.run, null);
});
