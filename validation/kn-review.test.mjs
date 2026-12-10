import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { reviewTransition } from '../.agents/skills/kn/scripts/review.mjs';
import { browserObservations, startBrowserWindow } from '../.agents/skills/kn/scripts/observations.mjs';

const host = '/root', reviewer = '/root/first';
const snapshot = { hash: 'project-one', files: { 'lib/a.js': 'a', 'lib/b.js': 'b' } };
const plan = { author: host, version: 1, content: 'Keep both functions pure.', snapshot };
const delivery = { author: host, version: 1, planVersion: 1, snapshot, paths: Object.keys(snapshot.files) };
const issue = { id: 'R1', severity: 'issue', requirement: 'Pure function', paths: ['lib/a.js'], detail: 'The function modifies its input.' };
const coverage = delivery.paths.map(path => ({ path, observation: 'Read the function and compared its inputs and return value.' }));
const noBrowser = { impact: false, reason: 'This package only exposes pure functions.' };
function task(withDelivery = true) {
  return { plans: [plan], deliveries: withDelivery ? [delivery] : [], reviews: [], active: null };
}
function runtime(snap = snapshot) {
  return { thread: host, now: '2026-12-11T00:00:00Z', snapshot: () => snap,
    startBrowserWindow: thread => ({ thread }), browserObservations: () => [] };
}
function open(state, ctx, target = 'delivery', id = reviewer, extra = {}) {
  reviewTransition(state, 'review', { target, ...extra }, ctx);
  const ticket = state.active.ticket;
  reviewTransition(state, 'bind-reviewer', { ticket, reviewer: id }, ctx);
  return { ticket, reviewer: id };
}
function report(identity, args = {}) {
  return { ...identity, content: '# Independent report', verdict: 'pass', coverage,
    findings: [], rechecks: [], browser: noBrowser, ...args };
}

test('only the ticket host may bind and save, and the reviewer must be fresh and independent', () => {
  const state = task(false), ctx = runtime();
  reviewTransition(state, 'review', { target: 'plan' }, ctx);
  const ticket = state.active.ticket;
  assert.throws(() => reviewTransition(state, 'bind-reviewer', { ticket, reviewer: host }, ctx));
  reviewTransition(state, 'bind-reviewer', { ticket, reviewer }, ctx);
  const result = report({ ticket, reviewer });
  assert.throws(() => reviewTransition(state, 'save-review', result, { ...ctx, thread: reviewer }));
  assert.throws(() => reviewTransition(state, 'save-review', { ...result, reviewer: '/root/other' }, ctx));
  reviewTransition(state, 'save-review', { ...result, coverage: [] }, ctx);
  assert.equal(state.reviews[0].content, result.content);
  assert.equal(state.active, null);
  state.plans.push({ ...plan, version: 2 });
  assert.throws(() => open(state, ctx, 'plan', reviewer));
});

test('missing file evidence keeps the ticket open and the same reviewer can supplement', () => {
  const state = task(), ctx = runtime(), identity = open(state, ctx);
  reviewTransition(state, 'save-review', report(identity, { coverage: coverage.slice(0, 1) }), ctx);
  assert.equal(state.active.reviewer, reviewer);
  assert.equal(state.reviews.length, 0);
  reviewTransition(state, 'save-review', report(identity, { findings: [{ ...issue, severity: 'suggestion' }] }), ctx);
  assert.equal(state.reviews[0].verdict, 'pass');
});

test('fix review combines prior unresolved paths, intervening edits, and old finding IDs', () => {
  const state = task(), ctx = runtime(), identity = open(state, ctx);
  reviewTransition(state, 'save-review', report(identity, { verdict: 'changes', findings: [issue] }), ctx);
  const fixed = { hash: 'fixed', files: { ...snapshot.files, 'lib/a.js': 'fixed', 'lib/new.js': 'new' } };
  const next = runtime(fixed);
  state.deliveries.push({ ...delivery, version: 2, snapshot: fixed, paths: Object.keys(fixed.files) });
  const second = open(state, next, 'delivery', '/root/second');
  assert.deepEqual(state.active.scope.paths.sort(), ['lib/a.js', 'lib/new.js']);
  const records = state.active.scope.paths.map(path => ({ path, observation: 'Verified input immutability.' }));
  reviewTransition(state, 'save-review', report(second, { coverage: records }), next);
  assert.equal(state.active.ticket, second.ticket);
  reviewTransition(state, 'save-review', report(second, { coverage: records, rechecks: [
    { id: 'R1', outcome: 'resolved', observation: 'A frozen input is accepted.' },
  ] }), next);
  assert.equal(state.reviews.at(-1).verdict, 'pass');
});

