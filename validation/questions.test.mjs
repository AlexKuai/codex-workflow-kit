import assert from 'node:assert/strict';
import { reviewText } from './fixtures/review-input.mjs';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beginReview, createTask, readTask, savePlan, taskDir, updateTask } from '../.agents/skills/kit/scripts/store.mjs';
import { answerQuestions, askHost, explainQuestion, exportQuestionHistory, questionView } from '../.agents/skills/kit/scripts/questions.mjs';
import { execute, reconcile } from '../.agents/skills/kit/scripts/runner.mjs';

const request = { requestId: 'report', questions: [
  { id: 'readers', question: 'Who reads the report?', multiSelect: true, explanation: 'Choose all audiences.',
    options: [{ label: 'Operations', description: 'Detailed incident notes' }, 'Support'] },
  { id: 'notes', question: 'Anything else?', multiSelect: false },
] };
const plan = { markdown: 'Read the report', contract: { kind: 'investigate', deliverables: [{ id: 'D1', description: 'Report' }],
  allowedChanges: [], excludedChanges: ['All files'], acceptanceCriteria: ['Report reviewed'] } };
const inspect = async () => ({ hostSettings: { model: 'm', effort: 'low' }, models: [{ id: 'm', efforts: ['low'] }] });
const reply = { model: 'm', effort: 'low', threadId: 'child', text: JSON.stringify({ status: 'passed', markdown: 'OK', findings: [] }) };

