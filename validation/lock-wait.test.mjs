import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTask, readTask, recoverStateLock, taskDir, updateTask } from '../.agents/skills/kit/scripts/store.mjs';

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'kit-lock-wait-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { root, id: createTask(root, 'Exercise the state lock', 'lock-host') };
}

test('the next edit retires a dead short lock and reads the last committed revision', t => {
  const { root, id } = workspace(t);
  const moduleUrl = new URL('../.agents/skills/kit/scripts/store.mjs', import.meta.url).href;
  const script = `import { updateTask } from ${JSON.stringify(moduleUrl)};
    updateTask(process.argv[1], process.argv[2], state => { state.title = 'lost'; process.exit(72); });`;
  assert.equal(spawnSync(process.execPath, ['--input-type=module', '-e', script, root, id]).status, 72);
  updateTask(root, id, state => { assert.equal(state.revision, 0); state.title = 'resumed'; });
  assert.equal(readTask(root, id).title, 'resumed');
  assert.equal(readTask(root, id).revision, 1);
  assert.equal(readdirSync(taskDir(root, id)).filter(name => name.startsWith('retired-')).length, 1);
});

test('a changed owner record cannot be retired using an earlier process check', t => {
  const { root, id } = workspace(t);
  const dir = taskDir(root, id), slot = join(dir, 'state.lock');
  mkdirSync(slot);
  const owner = { taskId: id, token: randomUUID(), host: hostname(), pid: process.pid + 1 };
  writeFileSync(join(slot, 'owner.json'), JSON.stringify(owner));
  t.mock.method(process, 'kill', () => {
    writeFileSync(join(slot, 'owner.json'), JSON.stringify({ ...owner, pid: process.pid }));
    throw Object.assign(Error('exited'), { code: 'ESRCH' });
  });
  assert.equal(recoverStateLock(root, id).recovered, false);
  assert.equal(existsSync(join(dir, 'retired-' + owner.token)), false);
});

test('retiring another task’s abandoned transition lock preserves its recorded writing run', t => {
  const { root, id } = workspace(t);
  const next = createTask(root, 'Another edit', 'other-host');
  updateTask(root, id, state => { state.run = { id: randomUUID(), action: 'implement' }; });
  const dir = join(root, '.codex-workflow'), slot = join(dir, 'state.lock');
  mkdirSync(slot);
  const exited = spawnSync(process.execPath, ['-e', '']);
  assert.equal(exited.status, 0);
  const owner = { token: randomUUID(), taskId: id, pid: exited.pid, host: hostname() };
  writeFileSync(join(slot, 'owner.json'), JSON.stringify(owner));
  assert.throws(() => updateTask(root, next, state => { state.run = { id: randomUUID(), action: 'fix' }; }),
    /Workspace has a writing run/);
  assert.equal(existsSync(join(dir, 'retired-' + owner.token)), true);
  assert.equal(readTask(root, next).run, null);
  assert.equal(readTask(root, id).run.action, 'implement');
});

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
