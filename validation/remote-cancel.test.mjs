import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { fixtureHost } from './fixtures/host-record.mjs';

test('a second CLI session takes over and cancels a dispatched write, then reconciles its partial file', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'kit remote cancel '));
  t.after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const root = join(temp, 'project'), skills = join(root, '.agents', 'skills');
  mkdirSync(root);
  const host = fixtureHost(join(temp, 'codex-home'), root);
  host.write({ settings: { ...host.context, model: 'second', effort: 'high',
    file_system_sandbox_policy: { kind: 'restricted', entries: [
      { path: { type: 'special', value: { kind: 'root' } }, access: 'read' },
      { path: { type: 'path', path: host.context.cwd }, access: 'write' },
    ] } } });
  cpSync(fileURLToPath(new URL('../.agents/skills/', import.meta.url)), skills, { recursive: true });
  const cli = join(skills, 'kit', 'scripts', 'kit.mjs');
  const wire = join(temp, 'requests.jsonl'), shim = join(temp, 'fixture-cli.mjs');
  const fixture = new URL('./fixtures/transport-server.mjs', import.meta.url).href;
  writeFileSync(shim, `process.argv.splice(2, Infinity, process.env.FIXTURE_SCENARIO, ${JSON.stringify(wire)});
    process.stdin.once('end', () => process.exit());
    await import(${JSON.stringify(fixture)});`);
  function options(session, scenario = 'cancel-write') {
    return { cwd: root, windowsHide: true, env: { ...process.env, ...host.env, CODEX_THREAD_ID: session, CODEX_KIT_CHILD: '',
      CODEX_KIT_CLI: shim, CODEX_KIT_TRANSPORT: 'app-server', FIXTURE_SCENARIO: scenario } };
  }
  function call(session, action, input, scenario) {
    const result = spawnSync(process.execPath, [cli, action, '--stdin'], {
      ...options(session, scenario), input: JSON.stringify(input), encoding: 'utf8', timeout: 20_000,
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error(result.stderr || result.stdout || 'CLI exit ' + result.status);
    return JSON.parse(result.stdout);
  }
  const alice = host.id, bob = randomUUID();
  const other = call(bob, 'new', { requestId: randomUUID(), requirement: 'Another task' });
  const task = call(alice, 'new', { requestId: randomUUID(), requirement: 'Create partial.txt' });
  call(alice, 'save-plan', { ...task.draft, markdown: 'Create partial.txt', contract: {
    kind: 'modify', deliverables: [{ id: 'D1', description: 'Create partial.txt' }],
    allowedChanges: ['partial.txt'], excludedChanges: [], acceptanceCriteria: ['partial.txt is readable'],
  } });
  call(alice, 'model', { model: 'second', effort: 'high', source: 'confirmed' });
  const worker = spawn(process.execPath, [cli, 'implement', '--stdin'], options(alice));
  let diagnostics = '';
  worker.stderr.setEncoding('utf8').on('data', data => { diagnostics += data; });
  worker.stdout.resume();
  const stopped = once(worker, 'close');
  worker.stdin.end(JSON.stringify({ skipReview: true }));
  try {
    const partial = join(root, 'partial.txt');
    const deadline = performance.now() + 20_000;
    while (!statSync(partial, { throwIfNoEntry: false })?.size) {
      assert.ok(worker.exitCode === null && performance.now() < deadline, diagnostics || 'write did not start');
      await delay(25);
    }
    const original = readFileSync(partial, 'utf8');
    const { runId, live } = call(alice, 'poll', {});
    assert.equal(live, true);
    assert.throws(() => call(alice, 'use', { id: other.id }), /活动运行/u);
    assert.throws(() => call(alice, 'new', { requestId: randomUUID(), requirement: 'Switch' }), /活动运行/u);
    call(bob, 'use', { id: task.id });
    assert.throws(() => call(bob, 'cancel-run', { runId }), /接管/u);
    assert.equal(call(bob, 'resume', { runId }).run.answerHostSessionId, bob);
    assert.throws(() => call(alice, 'cancel-run', { runId }), /接管/u);
    call(alice, 'use', { id: other.id });
    assert.throws(() => call(bob, 'use', { id: other.id }), /活动运行/u);
    assert.throws(() => call(bob, 'cancel-run', { runId: randomUUID() }), /运行.*ID/u);
    assert.ok(call(bob, 'cancel-run', { runId }).cancelRequestedAt);
    const [exit] = await Promise.race([
      stopped,
      delay(20_000, null, { ref: false }).then(() => { throw Error('worker did not observe remote cancellation'); }),
    ]);
    assert.equal(exit, 1, diagnostics);
    assert.match(diagnostics, /取消/u);
    const after = call(bob, 'poll', { runId });
    assert.equal(after.live, false);
    assert.equal(after.run.status, 'interrupted');
    assert.equal(after.run.dispatch, 'acknowledged');
    assert.equal(after.run.answerHostSessionId, bob);
    // An unavailable receipt leaves the write pending until the observed stop is confirmed.
    const resumed = call(bob, 'resume', { runId }, 'missing-thread');
    assert.equal(resumed.recovery.next, 'inspect');
    assert.equal(resumed.run.id, runId);
    const result = call(bob, 'reconcile', { runId, confirmedStopped: true }, 'missing-thread');
    assert.equal(result.delivery.id, runId);
    assert.equal(result.delivery.changesDetected, true);
    assert.equal(result.delivery.status, 'needs-inspection');
    assert.equal(readFileSync(partial, 'utf8'), original);
    assert.equal(call(bob, 'read-backup', { snapshotFile: result.delivery.afterFile, path: 'partial.txt' }).content, original);
    const archived = call(bob, 'poll', { runId });
    assert.equal(archived.current, false);
    const status = call(bob, 'status', {});
    assert.equal(status.delivery, 'blocked');
    assert.equal(status.childExecution.receiptSource, null);
    assert.equal(status.childExecution.threadId, after.run.threadId);
    assert.equal(status.childExecution.runId, runId);
    assert.deepEqual(status.childExecution, archived.run.childExecution);
    assert.deepEqual(status.childExecution, result.delivery.childExecution);
    const requests = readFileSync(wire, 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(requests.filter(r => r.method === 'turn/start').length, 1);
    assert.ok(requests.some(r => r.method === 'turn/interrupt' && r.params.threadId === after.run.threadId &&
      r.params.turnId === after.run.turnId));
  } finally {
    if (worker.exitCode === null && worker.signalCode === null) worker.kill();
    await stopped;
  }
});
