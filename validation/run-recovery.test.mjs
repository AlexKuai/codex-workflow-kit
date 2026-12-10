import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { execute, pollRun, reconcile, recoverReview, resumeWrite } from '../.agents/skills/kit/scripts/runner.mjs';
import { answerQuestions } from '../.agents/skills/kit/scripts/questions.mjs';
import { beginReview, claimRunSession, createTask, gate, readTask, savePlan, saveReview, taskDir, taskSummaries, taskSummary, useTask } from '../.agents/skills/kit/scripts/store.mjs';
import { compactOutput } from '../.agents/skills/kit/scripts/output-view.mjs';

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
  assert.equal(recovered.delivery.childExecution.status, 'blocked');
  assert.equal(recovered.delivery.childExecution.receiptSource, null);
  assert.equal(pollRun(root, id, { runId }).run.turnCompleted.status, 'completed');
});

test('pending and denied approvals remain visible when later host edits pass review', async t => {
  const { root, id } = task(t);
  const blocked = { requestId: 'rpc-1', kind: 'command', status: 'denied', reason: 'User declined this command' };
  await assert.rejects(execute(root, id, 'implement', { skipReview: true }, { inspect, transport: async o => {
    await o.onThread('writer', settings);
    o.onTurnSending();
    o.onTurnAcknowledged('write-turn');
    o.onApproval({ ...blocked, status: 'pending', reason: 'Awaiting native approval', scope: 'workspace command' });
    o.onApproval({ requestId: 'rpc-2', kind: 'file-change', status: 'pending', scope: 'one file' });
    const waiting = compactOutput('poll', pollRun(root, id));
    assert.equal(waiting.live, true);
    assert.equal(waiting.run.childExecution.status, 'waiting-approval');
    assert.equal(waiting.run.pendingApprovalCount, 2);
    assert.deepEqual(waiting.run.pendingApprovals.map(a => a.scope), ['workspace command', 'one file']);
    assert.deepEqual(waiting.run.approvalCommand, ['codex', 'resume', '--remote', 'unix://', 'writer']);
    assert.equal(waiting.questions.length, 0);
    o.onApproval({ requestId: 'rpc-2', kind: 'file-change', status: 'withdrawn' });
    assert.deepEqual(pollRun(root, id).run.pendingApprovals.map(a => a.requestId), ['rpc-1']);
    o.onApproval(blocked);
    throw Error(blocked.reason);
  } }), /User declined/);
  const runId = readTask(root, id).run.id;
  const deps = { readTurn: async () => ({ status: 'interrupted', turnId: 'write-turn' }),
    transport: () => assert.fail('dispatched another writer') };
  assert.equal((await resumeWrite(root, id, deps)).next, 'inspect');
  writeFileSync(join(root, 'note.txt'), 'Written by host after denial');
  const result = compactOutput('reconcile', await reconcile(root, id, { ...deps, runId, confirmedStopped: true }));
  assert.equal(result.delivery.changesDetected, true);
  assert.equal(result.delivery.childExecution.receiptSource, null);
  assert.equal(result.delivery.childExecution.status, 'blocked');
  const ticket = beginReview(root, id, 'result');
  const review = saveReview(root, id, 'result', ticket, { status: 'passed', markdown: 'Reviewed the host output.', findings: [],
    coverage: [{ path: 'note.txt', fileRole: 'non-code', status: 'reviewed', evidence: 'Read host note.' }] });
  assert.equal(review.status, 'passed');
  const summary = taskSummary(readTask(root, id));
  assert.equal(summary.stage, 'review');
  assert.equal(summary.childExecution.status, 'blocked');
  const archived = compactOutput('poll', pollRun(root, id, { runId })).run;
  assert.equal(archived.lastApprovalBlock.reason, blocked.reason);
  assert.equal(archived.childExecution.status, 'blocked');
  assert.equal(archived.error, blocked.reason);
});

test('recovery queries the original native daemon and keeps a live child after the worker exits', async t => {
  const { root, id } = task(t);
  await assert.rejects(execute(root, id, 'implement', { skipReview: true }, { inspect, transport: async o => {
    await o.onThread('writer', { ...settings, approvalHost: 'native-daemon' });
    o.onTurnSending();
    o.onTurnAcknowledged('write-turn');
    o.onApproval({ requestId: 'native-approval', kind: 'command', scope: 'workspace command', status: 'pending' });
    throw Error('worker lost its connection');
  } }), /lost its connection/);
  const { runId } = pollRun(root, id);
  const readTurn = async ({ approvalHost, threadId, turnId }) => {
    assert.equal(approvalHost, 'native-daemon');
    assert.equal(threadId, 'writer');
    assert.equal(turnId, 'write-turn');
    return { status: 'inProgress', turnId };
  };
  const resume = await resumeWrite(root, id, { runId, readTurn, transport: () => assert.fail('dispatched another writer') });
  assert.equal(resume.next, 'inspect');
  const pending = pollRun(root, id, { runId }).run;
  assert.deepEqual(pending.pendingApprovals.map(a => a.requestId), ['native-approval']);
  assert.deepEqual(pending.approvalCommand, ['codex', 'resume', '--remote', 'unix://', 'writer']);
  const result = await reconcile(root, id, { runId, confirmedStopped: true, readTurn });
  assert.equal(result.evidence.threadStatus, 'inProgress');
  assert.equal(result.next, 'inspect');
  assert.equal(pollRun(root, id, { runId }).current, true);
});

