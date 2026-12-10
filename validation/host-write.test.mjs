import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { test } from 'node:test';
import { beginReview, saveReview, updateTask, claimRunSession, createTask, nextCommand, readTask, savePlan, taskSummary, useTask } from '../.agents/skills/kit/scripts/store.mjs';
import { askHost, answerQuestions } from '../.agents/skills/kit/scripts/questions.mjs';
import * as writer from '../.agents/skills/kit/scripts/host-write.mjs';
import { fixtureHost } from './fixtures/host-record.mjs';
import { pathToFileURL } from 'node:url';
import { commandEvidence, commandObservation } from '../.agents/skills/kit/scripts/command-evidence.mjs';
import { resultReviewReport } from '../.agents/skills/kit/scripts/result-review.mjs';

test('reviewer-native failure in the same project overrides a claimed pass only for exact argv', () => {
  const check = { name: 'syntax', command: ['node', '--check', 'file.mjs'] };
  const passed = { status: 'passed', markdown: 'checked', findings: [], coverage: [],
    checks: [{ description: 'syntax', status: 'passed', evidence: 'claimed' }],
    namedChecks: [{ ...check, status: 'passed', exitCode: 0, evidence: 'claimed' }],
    browser: { required: false, status: 'not-applicable', reason: 'text only', scenarios: [] } };
  for (const [cwd, command, expected] of [
    [pathToFileURL(process.cwd()).href, ['node', '--check', 'file.mjs'], 'changes-requested'],
    [os.tmpdir(), ['node', '--check', 'file.mjs'], 'passed'],
    [undefined, ['node', '--check', 'file.mjs'], 'passed'],
    [process.cwd(), ['echo', 'node', '--check', 'file.mjs'], 'passed'],
  ]) {
    const observed = commandObservation({ id: 'native-review', type: 'commandExecution',
      cwd, command, status: 'failed', exitCode: 2 });
    const result = resultReviewReport(structuredClone(passed), { projectChecks: [check] }, [observed], process.cwd());
    assert.equal(result.status, expected);
    if (expected === 'changes-requested') {
      assert.equal(result.reviewerCommandChecks[0].lastExitCode, 2);
      assert.equal(result.namedChecks[0].exitCode, 0);
    }
  }
});

test('native shell wrappers match literal Unicode argv and reject expansions or compound commands', () => {
  const path = '资料\\实验 1.mjs';
  const check = { name: 'syntax', command: ['node', '--check', path] };
  for (const [script, ran] of [
    ['node --check "资料\\实验 1.mjs"', 1], ['node --check 资料\\实验 1.mjs', 0],
    ['node --check "资料\\实验 1.mjs"; echo ok', 0], ['node --check "$file"', 0],
    ['echo node --check "资料\\实验 1.mjs"', 0], ['node --check "资料\\实验 1.mjs" --extra', 0],
  ]) {
    const observation = { type: 'command', argv: ['pwsh', '-Command', script], command: script, exitCode: 0 };
    assert.equal(commandEvidence([observation], [check]).summary.checks[0].ran, ran, script);
  }
});

test('command evidence distinguishes PowerShell expressions from executable invocation', () => {
  for (const [shell, flag, script, expected, ran] of [
    ['pwsh', '-Command', "'pytest'", ['pytest'], 0],
    ['pwsh', '-Command', '"pytest"', ['pytest'], 0],
    ['pwsh', '-Command', '& "pytest" -q', ['pytest','-q'], 1],
    ['pwsh', '-Command', 'return 0', ['return','0'], 0],
    ['pwsh', '-Command', '12', ['12'], 0],
    ['bash', '-c', "'pytest'", ['pytest'], 1],
  ]) {
    const command = { type: 'command', argv: [shell, flag, script], command: script, status: 'completed', exitCode: 0 };
    assert.equal(commandEvidence([command], [{ name: 'check', command: expected }]).summary.checks[0].ran, ran, script);
  }
});

const contract = { kind: 'modify', deliverables: [{ id: 'D1', description: 'note' }], allowedChanges: ['note.md'],
  excludedChanges: [], acceptanceCriteria: ['note exists'] };
const report = { outcome: 'completed', markdown: 'Wrote note.md', deliverables: [{ id: 'D1', status: 'completed', evidence: 'note.md' }],
  verification: [{ description: 'read note', status: 'passed', evidence: 'text confirmed' }], unfinished: [] };

function setup(t, host = 'author') {
  const previous = process.env.CODEX_THREAD_ID;
  process.env.CODEX_THREAD_ID = host;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_THREAD_ID; else process.env.CODEX_THREAD_ID = previous; });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-host-write-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = createTask(root, 'Write note');
  savePlan(root, id, { baseVersion: 0, markdown: 'Write note.md', contract });
  return { root, id };
}

