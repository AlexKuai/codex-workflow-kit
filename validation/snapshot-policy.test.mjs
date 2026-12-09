import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { isSnapshotExcluded, policyOf, rulesDigest, snapshot, snapshotFingerprint, snapshotPolicy } from '../.agents/skills/kit/scripts/snapshot.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'kit-scope-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function write(path, value = path) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, value);
  }
  return { root, write, configure: config => write('.codex/kit.json', JSON.stringify(config)) };
}

const names = saved => saved.entries.map(entry => entry.path);

test('default scan recognizes generated outputs beside real project files and preserves source directories', t => {
  const { root, write } = fixture(t);
  for (const path of ['dotnet/Example.CSPROJ', 'fsharp/Example.fsproj', 'basic/App.vbproj', 'rust/Cargo.toml', 'java/pom.xml',
    'dotnet/bin/temp', 'fsharp/obj/temp', 'basic/obj/temp', 'rust/target/temp', 'java/target/temp',
    'ordinary/bin/live', 'ordinary/obj/live', 'ordinary/target/live', 'directory/App.csproj/contents', 'directory/bin/live',
    'nested/.codex-workflow/file', 'build/live', 'dist/live', '.gitignore', 'ignored-source',
    'coverage/tmp', '.pytest_cache/tmp', 'reports/TestResults/tmp', '.git/worktree', '.codex-workflow/private']) write(path);
  write('.gitignore', 'ignored-source\n');
  const saved = snapshot(root);
  assert.deepEqual(saved.specificProjectOutputs, ['basic/bin', 'basic/obj', 'dotnet/bin', 'dotnet/obj', 'fsharp/bin', 'fsharp/obj', 'java/target', 'rust/target']);
  assert.deepEqual(policyOf(saved), snapshotPolicy(root));
  for (const name of ['ordinary/bin/live', 'ordinary/obj/live', 'ordinary/target/live', 'directory/bin/live',
    'nested/.codex-workflow/file', 'build/live', 'dist/live', 'ignored-source']) assert.ok(names(saved).includes(name), name);
  for (const name of ['dotnet/bin', 'fsharp/obj', 'basic/obj', 'rust/target', 'java/target', '.pytest_cache', 'coverage', 'reports/TestResults',
    '.git', '.codex-workflow']) assert.ok(!names(saved).includes(name), name);
  const before = saved.hash;
  write('java/target/new-output');
  assert.equal(snapshot(root).hash, before);
});

test('explicit directory rules replace defaults and match basename or root-relative path by type', t => {
  const { root, write, configure } = fixture(t);
  configure({ snapshot: { excludeDirectories: ['cache', 'web/local'], excludeFiles: ['test.db', 'fixtures/seed.sql'] } });
  for (const path of ['sub/cache/tmp', 'cache/tmp', 'web/local/data', 'nested/web/local/data', 'api/local/data',
    'dir/test.db', 'test.db', 'fixtures/seed.sql', 'sub/fixtures/seed.sql', 'other/seed.sql', 'multi/test.db/inventory', 'regular/cache',
    'node_modules/readme', 'project/Cargo.toml', 'project/target/data', 'sub/.git', '.codex-workflow/secret']) write(path);
  const saved = snapshot(root);
  for (const name of ['nested/web/local/data', 'api/local/data', 'sub/fixtures/seed.sql', 'other/seed.sql',
    'multi/test.db/inventory', 'regular/cache', 'node_modules/readme', 'project/target/data']) assert.ok(names(saved).includes(name), name);
  for (const name of ['sub/cache', 'cache', 'web/local', 'dir/test.db', 'test.db', 'fixtures/seed.sql', 'sub/.git', '.codex-workflow']) {
    assert.ok(!names(saved).includes(name), name);
  }
  assert.deepEqual(policyOf(saved).projectOutputs, []);
});

test('file exclusions retain adaptive rules, including when the project marker is itself excluded', t => {
  const { root, write, configure } = fixture(t);
  write('svc/Cargo.toml');
  write('svc/target/temp');
  configure({ snapshot: { excludeFiles: ['Cargo.toml'] } });
  const saved = snapshot(root);
  assert.ok(!names(saved).includes('svc/Cargo.toml'));
  assert.ok(!names(saved).includes('svc/target'));
  assert.ok(isSnapshotExcluded('svc/target/temp', 'file', policyOf(saved), saved));
  assert.ok(!isSnapshotExcluded('other/target/temp', 'file', policyOf(saved), saved));
  assert.ok(!isSnapshotExcluded('svc/target', 'file', policyOf(saved), saved));
});

