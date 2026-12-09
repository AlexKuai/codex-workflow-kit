import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTask, readTask, recoverStateLock, taskDir, updateTask } from '../.agents/skills/kit/scripts/store.mjs';

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'kit-lock-wait-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, id: createTask(root, 'Exercise the state lock', 'lock-host') };
}

test('a waiting editor observes the preceding process commit and acquires its released lock', async t => {
  const { root, id } = workspace(t);
  const moduleUrl = new URL('../.agents/skills/kit/scripts/store.mjs', import.meta.url).href;
  const script = `import { updateTask, taskDir } from ${JSON.stringify(moduleUrl)};
    import { readdirSync } from 'node:fs';
    const [root, id] = process.argv.slice(1);
    updateTask(root, id, state => {
      process.stdout.write('locked\\n');
      const deadline = performance.now() + 12000;
      while (!readdirSync(taskDir(root, id)).some(name => name.startsWith('.claim-'))) {
        if (performance.now() >= deadline) throw Error('second editor did not arrive');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
      state.title = 'first edit';
    });`;
  const owner = spawn(process.execPath, ['--input-type=module', '-e', script, root, id], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const exit = once(owner, 'exit');
  try {
    await Promise.race([once(owner.stdout, 'data'), exit.then(() => { throw Error('Owner exited before acquiring the lock'); })]);
    assert.throws(() => recoverStateLock(root, id), /live owner/);
    updateTask(root, id, state => {
      assert.equal(state.title, 'first edit');
      state.title = 'second edit';
    });
    assert.equal((await exit)[0], 0);
    assert.equal(readTask(root, id).title, 'second edit');
  } finally {
    if (owner.exitCode === null && owner.signalCode === null) owner.kill();
  }
});

test('deadline reports the live holder and the unsuccessful waiter leaves no claim', t => {
  const { root, id } = workspace(t);
  updateTask(root, id, () => {
    const start = performance.now();
    assert.throws(() => updateTask(root, id, () => assert.fail('second writer acquired the lock')),
      error => error.message.includes('PID ' + process.pid) && error.message.includes('$kit-unlock'));
    assert.ok(performance.now() - start >= 14_900);
    assert.equal(readdirSync(taskDir(root, id)).some(name => name.startsWith('.claim-')), false);
    assert.throws(() => recoverStateLock(root, id), /live owner/);
  });
  updateTask(root, id, state => { state.title = 'unblocked'; });
  assert.equal(readTask(root, id).title, 'unblocked');
});
