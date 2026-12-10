import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { addQuestions } from '../.agents/skills/kit/scripts/questions.mjs';
import { readTask, updateTask } from '../.agents/skills/kit/scripts/store.mjs';

test('installed use and poll are read-only for a live run; resume transfers its pending question', t => {
  const root = mkdtempSync(join(tmpdir(), 'kit run control '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const skills = join(root, '.agents', 'skills');
  cpSync(fileURLToPath(new URL('../.agents/skills/', import.meta.url)), skills, { recursive: true });
  function cli(session, action, input = {}) {
    const child = spawnSync(process.execPath, [join(skills, 'kit', 'scripts', 'kit.mjs'), action, '--stdin'], {
      cwd: root, input: JSON.stringify(input), encoding: 'utf8',
      env: { ...process.env, CODEX_THREAD_ID: session, CODEX_KIT_CHILD: '', CODEX_KIT_TRANSPORT: 'app-server' },
    });
    if (child.status !== 0) throw Error(child.error?.message || child.stderr || child.stdout);
    return JSON.parse(child.stdout);
  }
  const { id } = cli('alice', 'new', { requestId: randomUUID(), requirement: 'Select a report language' });
  const runId = randomUUID();
  const [q] = updateTask(root, id, state => {
    state.draft = null;
    state.run = { id: runId, pid: process.pid, hostThreadId: 'alice', action: 'review-plan', status: 'waiting', threadId: 'original-child' };
    return addQuestions(state, 'review-plan', [{ id: 'language', question: 'Language?', options: ['English', '中文'] }], runId);
  });
  const answer = { answers: [{ id: q.id, answer: '中文' }] };
  const other = cli('carol', 'new', { requestId: randomUUID(), requirement: 'Separate task' });
  assert.throws(() => cli('alice', 'use', { id: other.id }), /活动运行/);
  assert.throws(() => cli('alice', 'new', { requestId: randomUUID(), requirement: 'Another task' }), /活动运行/);
  const revision = readTask(root, id).revision;
  cli('bob', 'use', { id });
  assert.equal(cli('bob', 'poll', { runId }).run.id, runId);
  assert.equal(cli('bob', 'wait', { runId }).event, 'questions');
  assert.equal(readTask(root, id).revision, revision);
  assert.throws(() => cli('bob', 'answer', answer), /主会话/);
  assert.throws(() => cli('bob', 'resume', { runId: randomUUID() }), /运行已变化/);
  const resumed = cli('bob', 'resume', { runId });
  assert.equal(resumed.run.id, runId);
  assert.equal(resumed.run.threadId, 'original-child');
  assert.equal(resumed.run.answerHostSessionId, 'bob');
  assert.throws(() => cli('alice', 'answer', answer), /主会话/);
  assert.throws(() => cli('alice', 'cancel-run', { runId }), /接管/);
  assert.throws(() => cli('bob', 'cancel-run', { runId: randomUUID() }), /运行 ID/);
  cli('bob', 'answer', answer);
  assert.equal(readTask(root, id).questions[0].answer, '中文');
  assert.throws(() => cli('alice', 'reconcile', { confirmedStopped: true }), /runId/);
  assert.throws(() => cli('alice', 'poll', { runId: randomUUID() }));
  mkdirSync(join(root, '.codex'));
  writeFileSync(join(root, '.codex', 'kit.json'), '{"transport":"unknown"}');
  assert.equal(cli('bob', 'status').transport.selected, 'app-server');
  assert.ok(cli('bob', 'cancel-run', { runId }).cancelRequestedAt);
  updateTask(root, id, s => {
    s.runs = [{ ...s.run, status: 'completed', planReviewToken: 'original' }];
    s.run = null;
    s.reviews = [
      { token: 'original', status: 'passed', artifact: 'first.md' },
      { token: 'newer', status: 'changes-requested', artifact: 'second.md' },
    ];
  });
  const completed = cli('bob', 'wait', { runId });
  assert.equal(completed.event, 'finished');
  assert.equal(completed.report.artifact, 'first.md');
  assert.throws(() => cli('bob', 'wait'));
});

test('doctor reports an unavailable App Server and probes exec only as an explicit alternative', t => {
  const root = mkdtempSync(join(tmpdir(), 'kit doctor transport '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const skills = join(root, '.agents', 'skills');
  cpSync(fileURLToPath(new URL('../.agents/skills/', import.meta.url)), skills, { recursive: true });
  const bin = join(root, 'diagnostic-cli.mjs');
  writeFileSync(bin, "if (process.argv.slice(2).join(' ') === 'exec --version') console.log('codex-cli 1.0.0'); else process.exitCode = 1;");
  const env = { ...process.env, CODEX_KIT_CLI: bin, CODEX_KIT_CHILD: '' };
  delete env.CODEX_KIT_TRANSPORT;
  function doctor(expectedExit) {
    const r = spawnSync(process.execPath, [join(skills, 'kit', 'scripts', 'kit.mjs'), 'doctor'], { cwd: root, env, encoding: 'utf8' });
    assert.equal(r.status, expectedExit, r.stderr);
    return JSON.parse(r.stdout);
  }
  const original = doctor(1);
  assert.equal(original.transport.selected, 'app-server');
  assert.equal(original.ok, false);
  assert.ok(original.cliError && original.execAlternative);
  mkdirSync(join(root, '.codex'));
  writeFileSync(join(root, '.codex', 'kit.json'), JSON.stringify({ transport: 'exec' }));
  writeFileSync(join(skills, 'kit', 'references', 'obsolete.md'), 'old reference');
  mkdirSync(join(skills, 'kit-unrelated'));
  writeFileSync(join(skills, 'kit-unrelated', 'SKILL.md'), 'another tool');
  const changed = doctor(0);
  assert.equal(changed.transport.selected, 'exec');
  assert.equal(changed.ok, true);
  assert.deepEqual(changed.packageExtras, ['kit/references/obsolete.md']);
  assert.equal(changed.availableModels, null);
});

test('wait ignores progress and answered questions and returns only the bound review event', async () => {
  const { waitForReview } = await import('../.agents/skills/kit/scripts/review-wait.mjs');
  const run = { action: 'review-result', status: 'waiting', threadId: 'reviewer' };
  const state = { taskId: 'task', runId: 'id', run, current: true, live: true, questions: [{ answer: 'yes' }] };
  let reads = 0;
  const terminal = await waitForReview(() => ({ ...state, current: ++reads < 3 }), async () => {});
  assert.equal(reads, 3);
  assert.equal(terminal.event, 'finished');
  const approval = await waitForReview(() => ({ ...state, run: { ...run, pendingApprovals: [{ status: 'pending' }] } }));
  assert.equal(approval.threadId, 'reviewer');
  assert.equal(approval.event, 'approval');
  assert.equal((await waitForReview(() => ({ ...state, live: false }))).nextCommand, '$kit-resume');
});