test('snapshot drift invalidates a ticket and a restarted review includes edits made after delivery', () => {
  const state = task(), ctx = runtime(), identity = open(state, ctx);
  const drift = runtime({ hash: 'drift', files: { ...snapshot.files, 'another.md': 'change' } });
  assert.throws(() => reviewTransition(state, 'save-review', report(identity), drift));
  const replacement = open(state, drift, 'delivery', '/root/second', { restart: true });
  assert.notEqual(replacement.ticket, identity.ticket);
  assert.deepEqual(state.active.scope.afterDelivery, ['another.md']);
  assert.throws(() => reviewTransition(state, 'save-review', report(identity), drift));
});

test('an independently verified issue can proceed to fix while unread inputs carry to its fresh recheck', () => {
  const state = task(), ctx = runtime(), identity = open(state, ctx);
  reviewTransition(state, 'save-review', report(identity, { verdict: 'changes', coverage: [coverage[0]], findings: [issue] }), ctx);
  assert.deepEqual(state.reviews[0].pendingPaths, ['lib/b.js']);
  const fixed = { hash: 'fixed', files: { ...snapshot.files, 'lib/a.js': 'fixed' } };
  state.deliveries.push({ ...delivery, version: 2, snapshot: fixed });
  open(state, runtime(fixed), 'delivery', '/root/recheck');
  assert.deepEqual(state.active.scope.paths, ['lib/a.js', 'lib/b.js']);
});

test('an incomplete report cannot silently erase an issue during supplementation or explicit restart', () => {
  const state = task(), ctx = runtime(), first = open(state, ctx);
  reviewTransition(state, 'save-review', report(first, { verdict: 'incomplete', findings: [issue] }), ctx);
  reviewTransition(state, 'save-review', report(first), ctx);
  assert.equal(state.reviews.length, 0);
  const second = open(state, ctx, 'delivery', '/root/fresh', { restart: true });
  assert.equal(state.active.scope.findings[0].id, 'R1');
  reviewTransition(state, 'save-review', report(second, {
    rechecks: [{ id: 'R1', outcome: 'resolved', observation: 'The earlier report missed the input clone.' }],
  }), ctx);
  assert.equal(state.reviews[0].verdict, 'pass');
});

test('a reported click requires a matching native interaction even when a native navigation exists', () => {
  const state = task(), ctx = runtime();
  state.deliveries[0] = { ...delivery, browserScenarios: [{ id: 'click', scenario: 'Click Details', paths: ['lib/a.js'] }] };
  const identity = open(state, ctx);
  ctx.browserObservations = () => [{ type: 'playwright', id: 'navigate', tool: 'browser_navigate', status: 'completed' }];
  const row = { id: 'click', source: 'host', callId: 'navigate', tool: 'browser_navigate',
    scenario: 'Click Details', expected: 'visible', observed: 'visible', outcome: 'pass' };
  reviewTransition(state, 'save-review', report(identity, { browser: { impact: true, reason: 'Dialog behavior', scenarios: [row] } }), ctx);
  assert.equal(state.reviews.length, 0);
});

test('a frontend refactor can pass without browser interaction when the author and reviewer establish no behavior impact', () => {
  const state = task();
  const files = { 'View.tsx': 'imports-only' };
  const snap = { hash: 'ui-refactor', files }, ctx = runtime(snap);
  state.deliveries[0] = { ...delivery, paths: Object.keys(files), snapshot: snap, browserImpact: false, browserAssessed: true };
  const identity = open(state, ctx);
  reviewTransition(state, 'save-review', report(identity, {
    coverage: [{ path: 'View.tsx', observation: 'Only reordered type imports.' }],
    browser: { impact: false, reason: 'Type-only imports are erased; DOM and event handling are identical.' },
  }), ctx);
  assert.equal(state.reviews[0]?.verdict, 'pass');
});

