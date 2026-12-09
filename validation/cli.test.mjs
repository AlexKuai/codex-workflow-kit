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
import { beginReview, saveReview, snapshot, updateTask } from '../.agents/skills/kit/scripts/store.mjs';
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

for (const git of [false, true])
  test('copied skill, questions, revision and session binding (git=' + git + ')', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'kit 安装 '));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    if (git) assert.equal(spawnSync('git', ['init', '--quiet', root]).status, 0);
    const skills = join(root, '.agents', 'skills');
    const folder = join(skills, 'kit');
    copyKit(fileURLToPath(new URL('../.agents/skills/', import.meta.url)), skills);
    function cli(action, input = {}, session = 'one', flags = []) {
      const p = spawnSync(process.execPath, [join(folder, 'scripts', 'kit.mjs'), action, ...flags, '--stdin'], {
        cwd: root,
        env: { ...process.env, CODEX_THREAD_ID: session, CODEX_KIT_CHILD: '' },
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
      requestId: 'ebd4b8db-85af-4130-8410-7daa19d2688b',
    };
    const task = cli('new', request);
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
    assert.equal(cli('help').task.hostSessionId, 'one');
    assert.equal(cli('help').task.taskId, task.id);
    assert.equal(cli('status', {}, 'two').task, null);
    cli('use', { id: task.id }, 'two');
    assert.equal(cli('status', {}, 'two').id, task.id);
    assert.throws(() => cli('revise-plan', { focus: '补充编码' }));
    const planTicket = beginReview(root, task.id, 'plan');
    saveReview(root, task.id, 'plan', planTicket, { markdown: '核对问候文件的 UTF-8 编码。', status: 'passed', findings: [] });
    const revision = cli('revise-plan', { focus: '补充编码' });
    cli('save-plan', { ...plan, markdown: '生成 UTF-8 问候', ...credentials(revision) });
    assert.equal(cli('status').planVersion, 2);
    assert.ok(existsSync(join(root, '.codex-workflow')));

    // Use the runner's snapshot format and the installed host CLI with and without Git.
    const deliveryId = randomUUID();
    const before = snapshot(root);
    const files = Array.from({ length: 37 }, (_, index) => 'item-' + index + '.mjs');
    for (const [index, file] of files.entries()) {
      writeFileSync(join(root, file), 'export default ' + index + ';\n');
    }
    const after = snapshot(root);
    const beforeFile = deliveryId + '.before.json';
    const afterFile = deliveryId + '-' + randomUUID() + '.after.json';
    writeFileSync(join(task.taskDir, beforeFile), JSON.stringify(before));
    writeFileSync(join(task.taskDir, afterFile), JSON.stringify(after));
    updateTask(root, task.id, (state) => {
      state.delivery = { id: deliveryId, planVersion: 2, action: 'implement', beforeFile, afterFile,
        beforeHash: before.hash, afterHash: after.hash };
    });
    const draft = cli('$kit-review-result', { focus: '核实 UTF-8' });
    assert.equal(draft.focus, '核实 UTF-8');
    assert.equal(draft.phase, 'review');
    const incomplete = {
      ticket: draft.ticket,
      status: 'incomplete',
      markdown: '浏览器环境不可用',
      findings: [],
      checks: [{ description: '浏览器场景', status: 'blocked', evidence: '测试服务未启动' }],
      browser: { required: true, status: 'blocked', reason: '测试服务未启动', scenarios: [] },
    };
    assert.throws(() => cli('save-review', { ...incomplete, browser: { ...incomplete.browser, status: 'passed' } }));
    const note = { ticket: draft.ticket, notesRevision: 0, markdown: '已读入口函数；浏览器待启动。' };
    assert.equal(cli('review-notes', note).revision, 1);
    assert.equal(cli('review-notes', note).revision, 1);
    assert.equal(cli('resume').reviewNotes.markdown, note.markdown);
    assert.throws(() => cli('review-notes', { ...note, markdown: '过期修改' }));
    writeFileSync(join(root, files[0]), 'export default 100;\n');
    assert.throws(() => cli('save-review', incomplete), /Workspace changed/);
    const fresh = cli('restart-review', {}, 'two');
    assert.notEqual(fresh.ticket.token, draft.ticket.token);
    assert.equal(cli('resume').reviewNotes, null);
    assert.equal(cli('context').state.reviewNotes[draft.ticket.token].markdown, note.markdown);
    assert.throws(() => cli('save-review', incomplete));
    assert.equal(cli('resume').draft.ticket.token, fresh.ticket.token);
    assert.equal(cli('save-review', { ...incomplete, status: 'passed', ticket: fresh.ticket }).status, 'incomplete');
    assert.equal(cli('status').resultReview, 'incomplete');
    assert.equal(cli('save-review', { ticket: fresh.ticket }).status, 'incomplete');
    assert.throws(() => cli('save-review', { ...incomplete, ticket: fresh.ticket, markdown: '冲突的重试' }));
    const planningCommand = '$kit-plan 按新方向调整\n保留所有讲者备注';
    const { advice: beforeReview } = cli('$kit-plan', { focus: '按新方向调整\n保留所有讲者备注' });
    const partialReview = cli('$kit-review-result', { focus: '重点核对前五个文件',
      fromPlan: { command: planningCommand, choiceKey: beforeReview.choiceKey } });
    assert.deepEqual(partialReview.coverage.files.map(row => row.path).sort(), [...files].sort());
    const pagePassed = {
      status: 'passed', markdown: '已验证页面交互。',
      findings: [], checks: [{ description: '提交按钮', status: 'passed', evidence: '点击后显示已保存' }],
      browser: { required: true, status: 'passed', reason: '涉及页面交互', tool: 'test fixture', url: 'http://localhost/',
        scenarios: [{ steps: '点击提交', expected: '已保存', actual: '已保存', status: 'passed', evidence: '状态文本' }] },
    };
    const readRows = paths => paths.map(path => ({ path, status: 'reviewed', evidence: readFileSync(join(root, path), 'utf8').trim() }));
    const partial = cli('save-review', { ...pagePassed, ticket: partialReview.ticket, coverage: readRows(files.slice(0, 5)) });
    assert.equal(partial.status, 'incomplete');
    assert.equal(partial.nextCommand, '$kit-review-result');
    assert.ok(partial.nextStep.endsWith(planningCommand));
    assert.deepEqual(partial.coverage.files.filter(f => f.status !== 'reviewed').map(f => f.path).sort(), files.slice(5).sort());
    const progress = cli('status').lastFileReview;
    assert.equal(progress.total, 37);
    assert.equal(progress.remaining, 32);
    const continuation = cli('$kit-review-result', {}, 'two');
    const finished = cli('save-review', { ...pagePassed, ticket: continuation.ticket, coverage: readRows(files.slice(5)) }, 'two');
    assert.equal(finished.status, 'passed');
    assert.equal(finished.coverage.complete, true);
    const finishedStatus = cli('status');
    assert.equal(finishedStatus.lastFileReview.remaining, 0);
    assert.equal(finished.nextCommand, '$kit-plan');
    assert.ok(finished.nextStep.endsWith(planningCommand));
    assert.match(finished.nextStep, /本轮可以结束/);
    for (const command of ['$kit-review-result', '$kit-plan', '$kit-new']) assert.ok(finished.nextStep.includes(command));
    assert.equal(finished.nextStep, finishedStatus.nextStep);
    assert.equal(finished.nextCommand, finishedStatus.nextCommand);
    const replay = cli('save-review', { ticket: continuation.ticket }, 'two', ['--compact']);
    assert.equal(replay.token, finished.token);
    assert.equal(replay.nextCommand, finished.nextCommand);
    assert.equal(replay.nextStep, finished.nextStep);
    const extra = join(root, 'next-round-input.txt');
    writeFileSync(extra, '补充资料');
    const suggestion = cli('$kit-plan', { focus: '参考新增资料' });
    assert.equal(suggestion.requiresReviewChoice, true);
    assert.deepEqual(suggestion.advice.onlyAdded, ['next-round-input.txt']);
    assert.equal(suggestion.advice.recommended, 'continue');
    assert.equal(cli('status').draft, null);
    rmSync(extra);
    const mixed = cli('$kit-review-result');
    const browser = { ...pagePassed.browser, status: 'failed', scenarios: [
      { steps: '提交', expected: '已保存', actual: '提示错误', status: 'failed', evidence: '错误提示' },
      { steps: '刷新', expected: '保留记录', actual: '服务中断', status: 'blocked', evidence: '连接关闭' },
    ] };
    const report = cli('save-review', { ...pagePassed, ticket: mixed.ticket, browser, status: 'changes-requested',
      findings: [{ id: 'R1', kind: 'defect', blocking: true, description: '提交失败', evidence: '错误提示' }] });
    assert.equal(report.status, 'incomplete');
    assert.equal(report.nextCommand, '$kit-fix');
    assert.equal(report.coverage.complete, true);
    assert.equal(cli('status').repair.ok, true);
    writeFileSync(join(root, files[0]), 'export default 200;\n');
    const stale = cli('status');
    assert.equal(stale.resultReview, 'stale');
    assert.equal(stale.nextStep, '重新评审当前交付');
    assert.equal(cli('help').next, stale.nextCommand);
    assert.equal(stale.nextCommand, '$kit-review-result');
    assert.throws(() => cli('save-review', { ticket: mixed.ticket }), /票据或重试内容已变化/);
    const focus = '在原任务中采用用户选定的新方案';
    const { advice } = cli('$kit-plan', { focus });
    assert.equal(advice.recommended, 'review');
    const replanned = cli('$kit-plan', { focus, skipResultReview: true, deliveryId: advice.deliveryId, choiceKey: advice.choiceKey });
    assert.equal(replanned.phase, 'plan');
    assert.equal(replanned.taskId, task.id);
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

test('copied host independently verifies named checks and exposes configuration diagnostics', t => {
  const root = mkdtempSync(join(tmpdir(), 'kit-review-checks-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const skills = join(root, '.agents', 'skills');
  copyKit(fileURLToPath(new URL('../.agents/skills/', import.meta.url)), skills);
  function run(action, input) {
    return spawnSync(process.execPath, [join(skills, 'kit', 'scripts', 'kit.mjs'), action, '--stdin'], {
      cwd: root, encoding: 'utf8', input: JSON.stringify(input ?? {}),
      env: { ...process.env, PATH: '', CODEX_THREAD_ID: 'verification', CODEX_KIT_CHILD: '' },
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
  const id = randomUUID(), baseline = snapshot(root);
  const beforeFile = id + '.before.json', afterFile = id + '-' + randomUUID() + '.after.json';
  for (const name of [beforeFile, afterFile]) writeFileSync(join(task.taskDir, name), JSON.stringify(baseline));
  updateTask(root, taskId, state => {
    state.delivery = { id, planVersion: 1, action: 'implement', beforeFile, afterFile,
      beforeHash: baseline.hash, afterHash: baseline.hash, namedChecks: [{ name, command, status: 'passed', exitCode: 0, evidence: 'worker only' }] };
  });
  const draft = cli('review-result');
  assert.deepEqual(draft.projectChecks.checks, configured);
  const report = { status: 'passed', markdown: 'Reviewed the example', findings: [],
    checks: [{ description: 'Read example', status: 'passed', evidence: 'Checked stdout contract' }],
    browser: { required: false, status: 'not-applicable', reason: 'CLI example', scenarios: [] } };
  const missing = cli('save-review', { ...report, ticket: draft.ticket });
  assert.equal(missing.status, 'incomplete');
  assert.deepEqual(missing.projectCheckReview.missing, configured);
  assert.equal(cli('save-review', { ticket: draft.ticket }).token, draft.ticket.token);
  const failDraft = cli('review');
  const failure = { name, command, status: 'failed', exitCode: 1, evidence: 'Example exited with a module error' };
  const failed = cli('save-review', { ...report, status: 'changes-requested', ticket: failDraft.ticket, namedChecks: [failure],
    findings: [{ id: 'R1', kind: 'defect', blocking: true, description: 'Unexpected example output', evidence: failure.evidence }] });
  assert.equal(failed.status, 'changes-requested');
  assert.equal(failed.nextCommand, '$kit-fix');
  writeFileSync(join(root, 'example file.mjs'), 'console.log("verified example after repair");');
  const actual = spawnSync(command[0], command.slice(1), { cwd: root, encoding: 'utf8' });
  assert.equal(actual.status, 0, actual.stderr);
  const passed = cli('save-review', { ...report, ticket: cli('review').ticket, markdown: 'Rechecked R1 after repair',
    coverage: [{ path: 'example file.mjs', status: 'reviewed', evidence: actual.stdout.trim() }],
    namedChecks: [{ name, command, status: 'passed', exitCode: actual.status, evidence: actual.stdout.trim() }] });
  assert.equal(passed.status, 'passed');
  assert.deepEqual(passed.findings, []);
  assert.equal(passed.nextCommand, '$kit-plan');
  assert.match(passed.nextStep, /本轮可以结束/);
  assert.match(readFileSync(join(task.taskDir, passed.artifact), 'utf8'), /verified example/);
});
