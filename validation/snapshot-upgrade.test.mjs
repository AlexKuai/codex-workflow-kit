import { engineeringChecks } from './fixtures/reviewer.mjs';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { prepareTaskSnapshot, readSnapshotBackup } from '../.agents/skills/kit/scripts/snapshot-backup.mjs';
import { beginReview, createTask, gate, readTask, resultPlanningAdvice, savePlan, saveReview,
  snapshot, statusGates, taskDir, updateTask } from '../.agents/skills/kit/scripts/store.mjs';

const legacyDirs = ['/.codex-workflow', '.git', 'node_modules', '.venv', '__pycache__', '.playwright-mcp'];
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clear = { markdown: 'Inspected the delivered files', findings: [], status: 'passed' };
const reviewed = path => ({ path, status: 'reviewed',
  fileRole: ['Service.csproj', '.codex/kit.json'].includes(path) ? 'code' : 'non-code',
  evidence: 'Inspected the current file and delivery records.' });

function fixture(t, { legacy = false, backup = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-upgrade-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = createTask(root, 'Inspect the delivery', 'upgrade');
  const dir = taskDir(root, id);
  savePlan(root, id, { markdown: 'Inspect project files', contract: { kind: 'modify',
    deliverables: [{ id: 'D1', description: 'Change project files' }],
    allowedChanges: ['files'], excludedChanges: [], acceptanceCriteria: ['files reviewed'] } });
  function capture() {
    if (backup) return prepareTaskSnapshot(root, id).publish();
    const saved = snapshot(root);
    if (!legacy) return saved;
    return { hash: digest(saved.entries), entries: saved.entries, excludedDirectories: [...legacyDirs] };
  }
  function deliver(change) {
    const before = capture();
    change();
    const after = capture();
    const run = randomUUID();
    const delivery = { id: run, planVersion: 1, action: 'implement', beforeHash: before.hash, afterHash: after.hash,
      beforeFile: run + '.before.json', afterFile: run + '-' + randomUUID() + '.after.json' };
    fs.writeFileSync(path.join(dir, delivery.beforeFile), JSON.stringify(before));
    fs.writeFileSync(path.join(dir, delivery.afterFile), JSON.stringify(after));
    updateTask(root, id, state => { state.delivery = delivery; });
    return { delivery, after };
  }
  function policy(excludeFiles) {
    fs.mkdirSync(path.join(root, '.codex'), { recursive: true });
    fs.writeFileSync(path.join(root, '.codex', 'kit.json'), JSON.stringify({ snapshot: { excludeFiles } }));
  }
  const draft = (refresh = false) => beginReview(root, id, 'result', { draft: true, returnDraft: true, refresh });
  const save = current => {
    const coverage = current.coverage.files.map(row => reviewed(row.path));
    // The mixed-project fixture adds an empty project marker and opens an existing snapshot exclusion.
    const checks = coverage.some(row => row.fileRole === 'code') ? engineeringChecks({
      passed: {
        '模块与接口': 'The marker selects project outputs and kit.json configures snapshot exclusions.',
        '方案与取舍': 'Uses the existing project marker and snapshot policy.',
        '架构一致性': 'No snapshot reader or other production module was replaced.',
        '数据与状态': 'The prior snapshot remains readable after changing the scan rules.',
        '可维护性': 'The project file is empty and the exclusion list is explicit.',
        '兼容与迁移': 'The new scope records newly visible files and preserves the old baseline.',
        '稳定性': 'Leaving the scan scope does not turn generated.txt into a deletion.',
        '可观测性': 'The current draft reports the newly included path and the output directory.',
        '测试计划': 'Check the new path and the bin exclusion in the issued review inventory.',
        '发布、风险与回滚': 'Restore the prior rule and remove the project marker to restore the original scope.',
      },
      'not-applicable': {
        '可扩展性': 'No extension points change.',
        '安全': 'This fixture contains public synthetic text and has no permission boundary.',
        '性能与容量': 'No change to the scanner algorithm and no throughput target.',
      },
    }) : [];
    return saveReview(root, id, 'result', current.ticket, { ...clear, coverage, checks });
  };
  return { root, id, dir, deliver, policy, draft, save, advice: () => resultPlanningAdvice(root, readTask(root, id)) };
}

test('a genuine legacy inventory and review stay readable and require one fresh review after upgrade', t => {
  const { root, id, dir, deliver, draft, save, advice } = fixture(t, { legacy: true });
  const { delivery, after } = deliver(() => fs.writeFileSync(path.join(root, 'source.txt'), 'one'));
  const previous = save(draft());
  fs.writeFileSync(path.join(dir, previous.snapshotFile), JSON.stringify(after));
  updateTask(root, id, state => {
    state.resultReview.hash = after.hash;
    state.resultReview.rulesHash = digest(legacyDirs);
    delete state.resultReview.coverage.rules;
    delete state.resultReview.coverage.ruleChanges;
  });
  assert.equal(advice().status, 'stale');
  assert.equal(advice().recommended, 'review');
  assert.match(gate(root, id, 'fix').reason, /扫描规则/u);

  updateTask(root, id, state => { state.resultReview.rulesHash = 'invalid'; });
  assert.equal(advice().status, 'invalid');
  updateTask(root, id, state => { state.resultReview.rulesHash = digest(legacyDirs); });
  const fresh = draft();
  assert.deepEqual(fresh.coverage.issues, []);
  assert.equal(fresh.coverage.files[0].status, 'unread');
  assert.ok(fresh.coverage.ruleChanges.some(change => change.deliveryId === delivery.id && change.stage === 'workspace'));
  const saved = save(fresh);
  assert.equal(saved.status, 'passed');
  assert.match(saved.markdown, /扫描范围变化/u);
  assert.equal(advice().status, 'current');

  const corrupt = { ...after, excludedDirectories: ['.git'] };
  fs.writeFileSync(path.join(dir, delivery.afterFile), JSON.stringify(corrupt));
  const broken = draft();
  assert.match(broken.coverage.issues.join(' '), /旧快照/u);
  assert.equal(save(broken).status, 'incomplete');
});

test('a rules-only edit invalidates the ticket and previous evidence even with identical scanned files', t => {
  const { root, id, policy, deliver, draft, save, advice } = fixture(t);
  policy(['kit.json']);
  deliver(() => fs.writeFileSync(path.join(root, 'source.txt'), 'one'));
  const first = save(draft());
  assert.equal(first.status, 'passed');
  const pending = draft();
  policy(['kit.json', 'absent.txt']);
  assert.match(advice().note, /restart-review/u);
  assert.throws(() => save(pending), /restart-review/u);
  const fresh = draft(true);
  assert.notEqual(fresh.ticket.hash, pending.ticket.hash);
  assert.deepEqual(fresh.coverage.rules.excludeFiles, ['absent.txt', 'kit.json']);
  assert.deepEqual(fresh.coverage.files.map(row => [row.path, row.status]), [['source.txt', 'unread']]);
  assert.equal(save(fresh).status, 'passed');
  assert.deepEqual(statusGates(root, id).specificProjectOutputs, []);
  assert.equal(advice().status, 'current');
});

test('review describes newly included paths and does not invent deletions when an output directory leaves scope', t => {
  const { root, policy, deliver, draft, save } = fixture(t);
  policy(['newly-visible.txt']);
  fs.mkdirSync(path.join(root, 'bin'));
  fs.writeFileSync(path.join(root, 'bin', 'generated.txt'), 'existing');
  fs.writeFileSync(path.join(root, 'newly-visible.txt'), 'existing');
  deliver(() => {
    fs.writeFileSync(path.join(root, 'Service.csproj'), '<Project/>');
    policy([]);
  });
  const current = draft();
  assert.equal(current.coverage.files.find(row => row.path === 'newly-visible.txt').change, 'newly-included');
  assert.ok(!current.coverage.files.some(row => row.path === 'bin/generated.txt'));
  assert.ok(current.coverage.rules.specificProjectOutputs.includes('bin'));
  assert.equal(save(current).status, 'passed');
});

test('file review links identify the exact snapshot for each archived side of a modified or deleted file', t => {
  const { root, id, deliver, draft, save } = fixture(t, { backup: true });
  fs.writeFileSync(path.join(root, 'edit.txt'), 'first');
  fs.writeFileSync(path.join(root, 'gone.txt'), 'gone');
  const { delivery } = deliver(() => {
    fs.writeFileSync(path.join(root, 'edit.txt'), 'second');
    fs.unlinkSync(path.join(root, 'gone.txt'));
  });
  const current = draft();
  const [edit, gone] = current.coverage.files;
  assert.equal(edit.beforeBackup.snapshotFile, delivery.beforeFile);
  assert.equal(edit.afterBackup.snapshotFile, delivery.afterFile);
  assert.equal(readSnapshotBackup(root, id, edit.beforeBackup).content, 'first');
  assert.equal(readSnapshotBackup(root, id, edit.afterBackup).content, 'second');
  assert.equal(readSnapshotBackup(root, id, gone.beforeBackup).content, 'gone');
  assert.equal(gone.afterBackup, undefined);
  assert.match(save(current).markdown, /变更前原文.*"snapshotFile"/u);
});