test('UI obligation needs attributable native evidence for its scenario, including host fallback', () => {
  const state = task(), ctx = runtime();
  state.deliveries[0] = { ...delivery, browserScenarios: [{ id: 'expand', scenario: 'Expand details', paths: ['lib/a.js'] }] };
  const identity = open(state, ctx);
  const row = { id: 'expand', source: 'host', callId: 'call-a', tool: 'browser_click',
    scenario: 'Click Details', expected: 'Visible', observed: 'Hidden', outcome: 'fail', findingId: 'R1' };
  const browserReport = report(identity, { verdict: 'changes', findings: [issue],
    browser: { impact: true, reason: 'Changes details state.', scenarios: [row] } });
  reviewTransition(state, 'save-review', browserReport, ctx);
  assert.equal(state.reviews.length, 0);
  ctx.browserObservations = cursor => cursor.thread === host
    ? [{ type: 'playwright', id: 'call-a', tool: 'browser_click', status: 'completed' }] : [];
  assert.deepEqual(reviewTransition(state, 'review', { target: 'delivery' }, ctx).receipts,
    [{ source: 'host', callId: 'call-a', tool: 'browser_click' }]);
  reviewTransition(state, 'save-review', browserReport, ctx);
  assert.equal(state.reviews[0].browser.scenarios[0].source, 'host');
  assert.equal(state.reviews[0].verdict, 'changes');
});

test('saved review retries are idempotent and cannot replace the saved conclusion', () => {
  const state = task(false), ctx = runtime(), identity = open(state, ctx, 'plan');
  const result = report(identity, { coverage: [] });
  reviewTransition(state, 'save-review', result, ctx);
  assert.equal(reviewTransition(state, 'save-review', result, ctx).verdict, 'pass');
  assert.equal(state.reviews.length, 1);
  assert.throws(() => reviewTransition(state, 'save-review', { ...result, content: 'changed' }, ctx));
});

test('required isolated-copy failure stays open until an exact successful retry on the reviewed bytes', () => {
  const state = task(), ctx = runtime(), identity = open(state, ctx);
  const row = { ticket: identity.ticket, deliveryVersion: 1, workspaceHash: snapshot.hash,
    required: true, command: ['node', 'test.js'], expectedOutput: 'Pass', status: 'failed' };
  state.copyChecks = [row, { ...row, expectedOutput: 'Other', status: 'passed' }];
  reviewTransition(state, 'save-review', report(identity), ctx);
  assert.equal(state.reviews.length, 0);
  const fresh = open(state, ctx, 'delivery', '/root/second', { restart: true });
  reviewTransition(state, 'save-review', report(fresh), ctx);
  assert.equal(state.reviews.length, 0);
  state.copyChecks.push({ ...row, ticket: fresh.ticket, status: 'passed' });
  reviewTransition(state, 'save-review', report(fresh), ctx);
  assert.equal(state.reviews.at(-1).verdict, 'pass');
});

