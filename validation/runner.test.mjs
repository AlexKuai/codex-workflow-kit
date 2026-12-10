import assert from 'node:assert/strict';
import { reviewText } from './fixtures/review-input.mjs';
import { textReview } from './fixtures/reviewer.mjs';
import { fixtureHost } from './fixtures/host-record.mjs';
import { observeHost } from './fixtures/host-observations.mjs';
import { test } from 'node:test';
import { askHost, answerQuestions } from '../.agents/skills/kit/scripts/questions.mjs';
import { compactOutput } from '../.agents/skills/kit/scripts/output-view.mjs';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { execute, requireSupportedEffort, reconcile, resumeWrite, recapRun } from '../.agents/skills/kit/scripts/runner.mjs';
import {
  createTask, continuePlan, beginRevision, cancelPlanDraft, gate, useTask, activeTask,
  readTask, taskDir,
  savePlan,
  beginReview,
  saveReview,
  updateTask,
} from '../.agents/skills/kit/scripts/store.mjs';

const hostThreadId = 'kit-runner-test-host';
process.env.CODEX_THREAD_ID = hostThreadId;

test('reasoning preserves an exact supported value and refuses unavailable values', () => {
  assert.equal(requireSupportedEffort('xhigh', ['low', 'xhigh', 'medium']), 'xhigh');
  assert.equal(requireSupportedEffort('high', ['medium', 'high']), 'high');
  assert.throws(() => requireSupportedEffort('high', ['low']));
});

function configuredTask(t) {
  const root = mkdtempSync(join(tmpdir(), 'kit-recover-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const id = createTask(root, 'Write a note', hostThreadId);
  savePlan(root, id, {
    baseVersion: 0,
    markdown: 'Write note',
    contract: {
      kind: 'modify', deliverables: [{ id: 'D1', description: 'note' }],
      allowedChanges: ['note.txt'], excludedChanges: [], acceptanceCriteria: ['text present'],
    },
  });
  updateTask(root, id, (s) => {
    s.model = { model: 'm', effort: 'low', source: 'confirmed', hostThreadId };
  });
  return { root, id, inspect: async () => ({ models: [{ id: 'm', efforts: ['low'] }] }) };
}

test('a denied reviewer CLI launch gives the retry entry before creating a run', async t => {
  const { root, id } = configuredTask(t);
  const inspect = async () => { throw Object.assign(Error('spawn EPERM'), { code: 'EPERM', syscall: 'spawn' }); };
  await assert.rejects(execute(root, id, 'review-plan', {}, { inspect }), /app-server.*spawn.*EPERM.*\$kit-review-plan/);
  assert.equal(readTask(root, id).run, null);
});

test('a write records Kit changes even outside project snapshot scope; recap selects the archived child turn', async t => {
  const { root, id, inspect } = configuredTask(t);
  mkdirSync(join(root, '.codex'), { recursive: true });
  writeFileSync(join(root, '.codex', 'kit.json'), JSON.stringify({ snapshot: { excludeDirectories: ['.agents'] } }));
  const skill = join(root, '.agents', 'skills', 'kit-new');
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), 'before');
  // The scope change must be reflected in the plan baseline before authorizing a write.
  savePlan(root, id, { baseVersion: 1, markdown: 'Update note', contract: readTask(root, id).plan.contract });
  const transport = async options => {
    await options.onThread('writer', { model: 'm', effort: 'low' });
    options.onTurnSending();
    options.onTurnAcknowledged('child-turn');
    writeFileSync(join(skill, 'SKILL.md'), 'after');
    return { threadId: 'writer', model: 'm', effort: 'low', text: JSON.stringify({ outcome: 'blocked', markdown: 'No note',
      verification: [], deliverables: [{ id: 'D1', status: 'blocked', evidence: 'no note' }], unfinished: ['note'] }) };
  };
  const report = await execute(root, id, 'implement', { skipReview: true }, { inspect, transport });
  assert.equal(report.childExecution.status, 'blocked');
  assert.equal(report.childExecution.receiptSource, 'child-response');
  assert.equal(readTask(root, id).runs.at(-1).status, 'blocked');
  assert.equal(report.changesDetected, false);
  assert.deepEqual(report.kitFilesChanged, ['kit-new/SKILL.md']);
  assert.ok(report.contractWarnings.some(w => w.includes('kitFilesChanged')));
  const recap = await recapRun(root, id, { runId: report.id }, { readTurn: async opts => {
    assert.equal(opts.threadId, 'writer');
    assert.equal(opts.turnId, 'child-turn');
    return { status: 'completed', turnId: opts.turnId, text: 'original child response' };
  } });
  assert.equal(recap.source, 'child-history');
  assert.equal(recap.response, 'original child response');
  await assert.rejects(recapRun(root, id, { runId: 'wrong' }), /运行 ID/);
});

