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
import { fileURLToPath } from 'node:url';
import { updateTask } from '../.agents/skills/kit/scripts/store.mjs';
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
    function cli(action, input = {}, session = 'one') {
      const p = spawnSync(process.execPath, [join(folder, 'scripts', 'kit.mjs'), action, '--stdin'], {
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
    const [q] = cli('ask', { questions: [{ id: 'language', question: '语言？', options: ['中文', '英文'] }] });
    assert.throws(() => cli('save-plan', {}));
    cli('answer', { answers: [{ id: q.id, answer: '中文' }] });
    assert.equal(cli('resume').draft.phase, 'plan');
    const plan = {
      markdown: '生成中文问候',
      deliverables: [{ id: 'D1', description: '问候文件' }],
      scope: ['hello.txt'],
      acceptance: ['UTF-8 中文问候'],
      baseVersion: 0,
    };
    const original = task.draft;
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
    cli('save-plan', { ...plan, ...credentials(latest) });
    assert.equal(cli('status').planVersion, 1);
    assert.equal(cli('help').task.hostSessionId, 'one');
    assert.equal(cli('help').task.taskId, task.id);
    assert.equal(cli('status', {}, 'two').task, null);
    cli('use', { id: task.id }, 'two');
    assert.equal(cli('status', {}, 'two').id, task.id);
    const revision = cli('revise-plan', { focus: '补充编码' });
    cli('save-plan', { ...plan, markdown: '生成 UTF-8 问候', ...credentials(revision) });
    assert.equal(cli('status').planVersion, 2);
    assert.ok(existsSync(join(root, '.codex-workflow')));

    // Supply the prerequisite delivery; this test exercises the copied host
    // CLI's result-review workflow without charging a real model turn.
    updateTask(root, task.id, (state) => {
      state.delivery = { id: 'delivery-one', planVersion: 2 };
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
    assert.throws(() => cli('save-review', { ...incomplete, status: 'passed' }));
    writeFileSync(join(root, 'hello.txt'), '你好');
    assert.throws(() => cli('save-review', incomplete), /Workspace changed/);
    const fresh = cli('restart-review', {}, 'two');
    assert.notEqual(fresh.ticket.token, draft.ticket.token);
    assert.throws(() => cli('save-review', incomplete));
    assert.equal(cli('resume').draft.ticket.token, fresh.ticket.token);
    assert.equal(cli('save-review', { ...incomplete, ticket: fresh.ticket }).status, 'incomplete');
    assert.equal(cli('status').resultReview, 'incomplete');
    writeFileSync(join(root, 'hello.txt'), '再见');
    const stale = cli('status');
    assert.equal(stale.resultReview, 'stale');
    assert.equal(stale.nextStep, '重新评审当前交付');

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