test('browser windows only expose successful or failed native results from the pinned thread and segment', t => {
  const home = mkdtempSync(path.join(os.tmpdir(), 'kn-journal-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const oldHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => oldHome === undefined ? delete process.env.CODEX_HOME : process.env.CODEX_HOME = oldHome);
  const id = '0193f1aa-0000-7000-a000-000000000001';
  const dir = path.join(home, 'sessions', '2024', '12', '22');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'rollout-2024-12-22T12-30-00-' + id + '.jsonl');
  const line = event => JSON.stringify(event) + '\n';
  const header = line({ type: 'session_meta', payload: { id, cwd: home } });
  writeFileSync(file, header);
  const cursor = startBrowserWindow(home, id);
  assert.ok(cursor);
  const event = (callId, thread = id, result = { content: [] }) => ({ type: 'event_msg', payload: {
    type: 'item_completed', thread_id: thread, started_at_ms: Date.now(), completed_at_ms: Date.now(),
    item: { type: 'McpToolCall', server: 'playwright', tool: 'browser_click', id: callId, status: 'completed', result },
  } });
  const events = [event('real'), event('wrong-thread', 'other'), event('tool-error', id, { isError: true }),
    { type: 'response_item', payload: { output: JSON.stringify(event('claimed')) } }];
  appendFileSync(file, events.map(line).join(''));
  assert.deepEqual(browserObservations(home, cursor)?.map(row => [row.id, row.status]),
    [['real', 'completed'], ['tool-error', 'failed']]);
  assert.equal(browserObservations(home, { ...cursor, offset: 0 }), null);
  writeFileSync(path.join(dir, 'rollout-other-' + id + '.jsonl'), header);
  assert.equal(browserObservations(home, cursor), null);
});

test('required copy commands survive drift and only their latest result on current bytes can satisfy them', () => {
  const state = task(), ctx = runtime(), first = open(state, ctx);
  const check = { ticket: first.ticket, deliveryVersion: 1, required: true, command: ['node', 'a.js'],
    expectedOutput: 'A', workspaceHash: snapshot.hash, status: 'failed' };
  state.copyChecks = [check, { ...check, command: ['node', 'b.js'], expectedOutput: '', status: 'passed' }];
  const drift = runtime({ hash: 'drift', files: { ...snapshot.files, 'lib/a.js': 'new' } });
  const second = open(state, drift, 'delivery', '/root/second', { restart: true });
  assert.equal(state.active.scope.copyChecks.length, 2);
  const current = { ...check, ticket: second.ticket, workspaceHash: 'drift', status: 'passed' };
  state.copyChecks.push({ ...current, expectedOutput: 'different' }, { ...current, command: ['node', 'b.js'], expectedOutput: '' });
  assert.equal(reviewTransition(state, 'save-review', report(second), drift).verdict, 'incomplete');
  state.copyChecks.push(current, { ...current, status: 'failed' });
  assert.equal(reviewTransition(state, 'save-review', report(second), drift).verdict, 'incomplete');
  state.copyChecks.push(current);
  assert.equal(reviewTransition(state, 'save-review', report(second), drift).verdict, 'pass');
});

test('discovered browser scenarios remain mandatory across supplements, restarts and host takeover', () => {
  const state = task(), ctx = runtime(), first = open(state, ctx);
  const row = { id: 'click', source: 'host', callId: 'missing', tool: 'browser_click',
    scenario: 'Click Details', expected: 'visible', observed: 'hidden', outcome: 'fail', findingId: 'R1' };
  reviewTransition(state, 'save-review', report(first, { verdict: 'incomplete', findings: [issue],
    browser: { impact: true, reason: 'Details is interactive.', scenarios: [row] } }), ctx);
  const resolved = [{ id: 'R1', outcome: 'resolved', observation: 'Source verified.' }];
  assert.equal(reviewTransition(state, 'save-review', report(first, { rechecks: resolved }), ctx).verdict, 'incomplete');
  open(state, ctx, 'delivery', '/root/second', { restart: true });
  open(state, ctx, 'delivery', '/root/third', { restart: true });
  state.interruptedReview = state.active;
  state.active = null;
  const next = { ...ctx, thread: '/new-host' };
  const fourth = open(state, next, 'delivery', '/new-host/reviewer');
  assert.ok(!state.interruptedReview);
  assert.deepEqual(state.active.scope.scenarios.map(scene => scene.id), ['click']);
  assert.equal(reviewTransition(state, 'save-review', report(fourth), next).verdict, 'incomplete');
});

test('an unresolved finding remains in repeated restarts and a takeover until a fresh reviewer rechecks it', () => {
  const state = task(), ctx = runtime(), first = open(state, ctx);
  reviewTransition(state, 'save-review', report(first, { verdict: 'incomplete', findings: [issue] }), ctx);
  open(state, ctx, 'delivery', '/root/second', { restart: true });
  open(state, ctx, 'delivery', '/root/third', { restart: true });
  state.interruptedReview = state.active;
  state.active = null;
  const next = { ...ctx, thread: '/new-host' };
  const fourth = open(state, next, 'delivery', '/new-host/reviewer');
  assert.deepEqual(state.active.scope.findings.map(row => row.id), ['R1']);
  assert.equal(reviewTransition(state, 'save-review', report(fourth), next).verdict, 'incomplete');
  assert.equal(reviewTransition(state, 'save-review', report(fourth, {
    rechecks: [{ id: 'R1', outcome: 'resolved', observation: 'Verified no mutation for frozen input.' }],
  }), next).verdict, 'pass');
});

test('host fallback and reviewer evidence windows both start at the first successful reviewer binding', () => {
  const state = task(), ctx = runtime(), calls = [];
  ctx.startBrowserWindow = thread => ({ thread, offset: calls.length });
  ctx.browserObservations = cursor => calls.slice(cursor.offset).filter(row => row.thread === cursor.thread);
  const { ticket } = reviewTransition(state, 'review', { target: 'delivery' }, ctx);
  calls.push({ thread: host, id: 'before', type: 'playwright', status: 'completed', tool: 'browser_click' });
  assert.throws(() => reviewTransition(state, 'bind-reviewer', { ticket, reviewer: host }, ctx));
  reviewTransition(state, 'bind-reviewer', { ticket, reviewer }, ctx);
  calls.push({ thread: host, id: 'after', type: 'playwright', status: 'completed', tool: 'browser_click' });
  reviewTransition(state, 'bind-reviewer', { ticket, reviewer }, ctx);
  assert.deepEqual(reviewTransition(state, 'review', { target: 'delivery' }, ctx).receipts,
    [{ source: 'host', callId: 'after', tool: 'browser_click' }]);
});
