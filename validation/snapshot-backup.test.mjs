import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareTaskSnapshot, readSnapshotBackup, textBackupMaxBytes, newBackupMaxBytes } from '../.agents/skills/kit/scripts/snapshot-backup.mjs';
import { createTask, readTask, savePlan, snapshot, statusGates, taskDir } from '../.agents/skills/kit/scripts/store.mjs';
import { execute, reconcile } from '../.agents/skills/kit/scripts/runner.mjs';

function workspace(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'kit-backup-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = createTask(root, 'Edit a note', 'backup-tests');
  const dir = taskDir(root, id);
  return { root, id, dir, folder: path.join(dir, 'objects'), write: (name, bytes) => fs.writeFileSync(path.join(root, name), bytes) };
}

test('a stable second scan backs up only files and bytes from the successful attempt', t => {
  const { root, id, folder, write } = workspace(t);
  write('a.txt', 'old');
  write('seed.txt', 'seed');
  const open = fs.openSync;
  let scans = 0;
  t.mock.method(fs, 'openSync', function (file, ...args) {
    if (file === path.join(root, 'seed.txt') && ++scans === 1) {
      fs.unlinkSync(path.join(root, 'a.txt'));
      write('example.txt', 'example');
    }
    return open.call(this, file, ...args);
  });
  const saved = prepareTaskSnapshot(root, id).publish();
  assert.equal(scans, 2);
  assert.deepEqual(saved.backup.files.map(entry => entry.path), ['example.txt', 'seed.txt']);
  assert.equal(saved.backup.newBytes, 11);
  assert.equal(fs.readdirSync(folder).length, 2);
  assert.equal(saved.hash, snapshot(root).hash);
});

test('a workspace changing on both attempts leaves no published backups', t => {
  const { root, id, folder, write } = workspace(t);
  write('seed.txt', 'stable');
  const open = fs.openSync;
  let scans = 0;
  t.mock.method(fs, 'openSync', function (file, ...args) {
    if (file === path.join(root, 'seed.txt')) write('new-' + (++scans), 'created');
    return open.call(this, file, ...args);
  });
  assert.throws(() => prepareTaskSnapshot(root, id), /changed during snapshot/);
  assert.equal(scans, 2);
  assert.equal(fs.existsSync(folder), false);
});

test('pure snapshots, status and abandoned preflight create no objects; publication deduplicates by content', t => {
  const { root, id, folder, write } = workspace(t);
  write('one.txt', '你好\n');
  write('two.txt', '你好\n');
  write('empty', '');
  write('binary', Buffer.from([65, 0, 66]));
  write('invalid', Buffer.from([0xc3, 0x28]));
  write('large', Buffer.alloc(textBackupMaxBytes + 1, 'X'));
  const plain = snapshot(root);
  statusGates(root, id);
  assert.equal(plain.backup, undefined);
  const prepared = prepareTaskSnapshot(root, id);
  assert.equal(prepared.workspace.hash, plain.hash);
  assert.equal(fs.existsSync(folder), false);
  const saved = prepared.publish();
  assert.equal(saved.backup.newBytes, Buffer.byteLength('你好\n'));
  assert.equal(fs.readdirSync(folder).length, 2);
  const reasons = saved.backup.files.filter(f => f.reason).map(f => [f.path, f.reason]);
  assert.deepEqual(reasons, [['binary', 'binary'], ['invalid', 'binary'], ['large', 'file-size-limit']]);
  const ignore = path.join(root, '.codex-workflow', '.gitignore');
  fs.unlinkSync(ignore);
  write('new', 'new bytes');
  assert.equal(prepareTaskSnapshot(root, id).publish().backup.newBytes, 9);
  assert.ok(fs.readFileSync(ignore, 'utf8').includes('*'));
  assert.equal(prepareTaskSnapshot(root, id).publish().backup.newBytes, 0);
  const hash = saved.backup.files.find(f => f.path === 'one.txt').hash;
  fs.writeFileSync(path.join(folder, hash), Buffer.alloc(Buffer.byteLength('你好\n'), 'x'));
  assert.throws(() => prepareTaskSnapshot(root, id), /corrupt/i);
});