test('partial review records omissions and cannot release a plan; cancel preserves the full review', async t => {
  const { root, id, inspect } = configuredTask(t);
  const transport = async options => {
    await options.onThread('reviewer', { model: 'm', effort: 'low' });
    const report = { status: 'passed', markdown: 'Checked D1', findings: [] };
    if (options.schema.properties.unreviewed) report.unreviewed = ['Verification steps'];
    return { threadId: 'reviewer', model: 'm', effort: 'low', text: JSON.stringify(report) };
  };
  const focus = 'Check the contract';
  await assert.rejects(execute(root, id, 'review-plan', { focus }, { inspect, transport }), /reviewScope/);
  const partial = await execute(root, id, 'review-plan', { focus, reviewScope: 'partial' }, { inspect, transport });
  assert.equal(partial.status, 'incomplete');
  assert.match(partial.markdown, /Verification steps/);
  assert.equal(gate(root, id, 'implement', { skipReview: true }).ok, false);
  const full = await execute(root, id, 'review-plan', { focus, reviewScope: 'full' }, { inspect, transport });
  assert.equal(full.stageModel.source, 'child');
  const draft = continuePlan(root, id, 'Discard this request');
  const [q] = askHost(root, id, { questions: [{ id: 'scope', question: 'Additional requirement?' }] });
  const answer = answerQuestions(root, id, { answers: [{ id: q.id, answer: 'Discard this answer' }] });
  assert.throws(() => cancelPlanDraft(root, id, draft));
  cancelPlanDraft(root, id, answer.draft);
  assert.equal(gate(root, id, 'implement').ok, true);
  const next = continuePlan(root, id, 'New draft');
  assert.throws(() => cancelPlanDraft(root, id, answer.draft));
  assert.deepEqual(next.supplements, ['New draft']);
  assert.equal(readTask(root, id).questions.find(question => question.id === q.id).closedReason, 'draft-cancelled');
});

test('suggestions require current, explicit scope approval and stage attribution survives recalibration', async t => {
  const { root, id, inspect } = configuredTask(t);
  const first = readTask(root, id).plan;
  assert.equal(first.stageModel, null);
  const second = savePlan(root, id, { baseVersion: 1, contract: first.contract, markdown: 'Write note' });
  assert.deepEqual(second.stageModel, { model: 'm', effort: 'low', source: 'confirmed', hostThreadId });
  const delivery = await execute(root, id, 'implement', { skipReview: true }, { inspect, transport: async options => {
    await options.onThread('author', { model: 'm', effort: 'low' });
    writeFileSync(join(root, 'note.txt'), 'Text');
    return { threadId: 'author', model: 'm', effort: 'low', text: JSON.stringify({ outcome: 'completed',
      markdown: 'Saved note', deliverables: [{ id: 'D1', status: 'completed', evidence: 'note.txt' }],
      verification: [{ description: 'Read', status: 'passed', evidence: 'Text' }], unfinished: [] }) };
  } });
  assert.equal(delivery.stageModel.source, 'child');
  const review = beginReview(root, id, 'result');
  const finding = { id: 'R1', kind: 'suggestion', severity: 'low', blocking: false, description: 'Clarify note', evidence: 'note.txt' };
  const approval = { inScope: true, userRequest: 'Please clarify this note', scopeEvidence: 'Text of note.txt', deliverableId: 'D1' };
  const report = { markdown: 'Checked note', findings: [finding], coverage: [{ path: 'note.txt', fileRole: 'non-code', status: 'reviewed', evidence: 'Text' }] };
  for (const invalid of [{ ...approval, inScope: false }, { ...approval, deliverableId: 'D2' }, { ...approval, userRequest: '' }]) {
    assert.throws(() => saveReview(root, id, 'result', review, { ...report, findings: [{ ...finding, approval: invalid }] }));
  }
  const saved = await execute(root, id, 'review-result', {}, { inspect, transport: async options => {
    await options.onThread('reviewer', { model: 'm', effort: 'low' });
    return { threadId: 'reviewer', model: 'm', effort: 'low', text: JSON.stringify({ ...report, status: 'passed',
      checks: [{ description: '原始需求逐项核对', status: 'passed', evidence: 'The plan requires a note. The delivered note.txt contains Text.' }],
      browser: { required: false, status: 'not-applicable', reason: 'Text file only', scenarios: [] },
      findings: [{ ...finding, approval }, { ...finding, id: 'R2' }] }) };
  } });
  const compact = compactOutput('save-review', saved);
  assert.equal(compact.status, 'passed');
  assert.equal(compact.token, saved.token);
  assert.deepEqual(compact.approvedSuggestionIds, ['R1']);
  assert.match(saved.markdown, /Please clarify this note/);
  for (const options of [{}, { ids: ['R1'] }, { ids: ['R1'], reviewToken: 'old' }, { ids: ['R2'], reviewToken: saved.token }]) {
    assert.equal(gate(root, id, 'fix', options).ok, false);
  }
  assert.equal(gate(root, id, 'fix', { ids: ['R1'], reviewToken: saved.token }).ok, true);
  updateTask(root, id, s => { s.model = { model: 'replacement', effort: 'high', source: 'confirmed', hostThreadId: 'other' }; });
  const next = beginReview(root, id, 'result');
  const current = saveReview(root, id, 'result', next, report);
  assert.equal(current.stageModel, null);
  assert.equal(gate(root, id, 'fix', { ids: ['R1'], reviewToken: saved.token }).ok, false);
  const history = readTask(root, id);
  assert.equal(history.plan.stageModel.model, 'm');
  assert.deepEqual(history.reviews.find(r => r.token === saved.token).stageModel,
    { model: 'm', effort: 'low', source: 'child', threadId: 'reviewer' });
});

