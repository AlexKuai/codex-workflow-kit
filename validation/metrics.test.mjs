import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { taskMetrics } from '../.agents/skills/kit/scripts/metrics.mjs';
import { fixtureHost } from './fixtures/host-record.mjs';

test('counts task-linked host turns and shared reviewer journals only once, exposes missing counters', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'kit-metrics-'));
  const original = process.env.CODEX_HOME;
  process.env.CODEX_HOME = dir;
  t.after(() => {
    if (original === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = original;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const start = Date.now();
  const at = value => new Date(start + value * 1000).toISOString();
  function journal(shift, counts) {
    const fixture = fixtureHost(dir, dir, new Date(start + shift));
    const rows = [{ type: 'session_meta', payload: { id: fixture.id, cwd: dir } }];
    for (const [index, count] of counts.entries()) {
      const event = (offset, payload) => ({ type: 'event_msg', timestamp: at(index * 10 + offset), payload });
      rows.push(event(0, { type: 'task_started', turn_id: String(index) }));
      if (count != null) rows.push(event(5, { type: 'token_count', info: { total_token_usage: {
        total_tokens: count, input_tokens: count - 2, cached_input_tokens: 0, output_tokens: 2 } } }));
      rows.push(event(9, { type: 'task_complete', turn_id: String(index) }));
    }
    writeFileSync(fixture.file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    return fixture.id;
  }
  const host = journal(0, [20, 70, 100]);
  const child = journal(1, [8, 19, null]);
  const run = { action: 'review-plan', hostThreadId: host, threadId: child, startedAt: at(12) };
  const state = { id: 'task', createdAt: at(10), updatedAt: at(30),
    runs: [run, { ...run, startedAt: at(13) }, { action: 'implement', executor: 'host', hostThreadId: host,
      startedAt: at(22), finishedAt: at(26), delivery: {} }], plans: [] };
  const result = await taskMetrics(dir, state);
  assert.equal(result.observed.total_tokens, 50 + 30 + 19);
  assert.equal(result.stages['host/dispatch-review-plan'].turns, 1);
  assert.equal(result.stages['host/dispatch-review-plan'].measuredResponses, 1);
  assert.equal(result.reviewModes['review-plan/unknown'], 2);
  assert.equal(result.reviewerThreads, 1);
  assert.equal(result.countedReviewTurns, 2);
  assert.equal(result.firstDeliveryMs, 16000);
  assert.equal(result.unavailable.length, 1);
  const writer = journal(2, [15, 35, 60]);
  const split = await taskMetrics(dir, { ...state, hostReviewActivity: [
    { hostThreadId: host, token: 'review', at: at(2) }, { hostThreadId: host, token: 'review', at: at(7) },
  ], runs: [
    { action: 'implement', threadId: writer, turnId: '0', startedAt: at(1) },
    { action: 'fix', threadId: writer, turnId: '2', retryOf: 'old' },
  ], reviews: [{ kind: 'result', hostThreadId: host, createdAt: at(12), coverage: { recheck: { mode: 'incremental' } } }] });
  assert.equal(split.workerThreads, 1);
  assert.equal(split.stages['worker/implement'].tokens.total_tokens, 15);
  assert.equal(split.stages['worker/fix'].tokens.total_tokens, 25);
  assert.equal(split.stages['host/review-result'].tokens.total_tokens, 70);
  assert.equal(split.retryTokens.total_tokens, 25);
  assert.equal(split.observed.total_tokens, 110);
  assert.equal(split.reviewModes['review-result/incremental'], 1);
  const other = await taskMetrics(tmpdir(), state);
  assert.equal(other.countedHostTurns, 0);
  assert.equal(other.unavailable.length, 2);
});
