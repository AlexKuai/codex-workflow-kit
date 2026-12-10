import assert from 'node:assert/strict';
import { reviewIndex, reviewText } from './fixtures/review-input.mjs';
import { engineeringChecks } from './fixtures/reviewer.mjs';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { execute, recoverReview } from '../.agents/skills/kit/scripts/runner.mjs';
import { startHostWrite, finishHostWrite } from '../.agents/skills/kit/scripts/host-write.mjs';
import { createTask, savePlan, readTask } from '../.agents/skills/kit/scripts/store.mjs';

const host = 'result-review-host';
process.env.CODEX_THREAD_ID = host;
const settings = { model: 'review-model', effort: 'high' };
const inspect = async () => ({ hostSettings: settings, models: [{ id: settings.model, efforts: ['high'] }] });
const report = { status: 'passed', markdown: 'Checked the note', findings: [], coverage: [],
  checks: [{ description: '原始需求逐项核对', status: 'passed', evidence: 'The plan calls for reading the note and the delivery reports its content.' }],
  browser: { required: false, status: 'not-applicable', reason: 'Text only', scenarios: [] } };
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'kit-result-run-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const id = createTask(root, 'Read a note', host);
  savePlan(root, id, { baseVersion: 0, markdown: 'Read note', contract: {
    kind: 'investigate', deliverables: [{ id: 'D1', description: 'note' }],
    allowedChanges: [], excludedChanges: [], acceptanceCriteria: ['Read note'] } });
  return { root, id };
}
async function delivered(t) {
  const { root, id } = setup(t);
  const { runId } = startHostWrite(root, id, 'implement', { skipReview: true });
  finishHostWrite(root, id, { runId, report: { markdown: 'A note', outcome: 'completed',
    deliverables: [{ id: 'D1', status: 'completed', evidence: 'A note' }],
    verification: [{ description: 'Read', status: 'passed', evidence: 'note' }], unfinished: [] } });
  return { root, id };
}

test('result reviewer is read-only, separate from author and host, and owns its receipt', async t => {
  const { root, id } = await delivered(t);
  const run = (threadId, extra = {}) => execute(root, id, 'review-result', {}, { inspect, transport: async o => {
    assert.equal(o.writing, false);
    assert.match(reviewText(o.prompt, 'delivery.markdown'), /A note/);
    await o.onThread(threadId, settings);
    return { threadId, ...settings, text: JSON.stringify({ ...report, ...extra }) };
  } });
  const review = await run('independent');
  assert.deepEqual(review.stageModel, { ...settings, threadId: 'independent', source: 'child' });
  assert.equal(review.receiptSource, 'child-response');
  assert.equal(review.status, 'passed');
  assert.equal(readTask(root, id).delivery.hostExecution.hostThreadId, host);
  await assert.rejects(run(host), /独立|作者/);
  assert.equal(readTask(root, id).resultReview.token, review.token);
});

