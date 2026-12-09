import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { reviewerFixture, textReview } from './fixtures/reviewer.mjs';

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
});

test('a copied Kit carries code design from plan review through host implementation, fix and independent re-review', t => {
  const root = mkdtempSync(join(tmpdir(), 'kit-engineering-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const skills = join(root, '.agents', 'skills');
  cpSync(fileURLToPath(new URL('../.agents/skills/', import.meta.url)), skills, { recursive: true });
  const reviewer = reviewerFixture(t, root);
  function cli(action, input = {}) {
    const child = spawnSync(process.execPath, [join(skills, 'kit', 'scripts', 'kit.mjs'), action, '--stdin'], {
      cwd: root, encoding: 'utf8', input: JSON.stringify(input), env: { ...process.env, ...reviewer.env },
    });
    assert.equal(child.status, 0, child.stderr || child.stdout);
    return JSON.parse(child.stdout);
  }

  const requirement = 'Preserve format(value) and show its use in the guide.';
  const { draft } = cli('$kit-new', { requirement, title: 'Formatter', requestId: randomUUID() });
  const plan = '## 设计要点\n\nKeep format(value) for the CLI and show the call in guide.md.';
  const contract = { kind: 'modify', deliverables: [{ id: 'D1', description: requirement }],
    allowedChanges: ['format.mjs', 'guide.md'], excludedChanges: [], acceptanceCriteria: ['Guide demonstrates format(value).'] };
  cli('save-plan', { taskId: draft.taskId, draftId: draft.draftId, draftRevision: draft.draftRevision,
    baseVersion: draft.baseVersion, markdown: plan, contract });
  reviewer.reply({ status: 'passed', markdown: 'Checked format(value) and the guide.',
    findings: [{ id: 'F1', kind: 'suggestion', severity: 'low', blocking: false, description: 'Add a second example.',
      evidence: 'The planned example already demonstrates the required use.' }] });
  assert.match(cli('$kit-review-plan').markdown, /F1 · low · 不阻塞/);

  const start = cli('$kit-implement');
  assert.equal(start.hostExecution.executor, 'host');
  assert.equal(start.plan.body, plan);
  writeFileSync(join(root, 'format.mjs'), 'export const format = value => String(value);');
  writeFileSync(join(root, 'guide.md'), 'See format().');
  const report = { outcome: 'completed', markdown: 'Updated the formatter and guide.',
    deliverables: [{ id: 'D1', status: 'completed', evidence: 'format.mjs and guide.md' }],
    verification: [{ description: 'Inspect the interface', status: 'passed', evidence: 'format(value)' }], unfinished: [] };
  cli('finish-write', { runId: start.runId, report });

  const finding = { id: 'R1', kind: 'defect', severity: 'medium', blocking: true,
    description: 'The example omits the value.', evidence: 'guide.md shows format().' };
  const covered = textReview(['format.mjs', 'guide.md'].map(path => ({
    path, status: 'reviewed', evidence: path === 'guide.md' ? 'Read the example.' : 'Checked the exported signature.',
  })));
  reviewer.reply({ ...covered, status: 'changes-requested', findings: [finding] });
  const review = cli('$kit-review-result');
  assert.equal(review.receiptSource, 'child-response');
  assert.match(review.markdown, /R1 · medium · 阻塞/);
  assert.equal(cli('context', { section: 'result-findings' }).findings.items[0].severity, 'medium');
  const fix = cli('$kit-fix', { ids: ['R1'], reviewToken: review.token });
  assert.equal(fix.hostExecution.executor, 'host');
  assert.equal(fix.plan.body, plan);
  assert.equal(fix.selectedFindings[0].id, 'R1');
  writeFileSync(join(root, 'guide.md'), 'See format(value).');
  cli('finish-write', { runId: fix.runId, report: { ...report, markdown: 'Corrected the example for R1.' } });
  reviewer.reply(covered);
  const final = cli('$kit-review-result');
  assert.equal(final.status, 'passed');
  assert.equal(final.coverage.complete, true);
  assert.notEqual(final.reviewerThreadId, reviewer.id);
});