test('a recovered successful receipt after a denied tool call retains both outcomes on the correct turn', async t => {
  const { root, id } = task(t);
  await assert.rejects(execute(root, id, 'implement', { skipReview: true }, { inspect, transport: async o => {
    await o.onThread('writer', settings);
    o.onTurnSending();
    o.onTurnAcknowledged('write-turn');
    o.onApproval({ requestId: 'rpc', kind: 'command', status: 'denied', reason: 'First operation denied' });
    throw Error('connection lost');
  } }));
  const text = JSON.stringify({ outcome: 'completed', markdown: 'Used a permitted operation', unfinished: [],
    deliverables: [{ id: 'D1', status: 'completed', evidence: 'note.txt' }],
    verification: [{ description: 'Read note', status: 'passed', evidence: 'note.txt' }] });
  const inspectOther = await reconcile(root, id, { readTurn: async () => ({ status: 'completed', text, turnId: 'wrong-turn' }) });
  assert.equal(inspectOther.next, 'inspect');
  const result = await reconcile(root, id, { readTurn: async () => ({ status: 'completed', text, turnId: 'write-turn' }) });
  assert.equal(result.delivery.childExecution.status, 'completed');
  assert.equal(result.delivery.childExecution.receiptSource, 'child-history');
  assert.equal(pollRun(root, id).run.lastApprovalBlock.reason, 'First operation denied');
});

test('a verified saved child response recovers after archive publication failed', async t => {
  const { root, id } = task(t);
  const text = JSON.stringify({ outcome: 'completed', markdown: 'Wrote the note', unfinished: [],
    deliverables: [{ id: 'D1', status: 'completed', evidence: 'note.txt' }],
    verification: [{ description: 'Read note', status: 'passed', evidence: 'note.txt' }] });
  await assert.rejects(execute(root, id, 'implement', { skipReview: true }, { inspect, transport: async o => {
    await o.onThread('writer', settings);
    o.onTurnSending();
    o.onTurnAcknowledged('write-turn');
    o.onTurnCompleted({ status: 'completed', turnId: 'write-turn' });
    writeFileSync(join(root, 'note.txt'), 'note');
    writeFileSync(join(taskDir(root, id), readTask(root, id).run.id + '.md'), 'existing file');
    return { threadId: 'writer', ...settings, text };
  } }), /EEXIST/);
  const recovery = await resumeWrite(root, id, { readTurn: async () => ({ status: 'unavailable' }) });
  assert.equal(recovery.delivery.childExecution.status, 'completed');
  assert.equal(recovery.delivery.childExecution.receiptSource, 'saved-response');
  assert.equal(pollRun(root, id).run.status, 'completed');
});

test('a permissions failure before dispatch retains the refusal instead of launching a new process', async t => {
  const { root, id } = task(t);
  const denied = Object.assign(Error('Host is read-only'), { code: 'KIT_APPROVAL_BLOCKED' });
  await assert.rejects(execute(root, id, 'implement', { skipReview: true }, { inspect, transport: async () => { throw denied; } }));
  const result = await resumeWrite(root, id, { inspect: () => assert.fail('auto-retried a refused write') });
  assert.equal(result.delivery.childExecution.status, 'blocked');
  assert.equal(result.delivery.childExecution.executor, 'unknown');
  assert.equal(result.delivery.error, denied.message);
  assert.equal(result.next, 'inspect');
  const hint = taskSummaries(root, id)[0];
  assert.equal(hint.nextCommand, '$kit-status');
  assert.match(hint.nextStep, /失败.*未检测到文件改动.*\$kit-implement/u);
  assert.equal(pollRun(root, id).run.lastApprovalBlock.reason, denied.message);
  assert.equal(gate(root, id, 'implement', { skipReview: true }).ok, false);
  assert.equal(gate(root, id, 'implement', { skipReview: true, retryDeliveryId: result.delivery.id }).ok, true);
  writeFileSync(join(root, 'later.txt'), 'New workspace state');
  assert.doesNotMatch(taskSummaries(root, id)[0].nextStep, /\$kit-implement/u);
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
  assert.equal(recovered.delivery.childExecution.receiptSource, null);
  assert.equal(recovered.delivery.childExecution.status, 'blocked');
  assert.equal(readTask(root, id).runs.at(-1).actualModel, null);
});

test('a saved empty plan receipt can recover only the verified completed turn', async t => {
  const { root, id } = task(t);
  await assert.rejects(execute(root, id, 'review-plan', {}, { inspect, transport: async o => {
    await o.onThread('reviewer', settings);
    o.onTurnSending();
    o.onTurnAcknowledged('exact-turn');
    o.onTurnCompleted({ turnId:'exact-turn', status:'completed' });
    return { ...reply, text:'' };
  } }), { code:'KIT_EMPTY_PLAN_RECEIPT' });
  const fromHistory = turnId => recoverReview(root, id, {
    readTurn: async () => ({ status:'completed', turnId, text:reply.text }),
    transport: () => assert.fail('unexpected dispatch'),
  });
  assert.equal((await fromHistory('other-turn')).next, 'inspect');
  const recovered = await fromHistory('exact-turn');
  assert.equal(recovered.review.receiptSource, 'child-history');
  assert.deepEqual(recovered.review.receiptEvidence.repairs, []);
});

test('normal review dispatch preserves the original fenced receipt and rejects untrusted fields', async t => {
  const { root, id } = task(t);
  const submit = text => execute(root, id, 'review-plan', {}, { inspect, transport: async o => {
    await o.onThread('reviewer', settings);
    return { ...reply, text };
  } });
  const result = await submit('```json\n'+reply.text+'\n```');
  assert.deepEqual(result.receiptEvidence.repairs, ['json-fence']);
  assert.equal(readTask(root,id).runs.at(-1).rawHash, result.receiptEvidence.rawHash);
  await assert.rejects(submit(JSON.stringify({...review, extra:'unexpected'})), {code:'KIT_INVALID_PLAN_SHAPE'});
});