test('only the selected, confirmed failed and unchanged implementation can be retried', async t => {
  const { root, id, inspect } = configuredTask(t);
  const transport = async options => {
    await options.onThread('writer', { model: 'm', effort: 'low' });
    options.onTurnSending();
    options.onTurnAcknowledged('failed-turn');
    options.onTurnCompleted({ status: 'failed', turnId: 'failed-turn' });
    throw Error('model turn failed');
  };
  await assert.rejects(execute(root, id, 'implement', { skipReview: true }, { inspect, transport }));
  const { delivery } = await reconcile(root, id, { readTurn: async () => ({ status: 'failed', turnId: 'failed-turn' }) });
  const retry = { skipReview: true, retryDeliveryId: delivery.id };
  assert.equal(gate(root, id, 'implement', { skipReview: true }).ok, false);
  assert.equal(gate(root, id, 'implement', { ...retry, retryDeliveryId: 'old' }).ok, false);
  assert.equal(gate(root, id, 'implement', retry).ok, true);
  writeFileSync(join(root, 'drift'), 'new');
  assert.equal(gate(root, id, 'implement', retry).ok, false);
  rmSync(join(root, 'drift'));
  const completed = await execute(root, id, 'implement', retry, { inspect, transport: async options => {
    await options.onThread('second-writer', { model: 'm', effort: 'low' });
    writeFileSync(join(root, 'note.txt'), 'Retry delivered');
    return { threadId: 'second-writer', model: 'm', effort: 'low', text: JSON.stringify({
      outcome: 'completed', markdown: 'Saved the requested note', deliverables: [{ id: 'D1', status: 'completed', evidence: 'note.txt' }],
      verification: [{ description: 'Read the note', status: 'passed', evidence: 'Retry delivered' }], unfinished: [],
    }) };
  } });
  assert.equal(completed.outcome, 'completed');
  assert.deepEqual(completed.childExecution, { status: 'completed', receiptSource: 'child-response',
    executor: 'independent-cli', threadId: 'second-writer', runId: completed.id });
  assert.equal(readTask(root, id).delivery.id, completed.id);
  assert.notEqual(completed.id, delivery.id);
  assert.equal(gate(root, id, 'implement', retry).ok, false);
  const review = await execute(root, id, 'review-result', {}, { inspect, transport: async options => {
    assert.equal(JSON.parse(reviewText(options.prompt, 'skippedPlanReview')).runId, completed.id);
    await options.onThread('retry-reviewer', { model: 'm', effort: 'low' });
    return { threadId: 'retry-reviewer', model: 'm', effort: 'low', text: JSON.stringify(textReview([
      { path: 'note.txt', fileRole: 'non-code', status: 'reviewed', evidence: 'Retry delivered' },
    ])) };
  } });
  assert.equal(review.status, 'incomplete');
});

test('a changed, unknown, ambiguous or already-reviewed failure receipt cannot authorize the same plan', async t => {
  for (const [name, history] of [
    ['different turn', { turnId: 'earlier-turn', status: 'failed' }],
    ['unknown', { status: 'unavailable' }],
    ['ambiguous', { status: 'failed', turnId: 'selected-turn', text: 'partial final report' }],
    ['reviewed', { status: 'failed', turnId: 'selected-turn' }],
  ]) {
    await t.test(name, async subtest => {
      const { root, id, inspect } = configuredTask(subtest);
      await assert.rejects(execute(root, id, 'implement', { skipReview: true }, { inspect, transport: async options => {
        await options.onThread('writer', { model: 'm', effort: 'low' });
        options.onTurnSending();
        options.onTurnAcknowledged('selected-turn');
        throw Error('connection lost');
      } }));
      const { delivery } = await reconcile(root, id, { confirmedStopped: true, readTurn: async () => history });
      const retry = { skipReview: true, retryDeliveryId: delivery.id };
      if (name === 'reviewed') {
        assert.equal(gate(root, id, 'implement', retry).ok, true);
        const ticket = beginReview(root, id, 'result');
        saveReview(root, id, 'result', ticket, { markdown: 'Checked failed delivery', findings: [], coverage: [] });
      }
      assert.equal(gate(root, id, 'implement', retry).ok, false);
      await assert.rejects(execute(root, id, 'implement', retry, { inspect: () => assert.fail('unexpected launch') }),
        /already been executed/);
    });
  }
});

