import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
    function cli(action, input = {}, session = 'source-review') {
      const child = spawnSync(process.execPath, [join(scripts, 'kit.mjs'), action, '--stdin'], {
        cwd: root, input: JSON.stringify(input), encoding: 'utf8',
        env: { ...process.env, CODEX_KIT_CHILD: '', CODEX_THREAD_ID: session },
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
    const { execute } = await import(pathToFileURL(join(scripts, 'runner.mjs')));
    const delivery = await execute(root, taskId, 'implement', { skipReview: true }, {
      inspect: async () => ({ hostSettings: { model: 'm', effort: 'high' }, models: [{ id: 'm', efforts: ['high'] }] }),
      transport: async () => {
        renameSync(join(root, 'old.txt'), join(root, 'new.txt'));
        rmSync(join(root, 'deleted.txt'));
        rmSync(join(root, 'switch'));
        mkdirSync(join(root, 'switch'));
        write('switch/added.txt', 'added');
        if (process.platform !== 'win32') chmodSync(join(root, 'run.sh'), 0o755);
        write('test.db', 'new runtime data');
        return { model: 'm', effort: 'high', threadId: 'fixture-worker', text: JSON.stringify({
          outcome: 'completed', markdown: 'Renamed and removed files.',
          deliverables: [{ id: 'D1', status: 'completed', evidence: 'new.txt and switch/added.txt' }],
          verification: [{ description: 'Check added file', status: 'passed', evidence: 'switch/added.txt' }], unfinished: [],
        }) };
      },
    });
    cli('use', { id: taskId }, 'review-from-another-session');
    const review = cli('review-result', {}, 'review-from-another-session');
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
    assert.throws(() => cli('review-notes', { ticket: review.ticket, notesRevision: 0, markdown: 'old scope' }));
    const refreshed = cli('restart-review');
    assert.notEqual(refreshed.ticket.hash, review.ticket.hash);
    const report = cli('save-review', { ticket: refreshed.ticket, status: 'passed', markdown: 'Reviewed the original and new files.',
      checks: [{ description: 'Read renamed file', status: 'passed', evidence: source.content }], findings: [],
      coverage: refreshed.coverage.files.map(row => ({ path: row.path, status: 'reviewed', evidence: row.change + ' ' + row.path })),
      browser: { required: false, status: 'not-applicable', reason: 'Filesystem fixture', scenarios: [] } });
    assert.equal(report.status, 'passed');
    assert.equal(cli('status').resultReview, 'passed');
    writeFileSync(config, '{');
    const invalid = cli('status');
    assert.match(invalid.snapshot.error, /kit\.json/);
    assert.equal(invalid.repair.ok, false);
    assert.equal(cli('list')[0].id, taskId);
  });
}
