import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { codeReview, engineeringChecks, reviewerFixture, textReview } from './fixtures/reviewer.mjs';
import { reviewIndex, reviewText } from './fixtures/review-input.mjs';

// The CLI and runner are loaded from the copied installation. Review text and
// transport events are test inputs; the project commands run as subprocesses.
function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'kit-code-review-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const skills = join(root, '.agents', 'skills');
  cpSync(fileURLToPath(new URL('../.agents/skills/', import.meta.url)), skills, { recursive: true });
  const reviewer = reviewerFixture(t, root);
  const scripts = join(skills, 'kit', 'scripts');
  const read = path => readFileSync(join(root, path), 'utf8');
  function write(path, value) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, value);
  }
  function cli(action, input = {}) {
    const result = spawnSync(process.execPath, [join(scripts, 'kit.mjs'), action, '--stdin'], {
      cwd: root, env: { ...process.env, ...reviewer.env }, encoding: 'utf8', input: JSON.stringify(input),
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return JSON.parse(result.stdout);
  }
  function deliver(requirement, changes, namedChecks = []) {
    const { draft } = cli('new', { requirement, requestId: randomUUID() });
    const { taskId, draftId, draftRevision, baseVersion } = draft;
    cli('save-plan', { taskId, draftId, draftRevision, baseVersion, markdown: requirement, contract: {
      kind: 'modify', allowedChanges: Object.keys(changes), excludedChanges: [],
      deliverables: [{ id: 'D1', description: requirement }], acceptanceCriteria: [requirement],
    } });
    reviewer.reply({ status: 'passed', markdown: 'Reviewed the fixture plan.', findings: [] });
    assert.equal(cli('review-plan').status, 'passed');
    const { runId } = cli('implement');
    for (const [path, value] of Object.entries(changes)) write(path, value);
    cli('finish-write', { runId, report: { outcome: 'completed', markdown: requirement, unfinished: [], namedChecks,
      deliverables: [{ id: 'D1', status: 'completed', evidence: Object.keys(changes).join(', ') }],
      verification: [{ description: 'Read the changed files', status: 'passed', evidence: 'Files present' }],
    } });
    return taskId;
  }
  async function reviewWithEvents(id, options, collect) {
    const { execute } = await import(pathToFileURL(join(scripts, 'runner.mjs')));
    const settings = { model: 'fixture-model', effort: 'high' };
    return execute(root, id, 'review-result', options, {
      inspect: async () => ({ hostSettings: settings, models: [{ id: settings.model, efforts: [settings.effort] }] }),
      transport: async session => {
        assert.equal(session.writing, false);
        const threadId = randomUUID();
        await session.onThread(threadId, settings);
        return { ...settings, threadId, text: JSON.stringify(await collect(session)) };
      },
    });
  }
  return { root, reviewer, cli, read, write, deliver, reviewWithEvents };
}

const reviewed = (path, fileRole, evidence) => ({ path, fileRole, status: 'reviewed', evidence });

function formatterChecks(verification, { zero, missingExport } = {}) {
  return engineeringChecks({
    passed: {
      '方案与取舍': 'The formatter uses the built-in String conversion.',
      '架构一致性': 'The formatter is exported from the existing format.mjs module.',
      '可维护性': 'The complete formatting logic fits in the export expression.',
      '安全': 'No privileged operations or external dependencies in format.mjs.',
      '性能与容量': 'Formatting a primitive makes a single conversion with no additional traversal.',
      '发布、风险与回滚': 'The formatter has no stored data to migrate. Restore the previous module to roll back.',
    },
    'not-applicable': {
      '数据与状态': 'The formatter has no mutable state.',
      '可扩展性': 'The fixture requests one formatter without a plug-in contract.',
      '可观测性': 'The synchronous conversion has no background service or logging path.',
    },
  }).concat([
    { description: '模块与接口', status: missingExport ? 'failed' : 'passed', evidence: missingExport?.evidence ?? verification },
    { description: '兼容与迁移', status: missingExport ? 'failed' : 'passed', evidence: missingExport?.evidence ?? verification },
    { description: '稳定性', status: zero ? 'failed' : 'passed', evidence: zero?.evidence ?? verification },
    { description: '测试计划', status: zero || missingExport ? 'failed' : 'passed', evidence: verification },
  ]);
}

test('without named checks the installed reviewer receives native project check rules and can publish a blocked build', t => {
  const p = project(t);
  p.write('README.md', 'Run node --test format.test.mjs. The required build rewrites format.mjs.');
  p.write('package.json', JSON.stringify({ scripts: { build: 'node build.mjs', lint: 'node --check format.mjs' } }));
  p.write('.github/workflows/checks.yml', 'name: CI\non: push\njobs:\n  tests:\n    runs-on: ubuntu-latest\n    steps:\n      - run: node --test format.test.mjs\n');
  p.write('build.mjs', "import fs from 'node:fs'; fs.writeFileSync('format.mjs', '// generated');");
  p.write('format.test.mjs', "import assert from 'node:assert/strict'; import { format } from './format.mjs'; assert.equal(format(3), '3');");
  const source = 'export const format = value => String(value);';
  p.deliver('Format numeric input as text.', { 'format.mjs': source });
  const checks = [];
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  for (const [label, args] of [['CI test', ['--test', 'format.test.mjs']], ['syntax', ['--check', 'format.mjs']]]) {
    const run = spawnSync(process.execPath, args, { cwd: p.root, env, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    checks.push({ description: label, status: 'passed',
      evidence: `node ${args.join(' ')} in ${p.root}, exit ${run.status}. ${run.stdout.trim()}` });
  }
  checks.push({ description: 'Required build', status: 'blocked', evidence: 'build.mjs would overwrite format.mjs.' });
  const dimensions = formatterChecks(checks[0].evidence);
  p.reviewer.reply(codeReview([reviewed('format.mjs', 'code', 'format(3) returns a string.')], [...checks, ...dimensions]));
  const review = p.cli('review-result');
  const { prompt } = JSON.parse(readFileSync(join(p.reviewer.env.CODEX_HOME, 'invocation.json'), 'utf8'));
  const protocolPath = join(p.root, '.agents', 'skills', 'kit', 'references', 'review-result.md');
  assert.ok(prompt.includes(protocolPath));
  const protocol = readFileSync(protocolPath, 'utf8');
  for (const rule of [/README.*脚本.*CI/u, /测试.*构建.*类型检查.*lint/u, /只读.*自动格式化.*快照更新/u,
    /工作目录.*参数.*一次/u, /命名.*引用/u, /checks.*命令.*工作目录.*退出码.*证据/u, /blocked.*incomplete/u,
    /先审源码、调用方和测试/u, /检查结束或确认受阻.*再发起首次 Playwright 调用/u,
    /文件:行号/u, /影响.*修改建议/u, /旧位置.*符号.*复现步骤/u]) assert.match(protocol, rule);
  assert.equal(review.coverage.complete, true);
  assert.equal(review.status, 'incomplete');
  assert.deepEqual(review.checks.slice(0, checks.length), checks);
  assert.equal(review.checks.length, checks.length + dimensions.length);
  assert.equal(p.read('format.mjs'), source);
});

test('one independent run supplies both configured and project check evidence for identical cwd and argv', async t => {
  const p = project(t);
  const command = [process.execPath, 'verify.mjs'];
  const name = 'verify formatter';
  p.write('.codex/kit.json', JSON.stringify({ checks: [{ name, command }] }));
  p.write('README.md', `From the project root run ${JSON.stringify(command)} (argument array).`);
  p.write('verify.mjs', `import assert from 'node:assert/strict';
import { format } from './format.mjs';
assert.equal(process.argv.length, 2); assert.equal(format(42), '42'); console.log('checked 42');`);
  p.write('nested/verify.mjs', 'process.exitCode = 3;');
  const author = { name, command, status: 'passed', exitCode: 0, evidence: 'Author checked format' };
  const id = p.deliver('Format numbers.', { 'format.mjs': 'export const format = String;' }, [author]);
  const review = await p.reviewWithEvents(id, {}, session => {
    function run(cwd, argv) {
      const child = spawnSync(argv[0], argv.slice(1), { cwd, encoding: 'utf8' });
      assert.ifError(child.error);
      session.onObservation({ id: randomUUID(), type: 'command', argv, cwd, command: JSON.stringify(argv),
        status: child.status === 0 ? 'completed' : 'failed', exitCode: child.status });
      return child;
    }
    const matching = run(p.root, command);
    assert.equal(matching.status, 0, matching.stderr);
    assert.equal(run(join(p.root, 'nested'), command).status, 3);
    assert.equal(run(p.root, [...command, 'unrelated-argument']).status, 1);
    const evidence = `${JSON.stringify(command)} in ${p.root}, exit ${matching.status}: ${matching.stdout.trim()}`;
    const review = codeReview([reviewed('format.mjs', 'code', 'format(42) returns "42".')],
      [{ description: 'README verification', status: 'passed', evidence }, ...formatterChecks(evidence)]);
    return { ...review,
      namedChecks: [{ name, command, status: 'passed', exitCode: matching.status, evidence }] };
  });
  assert.equal(review.status, 'passed');
  const [result] = review.projectCheckReview.evidence;
  assert.equal(result.author.evidence, author.evidence);
  assert.equal(result.reviewer.evidence, review.checks[0].evidence);
  assert.match(result.reviewer.evidence, /checked 42/u);
  assert.equal(result.reviewerObserved.ran, 1);
  assert.equal(result.reviewerObserved.verification, 'passed');
  assert.equal(result.reviewerObserved.lastExitCode, 0);
});

test('a witnessed browser pass preserves unread code and actionable findings across review batches', async t => {
  const p = project(t);
  p.write('format.mjs', 'export const format = String; export const displayZero = () => format(0);');
  p.write('consumer.mjs', "import { displayZero } from './format.mjs'; export const text = displayZero();");
  const id = p.deliver('Display formatted zero as a number and preserve existing public exports.', {
    'index.html': '<output>0</output>', 'format.mjs': "export const format = value => String(value || '');",
  });
  // Offline transport fixture for a completed Playwright call in this reviewer turn.
  const browser = { required: true, status: 'passed', reason: 'Web delivery', tool: 'browser_snapshot',
    url: 'http://fixture.local/', scenarios: [{ steps: 'Open page', expected: '0', actual: '0', evidence: 'output 0', status: 'passed' }] };
  function capture(session) {
    assert.equal(session.browserReview, true);
    session.onObservation({ id: 'snapshot-1', type: 'playwright', tool: 'browser_snapshot', status: 'completed' });
  }
  const first = await p.reviewWithEvents(id, { browserRequired: true }, session => {
    capture(session);
    return { ...codeReview([reviewed('index.html', 'code', 'Static output contains 0.')],
      [{ description: 'HTML output', status: 'passed', evidence: 'index.html contains <output>0</output>.' }]), browser };
  });
  assert.equal(first.browser.status, 'passed');
  assert.equal(first.browser.observations[0].id, 'snapshot-1');
  assert.equal(first.status, 'incomplete');
  assert.equal(first.coverage.files.find(file => file.path === 'format.mjs').status, 'unread');
  const { format } = await import(pathToFileURL(join(p.root, 'format.mjs')));
  assert.equal(format(0), '');
  const finding = { id: 'R1', kind: 'defect', severity: 'medium', blocking: true,
    evidence: 'format.mjs:1 uses value || fallback. Calling format(0) returned an empty string.',
    description: 'Callers lose numeric zero. Use a nullish fallback and add a regression test for zero.' };
  await assert.rejects(import(pathToFileURL(join(p.root, 'consumer.mjs'))), /displayZero/u);
  const missingExport = { id: 'R2', kind: 'defect', severity: 'high', blocking: true,
    evidence: 'The previous format.mjs export displayZero is missing. Importing consumer.mjs raises a missing export error for displayZero.',
    description: 'Existing consumers cannot load their module. Restore the public displayZero export.' };
  const second = await p.reviewWithEvents(id, { browserRequired: true }, session => {
    capture(session);
    const checks = formatterChecks('R1 loses zero and R2 prevents the existing consumer from loading.', { zero: finding, missingExport });
    return { ...codeReview([reviewed('format.mjs', 'code', finding.evidence)], checks), browser, status: 'changes-requested',
      findings: [finding, missingExport] };
  });
  assert.equal(second.status, 'changes-requested');
  assert.equal(second.coverage.complete, true);
  assert.deepEqual(second.findings, [finding, missingExport]);
  const fix = p.cli('fix', { ids: ['R1', 'R2'], reviewToken: second.token });
  assert.deepEqual(fix.selectedFindings, [finding, missingExport]);
});

test('a skipped plan omission remains visible after fixes and clears for the next reviewed plan', t => {
  const p = project(t);
  const requirement = 'Report the result and its measurement unit.';
  p.cli('new', { requestId: randomUUID(), requirement });
  const [question] = p.cli('ask', { questions: [{ id: 'unit', question: 'Which unit?' }] });
  const { draft } = p.cli('answer', { answers: [{ id: question.id, answer: 'milliseconds' }] });
  function save(draft, body) {
    const { taskId, draftId, baseVersion, draftRevision } = draft;
    p.cli('save-plan', { taskId, draftId, baseVersion, draftRevision, markdown: body, contract: {
      kind: 'modify', deliverables: [{ id: 'D1', description: body }], allowedChanges: ['result.txt'],
      excludedChanges: [], acceptanceCriteria: [body],
    } });
  }
  function finish(run, content) {
    p.write('result.txt', content);
    p.cli('finish-write', { runId: run.runId, report: { outcome: 'completed', markdown: content, unfinished: [],
      deliverables: [{ id: 'D1', status: 'completed', evidence: content }],
      verification: [{ description: 'Read result.txt', status: 'passed', evidence: content }] } });
  }
  const prompt = () => JSON.parse(readFileSync(join(p.reviewer.env.CODEX_HOME, 'invocation.json'), 'utf8')).prompt;
  const base = textReview([reviewed('result.txt', 'non-code', 'Read the reported result.')]);
  save(draft, 'Write the numeric result.');
  const first = p.cli('implement', { skipReview: true });
  finish(first, '42');
  function omission(evidence) {
    p.reviewer.reply({ ...base, status: 'changes-requested', findings: [{ id: 'R1', kind: 'defect',
      severity: 'medium', blocking: true, description: 'The requested unit is absent from the plan.', evidence }],
      checks: [{ description: '原始需求逐项核对', status: 'failed', evidence }] });
    const review = p.cli('review-result');
    assert.equal(review.status, 'changes-requested');
    assert.ok(review.markdown.includes(evidence));
    const source = prompt();
    assert.equal(JSON.parse(reviewText(source, 'skippedPlanReview')).runId, first.runId);
    assert.equal(reviewText(source, 'requirement'), requirement);
    assert.equal(JSON.parse(reviewText(source, 'decisions')).find(q => q.id === question.id).answer, 'milliseconds');
    assert.equal(reviewText(source, 'plan.body'), 'Write the numeric result.');
    return review;
  }
  const review = omission('D1 and result.txt give only a number. Both omit the requested milliseconds.');
  const fix = p.cli('fix', { ids: ['R1'], reviewToken: review.token });
  finish(fix, '42 ms');
  omission('result.txt now gives 42 ms. D1 still omits the requested unit.');
  save(p.cli('plan', { focus: 'Include the unit in D1.' }), 'Write the result in milliseconds.');
  p.reviewer.reply({ status: 'passed', markdown: 'D1 includes the number and the unit.', findings: [] });
  p.cli('review-plan');
  const next = p.cli('implement', { skipReview: true });
  assert.equal(next.skipReview, false);
  finish(next, '42 milliseconds');
  p.reviewer.reply(base);
  assert.equal(p.cli('review-result').status, 'passed');
  assert.ok(!reviewIndex(prompt()).sections.includes('skippedPlanReview'));
});