for (const [scenario, expected] of [
  ['success', 'passed'], ['failure', 'conflict'], ['reported failure', 'failed'], ['similar', 'unverified'], ['prior run', 'unverified'],
  ['wrong cwd', 'unverified'], ['missing journal', 'unverified'], ['takeover', 'passed'],
  ['partial failure', 'conflict'], ['partial success', 'unverified'], ['trailing gap', 'unverified'],
]) test('host named-check observation is scoped to this run: ' + scenario, async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-command-home-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const oldHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => { if (oldHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = oldHome; });
  const now = new Date();
  const { id: thread } = fixtureHost(home, home, now);
  const { root, id } = setup(t, thread);
  const journal = fixtureHost(home, root, now);
  const check = { name: 'unit', command: ['npm', 'run', 'unit test'] };
  fs.mkdirSync(path.join(root, '.codex'));
  fs.writeFileSync(path.join(root, '.codex', 'kit.json'), JSON.stringify({ checks: [check] }));
  const event = (host, script, code, eventId = 'check-1') => {
    const at = Date.now();
    const row = { type: 'event_msg', payload: { type: 'item_completed', thread_id: host.id, turn_id: 'host-turn',
      started_at_ms: at, completed_at_ms: at, item: { type: 'CommandExecution', id: eventId,
        command: ['pwsh', '-Command', script], cwd: pathToFileURL(scenario === 'wrong cwd' ? home : root).href,
        status: code ? 'failed' : 'completed', exit_code: code, aggregated_output: 'private output' } } };
    fs.appendFileSync(host.file, JSON.stringify(row) + '\n');
  };
  if (scenario === 'prior run') event(journal, 'npm run "unit test"', 0);
  if (scenario === 'missing journal' || scenario.startsWith('partial')) fs.unlinkSync(journal.file);
  const { runId } = writer.startHostWrite(root, id, 'implement', { skipReview: true });
  let active = journal;
  const secret = 'private-command-argument-must-stay-in-journal';
  if (['takeover', 'trailing gap'].includes(scenario)) event(journal, 'tool --token ' + secret, 1, 'private');
  if (scenario === 'trailing gap') event(journal, 'npm run "unit test"', 2);
  if (['takeover', 'trailing gap'].includes(scenario) || scenario.startsWith('partial')) {
    active = fixtureHost(home, root, new Date(now.getTime() + 1));
    if (scenario === 'trailing gap') fs.unlinkSync(active.file);
    process.env.CODEX_THREAD_ID = active.id;
    useTask(root, id);
    claimRunSession(root, id, runId);
    assert.ok(!JSON.stringify(readTask(root, id)).includes(secret));
    assert.equal(writer.resumeHostWrite(root, id).runId, runId);
    if (scenario === 'takeover') event(journal, 'npm run "unit test"', 5);
  }
  if (!['prior run', 'missing journal', 'trailing gap'].includes(scenario)) {
    event(active, scenario === 'similar' ? 'echo npm run "unit test"' : 'npm run "unit test"', scenario.includes('failure') ? 2 : 0);
  }
  const author = { ...check, status: scenario === 'reported failure' ? 'failed' : 'passed',
    exitCode: scenario === 'reported failure' ? 2 : 0, evidence: 'author report' };
  const delivery = writer.finishHostWrite(root, id, { runId, report: { ...report, namedChecks: [author] } });
  assert.deepEqual(delivery.namedChecks, [author]);
  assert.equal(delivery.commandSummary.source, 'host-journal');
  const observed = delivery.commandSummary.checks[0];
  assert.equal(observed.verification, expected);
  const noMatch = expected === 'unverified' && !['partial success', 'trailing gap'].includes(scenario);
  assert.equal(observed.ran, noMatch ? 0 : 1);
  assert.equal(observed.lastExitCode, noMatch ? null : scenario.includes('failure') || scenario === 'trailing gap' ? 2 : 0);
  if (scenario.startsWith('partial')) assert.equal(delivery.commandSummary.availability, 'partial');
  if (expected === 'conflict') {
    assert.equal(delivery.outcome, 'partial');
    const ticket = beginReview(root, id, 'result');
    updateTask(root, id, s => { s.run = { id: 'review', action: 'review-result', status: 'running',
      threadId: 'reviewer', model: 'm', actualModel: 'm', effort: 'high', actualEffort: 'high', resultReviewTicket: ticket }; });
    const assessment = saveReview(root, id, 'result', ticket, {
      status: 'passed', markdown: 'Independently checked', findings: [], coverage: [], changeAssessment: 'Expected no changes',
      namedChecks: [{ ...author, evidence: 'independent rerun succeeded' }],
    }, { receiptSource: 'child-response' });
    assert.equal(assessment.status, 'passed');
    assert.equal(assessment.projectCheckReview.source, 'independent-review');
    const [sources] = assessment.projectCheckReview.evidence;
    assert.equal(sources.author.exitCode, 0);
    assert.equal(sources.observed.lastExitCode, 2);
    assert.equal(sources.reviewer.evidence, 'independent rerun succeeded');
  }
  assert.ok(!JSON.stringify(delivery).includes('private output'));
  assert.ok(!JSON.stringify(delivery).includes(secret));
  if (delivery.commandLog) {
    const log = fs.readFileSync(path.join(root, '.codex-workflow', 'tasks', id, delivery.commandLog), 'utf8');
    assert.ok(!log.includes(secret));
    assert.ok(!log.includes('private output'));
  }
});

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
  const verificationRequests = [{ name: 'example', command: ['node', 'example.mjs'], expectedOutput: ['done'] }];
  for (const entry of [{ force: true }, { commands: ['node example.mjs'] }, { expectedOutput: ['one', 'two'] }]) {
    assert.throws(() => writer.finishHostWrite(root, id, { runId, report: { ...report,
      verificationRequests: [{ ...verificationRequests[0], ...entry }] } }), /verification|expected stdout/);
  }
  const request = { runId, report: { ...report, verificationRequests: [
    ...verificationRequests, { name: 'example', commands: [['node', 'example.mjs']], expectedOutput: ['done'] },
  ] } };
  const delivery = writer.finishHostWrite(root, id, request);
  assert.deepEqual(delivery.verificationRequests, [{ name: 'example', commands: [['node', 'example.mjs']], expectedOutput: ['done'] }]);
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
    coverage: [{ path: 'note.md', fileRole: 'non-code', status: 'reviewed', evidence: 'read v1' }],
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