test('the 32 MiB budget counts only unique new text through the inclusive 1 MiB boundary', t => {
  const { root, id, folder, write } = workspace(t);
  const bytes = Buffer.alloc(textBackupMaxBytes, 'x');
  for (let i = 0; i <= 32; i++) {
    const name = String(i).padStart(2, '0');
    bytes.write(name);
    write(name, bytes);
    if (i === 0) write('duplicate', bytes);
  }
  const first = prepareTaskSnapshot(root, id).publish().backup;
  assert.equal(first.newBytes, newBackupMaxBytes);
  assert.equal(first.files.find(f => f.path === '32').reason, 'snapshot-budget');
  assert.equal(first.files.find(f => f.path === 'duplicate').reason, undefined);
  assert.equal(fs.readdirSync(folder).length, 32);
  const second = prepareTaskSnapshot(root, id).publish().backup;
  assert.equal(second.newBytes, textBackupMaxBytes);
  assert.equal(second.files.some(f => f.reason), false);
});

const model = { model: 'm', effort: 'low' };
const inspect = async () => ({ hostSettings: model, models: [{ id: 'm', efforts: ['low'] }] });
const report = JSON.stringify({ outcome: 'completed', markdown: 'Edited the note', unfinished: [],
  deliverables: [{ id: 'D1', status: 'completed', evidence: 'old.txt removed and note.txt written' }],
  verification: [{ description: 'read note', status: 'passed', evidence: 'checked note.txt' }] });

for (const interrupted of [false, true]) {
  test('task-bound read returns the verified before and after text for ' + (interrupted ? 'reconciliation' : 'completion'), async t => {
    const { root, id, dir, folder, write } = workspace(t);
    const text = '\ufeff你好\r\n', hash = createHash('sha256').update(text).digest('hex');
    write('old.txt', text);
    savePlan(root, id, { markdown: 'Edit the note', contract: { kind: 'modify',
      deliverables: [{ id: 'D1', description: 'Edit the note' }], allowedChanges: ['*.txt'],
      excludedChanges: [], acceptanceCriteria: ['note.txt written'] } });
    const transport = async options => {
      const beforeFile = readTask(root, id).run.beforeFile;
      assert.equal(readSnapshotBackup(root, id, { snapshotFile: beforeFile, path: 'old.txt' }).content, text);
      await options.onThread('child', model);
      options.onTurnSending();
      options.onTurnAcknowledged('turn');
      fs.unlinkSync(path.join(root, 'old.txt'));
      write('note.txt', 'changed');
      if (interrupted) throw Error('interrupted child');
      return { threadId: 'child', ...model, text: report };
    };
    let delivery;
    const run = execute(root, id, 'implement', { skipReview: true }, { inspect, transport });
    if (interrupted) {
      await assert.rejects(run, /interrupted child/);
      ({ delivery } = await reconcile(root, id, { readTurn: async () => ({ turnId: 'turn', status: 'completed', text: report }) }));
    } else delivery = await run;
    const before = readSnapshotBackup(root, id, { path: 'old.txt', hash });
    assert.equal(before.content, text);
    assert.equal(before.snapshotFile, delivery.beforeFile);
    assert.equal(readSnapshotBackup(root, id, { snapshotFile: delivery.afterFile, path: 'note.txt' }).content, 'changed');
    for (const query of [
      { path: 'old.txt', hash: '0'.repeat(64) }, { path: 'note.txt', hash },
      { snapshotFile: '../state.json', path: 'old.txt' }, { snapshotFile: delivery.beforeFile, path: '../old.txt' },
    ]) assert.throws(() => readSnapshotBackup(root, id, query));
    const other = createTask(root, 'Other task', 'different');
    assert.throws(() => readSnapshotBackup(root, other, { path: 'old.txt', hash }), /No text backup/);
    fs.linkSync(path.join(folder, hash), path.join(dir, 'hard-link'));
    assert.throws(() => readSnapshotBackup(root, id, { path: 'old.txt', hash }), /Unsafe/);
    fs.unlinkSync(path.join(dir, 'hard-link'));
    fs.writeFileSync(path.join(folder, hash), Buffer.alloc(Buffer.byteLength(text), 'x'));
    assert.throws(() => readSnapshotBackup(root, id, { path: 'old.txt', hash }), /corrupt/i);
  });
}
