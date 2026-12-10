import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { reviewerFixture, textReview } from './fixtures/reviewer.mjs';
import { observeHost } from './fixtures/host-observations.mjs';
import { commands } from '../.agents/skills/kit/scripts/commands.mjs';

function copyKit(source, target) {
  mkdirSync(target, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name),
      to = join(target, entry.name);
    if (entry.isDirectory()) copyKit(from, to);
    else copyFileSync(from, to);
  }
}

test('copied kit guides a presentation from a promised input to an unreviewed revised plan', t => {
  const root = mkdtempSync(join(tmpdir(), 'kit-presentation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const skills = join(root, '.agents', 'skills');
  copyKit(fileURLToPath(new URL('../.agents/skills/', import.meta.url)), skills);
  function call(action, input = {}, compact = false) {
    const cli = join(skills, 'kit', 'scripts', 'kit.mjs');
    const args = [cli, action, ...(compact ? ['--compact'] : []), '--stdin'];
    const result = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8',
      env: { ...process.env, CODEX_THREAD_ID: 'presentation-host' }, input: JSON.stringify(input) });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    return JSON.parse(result.stdout);
  }
  const ticket = ({ taskId, draftId, draftRevision, baseVersion }) => ({ taskId, draftId, draftRevision, baseVersion });
  call('new', { requestId: randomUUID(), requirement: '制作一份质量月报 PPT', suggestedTask: 'monthly-quality-slides' });
  const [question] = call('ask', { questions: [{ id: 'source', question: '采用哪份统计？',
    options: ['提供本月汇总', '采用公开样例'] }] });
  call('answer', { answers: [{ id: question.id, optionNumber: 1 }] });
  const awaitingInput = { request: '请提供本月质量汇总', howToProvide: '上传统计表或直接粘贴合计行',
    alternative: '若改用公开样例，请直接回复数据来源' };
  const contract = { kind: 'modify', deliverables: [{ id: 'D1', description: '质量月报 PPT' }],
    allowedChanges: ['monthly.pptx'], excludedChanges: [], acceptanceCriteria: ['标注统计口径'] };
  const first = call('save-plan', { ...ticket(call('resume').draft), contract,
    markdown: '收到本月汇总后制作质量月报。', awaitingInput }, true);
  assert.equal(first.version, 1);
  assert.equal(first.nextActions[0].kind, 'provide-input');
  assert.equal(first.nextActions[0].command, null);
  for (const text of Object.values(awaitingInput)) assert.ok(first.nextMessage.includes(text));
  assert.ok(first.nextActions.some(item => item.command === '$kit-review-plan'));

  for (const compact of [false, true]) {
    assert.equal(call('resume', {}, compact).nextMessage, first.nextMessage);
    assert.equal(call('status', {}, compact).nextMessage, first.nextMessage);
  }
  const revised = call('plan', { focus: '改用公开样例，并在幻灯片上标注样例来源。' });
  const second = call('save-plan', { ...ticket(revised), markdown: '使用公开样例制作 PPT，并标注来源。' });
  assert.equal(second.version, 2);
  assert.equal(second.nextActions[0].command, '$kit-review-plan');
  assert.equal(second.nextCommand, '$kit-review-plan');
  assert.ok(second.nextActions.some(item => item.command === '$kit-implement' && item.condition?.includes('本次跳过')));
  const [recommended, ...alternatives] = second.nextMessage.split('\n');
  assert.match(recommended, /建议下一步.*\$kit-review-plan/);
  assert.ok(alternatives.some(line => /备选.*\$kit-implement.*本次跳过/.test(line)));
  assert.doesNotMatch(second.nextMessage, /\$kit-new|本月质量汇总|即可进入制作阶段/);
  for (const compact of [false, true]) {
    for (const name of ['status', 'help', 'resume']) {
      const returned = call(name, {}, compact);
      assert.deepEqual(returned.nextActions, second.nextActions, name);
      assert.equal(returned.nextMessage, second.nextMessage, name);
    }
  }
  const final = call('status');
  assert.equal(final.implementation.ok, false);
  assert.equal(final.run, null);
});

