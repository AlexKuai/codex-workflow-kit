import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { commands } from '../.agents/skills/kit/scripts/commands.mjs';

const skills = fileURLToPath(new URL('../.agents/skills/', import.meta.url));
const report = readFileSync(new URL('READING-BUDGET.md', import.meta.url), 'utf8');
const main = 'kit/SKILL.md';
const entry = name => name === 'help' ? main : `kit-${name}/SKILL.md`;
const ref = name => `kit/references/${name}.md`;

// Follow the shipped Markdown, including links in references. A title on a
// local link names the condition printed in the surrounding instruction.
function reading(start, conditions = new Set()) {
  const files = new Set();
  let bytes = 0;
  function visit(path) {
    if (files.has(path)) return;
    files.add(path);
    // Measure the distributable LF text, using the same normalization as the manifest.
    const markdown = readFileSync(join(skills, path), 'utf8').replace(/\r\n/g, '\n');
    bytes += Buffer.byteLength(markdown, 'utf8');
    for (const [, href] of markdown.matchAll(/\]\(([^)]+)\)/g)) {
      const link = href.match(/^([^\s]+\.md)(?: "([^"]+)")?$/);
      assert.ok(link, `${path}: unrecognized reading link ${href}`);
      assert.ok(!link[2] || knownConditions.has(link[2]), `${path}: unknown condition ${link[2]}`);
      const target = relative(skills, resolve(skills, dirname(path), link[1])).split(sep).join('/');
      assert.ok(!target.startsWith('..') && existsSync(join(skills, target)), `${path} -> ${target}`);
      if (!link[2] || conditions.has(link[2])) visit(target);
    }
  }
  visit(start);
  return { files, bytes };
}

const conditions = ['code', 'web', 'artifacts', 'snapshot', 'checks', 'questions', 'model', 'transport', 'review-choice', 'prior-review'];
const resumePhases = ['planning', 'result', 'child', 'model'];
const knownConditions = new Set([...conditions, ...commands.map(c => 'entry-' + c.name),
  ...resumePhases.map(phase => 'resume-' + phase)]);
const baseCaps = { help: 3000, new: 6500, plan: 6500, 'revise-plan': 6500,
  'review-plan': 4500, implement: 3500, fix: 3500, 'review-result': 6500, resume: 5000 };
const fullCaps = { help: 3000, new: 14000, plan: 33000, 'revise-plan': 14000,
  'review-plan': 7000, implement: 6500, fix: 6500, 'review-result': 24500, resume: 30000,
  doctor: 6500, status: 6500, model: 6500 };

test('each of the sixteen shipped entrypoints stays within its UTF-8 reading budgets', t => {
  assert.equal(commands.length, 16);
  for (const { name } of commands) {
    const start = entry(name);
    const base = reading(start);
    const scenarios = name === 'resume' ? resumePhases.map(phase => [...conditions, 'resume-' + phase]) : [conditions];
    const full = Math.max(...scenarios.map(keys => reading(start, new Set(keys)).bytes));
    const baseCap = baseCaps[name] ?? 3000;
    const fullCap = fullCaps[name] ?? baseCap;
    assert.ok(base.bytes <= baseCap, `${name} standard ${base.bytes} > ${baseCap}`);
    assert.ok(full <= fullCap, `${name} conditional ${full} > ${fullCap}`);
    t.diagnostic(`${name}: ${base.bytes}/${baseCap} standard, ${full}/${fullCap} conditional`);
    const label = name === 'help' ? '$kit' : name;
    const row = report.split('\n').find(line => line.startsWith('| `' + label + '` |'));
    const tableCell = (value, cap) => value.toLocaleString('en-US') + ' / ' + cap.toLocaleString('en-US');
    const extra = [...base.files].filter(file => file !== start && file !== ref('protocol'))
      .map(file => file.split('/').at(-1).replace(/\.md$/, '')).join(', ') || '无';
    assert.equal(row, `| \`${label}\` | ${tableCell(base.bytes, baseCap)} | ${extra} | ${tableCell(full, fullCap)} |`,
      `update READING-BUDGET.md for ${name}`);
    for (const rule of ['browser', 'engineering', 'deliverables', 'snapshots', 'named-checks']) {
      assert.ok(!base.files.has(ref(rule)), `${name} unconditionally loads ${rule}`);
    }
    if (name !== 'help') {
      for (const flags of [[], ...scenarios]) {
        const alias = reading(main, new Set(['entry-' + name, ...flags]));
        const direct = reading(start, new Set(flags));
        assert.deepEqual(alias.files, new Set([main, ...direct.files]), `$kit ${name}`);
        assert.ok(alias.bytes <= (flags.length ? fullCap : baseCap) + 1500, `$kit ${name} alias`);
      }
    }
  }
});

test('rules are reachable from the stages that use them and skipped by the other stages', () => {
  const check = (name, flags, reference, expected = true) => {
    assert.equal(reading(entry(name), new Set(flags)).files.has(ref(reference)), expected,
      `${name} / ${flags.join('+')} / ${reference}`);
  };
  for (const name of ['new', 'plan', 'revise-plan']) check(name, ['code'], 'engineering');
  for (const [flag, rule] of [['code', 'engineering'], ['web', 'browser'], ['artifacts', 'deliverables'], ['snapshot', 'snapshots'], ['checks', 'named-checks']]) {
    check('review-result', [flag], rule);
    check('review-result', [], rule, false);
    check('review-plan', conditions, rule, false);
    check('status', ['web', 'code', 'artifacts'], rule, false);
  }
  for (const name of ['review-plan', 'implement', 'fix']) check(name, [], 'child');
  check('review-result', [], 'review-result');
  for (const name of ['implement', 'fix']) check(name, conditions, 'review-result', false);
  check('review-result', conditions, 'child', false);
  check('resume', ['resume-planning', 'code'], 'engineering');
  check('resume', ['resume-result', 'web'], 'browser');
  check('plan', ['review-choice', 'prior-review', 'web'], 'browser');
  check('plan', ['review-choice', 'web'], 'browser', false);
  check('resume', ['resume-child', 'web'], 'browser', false);
  for (const name of ['help', 'list', 'use', 'status', 'model', 'doctor', 'unlock', 'review-help']) {
    for (const rule of ['planning', 'review-result', 'child']) check(name, conditions, rule, false);
  }
  const reachable = reading(main, knownConditions);
  for (const file of readdirSync(join(skills, 'kit/references'))) {
    assert.ok(reachable.files.has('kit/references/' + file), `unreachable instructions: ${file}`);
  }
  assert.match(readFileSync(join(skills, main), 'utf8'), /旧写法 `\$kit review` 对应 `review-result`/);
});
