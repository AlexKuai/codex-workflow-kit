import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { execute, pollRun, reconcile, recoverReview, resumeWrite } from '../.agents/skills/kit/scripts/runner.mjs';
import { answerQuestions } from '../.agents/skills/kit/scripts/questions.mjs';
import { claimRunSession, createTask, readTask, savePlan, useTask } from '../.agents/skills/kit/scripts/store.mjs';

const original = 'first-host', successor = 'second-host';
process.env.CODEX_THREAD_ID = original;
const settings = { model: 'm', effort: 'low' };
const inspect = async () => ({ hostSettings: settings, models: [{ id: 'm', efforts: ['low'] }] });
const review = { status: 'passed', markdown: 'Checked the note.', findings: [] };
const reply = { threadId: 'reviewer', ...settings, text: JSON.stringify(review) };
function task(t) {
  const root = mkdtempSync(join(tmpdir(), 'kit-run-recovery-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const id = createTask(root, 'Write a note', original);
  savePlan(root, id, { markdown: 'Write note', contract: { kind: 'modify',
    deliverables: [{ id: 'D1', description: 'Note' }], allowedChanges: ['note.txt'],
    excludedChanges: [], acceptanceCriteria: ['Note is readable'] } });
  return { root, id };
}
async function loseReview(root, id) {
  await assert.rejects(execute(root, id, 'review-plan', {}, { inspect, transport: async options => {
    await options.onThread('reviewer', settings);
    options.onTurnSending();
    options.onTurnAcknowledged('review-turn');
    throw Error('connection lost');
  } }), /connection lost/);
  return readTask(root, id).run.id;
}

test('poll follows one run, reports bounded progress and preserves exit diagnostics in its archive', async t => {
  const { root, id } = task(t);
  const notifications = [];
  let first;
  await execute(root, id, 'review-plan', {}, { inspect, notify: e => notifications.push(e), transport: async o => {
    first = pollRun(root, id).runId;
    for (let i = 0; i < 12; i++) o.onProgress({ kind: 'command', text: 'working ' + i });
    const diagnostic = { kind: 'stdio-open-after-exit', text: 'stdout inherited' };
    o.onDiagnostic(diagnostic);
    o.onDiagnostic(diagnostic);
    const polled = pollRun(root, id, { runId: first });
    assert.equal(polled.current, true);
    assert.equal(polled.live, true);
    assert.equal(polled.run.progress.text, 'working 0');
    return reply;
  } });
  await execute(root, id, 'review-plan', {}, { inspect, transport: async () => {
    const polled = pollRun(root, id, { runId: first });
    assert.equal(polled.current, false);
    assert.equal(polled.live, false);
    assert.equal(polled.run.status, 'completed');
    assert.equal(polled.run.diagnostics.length, 1);
    assert.notEqual(pollRun(root, id).runId, first);
    return reply;
  } });
  assert.ok(notifications.every(n => n.runId === first));
  assert.equal(notifications.filter(n => n.event === 'diagnostic').length, 1);
  assert.throws(() => pollRun(root, id, { runId: 'another-task-run' }));
});

test('use and polling preserve the original question owner until explicit resume takes over', async t => {
  const { root, id } = task(t);
  const notify = event => {
    if (event.event !== 'questions') return;
    const [first, second] = event.questions;
    const answer = (question, value, session) => answerQuestions(root, id, {
      answers: [{ id: question.id, answer: value }],
    }, { session });
    useTask(root, id, successor);
    assert.equal(pollRun(root, id, { runId: event.runId }).questions.length, 2);
    assert.throws(() => answer(first, 'wrong', successor));
    answer(first, 'retained', original);
    claimRunSession(root, id, event.runId, successor);
    assert.throws(() => answer(second, 'stale host', original));
    answer(second, 'new owner', successor);
  };
  await execute(root, id, 'review-plan', {}, { inspect, notify, transport: async o => {
    await o.onThread('reviewer', settings);
    const answers = await o.onQuestions([{ id: 'first', question: 'First?' }, { id: 'second', question: 'Second?' }]);
    assert.deepEqual(answers, { first: { answers: ['retained'] }, second: { answers: ['new owner'] } });
    return reply;
  } });
});

test('completed write without a receipt preserves partial changes for inspection without a second writer', async t => {
  const { root, id } = task(t);
  await assert.rejects(execute(root, id, 'implement', { skipReview: true }, { inspect, transport: async o => {
    await o.onThread('writer', settings);
    o.onTurnSending();
    o.onTurnAcknowledged('write-turn');
    writeFileSync(join(root, 'note.txt'), 'partial');
    o.onTurnCompleted({ status: 'completed', turnId: 'write-turn' });
    throw Error('no final report');
  } }), /no final report/);
  const deps = { readTurn: async () => { throw Error('offline'); }, transport: () => assert.fail('duplicate writer') };
  await assert.rejects(resumeWrite(root, id, { ...deps, runId: 'stale' }));
  const runId = readTask(root, id).run.id;
  const recovered = await resumeWrite(root, id, { ...deps, runId });
  assert.equal(recovered.delivery.changesDetected, true);
  assert.equal(recovered.delivery.status, 'needs-inspection');
  assert.equal(pollRun(root, id, { runId }).run.turnCompleted.status, 'completed');
});

test('review reconnect distinguishes busy, unavailable and confirmed missing, then rebuilds only the named run', async t => {
  const { root, id } = task(t);
  const runId = await loseReview(root, id);
  const deps = { inspect, runId, transport: () => assert.fail('unexpected review dispatch') };
  for (const readTurn of [async () => ({ status: 'inProgress' }), async () => ({ status: 'empty' }),
    async () => { throw Error('service unavailable'); }]) {
    assert.equal((await recoverReview(root, id, { ...deps, readTurn })).next, 'inspect');
    assert.equal(readTask(root, id).run.id, runId);
  }
  const readTurn = async () => { throw Object.assign(Error('rollout missing'), { code: 'THREAD_NOT_FOUND' }); };
  await assert.rejects(recoverReview(root, id, { ...deps, readTurn, rebuildThread: true }));
  assert.equal((await recoverReview(root, id, { ...deps, readTurn })).next, 'rebuild-review');
  await assert.rejects(recoverReview(root, id, { ...deps, readTurn, runId: 'other', rebuildThread: true }));
  writeFileSync(join(root, 'note.txt'), 'user changes while the reviewer was offline');
  const result = await recoverReview(root, id, { ...deps, readTurn, rebuildThread: true, transport: async o => {
    assert.equal(o.threadId, undefined);
    assert.ok(o.prompt.includes('Write a note'));
    return reply;
  } });
  assert.equal(result.review.markdown, review.markdown);
  assert.equal(readTask(root, id).runs.at(-1).retryOf, runId);
});

test('an unsent review resumes its dedicated thread and a busy race leaves the same thread recoverable', async t => {
  const { root, id } = task(t);
  const focus = 'Only inspect the contract';
  await assert.rejects(execute(root, id, 'review-plan', { focus, reviewScope: 'partial' }, { inspect, transport: async o => {
    await o.onThread('reviewer', settings);
    throw Error('before dispatch');
  } }), /before dispatch/);
  const readTurn = async () => ({ status: 'empty' });
  await assert.rejects(recoverReview(root, id, { inspect, readTurn, transport: async o => {
    assert.equal(o.threadId, 'reviewer');
    throw Error('thread busy during resume');
  } }), /thread busy/);
  const again = readTask(root, id).run;
  assert.equal(again.threadId, 'reviewer');
  assert.equal(again.dispatch, 'unsent');
  const done = await recoverReview(root, id, { runId: again.id, inspect, readTurn, transport: async o => {
    assert.equal(o.threadId, 'reviewer');
    assert.ok(o.prompt.includes(focus));
    assert.ok(o.schema.properties.unreviewed);
    return { ...reply, text: JSON.stringify({ ...review, unreviewed: ['Acceptance tests'] }) };
  } });
  assert.equal(done.review.status, 'incomplete');
  assert.equal(done.review.reviewScope, 'partial');
  assert.deepEqual(done.review.unreviewed, ['Acceptance tests']);
});

test('completed review is recovered from the exact turn without launching another CLI', async t => {
  const { root, id } = task(t);
  const runId = await loseReview(root, id);
  const result = await recoverReview(root, id, { runId, readTurn: async o => {
    assert.equal(o.review, true);
    assert.equal(o.turnId, 'review-turn');
    return { turnId: o.turnId, status: 'completed', text: reply.text };
  }, transport: () => assert.fail('replayed completed review') });
  assert.equal(result.review.markdown, review.markdown);
  assert.equal(pollRun(root, id, { runId }).run.status, 'completed');
});

test('an archived review continuation leaves a recoverable claim when its original thread has disappeared', async t => {
  const { root, id } = task(t);
  const runId = await loseReview(root, id);
  const prior = await reconcile(root, id, { runId, confirmedStopped: true,
    readTurn: async () => ({ turnId: 'review-turn', status: 'interrupted' }) });
  assert.equal(prior.resumeReviewRunId, runId);
  const readTurn = async () => { throw Object.assign(Error('missing'), { code: 'THREAD_NOT_FOUND' }); };
  await assert.rejects(execute(root, id, 'review-plan', { resumeReviewRunId: runId },
    { inspect, readTurn, transport: () => assert.fail('unexpected dispatch') }), /missing/);
  const pending = readTask(root, id).run;
  assert.equal(pending.missingThreadId, 'reviewer');
  assert.equal(pending.dispatch, 'unsent');
  const result = await recoverReview(root, id, { runId: pending.id, readTurn });
  assert.equal(result.next, 'rebuild-review');
});

test('exec recovery keeps the original transport and requires independently verified actual settings', async t => {
  const { root, id } = task(t);
  const configDir = join(root, '.codex');
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, 'kit.json'), JSON.stringify({ transport: 'exec' }));
  await assert.rejects(execute(root, id, 'implement', { skipReview: true, approvalMode: 'auto' },
    { inspect, transport: () => assert.fail('unsupported approval mode') }));
  assert.equal(readTask(root, id).run, null);
  await assert.rejects(execute(root, id, 'implement', { skipReview: true },
    { inspect, transport: () => { throw Error('before dispatch'); } }), /before dispatch/);
  const originalMode = process.env.CODEX_KIT_TRANSPORT;
  process.env.CODEX_KIT_TRANSPORT = 'app-server';
  t.after(() => {
    if (originalMode === undefined) delete process.env.CODEX_KIT_TRANSPORT;
    else process.env.CODEX_KIT_TRANSPORT = originalMode;
  });
  await assert.rejects(resumeWrite(root, id, { inspect, transport: async o => {
    assert.equal(readTask(root, id).run.transport, 'exec');
    o.onTurnSending();
    await o.onThread('exec-child', { model: null, effort: null, approvalPolicy: 'never' });
    writeFileSync(join(root, 'note.txt'), 'work produced with unverifiable settings');
    o.onTurnCompleted({ status: 'completed' });
    return { threadId: 'exec-child', model: null, effort: null, text: JSON.stringify({
      outcome: 'completed', markdown: 'Wrote note', unfinished: [],
      deliverables: [{ id: 'D1', status: 'completed', evidence: 'note.txt' }],
      verification: [{ description: 'Read note', status: 'passed', evidence: 'note.txt' }],
    }) };
  } }));
  const recovered = await resumeWrite(root, id, {
    readTurn: () => assert.fail('exec looked up an app-server turn'),
    transport: () => assert.fail('duplicate exec'),
  });
  assert.equal(recovered.delivery.status, 'needs-inspection');
  assert.equal(recovered.delivery.changesDetected, true);
  assert.ok(recovered.delivery.rawFile);
  assert.equal(readTask(root, id).runs.at(-1).actualModel, null);
});
