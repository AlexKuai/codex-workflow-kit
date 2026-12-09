import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createTask, readTask, taskDir, updateTask } from '../.agents/skills/kit/scripts/store.mjs';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'kit-state-io-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const id = createTask(root, 'Busy files', 'test-io');
  return { root, id, file: path.join(taskDir(root, id), 'state.json') };
}

function busy(t, operation, file, code, duration) {
  const original = fs[operation];
  let until, hits = 0;
  const mock = t.mock.method(fs, operation, function (...args) {
    if (args[operation === 'renameSync' ? 1 : 0] === file) {
      until ??= performance.now() + duration;
      if (performance.now() < until) {
        hits++;
        throw Object.assign(Error(code + ': ' + file), { code });
      }
    }
    return original.apply(this, args);
  });
  return { hits: () => hits, restore: () => mock.mock.restore() };
}

test('state queries tolerate transient busy reads without changing the published state', t => {
  const { root, id, file } = fixture(t);
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    const fault = busy(t, 'openSync', file, code, 400);
    assert.equal(readTask(root, id).revision, 0);
    assert.ok(fault.hits() > 0);
    fault.restore();
  }
});

test('a transiently busy atomic replacement publishes the mutation once', t => {
  const { root, id, file } = fixture(t);
  const fault = busy(t, 'renameSync', file, 'EPERM', 2600);
  let calls = 0;
  updateTask(root, id, state => { calls++; state.title = 'new title'; });
  assert.ok(fault.hits() > 0);
  assert.equal(calls, 1);
  assert.equal(readTask(root, id).title, 'new title');
  assert.equal(readTask(root, id).revision, 1);
});

test('persistent busy replacement reports the failed path and leaves the prior revision usable', t => {
  const { root, id, file } = fixture(t);
  const fault = busy(t, 'renameSync', file, 'EBUSY', Infinity);
  assert.throws(() => updateTask(root, id, state => { state.title = 'unpublished'; }),
    error => error.code === 'EBUSY' && error.message.includes('state.json') && /retry/i.test(error.message));
  fault.restore();
  assert.equal(readTask(root, id).revision, 0);
  assert.ok(!fs.readdirSync(path.dirname(file)).some(name => name.startsWith('.tmp-') || name.endsWith('.lock')));
  updateTask(root, id, state => { state.title = 'retried'; });
  assert.equal(readTask(root, id).title, 'retried');
});
