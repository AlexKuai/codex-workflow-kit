import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { execute } from '../.agents/skills/kit/scripts/runner.mjs';
import { createTask, savePlan, beginReview, saveReview, updateTask, readTask } from '../.agents/skills/kit/scripts/store.mjs';

const settings = { model: 'test-model', effort: 'high' };
const inspect = async () => ({ hostSettings: settings, models: [{ id: settings.model, efforts: ['high'] }] });

function workspace(t, count) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'kit-launch-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = createTask(root, 'Review project files', 'snapshot-test');
  for (let i = 0; i < count; i++) fs.writeFileSync(join(root, i + '.txt'), Buffer.alloc(8192, i % 256));
  savePlan(root, id, { markdown: 'Review files', contract: {
    kind: 'modify', deliverables: [{ id: 'D1', description: 'Review files' }],
    allowedChanges: ['*.txt'], excludedChanges: [], acceptanceCriteria: ['contents reviewed'],
  } });
  return { root, id };
}

for (const action of ['implement', 'fix']) {
  test(action + ' reads each project file twice before dispatch', async t => {
    const count = 256;
    const { root, id } = workspace(t, count);
    const kind = action === 'fix' ? 'result' : 'plan';
    if (kind === 'result') updateTask(root, id, s => { s.delivery = { id: 'prior', planVersion: 1 }; });
    const findings = kind === 'result'
      ? [{ id: 'R1', kind: 'defect', blocking: true, description: 'Wrong contents', evidence: '0.txt' }] : [];
    saveReview(root, id, kind, beginReview(root, id, kind), { markdown: 'Reviewed files', findings });
    const reads = new Map();
    const open = fs.openSync;
    t.mock.method(fs, 'openSync', function (file, ...args) {
      if (typeof file === 'string' && file.startsWith(root) && /[\\/]\d+\.txt$/.test(file)) {
        reads.set(file, (reads.get(file) ?? 0) + 1);
      }
      return open.call(this, file, ...args);
    });
    const start = performance.now();
    const transport = async () => {
      assert.equal(reads.size, count);
      assert.deepEqual([...new Set(reads.values())], [2]);
      t.diagnostic(count + ' files, 2 scans, ' + Math.round(performance.now() - start) + ' ms before child transport');
      throw Error('end of scan measurement');
    };
    await assert.rejects(execute(root, id, action, {}, { inspect, transport }), /end of scan measurement/);
  });
}

test('workspace changes between the baseline and final claim block dispatch', async t => {
  const { root, id } = workspace(t, 1);
  let dispatched = false;
  await assert.rejects(execute(root, id, 'implement', { skipReview: true }, {
    inspect: async () => {
      fs.writeFileSync(join(root, '0.txt'), 'changed after preflight');
      return inspect();
    },
    transport: async () => { dispatched = true; },
  }), /Workspace changed/);
  assert.equal(dispatched, false);
  assert.equal(readTask(root, id).run, null);
});