function fixture(t, planning = true) {
  const root = mkdtempSync(join(tmpdir(), 'kit-questions-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const id = createTask(root, 'Inspect report', 'host', { planning });
  if (!planning) savePlan(root, id, plan);
  return { root, id, state: () => readTask(root, id), history: join(taskDir(root, id), 'questions.md') };
}

test('partial answers, explanations, corrections and exact retry preserve the journal and draft revision', t => {
  const { root, id, state, history } = fixture(t);
  const [q1, q2] = askHost(root, id, request);
  const first = state();
  assert.deepEqual(askHost(root, id, request), [q1, q2]);
  assert.deepEqual(state(), first);
  assert.throws(() => askHost(root, id, { ...request, questions: [{ id: 'readers', question: 'Different?' }] }));
  assert.equal(explainQuestion(state(), q1.id).explanation, 'Choose all audiences.');
  assert.deepEqual(state(), first);
  const multi = { id: q1.id, answers: ['Operations', 'Support'] };
  assert.deepEqual(answerQuestions(root, id, { answers: [multi] }).pending.map(q => q.id), [q2.id]);
  const partial = state();
  assert.throws(() => askHost(root, id, { requestId: 'another', questions: [{ id: 'tone', question: 'What tone?' }] }), /当前问题组/);
  assert.deepEqual(askHost(root, id, request).map(q => q.id), [q1.id, q2.id]);
  answerQuestions(root, id, { answers: [multi] });
  assert.deepEqual(state(), partial);
  assert.deepEqual(questionView(state()).partialAnswers[0].answer, multi.answers);
  for (const answers of [[], [{ id: q2.id, answer: '   ' }], [{ id: q2.id, answers: [] }], [{ id: q2.id, answers: ['A', 'B'] }],
    [{ id: q2.id, answer: 'value' }, { id: q2.id, answer: 'again' }]]) {
    assert.throws(() => answerQuestions(root, id, { answers }));
    assert.deepEqual(state(), partial);
  }
  const correction = { id: q1.id, answer: '  Only the on-call team\n  Keep indentation.  ' };
  assert.throws(() => answerQuestions(root, id, { answers: [correction] }));
  const corrected = answerQuestions(root, id, { answers: [correction] }, { correct: true });
  assert.ok(corrected.draft.draftRevision > partial.draft.draftRevision);
  assert.deepEqual(state().questions[0].history.map(h => h.answer), [multi.answers, correction.answer]);
  answerQuestions(root, id, { answers: [{ id: q2.id, answer: 'No extra notes' }] });
  assert.equal(askHost(root, id, { requestId: 'another', questions: [{ id: 'tone', question: 'What tone?' }] }).length, 1);
  const markdown = readFileSync(history, 'utf8');
  for (const item of [q1.id, q2.prompt, correction.answer, 'Detailed incident notes', 'Operations', 'No extra notes']) {
    assert.ok(markdown.includes(item));
  }
});

test('export failure preserves answers and can be retried without replaying the question', t => {
  const { root, id, state, history } = fixture(t);
  const [q] = askHost(root, id, request);
  rmSync(history);
  mkdirSync(history);
  const result = answerQuestions(root, id, { answers: [{ id: q.id, answer: 'Support' }] });
  assert.match(result.questionHistoryWarning, /export-questions/);
  const saved = state();
  assert.equal(saved.questions[0].answer, 'Support');
  rmSync(history, { recursive: true });
  assert.deepEqual(exportQuestionHistory(root, id), { artifact: 'questions.md' });
  assert.deepEqual(state(), saved);
  assert.ok(readFileSync(history, 'utf8').includes('Support'));
});

test('numbered replies use the original option order, including on questions saved before upgrade', t => {
  const { root, id, state } = fixture(t);
  const [q] = askHost(root, id, request);
  updateTask(root, id, s => { delete s.questions[0].scope; });
  const before = state();
  assert.throws(() => answerQuestions(root, id, { answers: [{ optionNumber: 2 }] }));
  for (const entry of [{ optionNumber: 0 }, { optionNumber: 3 }, { optionNumber: '2' },
    { optionNumber: 2, answer: 'Operations' }, { optionNumber: 2, answers: ['Support'] }]) {
    assert.throws(() => answerQuestions(root, id, { answers: [{ id: q.id, ...entry }] }));
  }
  assert.deepEqual(state(), before);
  assert.equal(questionView(state()).pending[0].id, q.id);
  answerQuestions(root, id, { answers: [{ id: q.id, optionNumber: 2 }] });
  assert.equal(state().questions[0].answer, 'Support');
});

test('refresh closes the old ticket’s partial answers, preserves their history and rejects stale asks', t => {
  const { root, id, state } = fixture(t, false);
  updateTask(root, id, s => { s.delivery = { id: 'delivery', planVersion: 1 }; });
  const old = beginReview(root, id, 'result', { draft: true });
  const oldQuestions = askHost(root, id, { ...request, reviewToken: old.token });
  answerQuestions(root, id, { answers: [{ id: oldQuestions[0].id, answer: 'Old ticket answer' }] });
  const fresh = beginReview(root, id, 'result', { draft: true, refresh: true });
  assert.deepEqual(questionView(state()).pending, []);
  assert.ok(state().questions.every(q => q.closedReason === 'review-superseded'));
  assert.throws(() => askHost(root, id, { ...request, reviewToken: old.token }));
  assert.throws(() => answerQuestions(root, id, { answers: [{ id: oldQuestions[1].id, answer: 'stale' }] }));
  const freshQuestions = askHost(root, id, { ...request, reviewToken: fresh.token });
  assert.notEqual(freshQuestions[0].id, oldQuestions[0].id);
  assert.equal(freshQuestions[0].answer, null);
});

test('child receives complete exact choices once per request, uses corrected answers, and keeps later corrections closed', async t => {
  const { root, id, state } = fixture(t, false);
  let seen = 0;
  const exact = ['Operations', '  Custom + text  '];
  const notify = event => {
    if (event.event !== 'questions' || ++seen > 1) return;
    const [q1, q2] = event.questions;
    answerQuestions(root, id, { answers: [{ id: q1.id, answer: 'obsolete' }] });
    answerQuestions(root, id, { answers: [{ id: q1.id, answers: exact }] }, { correct: true });
    answerQuestions(root, id, { answers: [{ id: q2.id, answer: '  free\nform  ' }] });
  };
  const transport = async options => {
    const ask = () => options.onQuestions(request.questions, undefined, 'item-1');
    const result = await ask();
    assert.deepEqual(result, { readers: { answers: exact }, notes: { answers: ['  free\nform  '] } });
    const revision = state().revision;
    assert.deepEqual(await ask(), result);
    assert.equal(state().revision, revision);
    assert.equal(seen, 1);
    assert.equal(state().questions.length, 2);
    const after = state().questions[0];
    assert.ok(after.submittedAt);
    assert.throws(() => answerQuestions(root, id, { answers: [{ id: after.id, answer: 'too late' }] }, { correct: true }));
    return reply;
  };
  await execute(root, id, 'review-plan', {}, { inspect, transport, notify });
  const source = state().questions[0].scope;
  await execute(root, id, 'review-plan', {}, { inspect, transport: async options => {
    const decisions = reviewText(options.prompt, 'decisions');
    assert.ok(!decisions.includes('obsolete'));
    assert.deepEqual(JSON.parse(decisions)[0].scope, source);
    assert.equal(source.baseVersion, 1);
    assert.ok(source.reviewToken && source.runId);
    return reply;
  } });
});

test('interrupted child preserves partial answers without submitting them or leaking them to a new run', async t => {
  const { root, id, state, history } = fixture(t, false);
  const abort = new AbortController();
  const notify = event => {
    if (event.event !== 'questions') return;
    answerQuestions(root, id, { answers: [{ id: event.questions[0].id, answer: 'partial confidential choice' }] });
    abort.abort(Error('dismissed'));
  };
  const transport = options => options.onQuestions(request.questions, abort.signal, 'item-2');
  await assert.rejects(execute(root, id, 'review-plan', {}, { inspect, transport, notify }), /dismissed/);
  const questions = state().questions;
  assert.ok(questions.every(q => q.closed && !q.submittedAt));
  assert.equal(questions[1].answer, null);
  assert.ok(readFileSync(history, 'utf8').includes('partial confidential choice'));
  await reconcile(root, id);
  await execute(root, id, 'review-plan', {}, { inspect, transport: async options => {
    assert.ok(!reviewText(options.prompt, 'decisions').includes('partial confidential choice'));
    return reply;
  } });
});