test('missing or conflicting engineering conclusions stay pending in a saved code review', async t => {
  const { root, id } = await delivered(t);
  writeFileSync(join(root, 'inspect'), '#!/bin/sh\nexit 0\n');
  const row = { path: 'inspect', status: 'reviewed', fileRole: 'code', evidence: 'Read the executable shell body.' };
  const check = { description: '安全', status: 'passed', evidence: 'No inputs or privileged operations.' };
  const review = await execute(root, id, 'review-result', {}, { inspect, transport: async o => {
    await o.onThread('code-reviewer', settings);
    return { threadId: 'code-reviewer', ...settings, text: JSON.stringify({
      ...report, coverage: [row], checks: [...report.checks, check, { ...check, status: 'not-applicable' }],
    }) };
  } });
  assert.equal(review.coverage.complete, true);
  assert.equal(review.status, 'incomplete');
  assert.match(review.markdown, /## 工程维度逐项结论/);
  assert.equal(review.checks.filter(item => item.status === 'blocked').length, 13);
  assert.match(review.checks.find(item => item.description === '安全').evidence, /重复/);
});

test('result recovery publishes only the original reviewer turn with its Playwright observations', async t => {
  const { root, id } = await delivered(t);
  await assert.rejects(execute(root, id, 'review-result', { browserRequired: true }, {
    inspect, transport: async o => {
      assert.equal(o.browserReview, true);
      await o.onThread('reviewer', settings);
      o.onTurnSending();
      o.onTurnAcknowledged('review-turn');
      throw Error('lost connection');
    },
  }), /lost connection/);
  const browser = { required: true, status: 'passed', reason: 'Web UI', tool: 'browser_snapshot',
    url: 'http://localhost:8080', scenarios: [{ steps: 'Read', expected: 'note', actual: 'note', evidence: 'snapshot note', status: 'passed' }] };
  const history = { turnId: 'review-turn', status: 'completed', text: JSON.stringify({ ...report, browser }),
    observations: [{ type: 'playwright', id: 'tool-1', tool: 'browser_snapshot', status: 'completed' }] };
  const wrong = await recoverReview(root, id, { readTurn: async () => ({ ...history, turnId: 'wrong' }) });
  assert.equal(wrong.next, 'inspect');
  assert.equal(readTask(root, id).resultReview, null);
  const result = await recoverReview(root, id, { readTurn: async () => history });
  assert.equal(result.review.receiptSource, 'child-history');
  assert.equal(result.review.status, 'passed');
  assert.equal(result.review.stageModel.threadId, 'reviewer');
  assert.equal(readTask(root, id).run, null);
});

test('unobserved browser claims and attempts to drop a browser requirement cannot pass', async t => {
  const { root, id } = await delivered(t);
  const browser = { required: true, status: 'passed', reason: 'Web UI', tool: 'browser_snapshot',
    url: 'http://localhost:8080', scenarios: [{ steps: 'Read', expected: 'note', actual: 'note', evidence: 'snapshot note', status: 'passed' }] };
  const stage = (opts, browser) => execute(root, id, 'review-result', opts, { inspect, transport: async o => {
    await o.onThread('reviewer', settings);
    return { threadId: 'reviewer', ...settings, text: JSON.stringify({ ...report, browser }) };
  } });
  assert.equal((await stage({ browserRequired: true }, browser)).status, 'incomplete');
  const next = await stage({}, report.browser);
  assert.equal(next.status, 'incomplete');
  assert.equal(next.browser.required, true);
});

test('recovery rejects a receipt from changed materials and an explicit restart issues a new source', async t => {
  const { root, id } = await delivered(t);
  let old;
  await assert.rejects(execute(root, id, 'review-result', {}, { inspect, transport: async o => {
    old = reviewIndex(o.prompt);
    await o.onThread('lost-reviewer', settings);
    o.onTurnSending();
    o.onTurnAcknowledged('completed-turn');
    throw Error('disconnected');
  } }), /disconnected/);
  writeFileSync(old.materials.file, '{"sections":{}}');
  const readTurn = async () => ({ status: 'completed', turnId: 'completed-turn', text: JSON.stringify(report) });
  const recovery = await recoverReview(root, id, { readTurn });
  assert.equal(recovery.next, 'inspect');
  assert.match(recovery.evidence.receiptError, /指纹/);
  assert.equal(readTask(root, id).resultReview, null);
  const restarted = await execute(root, id, 'review-result', { restart: true }, { inspect, readTurn, transport: async o => {
    const current = reviewIndex(o.prompt);
    assert.notEqual(current.materials.file, old.materials.file);
    assert.notEqual(current.binding.ticket, old.binding.ticket);
    assert.match(reviewText(o.prompt, 'delivery.markdown'), /A note/);
    await o.onThread('fresh-reviewer', settings);
    return { threadId: 'fresh-reviewer', ...settings, text: JSON.stringify(report) };
  } });
  assert.equal(restarted.status, 'passed');
});

test('restart after workspace drift replaces the ticket and rechecks the new file', async t => {
  const { root, id } = await delivered(t);
  let original;
  await assert.rejects(execute(root, id, 'review-result', {}, { inspect, transport: async o => {
    original = readTask(root, id).run.resultReviewTicket;
    await o.onThread('old-reviewer', settings);
    o.onTurnSending();
    o.onTurnAcknowledged('old-turn');
    writeFileSync(join(root, 'late.txt'), 'edited concurrently');
    return { threadId: 'old-reviewer', ...settings, text: JSON.stringify(report) };
  } }), /Workspace changed/);
  const recovery = await recoverReview(root, id, { readTurn: async () => ({ status: 'unavailable' }) });
  assert.equal(recovery.next, 'inspect');
  const saved = await execute(root, id, 'review-result', { restart: true }, { inspect,
    readTurn: async () => ({ status: 'completed', turnId: 'old-turn', text: JSON.stringify(report) }),
    transport: async o => {
      assert.match(reviewText(o.prompt, 'coverage.files'), /late\.txt/);
      assert.equal(o.threadId, undefined);
      await o.onThread('new-reviewer', settings);
      return { threadId: 'new-reviewer', ...settings, text: JSON.stringify({ ...report, coverage: [
        { path: 'late.txt', fileRole: 'non-code', status: 'reviewed', evidence: 'Read the new text' }] }) };
    } });
  assert.notEqual(saved.token, original.token);
  assert.equal(saved.status, 'passed');
  assert.equal(saved.coverage.files[0].path, 'late.txt');
});

test('a continued reviewer receives its own checkpoint and immutable ticket', async t => {
  const { root, id } = await delivered(t);
  let ticket;
  await assert.rejects(execute(root, id, 'review-result', {}, { inspect, transport: async o => {
    assert.equal(o.resultReview, true);
    await o.onThread('checkpoint-reviewer', settings);
    o.onTurnSending();
    o.onTurnAcknowledged('first-turn');
    o.onProgress({ kind: 'review-checkpoint', text: 'Checked the opening paragraph' });
    ticket = readTask(root, id).run.resultReviewTicket;
    throw Error('worker disconnected');
  } }), /disconnected/);
  const active = await recoverReview(root, id, { readTurn: async () => ({ status: 'inProgress', turnId: 'first-turn' }) });
  assert.equal(active.next, 'inspect');
  const recovery = await recoverReview(root, id, { inspect, readTurn: async () => ({ status: 'failed', turnId: 'first-turn' }),
    transport: async o => {
      assert.equal(o.threadId, 'checkpoint-reviewer');
      assert.deepEqual(readTask(root, id).run.resultReviewTicket, ticket);
      assert.match(reviewText(o.prompt, 'checkpoints'), /Checked the opening paragraph/);
      await o.onThread(o.threadId, settings);
      return { threadId: o.threadId, ...settings, text: JSON.stringify(report) };
    } });
  assert.equal(recovery.review.token, ticket.token);
  assert.equal(recovery.review.status, 'passed');
});

test('a recovered E1 environment finding keeps its evidence beside the carried R1 defect', async t => {
  const { root, id } = await delivered(t);
  const defect = { id: 'R1', kind: 'defect', blocking: true, severity: 'high', description: 'Incorrect output',
    evidence: 'The note lists the wrong filename.' };
  await execute(root, id, 'review-result', {}, { inspect, transport: async o => {
    await o.onThread('first-reviewer', settings);
    return { threadId: 'first-reviewer', ...settings,
      text: JSON.stringify({ ...report, status: 'incomplete', findings: [defect] }) };
  } });
  await assert.rejects(execute(root, id, 'review-result', {}, { inspect, transport: async o => {
    await o.onThread('second-reviewer', settings);
    o.onTurnSending();
    o.onTurnAcknowledged('second-turn');
    throw Error('disconnected');
  } }), /disconnected/);
  const environment = { id: 'E1', kind: 'environment', blocking: true, severity: 'medium',
    description: 'The service is unavailable.', evidence: 'Service log E1: startup failed.' };
  const receipt = { ...report, status: 'incomplete', findings: [environment], checks: [...report.checks,
    { description: 'Verify service', status: 'blocked', evidence: environment.evidence }] };
  const recovered = await recoverReview(root, id, { readTurn: async () => ({ status: 'completed',
    turnId: 'second-turn', text: JSON.stringify(receipt) }), transport: () => assert.fail('unexpected review dispatch') });
  assert.ok(recovered.review, recovered.evidence?.receiptError);
  assert.equal(recovered.review.status, 'incomplete');
  assert.equal(recovered.review.receiptSource, 'child-history');
  assert.deepEqual(recovered.review.findings, [{ ...environment, id: 'R2' }, defect]);
  assert.deepEqual(readTask(root, id).resultReview.findingIdRepairs, [{ from: 'E1', to: 'R2' }]);
  assert.match(recovered.review.markdown, /E1 → R2/);
});

for (const turnStatus of ['failed', 'interrupted']) {
  test('a native approval refusal and terminal '+turnStatus+' produce an incomplete receipt with the original evidence', async t => {
    const { root, id } = await delivered(t);
    await assert.rejects(execute(root, id, 'review-result', { browserRequired: true }, { inspect, transport: async o => {
      await o.onThread('denied-reviewer', settings);
      o.onTurnSending();
      o.onTurnAcknowledged('denied-turn');
      o.onObservation({ id: 'initial', type: 'playwright', status: 'completed', tool: 'browser_snapshot' });
      o.onProgress({ kind: 'review-checkpoint', text: 'Initial page opened' });
      o.onApproval({ requestId: 'approval', itemId: 'click-two', kind: 'playwright', status: 'denied', reason: 'User denied click' });
      throw Error('Original reviewer disconnected');
    } }), /disconnected/);
    const run = readTask(root, id).run;
    const review = (await recoverReview(root, id, { readTurn: async () => ({ status: turnStatus, turnId: 'denied-turn' }),
      transport: async () => assert.fail('must not dispatch denied operation') })).review;
    assert.equal(review.status, 'incomplete');
    assert.equal(review.token, run.resultReviewTicket.token);
    assert.equal(review.receiptSource, 'child-interruption');
    assert.equal(review.runId, run.id);
    assert.equal(review.reviewerThreadId, run.threadId);
    assert.equal(review.checkpoints[0].text, 'Initial page opened');
    assert.equal(review.browser.status, 'blocked');
    assert.equal(review.browser.observations[0].id, 'initial');
    assert.match(review.checks[0].evidence, /User denied click/);
  });
}

for (const status of ['completed', 'failed']) {
  test('pending click is reconciled by its own '+status+' item on the terminal turn', async t => {
    const { root, id } = await delivered(t);
    await assert.rejects(execute(root, id, 'review-result', { browserRequired: true }, { inspect, transport: async o => {
      await o.onThread('pending-reviewer', settings);
      o.onTurnSending();
      o.onTurnAcknowledged('pending-turn');
      o.onObservation({ id: 'other-click', type: 'playwright', tool: 'browser_click', status: 'completed' });
      o.onApproval({ requestId: 'request-two', itemId: 'second-click', kind: 'auto-review', status: 'pending' });
      throw Error('lost connection');
    } }), /lost connection/);
    const pending = readTask(root, id).run.pendingApprovals[0];
    assert.equal(pending.itemId, 'second-click');
    const browser = { required: true, status: 'passed', reason: 'UI', tool: 'browser_click', url: 'http://localhost:8080',
      scenarios: [{ steps: 'Click', expected: 'Checked', actual: 'Checked', status: 'passed', evidence: 'Visible checkmark' }] };
    const recovery = await recoverReview(root, id, { readTurn: async () => ({ status: 'completed', turnId: 'pending-turn',
      text: JSON.stringify({ ...report, browser }), observations: [{ id: 'second-click', type: 'playwright', tool: 'browser_click', status }] }) });
    assert.equal(recovery.review.status, status === 'completed' ? 'passed' : 'incomplete');
    assert.equal(recovery.review.browser.status, status === 'completed' ? 'passed' : 'blocked');
  });
}

for (const denied of [false, true]) {
  test('recovery keeps the named check exit code in a ' + (denied ? 'denied browser turn' : 'completed review'), async t => {
    const { root, id } = await delivered(t);
    const check = { name: 'project test', command: ['node', 'verify.mjs'] };
    mkdirSync(join(root, '.codex'), { recursive: true });
    writeFileSync(join(root, '.codex', 'kit.json'), JSON.stringify({ checks: [check] }));
    const failed = { type: 'command', id: 'rerun', cwd: root, argv: check.command, status: 'failed', exitCode: 2 };
    await assert.rejects(execute(root, id, 'review-result', { browserRequired: denied }, { inspect, transport: async o => {
      await o.onThread('reviewer', settings);
      o.onTurnSending();
      o.onTurnAcknowledged('review-turn');
      o.onObservation(failed);
      // The final execution was observed live but is absent from the recovered history.
      o.onObservation({ ...failed, id: 'final-run', exitCode: 3 });
      if (denied) o.onApproval({ requestId: 'denial', kind: 'playwright', status: 'denied', reason: 'Click denied' });
      throw Error('connection lost');
    } }), /connection lost/u);
    const receipt = { ...report, coverage: [{ path: '.codex/kit.json', fileRole: 'code', status: 'reviewed', evidence: 'Read the test argv.' }],
      checks: [...report.checks, ...engineeringChecks({
        passed: {
          '模块与接口': 'kit.json defines a named check with an executable and one argument.',
          '方案与取舍': 'The existing checks setting represents the verification command.',
          '架构一致性': 'The check is declared in the project-level Kit configuration.',
          '可维护性': 'The project test has a single name and argv declaration.',
          '兼容与迁移': 'The new checks array uses the supported project configuration format.',
          '安全': 'The configured argv contains a fixed node executable and fixture script.',
          '稳定性': 'The reviewer claims the configured invocation completed successfully.',
          '可观测性': 'The review records exit codes for the named check.',
          '测试计划': 'The reviewer reports a passing rerun of node verify.mjs.',
          '发布、风险与回滚': 'Remove the added project check to restore the previous configuration.',
        },
        'not-applicable': {
          '数据与状态': 'The argv declaration has no application data or migration.',
          '可扩展性': 'Only one concrete project check is requested.',
          '性能与容量': 'The fixture exercises exit-code recovery without a performance budget.',
        },
      })],
      namedChecks: [{ ...check, status: 'passed', exitCode: 0, evidence: 'Reviewer claimed success' }] };
    const recovered = await recoverReview(root, id, { readTurn: async () => ({
      turnId: 'review-turn', status: denied ? 'interrupted' : 'completed', text: denied ? undefined : JSON.stringify(receipt),
      observations: [
        { ...failed, id: 'first-run', exitCode: 0, status: 'completed' },
        // A replay can omit argv/cwd. The same live item's verified exit code is still available.
        { type: 'command', id: failed.id, status: failed.status, exitCode: failed.exitCode },
      ],
    }) });
    assert.ok(recovered.review, recovered.evidence?.receiptError);
    assert.equal(recovered.review.receiptSource, denied ? 'child-interruption' : 'child-history');
    assert.equal(recovered.review.status, denied ? 'incomplete' : 'changes-requested');
    const [result] = recovered.review.projectCheckReview.evidence;
    assert.equal(result.reviewerObserved.ran, 3);
    assert.equal(result.reviewerObserved.lastExitCode, 3);
    assert.equal(result.reviewerObserved.verification, denied ? 'failed' : 'conflict');
  });
}