test('rule and check changes invalidate the snapshot even with identical scanned entries', t => {
  const { root, configure } = fixture(t);
  const base = { excludeDirectories: ['.codex'], excludeFiles: ['a', 'b'] };
  configure({ snapshot: base });
  const initial = snapshot(root);
  configure({ snapshot: { ...base, excludeFiles: ['b', 'a', 'a'] } });
  assert.equal(snapshot(root).hash, initial.hash);
  configure({ snapshot: { ...base, excludeFiles: ['a', 'c'] } });
  const after = snapshot(root);
  assert.deepEqual(after.entries, initial.entries);
  assert.notEqual(after.hash, initial.hash);
  assert.notEqual(rulesDigest(after), rulesDigest(initial));
  configure({ snapshot: base, checks: [{ name: 'unit', command: ['node', 'unit.mjs'] }] });
  const checked = snapshot(root);
  assert.deepEqual(checked.entries, initial.entries);
  assert.equal(rulesDigest(checked), rulesDigest(initial));
  assert.notEqual(checked.hash, initial.hash);
  assert.notEqual(checked.checksHash, initial.checksHash);
});

test('invalid paths and settings identify the project configuration field and block a capture', t => {
  const { root, configure } = fixture(t);
  for (const key of ['excludeFiles', 'excludeDirectories']) {
    for (const bad of ['../x', '/abs', 'a//b', 'a/./b', 'x/', 'a\\b', '*.db', '[abc]', 'a?b', 'C:/temp', 'a\0b', '', '  ', null]) {
      configure({ snapshot: { [key]: [bad] } });
      assert.throws(() => snapshot(root), new RegExp('kit\\.json.*snapshot\\.' + key));
    }
    for (const bad of ['str', null, {}]) {
      configure({ snapshot: { [key]: bad } });
      assert.throws(() => snapshotPolicy(root), new RegExp('kit\\.json.*snapshot\\.' + key));
    }
  }
  for (const bad of [false, null, [], { excludeDir: [] }]) {
    configure({ snapshot: bad });
    assert.throws(() => snapshotPolicy(root), /kit\.json.*snapshot/u);
  }
});

test('fingerprints validate the complete historical scope and preserve authentic legacy entries-only hashes', t => {
  const { root, write } = fixture(t);
  write('source.js');
  const saved = snapshot(root);
  const changed = { ...saved, excludedFiles: ['source.js'], ...policyOf(saved) };
  assert.throws(() => snapshotFingerprint(changed), /规则/u);
  assert.notEqual(snapshotFingerprint({ ...saved, specificProjectOutputs: ['unexpected'] }), saved.hash);
  assert.equal(snapshotFingerprint({ ...saved, backup: { files: [] } }), saved.hash);
  const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const legacy = { excludedDirectories: ['/.codex-workflow', '.git', 'node_modules', '.venv', '__pycache__', '.playwright-mcp'],
    entries: saved.entries, hash: sha(saved.entries) };
  assert.equal(snapshotFingerprint(legacy), legacy.hash);
  assert.equal(rulesDigest(legacy), sha(legacy.excludedDirectories));
  assert.notEqual(rulesDigest(saved), rulesDigest(legacy));
  assert.throws(() => snapshotFingerprint({ ...legacy, excludedDirectories: ['.git'] }), /规则/u);
  assert.throws(() => snapshotFingerprint({ entries: legacy.entries, ...policyOf(saved) }), /目录/u);
});

test('changing excluded configuration during a capture prevents publishing its snapshot and backups', t => {
  const { root, write, configure } = fixture(t);
  const config = { snapshot: { excludeDirectories: ['.codex'] } };
  configure(config);
  write('readme.md', 'before');
  assert.throws(() => snapshot(root, { backup: {
    maxFileBytes: 1024,
    capture: () => configure({ ...config, checks: [{ name: 'test', command: ['npm', 'test'] }] }),
    finish: () => assert.fail('backups require a stable capture'),
  } }), /changed during snapshot/u);
});
