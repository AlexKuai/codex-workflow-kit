import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { reviewFormatter } from './fixtures/engineering-reviewer.mjs';
import { reviewerFixture } from './fixtures/reviewer.mjs';

const referencePath = fileURLToPath(new URL('../.agents/skills/kit/references/engineering.md', import.meta.url));
const reference = readFileSync(referencePath, 'utf8');
const dimensions = [
  'modules and interfaces', 'design choice and alternatives', 'architecture fit', 'data and state',
  'maintainability', 'extensibility', 'compatibility and migration', 'security', 'stability',
  'observability', 'performance and capacity', 'test plan', 'release, risks and rollback',
];

test('the shared engineering reference covers the thirteen dimensions and scopes them to code', () => {
  const rows = [...reference.matchAll(/^\| (\d+) [^|（]+（([\w ,]+)） \|/gm)];
  assert.deepEqual(rows.map(m => Number(m[1])), dimensions.map((_, i) => i + 1));
  assert.deepEqual(rows.map(m => m[2]), dimensions);
  assert.match(reference, /纯文档任务免写/);
  assert.match(reference, /混合交付只对代码部分/);
  assert.match(reference, /各自给出理由/);
  assert.match(reference, /改变行为或修复缺陷时.*改代码前运行.*改后重跑同一用例/u);
});

