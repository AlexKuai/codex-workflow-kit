import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { execute } from '../.agents/skills/kit/scripts/runner.mjs';
import { beginReview, createTask, savePlan, saveReview } from '../.agents/skills/kit/scripts/store.mjs';

const reference = readFileSync(new URL('../.agents/skills/kit/references/engineering.md', import.meta.url), 'utf8');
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

test('plan review, implementation and selected fixes receive the saved design and the same guidance', async t => {
  const root = mkdtempSync(join(tmpdir(), 'kit-engineering-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const id = createTask(root, 'Change the formatter and its usage guide', 'engineering-host');
  const plan = '## 设计要点\n\nKeep the existing format(value) interface for the CLI caller.';
  savePlan(root, id, {
    baseVersion: 0, markdown: plan,
    contract: {
      kind: 'modify', deliverables: [{ id: 'D1', description: 'Formatter and guide' }],
      allowedChanges: ['format.mjs', 'guide.md'], excludedChanges: [],
      acceptanceCriteria: ['The guide demonstrates the supported format(value) interface.'],
    },
  });
  const prompts = [];
  const delivery = {
    outcome: 'completed', markdown: 'Updated the formatter and guide.',
    deliverables: [{ id: 'D1', status: 'completed', evidence: 'format.mjs and guide.md' }],
    verification: [{ description: 'Check exported interface', status: 'passed', evidence: 'format(value)' }],
    unfinished: [],
  };
  const deps = {
    inspect: async () => ({ models: [{ id: 'model', efforts: ['high'] }],
      hostSettings: { model: 'model', effort: 'high' } }),
    transport: async options => {
      prompts.push(options.prompt);
      await options.onThread('engineering-child', { model: options.model, effort: options.effort });
      if (options.writing) {
        writeFileSync(join(root, 'format.mjs'), 'export const format = value => String(value);');
        writeFileSync(join(root, 'guide.md'), prompts.length === 2 ? 'See format().' : 'See format(value).');
      }
      const report = options.writing ? delivery : { status: 'passed', markdown: 'Reviewed design.', findings: [] };
      return { model: options.model, effort: options.effort, threadId: 'engineering-child', text: JSON.stringify(report) };
    },
  };
  await execute(root, id, 'review-plan', {}, deps);
  await execute(root, id, 'implement', {}, deps);
  const ticket = beginReview(root, id, 'result');
  saveReview(root, id, 'result', ticket, {
    status: 'changes-requested', markdown: 'The guide omits the value argument.',
    findings: [{ id: 'R1', kind: 'defect', blocking: true, description: 'Document the argument.',
      evidence: 'guide.md shows format() while format.mjs exports format(value).' }],
  });
  await execute(root, id, 'fix', { ids: ['R1'] }, deps);
  assert.equal(prompts.length, 3);
  for (const prompt of prompts) {
    assert.ok(prompt.includes(reference));
    const payload = JSON.parse(prompt.slice(prompt.lastIndexOf('\n\n') + 2));
    assert.equal(payload.plan.body, plan);
  }
  assert.match(prompts[0], /真实调用方及接口契约/);
  for (const prompt of prompts.slice(1)) {
    assert.match(prompt, /解释偏差及影响/);
    assert.match(prompt, /实际运行的检查命令及结果/);
  }
  assert.equal(readFileSync(join(root, 'guide.md'), 'utf8'), 'See format(value).');
});
