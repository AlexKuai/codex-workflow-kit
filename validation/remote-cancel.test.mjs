import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fixtureHost } from './fixtures/host-record.mjs';

test('a second host session takes over a write and archives partial files on cancellation', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'kit remote cancel '));
  t.after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const root = join(temp, 'project'), skills = join(root, '.agents', 'skills');
  mkdirSync(root);
  const host = fixtureHost(join(temp, 'codex-home'), root);
  cpSync(fileURLToPath(new URL('../.agents/skills/', import.meta.url)), skills, { recursive: true });
  const cli = join(skills, 'kit', 'scripts', 'kit.mjs');
  function options(session) {
    return { cwd: root, windowsHide: true, env: { ...process.env, ...host.env, CODEX_THREAD_ID: session, CODEX_KIT_CHILD: '' } };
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
  const { runId } = call(alice, 'implement', { skipReview: true });
  const partial = join(root, 'partial.txt');
  writeFileSync(partial, 'partial');
  assert.equal(call(alice, 'poll', { runId }).live, null);
  assert.throws(() => call(alice, 'use', { id: other.id }), /活动运行/u);
  call(bob, 'use', { id: task.id });
  assert.throws(() => call(bob, 'cancel-run', { runId }), /接管/u);
  assert.deepEqual(call(bob, 'resume', { runId }).recovery.changedFiles, ['partial.txt']);
  assert.throws(() => call(alice, 'cancel-run', { runId }), /接管/u);
  const delivery = call(bob, 'cancel-run', { runId });
  assert.equal(delivery.outcome, 'partial');
  assert.equal(delivery.hostExecution.startedBy, alice);
  assert.equal(delivery.hostExecution.hostThreadId, bob);
  assert.equal(delivery.nextCommand, '$kit-review-result');
  assert.equal(call(bob, 'read-backup', { snapshotFile: delivery.afterFile, path: 'partial.txt' }).content, 'partial');
  assert.equal(call(bob, 'poll', { runId }).current, false);
  assert.equal(call(bob, 'status', {}).delivery, 'partial');
});