for (const git of [false, true])
  test('copied skill, questions, revision and session binding (git=' + git + ')', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'kit 安装 '));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    if (git) assert.equal(spawnSync('git', ['init', '--quiet', root]).status, 0);
    const skills = join(root, '.agents', 'skills');
    const folder = join(skills, 'kit');
    copyKit(fileURLToPath(new URL('../.agents/skills/', import.meta.url)), skills);
    const reviewer = reviewerFixture(t, root);
    function cli(action, input = {}, session = 'one', flags = []) {
      const p = spawnSync(process.execPath, [join(folder, 'scripts', 'kit.mjs'), action, ...flags, '--stdin'], {
        cwd: root,
        env: { ...process.env, ...reviewer.env, CODEX_THREAD_ID: session === 'one' ? reviewer.id : session },
        input: JSON.stringify(input),
        encoding: 'utf8',
      });
      if (p.status !== 0) throw Error(p.stdout + p.stderr);
      return JSON.parse(p.stdout);
    }
    const initialHelp = cli('help');
    assert.equal(initialHelp.task, null);
    assert.ok(
      initialHelp.commands.some((command) => command.command === '$kit-new' && command.args === '<需求描述>'),
    );
    for (const c of commands) {
      assert.ok(existsSync(join(skills, c.command.slice(1), 'SKILL.md')), c.command);
      assert.deepEqual(
        initialHelp.commands.find((row) => row.name === c.name),
        c,
      );
    }
    assert.throws(() => cli('$kit-new'), /需求描述/);
    assert.throws(() => cli('$kit-use'), /任务ID/);
    assert.throws(() => cli('plan', { focus: '无任务' }), /kit-new/);
    const request = {
      requirement: '做一个问候文件',
      title: '中文问候',
      suggestedTask: 'write-greeting-file',
      requestId: 'ebd4b8db-85af-4130-8410-7daa19d2688b',
    };
    const task = cli('new', request);
    assert.equal(task.id, 'write-greeting-file');
    assert.equal(cli('$kit-new', request).creationReplay, true);
    const supplemented = cli('plan', { focus: '输出 UTF-8' });
    assert.equal(supplemented.baseVersion, 0);
    assert.ok(supplemented.draftRevision > task.draft.draftRevision);
    assert.equal(cli('list')[0].title, request.title);
    assert.equal(cli('review-help').commands.length, 2);
    const options = ['ICU 时间轴', { label: '医学期刊图版', description: '突出图表注释' }];
    const [q, layout] = cli('ask', { questions: [
      { id: 'language', question: '语言？', options: ['中文', '英文'] },
      { id: 'layout', question: '视觉主线？', options },
    ] });
    assert.throws(() => cli('save-plan', {}));
    cli('answer', { answers: [{ id: q.id, answer: '中文' }] });
    const waiting = cli('resume', {}, 'one', ['--compact']);
    assert.equal(waiting.taskId, task.id);
    assert.equal(waiting.draft.draftId, task.draft.draftId);
    assert.deepEqual(waiting.pending.map(item => item.id), [layout.id]);
    assert.deepEqual(waiting.pending[0].options, options);
    assert.equal(waiting.partialAnswers[0].answer, '中文');
    assert.throws(() => cli('answer', { answers: [] }));
    const reopened = cli('resume', {}, 'one', ['--compact']);
    assert.deepEqual(reopened.pending, waiting.pending);
    assert.equal(reopened.draft.draftRevision, waiting.draft.draftRevision);
    const selection = { answers: [{ id: layout.id, optionNumber: 2 }] };
    cli('answer', selection);
    cli('answer', selection);
    const answered = cli('resume');
    assert.equal(answered.pending.length, 0);
    const recorded = answered.questions.partialAnswers.find(item => item.id === layout.id);
    assert.equal(recorded.answer, options[1].label);
    assert.equal(recorded.history.length, 1);
    const plan = {
      markdown: '生成中文问候',
      contract: {
        kind: 'modify', deliverables: [{ id: 'D1', description: '问候文件' }],
        allowedChanges: ['hello.txt'], excludedChanges: [], acceptanceCriteria: ['UTF-8 中文问候'],
      },
      baseVersion: 0,
    };
    const original = task.draft;
    assert.ok(original.draftId);
    assert.ok(existsSync(original.draftFile));
    const latest = cli('resume').draft;
    const credentials = (d) => ({ taskId: d.taskId, draftRevision: d.draftRevision, baseVersion: d.baseVersion });
    assert.ok(latest.draftRevision > supplemented.draftRevision);
    assert.throws(() => cli('save-plan', { ...plan, ...credentials(supplemented) }), /草稿/);
    assert.throws(() => cli('save-plan', { ...plan, ...credentials(original) }), /草稿/);
    const other = cli('new', { ...request, requestId: 'other', title: 'Other task' });
    assert.equal(other.id, 'write-greeting-file-2');
    assert.throws(() => cli('save-plan', { ...plan, ...credentials(latest) }), /草稿/);
    assert.equal(original.draftRevision, other.draft.draftRevision);
    assert.throws(() => cli('save-plan', { ...plan, ...credentials(original) }), /草稿/);
    const listed = cli('list');
    assert.equal(listed[0].id, other.id);
    assert.equal(listed[0].current, true);
    assert.equal(cli('list', {}, 'two').some(row => row.current), false);
    cli('use', { id: task.id });
    const checked = cli('checkpoint-plan', { ...credentials(latest), draftId: latest.draftId, markdown: plan.markdown });
    const saveRequest = { ...credentials(checked), draftId: checked.draftId, contract: plan.contract, fromDraft: true };
    const committedPlan = cli('save-plan', saveRequest);
    assert.equal(cli('save-plan', saveRequest).version, committedPlan.version);
    const savedStatus = cli('status');
    assert.equal(committedPlan.nextCommand, '$kit-review-plan');
    assert.equal(committedPlan.nextStep, savedStatus.nextStep);
    assert.match(committedPlan.nextStep, /\$kit-implement.*跳过/u);
    assert.equal(savedStatus.planVersion, 1);
    assert.deepEqual(savedStatus.contract, plan.contract);
    assert.equal(cli('help').task.hostSessionId, reviewer.id);
    assert.equal(cli('help').task.taskId, task.id);
    assert.equal(cli('status', {}, 'two').task, null);
    cli('use', { id: task.id }, 'two');
    assert.equal(cli('status', {}, 'two').id, task.id);
    assert.throws(() => cli('revise-plan', { focus: '补充编码' }));
    reviewer.reply({ markdown: '核对问候文件的 UTF-8 编码。', status: 'passed', findings: [] });
    const planReview = cli('$kit-review-plan', { reviewScope: 'full' });
    assert.equal(planReview.status, 'passed');
    const revision = cli('revise-plan', { focus: '补充编码' });
    cli('save-plan', { ...plan, markdown: '生成 UTF-8 问候', ...credentials(revision) });
    assert.equal(cli('status').planVersion, 2);

    const file = join(root, 'hello.txt');
    const deliveryReport = { outcome: 'completed', markdown: 'Wrote hello.txt',
      deliverables: [{ id: 'D1', status: 'completed', evidence: 'hello.txt' }],
      verification: [{ description: 'Read output', status: 'passed', evidence: 'Read hello.txt' }], unfinished: [] };
    reviewer.write(deliveryReport, { 'hello.txt': 'hello' });
    const done = cli('$kit-implement');
    assert.equal(done.childExecution.executor, 'independent-cli');
    assert.equal(done.nextCommand, '$kit-review-result');
    assert.throws(() => cli('finish-write', { runId: done.id, report: deliveryReport }));
    assert.throws(() => cli('save-review', { status: 'passed' }));

    function finishReview(report, options = {}, flags = []) {
      const draft = cli('$kit-review-result', options, 'one', flags);
      assert.ok(draft.ticket);
      return cli('save-review', { ...report, ticket: draft.ticket }, 'one', flags);
    }
    const planningCommand = '$kit-plan 按新的方向调整\n保留备注';
    const { advice } = cli('$kit-plan', { focus: '按新的方向调整\n保留备注' });
    const defect = { id: 'R1', kind: 'defect', severity: 'medium', blocking: true, description: 'Expected a Chinese greeting', evidence: 'hello.txt contains hello.' };
    const partial = finishReview({ ...textReview([]), status: 'incomplete', findings: [defect] },
      { fromPlan: { choiceKey: advice.choiceKey, command: planningCommand } });
    assert.equal(partial.nextCommand, '$kit-review-result');
    assert.equal(cli('status').lastFileReview.remaining, 1);
    assert.ok(partial.nextStep.endsWith(planningCommand));
    const checkedFile = [{ path: 'hello.txt', fileRole: 'non-code', status: 'reviewed', evidence: 'Read hello.txt' }];
    const review = finishReview({ ...textReview(checkedFile), status: 'changes-requested', findings: [defect] }, {}, ['--compact']);
    assert.equal(review.nextCommand, '$kit-fix');
    assert.ok(review.nextStep.endsWith(planningCommand));
    assert.equal(cli('help').next, review.nextCommand);
    reviewer.write({ ...deliveryReport, markdown: '修复 R1' }, { 'hello.txt': '你好' });
    const fix = cli('$kit-fix', { ids: ['R1'], reviewToken: review.token });
    assert.equal(fix.childExecution.status, 'completed');
    const fixedReview = textReview(checkedFile);
    fixedReview.checks.push({ description: '复核 R1', status: 'passed', evidence: 'hello.txt now contains the requested greeting.' });
    const passed = finishReview(fixedReview);
    assert.equal(passed.status, 'passed');
    assert.equal(passed.nextCommand, '$kit-plan');
    for (const cmd of ['$kit-new', '$kit-plan', '$kit-review-result']) assert.ok(passed.nextStep.includes(cmd));
    writeFileSync(file, '您好');
    assert.equal(cli('status').resultReview, 'stale');
    const focus = '更换交付方向';
    const updated = cli('$kit-plan', { focus }).advice;
    const replanned = cli('$kit-plan', { focus, skipResultReview: true, deliveryId: updated.deliveryId, choiceKey: updated.choiceKey });
    assert.equal(replanned.focus, focus);

    // Partial upgrades must be diagnosed even when only a thin entry is missing.
    rmSync(join(skills, 'kit-unlock', 'SKILL.md'));
    const crlfEntry = join(skills, 'kit-fix', 'SKILL.md');
    writeFileSync(crlfEntry, readFileSync(crlfEntry, 'utf8').replace(/\r?\n/g, '\r\n'));
    const doctor = spawnSync(process.execPath, [join(folder, 'scripts', 'kit.mjs'), 'doctor'], {
      cwd: root,
      encoding: 'utf8',
    });
    assert.equal(doctor.status, 1);
    assert.deepEqual(JSON.parse(doctor.stdout).packageIssues, ['kit-unlock/SKILL.md']);
  });

