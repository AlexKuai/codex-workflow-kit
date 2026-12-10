import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { createTask, readTask, savePlan, saveReview, snapshot, taskDir, updateTask, useTask } from '../.agents/skills/kit/scripts/store.mjs';
import { openHostReview, submitHostReview } from '../.agents/skills/kit/scripts/host-review.mjs';
import { compactOutput, contextView } from '../.agents/skills/kit/scripts/output-view.mjs';
import { fixtureHost } from './fixtures/host-record.mjs';
import { observeHost } from './fixtures/host-observations.mjs';
import { textReview } from './fixtures/reviewer.mjs';

function project(t, checks = []) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-host-review-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'project'), home = path.join(tmp, 'home');
  fs.mkdirSync(root);
  const host = fixtureHost(home, root);
  for (const [key, value] of Object.entries({ ...host.env, CODEX_KIT_CHILD: '' })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  fs.mkdirSync(path.join(root, '.codex'));
  fs.writeFileSync(path.join(root, '.codex', 'kit.json'), JSON.stringify({ checks }));
  const id = createTask(root, 'Inspect the exported record');
  savePlan(root, id, { markdown: 'Read the record', contract: { kind: 'investigate',
    deliverables: [{ id: 'D1', description: 'record' }], allowedChanges: [], excludedChanges: [], acceptanceCriteria: ['inspect record'] } });
  const runId = randomUUID(), dir = taskDir(root, id), workspace = snapshot(root);
  const beforeFile = runId + '.before.json', afterFile = runId + '-' + randomUUID() + '.after.json';
  for (const file of [beforeFile, afterFile]) fs.writeFileSync(path.join(dir, file), JSON.stringify(workspace));
  updateTask(root, id, state => {
    state.delivery = { id: runId, action: 'implement', planVersion: 1, beforeFile, afterFile,
      beforeHash: workspace.hash, afterHash: workspace.hash, threadId: 'writer' };
    state.runs = [{ id: runId, action: 'implement', planVersion: 1, hostThreadId: host.id, threadId: 'writer', delivery: state.delivery }];
  });
  return { root, id, host, dir };
}

const browser = { required: true, status: 'passed', tool: 'browser_snapshot', url: 'https://fixture.test/',
  reason: 'Inspect the visible record', scenarios: [{ steps: 'Read visible record', expected: '42', actual: '42',
    status: 'passed', evidence: 'Record reads 42' }] };

test('only completed host browser observations after opening the current ticket establish a browser pass', async t => {
  const { root, id, host } = project(t);
  observeHost(host, { type: 'playwright', tool: 'browser_snapshot', id: 'earlier' });
  const first = await openHostReview(root, id, { browserRequired: true });
  const fake = { ...browser, observations: [{ id: 'forged', tool: 'browser_snapshot', status: 'completed' }] };
  const blocked = submitHostReview(root, id, { ticket: first.ticket, ...textReview(), browser: fake,
    receiptSource: 'child-response', stageModel: { source: 'child' } });
  assert.equal(blocked.status, 'incomplete');
  assert.equal(blocked.receiptSource, 'host-review');
  assert.deepEqual(blocked.browser.observations, []);
  const second = await openHostReview(root, id);
  assert.equal(second.ticket.browserRequired, true);
  observeHost(host, { type: 'playwright', tool: 'browser_snapshot', id: 'success' });
  observeHost(host, { type: 'playwright', tool: 'browser_snapshot', status: 'failed', id: 'denied' });
  const denied = submitHostReview(root, id, { ticket: second.ticket, ...textReview(), browser });
  assert.equal(denied.status, 'incomplete');
  const third = await openHostReview(root, id);
  observeHost(host, { type: 'playwright', tool: 'browser_snapshot', id: 'current' });
  const passed = submitHostReview(root, id, { ticket: third.ticket, ...textReview(), browser });
  assert.equal(passed.status, 'passed');
  assert.equal(passed.browser.observations[0].id, 'current');
});

test('a declared named check needs the matching host command or verified copy', async t => {
  const check = { name: 'inspect', command: ['node', '--check', 'inspect.mjs'] };
  const { root, id, host } = project(t, [check]);
  const draft = await openHostReview(root, id);
  const input = { ...textReview(), namedChecks: [{ ...check, status: 'passed', exitCode: 0, evidence: 'Ran inspect' }],
    reviewerCommandChecks: [{ ...check, ran: 1, verification: 'passed', lastExitCode: 0 }] };
  const missing = submitHostReview(root, id, { ticket: draft.ticket, ...input });
  assert.equal(missing.status, 'incomplete');
  assert.equal(missing.projectCheckReview.evidence[0].reviewerObserved.ran, 0);
  const again = await openHostReview(root, id);
  observeHost(host, { type: 'command', argv: check.command, cwd: root, exitCode: 2 });
  const failed = submitHostReview(root, id, { ticket: again.ticket, ...input });
  assert.equal(failed.status, 'changes-requested');
  assert.equal(failed.projectCheckReview.evidence[0].reviewerObserved.verification, 'conflict');
});

