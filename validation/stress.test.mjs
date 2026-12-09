import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const runner = fileURLToPath(new URL('stress.mjs', import.meta.url));

function invoke(script, args, summary) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  delete env.GITHUB_STEP_SUMMARY;
  if (summary) env.GITHUB_STEP_SUMMARY = summary;
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', windowsHide: true, env });
}

test('stress rejects unknown scenarios and invalid repeat counts before spawning tests', () => {
  for (const args of [['unknown'], ['../store.test.mjs::'], ['store.test.mjs::['], ['all', '0'], ['all', '1.5'], ['all', '1', 'extra']]) {
    const result = invoke(runner, args);
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /Usage/);
  }
});

test('stress runs the selected assertion and reports each round if its test name disappears', t => {
  const dir = mkdtempSync(join(tmpdir(), 'kit-stress-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const summary = join(dir, 'summary.md');
  const passed = invoke(runner, ['launch-drift', '1'], summary);
  assert.equal(passed.status, 0, passed.stderr);
  assert.match(readFileSync(summary, 'utf8'), /launch-drift: 1\/1 passed/);
  assert.doesNotMatch(passed.stdout, /writer-race|lock-wait/);

  const isolated = join(dir, 'stress.mjs');
  copyFileSync(runner, isolated);
  writeFileSync(join(dir, 'launch-snapshot.test.mjs'), "import test from 'node:test';\ntest('renamed', () => {});\n");
  const missing = invoke(isolated, ['launch-drift', '2'], summary);
  assert.equal(missing.status, 1, missing.stderr);
  assert.match(missing.stderr, /launch-drift \| round 1\/2 \| validation\/launch-snapshot\.test\.mjs/);
  assert.match(missing.stderr, /launch-drift \| round 2\/2/);
  assert.match(readFileSync(summary, 'utf8'), /launch-drift: 0\/2 passed; failed rounds: 1, 2/);
  const custom = invoke(isolated, ['validation/launch-snapshot.test.mjs::renamed;launch-snapshot.test.mjs::', '1']);
  assert.equal(custom.status, 0, custom.stderr);
  assert.equal(custom.stdout.match(/1\/1 passed/g)?.length, 2);
});