test('copied host reviewer verifies named checks and exposes configuration diagnostics', t => {
  const root = mkdtempSync(join(tmpdir(), 'kit-review-checks-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const skills = join(root, '.agents', 'skills');
  copyKit(fileURLToPath(new URL('../.agents/skills/', import.meta.url)), skills);
  const reviewer = reviewerFixture(t, root);
  function run(action, input) {
    return spawnSync(process.execPath, [join(skills, 'kit', 'scripts', 'kit.mjs'), action, '--stdin'], {
      cwd: root, encoding: 'utf8', input: JSON.stringify(input ?? {}),
      env: { ...process.env, ...reviewer.env, PATH: '' },
    });
  }
  function cli(action, input) {
    const result = run(action, input);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  mkdirSync(join(root, '.codex'));
  const config = join(root, '.codex', 'kit.json');
  writeFileSync(config, '{"checks":"node --check"}');
  const doctor = run('doctor');
  assert.equal(doctor.status, 1);
  assert.match(JSON.parse(doctor.stdout).projectChecks.error, /checks/);
  assert.match(cli('status').projectChecks.error, /checks/);

  const name = 'verify example';
  const command = ['node', 'example file.mjs'];
  const configured = [{ name, command }];
  writeFileSync(config, JSON.stringify({ checks: configured }));
  writeFileSync(join(root, 'example file.mjs'), 'console.log("verified example");');
  const task = cli('new', { requestId: randomUUID(), requirement: 'Read and verify the example' });
  assert.deepEqual(task.projectChecks.checks, configured);
  const { taskId, draftId, baseVersion, draftRevision } = task.draft;
  cli('save-plan', { taskId, draftId, baseVersion, draftRevision, markdown: 'Run the example.', contract: {
    kind: 'investigate', deliverables: [{ id: 'D1', description: 'Report the output' }],
    allowedChanges: [], excludedChanges: [], acceptanceCriteria: ['Confirm the example output'],
  } });
  reviewer.write({ outcome: 'completed', markdown: 'Checked output',
    deliverables: [{ id: 'D1', status: 'completed', evidence: 'Verified example' }],
    verification: [{ description: 'Read the output', status: 'passed', evidence: 'verified example' }], unfinished: [],
    namedChecks: [{ name, command, status: 'passed', exitCode: 0, evidence: 'Author verification' }] });
  const start = cli('implement', { skipReview: true });
  const first = cli('review-result');
  const missing = cli('save-review', { ...textReview(), ticket: first.ticket });
  assert.equal(missing.status, 'incomplete');
  assert.equal(missing.checks.find(row => row.description === '原始需求逐项核对').status, 'blocked');
  assert.equal(first.skippedPlanReview.runId, start.id);
  assert.equal(missing.projectCheckReview.missing[0].name, name);
  const second = cli('review-result');
  const actual = spawnSync(process.execPath, [command[1]], { cwd: root, encoding: 'utf8' });
  assert.equal(actual.status, 0, actual.stderr);
  observeHost(reviewer, { type: 'command', argv: command, cwd: root, exitCode: actual.status });
  const passed = cli('save-review', { ticket: second.ticket, ...textReview(), checks: [{ description: '原始需求逐项核对', status: 'passed',
    evidence: 'The request to verify the example is in D1 and the independently observed output matches.' }],
    namedChecks: [{ name, command, status: 'passed', exitCode: 0, evidence: actual.stdout.trim() }] });
  assert.equal(passed.status, 'passed');
  assert.equal(passed.nextCommand, '$kit-plan');
  assert.equal(passed.namedChecks[0].evidence, 'verified example');
  assert.equal(passed.projectCheckReview.source, 'host-review');
  assert.equal(passed.projectCheckReview.evidence[0].author.exitCode, 0);
  assert.equal(passed.projectCheckReview.evidence[0].observed.verification, 'unverified');
  assert.equal(passed.projectCheckReview.evidence[0].reviewer.exitCode, 0);
});

test('presentation review requires independent inspection and treats the writer ZIP check as advice', t => {
  const root = mkdtempSync(join(tmpdir(), 'kit-presentation-review-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const skills = join(root, '.agents', 'skills');
  copyKit(fileURLToPath(new URL('../.agents/skills/', import.meta.url)), skills);
  const reviewer = reviewerFixture(t, root);
  function cli(action, input = {}) {
    const result = spawnSync(process.execPath, [join(skills, 'kit', 'scripts', 'kit.mjs'), action, '--stdin'], {
      cwd: root, env: { ...process.env, ...reviewer.env }, encoding: 'utf8', input: JSON.stringify(input),
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return JSON.parse(result.stdout);
  }
  const deck = '阶段汇报.pptx';
  const { taskId, draft } = cli('new', { requestId: randomUUID(), suggestedTask: 'review-presentation', requirement: '交付演示文稿并逐页检查' });
  cli('save-plan', { taskId, draftId: draft.draftId, draftRevision: draft.draftRevision, baseVersion: 0,
    markdown: '交付演示文稿并逐页检查。', contract: { kind: 'modify', deliverables: [{ id: 'D1', description: deck }],
      allowedChanges: [deck], excludedChanges: [], acceptanceCriteria: ['页内内容及版面可读'] } });
  reviewer.write({ outcome: 'completed', markdown: '已交付。',
    deliverables: [{ id: 'D1', status: 'completed', evidence: deck }], unfinished: [],
    verification: [{ description: '文件检查', status: 'passed', evidence: '写入线程的检查记录' }],
    verificationRequests: [{ name: '包完整性', command: ['python', '-m', 'zipfile', '-t', deck] }] },
    { [deck]: 'Presentation fixture for review routing' });
  assert.equal(cli('implement', { skipReview: true }).outcome, 'completed');
  const content = { status: 'reviewed', scope: '已核对全部十页的文字及表格', tool: '演示文稿阅读器' };
  const rendering = { status: 'reviewed', scope: '十页全幅视图，图表和正文均可见', tool: '演示文稿阅读器' };
  function submit(inspection) {
    const opened = cli('review-result');
    assert.deepEqual(opened.verificationOutcomes ?? [], []);
    const report = textReview([{ path: deck, fileRole: 'non-code', status: 'reviewed', relatedPaths: [],
      evidence: '逐页核对评审样例', inspection }]);
    report.checks.push({ description: '原始需求逐项核对', status: 'passed', evidence: 'D1 对应演示文稿及逐页验收。' });
    return cli('save-review', { ticket: opened.ticket, ...report });
  }
  assert.equal(submit({ content, rendering: { status: 'unread', reason: '尚未逐页查看' } }).status, 'incomplete');
  const saved = submit({ content, rendering });
  assert.equal(saved.status, 'passed');
  assert.equal(saved.nextCommand, '$kit-plan');
  assert.deepEqual(saved.missingVerificationAuthorizations ?? [], []);
  assert.deepEqual(saved.verificationOutcomes ?? [], []);
});
