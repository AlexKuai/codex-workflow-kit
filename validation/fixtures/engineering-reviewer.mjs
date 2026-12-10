import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { reviewIndex, reviewText } from './review-input.mjs';

// Deterministic reviewer for the copied-Kit formatter scenario. This runs in
// the exec fixture child, with the sample project as its working directory.
export function reviewFormatter(prompt, observed, root = process.cwd()) {
  const read = path => readFileSync(join(root, path), 'utf8');
  const caller = readdirSync(root).filter(path => path.endsWith('.mjs'))
    .find(path => read(path).includes("format('Ada')"));
  assert.ok(caller, 'expected to find the pre-existing positional caller');
  const callerLine = read(caller).split('\n').findIndex(line => line.includes("format('Ada')")) + 1;
  const location = `${caller}:${callerLine} calls format('Ada')`;
  if (prompt && !reviewIndex(prompt).sections.includes('delivery')) {
    const plan = reviewText(prompt, 'plan.body');
    const findings = plan.includes('format({ value, upper })') ? [{
      id: 'F1', kind: 'defect', severity: 'medium', blocking: true, evidence: location,
      blockingBasis: [{ requirement: 'preserve old callers', failureScenario: location,
        closesWhen: 'The existing positional invocation remains supported.' }],
      description: 'An object-only argument would break the existing positional caller. Add an optional second argument.',
    }] : [];
    return { status: findings.length ? 'changes-requested' : 'passed', markdown: location, findings };
  }

  const source = read('format.mjs'), test = read('format.test.mjs'), guide = read('guide.md');
  const rerun = spawnSync(process.execPath, ['--test', 'format.test.mjs'], { cwd: root, encoding: 'utf8', env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'NODE_TEST_CONTEXT')) });
  observed({ type: 'command_execution', id: 'test', command: 'node --test format.test.mjs', exit_code: rerun.status,
    status: rerun.status === 0 ? 'completed' : 'failed', aggregated_output: rerun.stdout });
  assert.equal(rerun.status, 0, rerun.stderr || rerun.stdout);
  assert.match(rerun.stdout, /preserves the caller and uppercases on request/);
  const checks = [
    ['模块与接口', 'passed', location],
    ['方案与取舍', 'passed', 'format.mjs adds one option to the existing function.'],
    ['架构一致性', 'passed', 'The formatter stays in format.mjs with no new imports.'],
    ['数据与状态', 'not-applicable', 'format.mjs returns a string and stores no state.'],
    ['可维护性', 'passed', 'Both paths reuse the same String(value) conversion.'],
    ['可扩展性', 'passed', 'The options object accepts the upper flag.'],
    ['兼容与迁移', 'passed', location + ' and the test checks the original output.'],
    ['安全', 'passed', 'format.mjs performs string conversion without I/O or new dependencies.'],
    ['稳定性', 'passed', 'format.test.mjs checks zero still formats as "0".'],
    ['可观测性', 'not-applicable', 'The synchronous formatting helper has no service or logging boundary.'],
    ['性能与容量', 'passed', 'One conversion and at most one uppercase pass over the input.'],
    ['测试计划', 'passed', `node --test format.test.mjs exited ${rerun.status}: preserves the caller and uppercases on request`],
    ['发布、风险与回滚', 'passed', 'No migration required. Revert the formatter, test and guide together.'],
  ].map(([description, status, evidence]) => ({ description, status, evidence }));
  const findings = guide.includes("format('Ada', { upper: true })") ? [] : [{
    id: 'R1', kind: 'defect', severity: 'medium', blocking: true,
    paths: ['guide.md'], description: 'Show the upper option in the guide example.', evidence: 'guide.md:1 ' + guide.trim(),
  }];
  if (!findings.length) checks.push({ description: '复核 R1', status: 'passed', evidence: guide.trim() });
  return { status: findings.length ? 'changes-requested' : 'passed', markdown: 'Checked the formatter and guide.', findings, checks,
    browser: { required: false, status: 'not-applicable', reason: 'Node library and Markdown example.', scenarios: [] },
    coverage: [
      { path: 'format.mjs', relatedPaths: ['display.mjs', 'format.test.mjs'], fileRole: 'code', status: 'reviewed', evidence: source.trim() },
      { path: 'format.test.mjs', relatedPaths: ['format.mjs', 'display.mjs'], fileRole: 'code', status: 'reviewed', evidence: test.trim() },
      { path: 'guide.md', relatedPaths: ['format.mjs'], fileRole: 'non-code', status: 'reviewed', evidence: guide.trim() },
    ] };
}