test('a copied Kit carries code design from plan review through independent implementation, fix and host re-review', t => {
  const root = mkdtempSync(join(tmpdir(), 'kit-engineering-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const skills = join(root, '.agents', 'skills');
  cpSync(fileURLToPath(new URL('../.agents/skills/', import.meta.url)), skills, { recursive: true });
  const reviewer = reviewerFixture(t, root);
  const env = { ...process.env, ...reviewer.env, KIT_TEST_EXEC: 'engineering-review' };
  // Nested node --test commands belong to the sample project.
  delete env.NODE_TEST_CONTEXT;
  function cli(action, input = {}) {
    const child = spawnSync(process.execPath, [join(skills, 'kit', 'scripts', 'kit.mjs'), action, '--stdin'], {
      cwd: root, encoding: 'utf8', input: JSON.stringify(input),
      env,
    });
    assert.equal(child.status, 0, child.stderr || child.stdout);
    return JSON.parse(child.stdout);
  }

  const write = (path, content) => writeFileSync(join(root, path), content);
  const run = (...args) => spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', env });
  write('format.mjs', 'export const format = value => String(value);\n');
  write('display.mjs', "import { format } from './format.mjs';\nconsole.log(format('Ada'));\n");
  write('guide.md', 'Formatter guide.\n');
  assert.equal(run('display.mjs').stdout.trim(), 'Ada');
  const requirement = 'Add optional uppercase formatting, preserve old callers and show the new option in the guide.';
  const { draft } = cli('$kit-new', { requirement, title: 'Formatter', requestId: randomUUID() });
  const contract = { kind: 'modify', deliverables: [
    { id: 'D1', description: 'Add optional uppercase while preserving format(value).' },
    { id: 'D2', description: 'Document the uppercase invocation.' },
  ], allowedChanges: ['format.mjs', 'format.test.mjs', 'guide.md'], excludedChanges: ['display.mjs'],
    acceptanceCriteria: ['The old caller still prints Ada, the new option returns ADA.', 'The guide demonstrates the upper option.'] };
  function save({ taskId, draftId, draftRevision, baseVersion }, markdown, dispositions) {
    cli('save-plan', { taskId, draftId, draftRevision, baseVersion, markdown, contract, dispositions });
  }
  save(draft, '## 设计要点\n\nUse format({ value, upper }). There are no positional callers. Add an uppercase example.');
  const rejected = cli('$kit-review-plan');
  assert.equal(rejected.status, 'changes-requested');
  assert.match(rejected.findings[0].evidence, /display\.mjs:2 calls format\('Ada'\)/);
  const plan = [
    '## 设计要点', '',
    'D1', '模块与接口、兼容与迁移：Preserve the positional call in display.mjs and add an optional second argument.',
    '方案与取舍、可扩展性：Use an options object for upper. Replacing the first argument would break the CLI.',
    '架构一致性、可维护性：Keep String conversion and optional uppercasing in the existing formatter.',
    '数据与状态：Keep formatting pure. 安全：No additional dependency or I/O.',
    '稳定性：Keep numeric zero valid. 可观测性：The synchronous formatter needs no logging.',
    '性能与容量：At most one linear uppercase pass. 测试计划：Run node --test format.test.mjs for old and new calls.',
    '发布、风险与回滚：Roll back the source, regression test and usage example together. No persisted data changes.',
    'D2: Show the new call and expected output in guide.md.',
  ].join('\n');
  save(cli('$kit-revise-plan'), plan, [{ id: 'F1', decision: 'accepted', reason: 'Preserve the positional caller in display.mjs.' }]);
  assert.equal(cli('$kit-review-plan').status, 'passed');

  const testSource = [
    "import assert from 'node:assert/strict';", "import { spawnSync } from 'node:child_process';",
    "import { test } from 'node:test';", "import { format } from './format.mjs';",
    "test('preserves the caller and uppercases on request', () => {",
    "  const old = spawnSync(process.execPath, ['display.mjs'], { encoding: 'utf8' });",
    '  assert.equal(old.status, 0, old.stderr);', "  assert.equal(old.stdout.trim(), 'Ada');",
    "  assert.equal(format(0), '0');", "  assert.equal(format('Ada', { upper: true }), 'ADA');", '});', '',
  ].join('\n');
  write('format.test.mjs', testSource);
  const testArgs = ['--test', 'format.test.mjs'];
  const before = run(...testArgs);
  assert.equal(before.status, 1, before.stderr || before.stdout);
  assert.match(before.stdout, /ERR_ASSERTION/);
  assert.match(before.stdout, /'Ada'/);
  assert.match(before.stdout, /'ADA'/);
  rmSync(join(root, 'format.test.mjs'));
  const implementation = [
    'export function format(value, { upper = false } = {}) {', '  const text = String(value);',
    '  return upper ? text.toUpperCase() : text;', '}', '',
  ].join('\n');
  function execute(action, markdown, files, options = {}) {
    const verification = [{ description: 'node --test format.test.mjs', status: 'passed',
      evidence: 'The original formatter failed the added uppercase regression case.' }];
    reviewer.write({ outcome: 'completed', markdown, unfinished: [], verification,
      deliverables: [{ id: 'D1', status: 'completed', evidence: 'format.mjs and format.test.mjs' },
        { id: 'D2', status: 'completed', evidence: 'guide.md' }] }, files);
    const delivery = cli(action, options);
    assert.equal(delivery.childExecution.executor, 'independent-cli');
    assert.deepEqual(delivery.verification, verification);
    const after = run(...testArgs);
    assert.equal(after.status, 0, after.stderr || after.stdout);
  }
  function reviewResult() {
    const draft = cli('$kit-review-result');
    const report = reviewFormatter(null, () => {}, root);
    return cli('save-review', { ticket: draft.ticket, ...report });
  }
  execute('$kit-implement', 'Updated the formatter and its guide.', {
    'format.mjs': implementation, 'format.test.mjs': testSource, 'guide.md': "format('Ada') returns Ada.\n",
  });
  const review = reviewResult();
  assert.match(review.markdown, /R1 · medium · 阻塞/);
  assert.equal(cli('context', { section: 'result-findings' }).findings.items[0].severity, 'medium');
  execute('$kit-fix', 'Corrected the guide example for R1.', { 'guide.md': "format('Ada', { upper: true }) returns ADA.\n" },
    { ids: ['R1'], reviewToken: review.token });
  const final = reviewResult();
  assert.equal(final.status, 'passed');
  assert.equal(final.coverage.complete, true);
  assert.equal(final.hostThreadId, reviewer.id);
  assert.match(final.markdown, /逐文件覆盖：共 3 项，已评 3/u);
  assert.match(final.markdown, /代码文件已读 2 \/ 共 2 个/u);
  assert.deepEqual(Object.fromEntries(final.coverage.files.map(file => [file.path, file.fileRole])), {
    'format.mjs': 'code', 'format.test.mjs': 'code', 'guide.md': 'non-code',
  });
  const expectedDimensions = [...reference.matchAll(/^\| \d+ ([^|（]+)（/gm)].map(row => row[1]);
  const conclusions = final.markdown.split('## 工程维度逐项结论').at(1);
  assert.ok(conclusions, final.markdown);
  for (const label of expectedDimensions) {
    const check = final.checks.find(row => row.description === label);
    assert.ok(check, label);
    const line = conclusions.split('\n').find(line => line.includes(label));
    assert.ok(line?.includes(check.status) && line.includes(JSON.stringify(check.evidence)), label);
  }
});