test('interrupted writes keep actual changes for review and cannot be replayed', async (t) => {
  const { root, id, inspect } = configuredTask(t);
  const transport = async (options) => {
    await options.onThread('writer', { model: 'm', effort: 'low' });
    options.onTurnSending();
    options.onTurnAcknowledged('partial-turn');
    writeFileSync(join(root, 'note.txt'), 'partial');
    throw Error('child exited');
  };
  await assert.rejects(
    execute(root, id, 'implement', { skipReview: true }, { inspect, transport }),
    /child exited/,
  );
  assert.equal(readTask(root, id).run.status, 'interrupted');
  const readTurn = async () => ({ turnId: 'partial-turn', status: 'interrupted' });
  assert.equal((await resumeWrite(root, id, { readTurn })).next, 'inspect');
  const recovered = await reconcile(root, id, { readTurn, confirmedStopped: true });
  assert.equal(recovered.delivery.changesDetected, true);
  assert.equal(recovered.next, 'review');
  await assert.rejects(
    execute(root, id, 'implement', { skipReview: true }, { inspect, transport }),
    /already been executed/,
  );
});

test('withdrawing one worker request keeps its partial answers and releases only that question group', async t => {
  const { root, id, inspect } = configuredTask(t);
  const transport = async options => {
    await options.onThread('reader', { model: 'm', effort: 'low' });
    const controller = new AbortController();
    const pending = options.onQuestions([{ id: 'x', question: 'X?' }, { id: 'y', question: 'Y?' }], controller.signal, 'one');
    const other = options.onQuestions([{ id: 'x', question: 'Other X?' }], undefined, 'two');
    const [first, , kept] = readTask(root, id).questions;
    answerQuestions(root, id, { answers: [{ id: first.id, answer: 'partial' }] });
    controller.abort();
    options.onQuestionsWithdrawn('one');
    await assert.rejects(pending);
    const state = readTask(root, id);
    assert.equal(state.run.status, 'waiting');
    assert.equal(state.questions[0].answer, 'partial');
    assert.equal(state.questions[0].history.length, 1);
    assert.ok(state.questions.slice(0, 2).every(q => q.closedReason === 'request-withdrawn' && !q.submittedAt));
    assert.throws(() => answerQuestions(root, id, { answers: [{ id: first.id, answer: 'late' }] }));
    answerQuestions(root, id, { answers: [{ id: kept.id, answer: 'real answer' }] });
    assert.deepEqual(await other, { x: { answers: ['real answer'] } });
    assert.equal(readTask(root, id).run.status, 'running');
    return { threadId: 'reader', model: 'm', effort: 'low', text: JSON.stringify({ status: 'passed', markdown: 'OK', findings: [] }) };
  };
  await execute(root, id, 'review-plan', {}, { inspect, transport });
});

test('a worker reads exact answers from the persistent question journal', async (t) => {
  const { root, id, inspect } = configuredTask(t);
  const transport = async (options) => {
    await options.onThread('reader', { model: 'm', effort: 'low' });
    const answers = await options.onQuestions([{ id: 'lang', question: 'Which language?', options: [] }]);
    assert.deepEqual(answers, { lang: { answers: ['中文'] } });
    return {
      model: 'm',
      effort: 'low',
      threadId: 'reader',
      text: JSON.stringify({ status: 'passed', markdown: 'OK', findings: [] }),
    };
  };
  const notify = (event) => {
    if (event.event === 'questions')
      updateTask(root, id, (s) => {
        s.questions.find((q) => q.id === event.questions[0].id).answer = '中文';
      });
  };
  await execute(root, id, 'review-plan', {}, { transport, inspect, notify });
  assert.equal(readTask(root, id).questions[0].answer, '中文');
});

const noteReport = {
  outcome: 'completed', markdown: 'Wrote note', unfinished: [],
  deliverables: [{ id: 'D1', status: 'completed', evidence: 'note.txt' }],
  verification: [{ description: 'read note', status: 'passed', evidence: 'note.txt' }],
};