test('a writer suggestion stays available while direct host evidence completes a named project check', async t => {
  const check = { name: 'inspect', command: ['node', '--version'] };
  const { root, id, host, dir } = project(t, [check]);
  const suggestion = { name: 'replay', commands: [['node', 'replay.mjs', 'x'.repeat(3000)]], expectedOutput: ['42'] };
  updateTask(root, id, state => { state.delivery.verificationRequests = [suggestion]; });
  const draft = await openHostReview(root, id);
  const compact = compactOutput('review-result', draft);
  assert.deepEqual(draft.verificationOutcomes, []);
  assert.equal(compact.writerSuggestionCount, 1);
  assert.doesNotMatch(JSON.stringify(compact), /x{3000}/);
  assert.deepEqual(contextView(readTask(root, id), dir, compact.writerSuggestionsDetail).items, [suggestion]);
  assert.match(compact.nextStep, /save-review/);
  observeHost(host, { type: 'command', argv: check.command, cwd: root, exitCode: 0 });
  const saved = submitHostReview(root, id, { ticket: draft.ticket, ...textReview(),
    namedChecks: [{ ...check, status: 'passed', exitCode: 0, evidence: 'Observed the project check.' }] });
  assert.equal(saved.status, 'passed');
  assert.equal(saved.projectCheckReview.evidence[0].reviewerObserved.ran, 1);
  assert.equal(saved.verificationOutcomes, undefined);
});

test('an explicit outstanding copy requirement is visible on reopen and keeps partial evidence incomplete', async t => {
  const { root, id } = project(t);
  const original = await openHostReview(root, id);
  const entry = { id: 'C1', requirement: 'Reproduce the export from a clean checkout.' };
  const updated = await openHostReview(root, id, { ticket: original.ticket, copyChecks: [entry] });
  assert.deepEqual(updated.ticket.copyChecks, [entry]);
  assert.throws(() => submitHostReview(root, id, { ticket: original.ticket, ...textReview() }));
  const reopened = await openHostReview(root, id);
  const outcome = compactOutput('review-result', reopened).verificationOutcomes[0];
  assert.equal(outcome.requirementId, entry.id);
  assert.equal(outcome.requirement, entry.requirement);
  assert.equal(outcome.status, 'blocked');
  assert.equal(outcome.authorizationLine, undefined);
  const saved = submitHostReview(root, id, { ticket: reopened.ticket, ...textReview(),
    verificationOutcomes: [{ name: entry.requirement, status: 'passed' }] });
  assert.equal(saved.status, 'incomplete');
  assert.deepEqual(compactOutput('save-review', saved).verificationOutcomes, [outcome]);
});

test('an active or archived child cannot submit host evidence and a new host must start a fresh window', async t => {
  const { root, id, host } = project(t);
  const { ticket } = await openHostReview(root, id);
  assert.throws(() => saveReview(root, id, 'result', ticket, textReview(), { receiptSource: 'child-response' }));
  assert.throws(() => submitHostReview(root, id, { ticket: { ...ticket, hostThreadId: 'other' }, ...textReview() }));
  process.env.CODEX_KIT_CHILD = '1';
  assert.throws(() => submitHostReview(root, id, { ticket, ...textReview() }));
  process.env.CODEX_KIT_CHILD = '';
  for (const replacement of ['writer', 'new-host']) {
    process.env.CODEX_THREAD_ID = replacement;
    useTask(root, id, replacement);
    await assert.rejects(openHostReview(root, id));
    if (replacement === 'writer') await assert.rejects(openHostReview(root, id, { restart: true }));
  }
  const next = await openHostReview(root, id, { restart: true });
  assert.notEqual(next.ticket.token, ticket.token);
  assert.equal(next.ticket.hostThreadId, 'new-host');
  process.env.CODEX_THREAD_ID = host.id;
  assert.throws(() => submitHostReview(root, id, { ticket, ...textReview() }));
  assert.equal(readTask(root, id).resultReview, null);
});

test('resume replays a staged validated host submission after publication was interrupted', async t => {
  const { root, id, dir } = project(t);
  const { ticket } = await openHostReview(root, id);
  const rename = fs.renameSync;
  const interrupted = t.mock.method(fs, 'renameSync', (source, destination) => {
    if (destination === path.join(dir, 'review-result-' + ticket.token + '.md')) throw Error('failed publication');
    return rename(source, destination);
  });
  assert.throws(() => submitHostReview(root, id, { ticket, ...textReview() }), /failed publication/);
  interrupted.mock.restore();
  await assert.rejects(openHostReview(root, id, { copyChecks: [{ id: 'C1', requirement: 'Repeat in a clean copy.' }] }));
  assert.equal(readTask(root, id).resultReview, null);
  const saved = await openHostReview(root, id);
  assert.equal(saved.receiptSource, 'host-review');
  assert.equal(saved.token, ticket.token);
  assert.equal(submitHostReview(root, id, { ticket, ...textReview() }).token, ticket.token);
  assert.equal(readTask(root, id).reviews.length, 1);
});

test('switching back to a task cannot lend it Playwright receipts from another task', async t => {
  const { root, id, host } = project(t);
  const first = await openHostReview(root, id, { browserRequired: true });
  createTask(root, 'A different task');
  observeHost(host, { type: 'playwright', tool: 'browser_snapshot', id: 'different-task' });
  useTask(root, id);
  await assert.rejects(openHostReview(root, id), /restart-review/);
  assert.throws(() => submitHostReview(root, id, { ticket: first.ticket, ...textReview(), browser }), /restart-review/);
  const fresh = await openHostReview(root, id, { restart: true });
  const saved = submitHostReview(root, id, { ticket: fresh.ticket, ...textReview(), browser });
  assert.equal(saved.status, 'incomplete');
  assert.deepEqual(saved.browser.observations, []);
});
