import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { inspectExec, requireExecSettings, runExec } from '../.agents/skills/kit/scripts/exec-transport.mjs';
import { preflightReviewMaterials, publishReviewMaterials } from '../.agents/skills/kit/scripts/review-materials.mjs';

const command = [process.execPath, fileURLToPath(new URL('./fixtures/exec-cli.mjs', import.meta.url))];
const schema = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'], additionalProperties: false };

function fixture(t, mode) {
  // Native host records use the resolved working directory; temp paths can
  // include a macOS symlink or the Windows runner account's short name.
  const area = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'kit-exec-test-')));
  t.after(() => fs.rmSync(area, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const cwd = path.join(area, 'project with spaces');
  const home = path.join(area, 'home');
  fs.mkdirSync(cwd);
  fs.mkdirSync(home);
  const time = Date.now().toString(16).padStart(12, '0');
  const id = time.slice(0, 8) + '-' + time.slice(8) + '-7abc-8123-aaaaaaaaaaaa';
  const saved = { CODEX_HOME:home, CODEX_THREAD_ID:id, KIT_TEST_EXEC:mode, CODEX_KIT_CHILD:'0' };
  for (const [key, val] of Object.entries(saved)) {
    const old = process.env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    process.env[key] = val;
  }
  const entries = [
    { path: { type:'special', value:{ kind:'root' } }, access:'read' },
    { path: { type:'path', path:cwd }, access:'write' },
  ];
  function host(sandbox, complete = false, paths = entries) {
    const dir = path.join(home, 'sessions', ...new Date().toISOString().slice(0, 10).split('-'));
    fs.mkdirSync(dir, { recursive:true });
    const rows = [
      { type:'session_meta', payload: { id, cwd } },
      { type:'event_msg', payload: { type:'task_started', turn_id:'hostTurn' } },
      { type:'turn_context', payload: { turn_id:'hostTurn', model:'configured-model', effort:'high', cwd,
        sandbox_policy:{ type:sandbox }, file_system_sandbox_policy:{ kind:'restricted', entries:paths } } },
    ];
    if (complete) rows.push({ type:'event_msg', payload:{ type:'task_complete', turn_id:'hostTurn' } });
    fs.writeFileSync(path.join(dir, 'rollout-test-' + id + '.jsonl'), rows.map(r => JSON.stringify(r)).join('\n'));
  }
  host('workspace-write');
  return { cwd, home, host, entries, options: { command, cwd, writing:false, model:'configured-model',
    effort:'high', prompt:'Inspect\nthis exact task', schema, timeoutMs:12_000 } };
}

test('exec probes only current active host settings, never infers a catalog or login', async t => {
  const f = fixture(t, 'ok');
  f.host('read-only');
  const info = await inspectExec(f.options);
  assert.deepEqual(info.hostSettings, { model:'configured-model', effort:'high' });
  assert.equal(info.catalogAvailable, false);
  assert.equal(info.accountType, null);
  f.host('read-only', true);
  assert.equal((await inspectExec(f.options)).hostSettings, null);
  assert.throws(() => requireExecSettings('--settings', 'normal'));
  assert.throws(() => requireExecSettings('model', 'high\n=bad'));
});

for (const writing of [false, true]) test('exec applies bounded native options and reads final receipt, writing=' + writing, async t => {
  const f = fixture(t, 'ok');
  f.host('workspace-write');
  const events = [], observations = [];
  const r = await runExec({ ...f.options, writing,
    onObservation: item => observations.push(item),
    onTurnSending: () => events.push('sending'), onThread: (_, d) => {
      assert.equal(d.model, null);
      assert.equal(d.approvalPolicy, null);
      events.push('thread');
    },
    onTurnCompleted: e => events.push(e.status), onTurnAcknowledged: id => events.push(id) });
  assert.deepEqual(events, ['sending', 'thread', 'completed', 'turn']);
  assert.deepEqual(observations, [
    { type: 'command', id: 'cmd', command: 'npm test', status: 'failed', exitCode: 2, durationMs: 11 },
    { type: 'search', id: 's1' },
  ]);
  assert.equal(r.approvalPolicy, 'never');
  assert.equal(r.model, 'configured-model');
  assert.equal(r.effort, 'high');
  assert.deepEqual(JSON.parse(r.text), { answer:'final' });
  const { args, prompt } = JSON.parse(fs.readFileSync(path.join(f.home, 'invocation.json'), 'utf8'));
  assert.equal(prompt, f.options.prompt);
  assert.equal(args.at(-1), '-');
  assert.equal(args[args.indexOf('--sandbox') + 1], writing ? 'workspace-write' : 'read-only');
  for (const required of ['approval_policy="never"', 'mcp_servers.fixture.enabled=false', 'sandbox_workspace_write.writable_roots=[]',
    '--ignore-rules', 'model_reasoning_effort="high"', 'plugins', 'apps', 'hooks', 'multi_agent_v2']) assert.ok(args.includes(required), required);
  assert.ok(!args.includes('--add-dir') && !args.includes('resume'));
  assert.ok(!fs.existsSync(args[args.indexOf('--output-schema') + 1]));
});

test('fail closed before dispatch for scope, MCP, auto-approval and resumption', async t => {
  const f = fixture(t, 'active-mcp');
  let sent = 0;
  const opts = { ...f.options, onTurnSending: () => sent++ };
  await assert.rejects(runExec({ ...opts, browserReview: true }), /Playwright MCP/);
  f.host('workspace-write', true);
  await assert.rejects(runExec({ ...opts, writing:true }), /读写权限/);
  await assert.rejects(runExec(opts), /读写权限/);
  f.host('read-only');
  await assert.rejects(runExec({ ...opts, writing:true }), /写入权限/);
  f.host('workspace-write', false, [...f.entries, { access:'read', path:{ type:'path', path:path.join(f.cwd,'private') } }]);
  await assert.rejects(runExec({ ...opts, writing:true }), /写入权限/);
  await assert.rejects(runExec(opts), /MCP/);
  f.host('workspace-write', false, [...f.entries, { access:'deny', path:{ type:'path', path:path.join(f.cwd,'private') } }]);
  await assert.rejects(runExec(opts), /文件读取限制/);
  await assert.rejects(runExec({ ...opts, threadId:'foreign' }), /专用子线程/);
  await assert.rejects(runExec({ ...opts, approvalMode:'auto' }), /never/);
  assert.equal(sent, 0);
});

test('exec verifies the indexed material in its native read-only sandbox before sending a turn', async t => {
  const f = fixture(t, 'ok');
  const descriptor = publishReviewMaterials(f.cwd, { id: '临时 任务' }, {}, { plan: 'Review this file' });
  const file = path.join(f.cwd, descriptor.file);
  const source = { ...descriptor, file, reader: fileURLToPath(new URL('../.agents/skills/kit/scripts/review-materials.mjs', import.meta.url)) };
  let sent = 0;
  const options = { ...f.options, onTurnSending: () => sent++, preflightReview: async (execute, cwd) => {
    assert.equal(cwd, f.cwd);
    await preflightReviewMaterials(source, file, execute);
    return f.options.prompt;
  } };
  f.host('read-only', true);
  await assert.rejects(runExec(options), /读写权限/);
  f.host('read-only');
  await runExec(options);
  fs.writeFileSync(file, '{}');
  await assert.rejects(runExec(options), /SHA-256.*kit-resume/);
  assert.equal(sent, 1);
});

for (const mode of ['no-record', 'foreign', 'changed-model']) test('actual settings come only from exact native record: ' + mode, async t => {
  const f = fixture(t, mode);
  const r = await runExec(f.options);
  assert.equal(r.model, mode === 'changed-model' ? 'configured-model' : null);
  assert.equal(r.effort, mode === 'changed-model' ? 'low' : null);
  assert.ok(r.text);
});

for (const mode of ['no-receipt', 'missing-completion', 'nonzero', 'bad-jsonl', 'host', 'error', 'premature-failure', 'malformed-failure', 'foreign-failure']) {
  test('exec cannot adopt malformed, incomplete or foreign output: ' + mode, async t => {
    const f = fixture(t, mode);
    let terminal, sent = 0;
    await assert.rejects(runExec({ ...f.options, onTurnCompleted: event => { terminal = event; }, onTurnSending: () => sent++ }));
    assert.deepEqual(terminal, mode === 'no-receipt' ? { status: 'completed' } :
      mode === 'error' ? { status: 'failed', turnId: 'turn' } : undefined);
    assert.equal(sent, 1);
  });
}