for (const interrupted of [false, true]) test('writer archive attributes native argv when App Server serializes PowerShell, interrupted=' + interrupted, async t => {
  const { root, id, inspect } = configuredTask(t);
  const home = mkdtempSync(join(tmpdir(), 'kit-writer-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; });
  const writer = fixtureHost(home, root);
  const argv = ['C:/Program Files/Python/python.exe', '-m', 'zipfile', '-t', '库存 报告.pptx'];
  const shell = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
  const script = '& "C:/Program Files/Python/python.exe" -m zipfile -t "库存 报告.pptx"';
  const cwd = pathToFileURL(root).href;
  const command = { id: 'inspect-package', type: 'command', cwd, status: 'completed', exitCode: 0,
    command: '"' + shell + '" -Command ' + script };
  const report = { ...noteReport, verificationRequests: [
    { name: '检查包', command: argv },
    { name: '检查其他包', command: [...argv.slice(0, -1), '其他.pptx'] },
  ] };
  const running = execute(root, id, 'implement', { skipReview: true }, { inspect, transport: async options => {
    await options.onThread(writer.id, { model: 'm', effort: 'low' });
    options.onTurnSending();
    options.onTurnAcknowledged(writer.context.turn_id);
    writeFileSync(join(root, 'note.txt'), 'Text');
    observeHost(writer, { id: command.id, argv: [shell, '-Command', script], cwd, exitCode: 0 });
    options.onObservation(command);
    if (interrupted) throw Error('final response lost');
    return { threadId: writer.id, model: 'm', effort: 'low', text: JSON.stringify(report) };
  } });
  let delivery;
  if (interrupted) {
    await assert.rejects(running, /final response lost/);
    ({ delivery } = await reconcile(root, id, { readTurn: async () => ({ turnId: writer.context.turn_id, status: 'completed',
      text: JSON.stringify(report), observations: [command] }) }));
  } else delivery = await running;
  const archived = readTask(root, id).runs.at(-1);
  assert.equal(archived.receiptSource, interrupted ? 'child-history' : 'child-response');
  assert.deepEqual(delivery.verifiedRequestCommands, [[argv]]);
  assert.deepEqual(archived.delivery.verifiedRequestCommands, [[argv]]);
});

for (const interrupted of [false, true]) test('observed command failures survive through the review entry, interrupted=' + interrupted, async t => {
  const { root, id, inspect } = configuredTask(t);
  mkdirSync(join(root, '.codex'), { recursive: true });
  const check = { name: 'unit', command: ['npm', 'test'] };
  writeFileSync(join(root, '.codex', 'kit.json'), JSON.stringify({ checks: [check] }));
  const report = { ...noteReport, namedChecks: [{ ...check, status: 'passed', exitCode: 0, evidence: 'worker response' }],
    verificationRequests: [check, { name: 'unobserved', command: ['npm', 'run', 'other'] },
      { name: 'not observed twice', commands: [check.command, check.command] }] };
  const command = { id: 'cmd', type: 'command', cwd: root, command: 'pwsh -Command "npm test"', exitCode: 1, status: 'failed', durationMs: 3 };
  const search = { id: 'web', type: 'search' };
  const running = execute(root, id, 'implement', { skipReview: true }, { inspect, transport: async options => {
    await options.onThread('writer', { model: 'm', effort: 'low' });
    options.onTurnSending();
    options.onTurnAcknowledged('turn');
    options.onObservation(command);
    options.onObservation(command);
    if (interrupted) throw Error('lost final events');
    options.onObservation(search);
    return { threadId: 'writer', model: 'm', effort: 'low', text: JSON.stringify(report) };
  } });
  let delivery;
  if (interrupted) {
    await assert.rejects(running, /lost final events/);
    ({ delivery } = await reconcile(root, id, { readTurn: async () => ({ turnId: 'turn', status: 'completed',
      text: JSON.stringify(report), observations: [command, search] }) }));
  } else delivery = await running;
  assert.equal(delivery.namedChecks[0].exitCode, 0);
  assert.equal(delivery.outcome, 'partial');
  assert.deepEqual(delivery.verifiedRequestCommands, [[check.command]]);
  assert.deepEqual(delivery.commandSummary, { total: 1, failed: 1, webSearches: 1, source: 'child-turn',
    checks: [{ ...check, ran: 1, lastExitCode: 1, verification: 'conflict' }], failedCommands: [{ command: command.command, exitCode: 1 }] });
  const log = JSON.parse(readFileSync(join(taskDir(root, id), delivery.commandLog), 'utf8'));
  assert.deepEqual(log, { webSearches: 1, commands: [{ command: command.command, checkNames: ['unit'], exitCode: 1, status: 'failed', durationMs: 3 }] });
  assert.deepEqual(readTask(root, id).runs.at(-1).delivery.commandSummary, delivery.commandSummary);
  const draft = beginReview(root, id, 'result', { draft: true, returnDraft: true });
  assert.deepEqual(draft.commandSummary, delivery.commandSummary);
  assert.equal(draft.commandLog, delivery.commandLog);
});

async function interruptedWrite(options) {
  await options.onThread('child', { model: options.model, effort: options.effort });
  throw Error('interrupted before turn/start');
}

async function writeNote(options) {
  await options.onThread('retry-child', { model: options.model, effort: options.effort });
  options.onTurnSending();
  options.onTurnAcknowledged('retry-turn');
  writeFileSync(join(options.cwd, 'note.txt'), 'note');
  return { model: options.model, effort: options.effort, threadId: 'retry-child', text: JSON.stringify(noteReport) };
}

test('resume atomically replaces a verified unsent run and rechecks host settings and options', async t => {
  const { root, id, inspect } = configuredTask(t);
  await assert.rejects(execute(root, id, 'implement', { skipReview: true, approvalMode: 'auto', focus: 'note content' },
    { inspect, transport: interruptedWrite }), /before turn/);
  const interrupted = readTask(root, id).run;
  assert.equal(interrupted.dispatch, 'unsent');
  assert.equal(interrupted.threadId, 'child');
  await assert.rejects(resumeWrite(root, id, { inspect: async () => ({ models: [] }) }));
  assert.equal(readTask(root, id).run.id, interrupted.id);
  const recovered = await resumeWrite(root, id, {
    inspect, readTurn: () => assert.fail('unsent turn lookup'), transport(options) {
      assert.equal(options.approvalMode, 'auto');
      assert.match(options.prompt, /note content/);
      return writeNote(options);
    },
  });
  assert.equal(recovered.retry, true);
  assert.equal(recovered.delivery.status, 'needs-review');
  const { runs, run } = readTask(root, id);
  assert.equal(run, null);
  assert.equal(runs[0].id, interrupted.id);
  assert.equal(runs[1].retryOf, interrupted.id);
  assert.equal(runs[1].dispatch, 'acknowledged');
  assert.equal(runs[1].turnId, 'retry-turn');
});

test('an unsent retry refuses baseline drift before and during launch', async t => {
  const { root, id, inspect } = configuredTask(t);
  await assert.rejects(execute(root, id, 'implement', { skipReview: true }, { inspect, transport: interruptedWrite }));
  await assert.rejects(resumeWrite(root, id, { inspect: async () => {
    writeFileSync(join(root, 'other.txt'), 'changed during inspection');
    return inspect();
  }, transport: () => assert.fail('wrote over a changed baseline') }), /Workspace changed/);
  assert.equal(readTask(root, id).run.dispatch, 'unsent');
  const recovered = await resumeWrite(root, id, { transport: () => assert.fail('replayed') });
  assert.equal(recovered.delivery.changesDetected, true);
  assert.equal(recovered.delivery.status, 'needs-inspection');
});

test('lost acknowledgements and legacy journals retain uncertainty until terminal evidence or operator inspection', async t => {
  const { root, id, inspect } = configuredTask(t);
  await assert.rejects(execute(root, id, 'implement', { skipReview: true }, { inspect, transport: async options => {
    await options.onThread('child', { model: 'm', effort: 'low' });
    options.onTurnSending();
    throw Error('lost acknowledgement');
  } }));
  const runId = readTask(root, id).run.id;
  for (const status of ['empty', 'unavailable', 'inProgress', 'interrupted']) {
    const readTurn = async () => {
      if (status === 'unavailable') throw Error('cannot access history');
      return { status };
    };
    const result = await resumeWrite(root, id, { readTurn, transport: () => assert.fail('replayed ambiguous turn') });
    assert.equal(result.next, 'inspect');
    assert.equal(result.evidence.threadStatus, status);
    assert.equal(readTask(root, id).run.id, runId);
    if (status === 'inProgress') assert.equal((await reconcile(root, id, { readTurn, confirmedStopped: true })).next, 'inspect');
  }
  updateTask(root, id, state => { delete state.run.dispatch; delete state.run.threadId; });
  assert.equal((await reconcile(root, id)).next, 'inspect');
  assert.equal(readTask(root, id).run.id, runId);
  assert.equal((await reconcile(root, id, { confirmedStopped: true })).delivery.status, 'needs-inspection');
});

for (const action of ['implement', 'fix']) {
  test(action + ' never replays an uncertain or acknowledged turn on resume', async t => {
    for (const acknowledged of [false, true]) {
      const { root, id, inspect } = configuredTask(t);
      if (action === 'fix') {
        updateTask(root, id, s => { s.delivery = { id: 'prior', planVersion: 1 }; });
        const ticket = beginReview(root, id, 'result');
        saveReview(root, id, 'result', ticket, {
          markdown: 'note.txt is missing',
          findings: [{ id: 'R1', blocking: true, kind: 'defect', description: 'Missing note', evidence: 'note.txt' }],
        });
      }
      const transport = async options => {
        await options.onThread('child', { model: options.model, effort: options.effort });
        options.onTurnSending();
        if (acknowledged) options.onTurnAcknowledged('child-turn');
        throw Error('stopped after dispatch');
      };
      await assert.rejects(execute(root, id, action, { skipReview: true }, { inspect, transport }), /after dispatch/);
      const recovery = await resumeWrite(root, id, {
        readTurn: async ({ turnId }) => {
          assert.equal(turnId, acknowledged ? 'child-turn' : undefined);
          return { status: 'inProgress', turnId: 'child-turn' };
        },
        transport: () => assert.fail('duplicate dispatch'),
      });
      assert.equal(recovery.next, 'inspect');
      assert.equal(readTask(root, id).run.dispatch, acknowledged ? 'acknowledged' : 'sending');
    }
  });
}

test('resume recovers a completed report from history after a lost acknowledgement', async t => {
  const { root, id, inspect } = configuredTask(t);
  await assert.rejects(execute(root, id, 'implement', { skipReview: true }, { inspect, transport: async options => {
    await options.onThread('child', { model: 'm', effort: 'low' });
    options.onTurnSending();
    throw Error('disconnected');
  } }));
  const readTurn = async ({ threadId, turnId }) => {
    assert.equal(threadId, 'child');
    assert.equal(turnId, undefined);
    return { turnId: 'actual-turn', status: 'completed', text: JSON.stringify(noteReport) };
  };
  const result = await resumeWrite(root, id, { readTurn, transport: () => assert.fail('replayed finished turn') });
  assert.equal(result.delivery.status, 'needs-review');
  assert.equal(result.delivery.markdown, noteReport.markdown);
  assert.equal(result.delivery.changesDetected, false);
  assert.equal(result.delivery.childExecution.status, 'completed');
  assert.equal(result.delivery.childExecution.receiptSource, 'child-history');
  assert.equal(readTask(root, id).runs.at(-1).error, 'disconnected');
  assert.equal(readTask(root, id).runs.at(-1).recovery.turnId, 'actual-turn');
});

test('a hash-verified saved response establishes a stopped turn while history is offline', async t => {
  const { root, id, inspect } = configuredTask(t);
  const malformed = async options => {
    await options.onThread('child', { model: 'm', effort: 'low' });
    options.onTurnSending();
    options.onTurnAcknowledged('turn');
    return { threadId: 'child', model: 'm', effort: 'low', text: 'incomplete report' };
  };
  await assert.rejects(execute(root, id, 'implement', { skipReview: true }, { inspect, transport: malformed }));
  const readTurn = async () => { throw Error('offline'); };
  const recovered = await resumeWrite(root, id, { readTurn, transport: () => assert.fail('replayed') });
  assert.equal(recovered.next, 'review');
  assert.equal(recovered.evidence.savedResponseVerified, true);
  assert.equal(recovered.delivery.status, 'needs-inspection');
  assert.ok(recovered.delivery.rawFile);
});

test('child review, implementation, result review and targeted fix form a manual loop', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'kit-loop-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const id = createTask(root, 'Create the greeting', hostThreadId);
  continuePlan(root, id, 'Use plain greeting text.');
  const [q] = askHost(root, id, { questions: [{ id: 'encoding', question: 'Which encoding?', options: [] }] });
  const { draft } = answerQuestions(root, id, { answers: [{ id: q.id, answer: 'Use UTF-8 without BOM.' }] });
  savePlan(root, id, { taskId: id, draftId: draft.draftId, draftRevision: draft.draftRevision,
    markdown: 'Create a greeting',
    contract: {
      kind: 'modify', deliverables: [{ id: 'D1', description: 'Greeting' }],
      allowedChanges: ['hello.txt'], excludedChanges: [], acceptanceCriteria: ['The file says hello'],
    },
    baseVersion: 0,
  });
  updateTask(root, id, (s) => {
    s.model = { model: 'example', effort: 'high', source: 'confirmed', childEffort: 'medium', hostThreadId };
  });
  const calls = [];
  const inspect = async () => ({ models: [{ id: 'example', efforts: ['low', 'medium', 'high'] }] });
  const transport = async (options) => {
    calls.push(options);
    const threadId = options.writing ? 'author' : 'reviewer';
    await options.onThread(threadId, { model: 'example', effort: 'high', approvalHost: 'native-daemon',
      approvalPolicy: 'on-request', approvalsReviewer: 'user', previousWriterTurnId: options.priorWriter?.turnId });
    options.onTurnSending();
    options.onTurnAcknowledged('turn-' + calls.length);
    let report;
    if (!options.writing) {
      report = { status: 'passed', markdown: 'Reviewed sources', findings: [] };
    } else {
      writeFileSync(join(root, 'hello.txt'), calls.length === 2 ? 'hi' : 'hello');
      report = {
        outcome: 'completed',
        markdown: 'Wrote greeting',
        deliverables: [{ id: 'D1', status: 'completed', evidence: 'hello.txt' }],
        verification: [{ description: 'read greeting', status: 'passed', evidence: 'hello.txt' }],
        unfinished: [],
      };
    }
    return { model: 'example', effort: 'high', text: JSON.stringify(report), threadId };
  };
  await execute(root, id, 'review-plan', { focus: 'Check the greeting acceptance', reviewScope: 'full' }, { inspect, transport });
  assert.equal(calls[0].writing, false);
  assert.equal(calls[0].effort, 'high');
  assert.match(calls[0].prompt, /Check the greeting acceptance/);
  assert.match(reviewText(calls[0].prompt, 'supplements'), /Use plain greeting text/);
  useTask(root, id, 'resumed-host');
  const resumedId = activeTask(root, 'resumed-host');
  const revision = beginRevision(root, resumedId);
  const revised = savePlan(root, resumedId, { taskId: id, draftId: revision.draftId, draftRevision: revision.draftRevision,
    baseVersion: revision.baseVersion, markdown: 'Create a greeting with the agreed encoding.' });
  assert.equal(revised.reviewCarriedOver, true);
  await execute(root, id, 'implement', {}, { inspect, transport });
  const ticket = beginReview(root, id, 'result');
  saveReview(root, id, 'result', ticket, {
    status: 'changes-requested',
    markdown: 'wrong greeting',
    findings: [
      { id: 'R1', kind: 'defect', description: 'hi instead of hello', evidence: 'hello.txt', blocking: true },
    ],
  });
  await assert.rejects(execute(root, id, 'fix', { focus: 'wrong greeting' }, { inspect, transport }), /ID/);
  await assert.rejects(execute(root, id, 'fix', { ids:['R1'],focus:'wrong greeting' }, {inspect,transport}), /reviewToken/);
  await assert.rejects(execute(root, id, 'fix', { ids:['R1'],focus:'wrong greeting',reviewToken:'prior-review' }, {inspect,transport}), /刷新/);
  const replaceReview = async () => {
    const next = beginReview(root,id,'result');
    saveReview(root,id,'result',next,{
      status:'changes-requested',markdown:'Updated diagnosis',
      findings:[{id:'R1',reassesses:'R1',kind:'defect',blocking:true,description:'wrong capitalization',evidence:'Re-read capitalization in hello.txt'}],
    });
    return inspect();
  };
  await assert.rejects(
    execute(root,id,'fix',{ids:['R1'],focus:'wrong greeting',reviewToken:ticket.token},{inspect:replaceReview,transport}),
    /重新读取|刷新/,
  );
  assert.equal(calls.length,2);
  assert.equal(readTask(root,id).run,null);
  const restored = beginReview(root,id,'result');
  saveReview(root,id,'result',restored,{
    status:'changes-requested',markdown:'Confirmed original issue',
    findings:[{id:'R1',reassesses:'R1',kind:'defect',blocking:true,description:'wrong greeting',evidence:'Compared hello.txt to original greeting'}],
  });
  await assert.rejects(execute(root, id, 'fix', { ids: ['R1'], focus: 'Only repair wrong greeting',reviewToken:restored.token },
    { inspect, transport: interruptedWrite }), /before turn/);
  await resumeWrite(root, id, { inspect, transport });
  assert.equal(calls.length, 3);
  assert.match(calls[2].prompt, /R1/);
  assert.match(calls[2].prompt, /Only repair wrong greeting/);
  assert.match(reviewText(calls[0].prompt, 'decisions'), /Use UTF-8 without BOM\./);
  assert.ok(reviewText(calls[0].prompt, 'decisions').includes(q.id));
  for (const call of calls.slice(1)) {
    assert.ok(call.prompt.includes('Use UTF-8 without BOM.'));
    assert.ok(call.prompt.includes(q.id));
  }
  assert.ok(calls[2].prompt.includes(revised.reviewSource.artifact));
  assert.equal(readTask(root, id).delivery.outcome, 'completed');
  const retried = readTask(root, id).runs.at(-1);
  assert.equal(retried.action, 'fix');
  assert.ok(readTask(root, id).runs.every(run => Date.parse(run.finishedAt) >= Date.parse(run.startedAt)));
  assert.equal(retried.resumedThreadId, 'author');
  assert.equal(retried.previousWriterTurnId, 'turn-2');
  assert.equal(retried.delivery.turnId, 'turn-3');
  assert.ok(calls[2].prompt.startsWith('Workflow Kit writer run ' + retried.id + '\n\n'));
  const context = JSON.parse(calls[2].prompt.split('\n\n').at(-1));
  assert.equal(context.plan.body, revised.body);
  assert.deepEqual(context.plan.contract, revised.contract);
  assert.equal(context.plan.markdown, undefined);
  assert.equal(context.previousDelivery.markdown, undefined);
  assert.equal(retried.reviewToken, restored.token);
  assert.deepEqual(retried.ids, ['R1']);
  await assert.rejects(execute(root, id, 'fix', {}, { inspect, transport }));
});

test('each invocation adopts verified live host settings and preserves earlier run settings', async t => {
  const { root, id } = configuredTask(t);
  let high = true;
  const inspect = async () => ({
    hostSettings: { model: high ? 'new' : 'm', effort: high ? 'high' : 'low' },
    models: [{ id: 'new', efforts: ['medium','high'] }, { id: 'm', efforts: ['low'] }],
  });
  const transport = async ({ model, effort, onThread }) => {
    await onThread('child', {model, effort});
    return {model, effort, threadId: 'child', text: JSON.stringify({status:'passed', markdown:'Reviewed',findings:[]})};
  };
  await execute(root, id, 'review-plan', {}, {inspect, transport});
  high = false;
  await execute(root, id, 'review-plan', {}, {inspect, transport});
  assert.deepEqual(readTask(root,id).runs.map(r=>[r.model,r.effort,r.actualEffort]), [['new','high','high'],['m','low','low']]);
});

test('unbound legacy and other-session confirmation cannot authorize a fresh child', async t => {
  const { root, id, inspect } = configuredTask(t);
  for(const previousHost of [undefined,'another-host']) {
    updateTask(root,id,s=>{s.model={model:'m',effort:'low',source:'confirmed',childEffort:'minimal',hostThreadId:previousHost};});
    await assert.rejects(execute(root,id,'review-plan',{}, {inspect, transport:async()=>assert.fail('child started')}), /\$kit model/);
    assert.equal(readTask(root,id).run,null);
  }
});

test('mismatched child startup settings stop a stage before its first turn', async t => {
  const {root,id,inspect} = configuredTask(t);
  let continued = false;
  await assert.rejects(execute(root,id,'review-plan',{}, { inspect, transport: async opts => {
    await opts.onThread('wrong-child',{model:opts.model, effort:'high'});
    continued = true;
    throw Error('unexpected continuation');
  }}));
  assert.equal(continued,false);
  const run=readTask(root,id).run;
  assert.equal(run.effort,'low');
  assert.equal(run.actualEffort,'high');
});
