import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { codeReview, engineeringChecks, reviewerFixture, textReview } from './fixtures/reviewer.mjs';

for (const git of [false, true]) {
  test('installed snapshot review and original source lookup with Git=' + git, async t => {
    const root = mkdtempSync(join(tmpdir(), 'kit snapshot install '));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    if (git) assert.equal(spawnSync('git', ['init', '--quiet', root]).status, 0);
    cpSync(fileURLToPath(new URL('../.agents/skills/', import.meta.url)), join(root, '.agents', 'skills'), { recursive: true });
    const scripts = join(root, '.agents', 'skills', 'kit', 'scripts');
    const config = join(root, '.codex', 'kit.json');
    mkdirSync(join(root, '.codex'));
    writeFileSync(config, JSON.stringify({ snapshot: { excludeFiles: ['test.db'] } }));
    const reviewer = reviewerFixture(t, root);
    function cli(action, input = {}, session = reviewer.id) {
      const child = spawnSync(process.execPath, [join(scripts, 'kit.mjs'), action, '--stdin'], {
        cwd: root, input: JSON.stringify(input), encoding: 'utf8',
        env: { ...process.env, ...reviewer.env, CODEX_THREAD_ID: session },
      });
      if (child.status !== 0) throw Error(child.error?.message || child.stderr || child.stdout);
      return JSON.parse(child.stdout);
    }
    const settings = cli('status').snapshot;
    assert.deepEqual(settings.excludeFiles, ['test.db']);
    assert.ok(!existsSync(join(root, '.codex-workflow')));
    const write = (name, content) => writeFileSync(join(root, name), content);
    const original = '未提交的原文\r\n';
    write('old.txt', original);
    write('deleted.txt', 'deleted');
    write('switch', 'ordinary file');
    write('run.sh', 'echo ok\n');
    chmodSync(join(root, 'run.sh'), 0o644);
    write('test.db', 'old runtime data');
    const created = cli('new', { requestId: 'reorganize-fixtures', requirement: 'Reorganize the project fixtures' });
    const { taskId, draftId, baseVersion, draftRevision } = created.draft;
    cli('save-plan', { taskId, draftId, baseVersion, draftRevision, markdown: 'Rename old.txt, remove deleted.txt, replace switch and update run.sh.',
      contract: { kind: 'modify', deliverables: [{ id: 'D1', description: 'Reorganized fixture' }],
        allowedChanges: ['Fixture files'], excludedChanges: [], acceptanceCriteria: ['All changes can be inspected'] } });
    const start = cli('implement', { skipReview: true });
    renameSync(join(root, 'old.txt'), join(root, 'new.txt'));
    rmSync(join(root, 'deleted.txt'));
    rmSync(join(root, 'switch'));
    mkdirSync(join(root, 'switch'));
    write('switch/added.txt', 'added');
    if (process.platform !== 'win32') chmodSync(join(root, 'run.sh'), 0o755);
    write('test.db', 'new runtime data');
    const delivery = cli('finish-write', { runId: start.runId, report: { outcome: 'completed', markdown: 'Renamed and removed files.',
      deliverables: [{ id: 'D1', status: 'completed', evidence: 'new.txt and switch/added.txt' }],
      verification: [{ description: 'Check added file', status: 'passed', evidence: 'switch/added.txt' }], unfinished: [] } });
    reviewer.reply(textReview());
    const review = cli('review-result');
    const changes = Object.fromEntries(review.coverage.files.map(row => [row.path, row.change]));
    assert.deepEqual(changes, { 'deleted.txt': 'deleted', 'new.txt': 'added', 'old.txt': 'deleted',
      switch: 'type-changed', 'switch/added.txt': 'added', ...(process.platform === 'win32' ? {} : { 'run.sh': 'permissions-changed' }) });
    const source = cli('read-backup', { snapshotFile: delivery.beforeFile, path: 'old.txt' });
    assert.equal(source.content, original);
    assert.throws(() => cli('read-backup', { snapshotFile: delivery.beforeFile, path: 'test.db' }));
    assert.equal(readFileSync(join(root, '.codex-workflow', '.gitignore'), 'utf8').trim(), '*');
    if (git) {
      assert.equal(spawnSync('git', ['-C', root, 'check-ignore', '-q', '.codex-workflow/tasks/' + taskId + '/state.json']).status, 0);
    }
    writeFileSync(config, JSON.stringify({ snapshot: { excludeFiles: ['test.db', 'log.txt'] } }));
    assert.equal(cli('status').resultReview, 'stale');
    const rows = [...review.coverage.files, { path: '.codex/kit.json', change: 'modified' }].map(row => {
      const code = ['.codex/kit.json', 'run.sh'].includes(row.path);
      const evidence = code ? readFileSync(join(root, row.path), 'utf8').trim() : row.change + ' ' + row.path;
      return { path: row.path, fileRole: code ? 'code' : 'non-code', status: 'reviewed', evidence };
    });
    const refreshed = codeReview(rows, engineeringChecks({
      passed: {
        '模块与接口': 'kit.json changes the snapshot.excludeFiles input to the installed CLI.',
        '方案与取舍': 'The existing excludeFiles setting expresses both exact exclusions.',
        '架构一致性': 'The policy remains in the project configuration file.',
        '数据与状态': 'Updating the policy invalidated the prior result review.',
        '可维护性': 'The exclusion list contains two distinct file names.',
        '兼容与迁移': 'The old test.db exclusion remains present after adding log.txt.',
        '安全': 'test.db remains outside the snapshot and cannot be read through read-backup.',
        '稳定性': 'The review can resume against the changed scan scope.',
        '可观测性': 'status reports the review as stale after the policy change.',
        '测试计划': 'Compared changed paths and retrieved the original text with read-backup.',
        '发布、风险与回滚': 'Remove log.txt from excludeFiles to restore the previous scan policy.',
      },
      'not-applicable': {
        '可扩展性': 'This project only adds an entry to the existing list.',
        '性能与容量': 'The fixture has two exact exclusions and no performance budget.',
      },
    }));
    refreshed.checks.push({ description: '原始需求逐项核对', status: 'passed',
      evidence: 'D1 covers fixture reorganization. The before and after snapshots show the planned file changes.' });
    reviewer.reply(refreshed);
    const report = cli('review-result');
    assert.notEqual(report.hash, review.hash);
    assert.equal(report.status, 'passed');
    assert.equal(cli('status').resultReview, 'passed');
    writeFileSync(config, '{');
    const invalid = cli('status');
    assert.match(invalid.snapshot.error, /kit\.json/);
    assert.equal(invalid.repair.ok, false);
    assert.equal(cli('list')[0].id, taskId);
  });
}
