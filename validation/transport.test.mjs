import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectCodex, nativeCommand, readChildTurn, runCodex } from '../.agents/skills/kit/scripts/transport.mjs';
import { preflightReviewMaterials, publishReviewMaterials } from '../.agents/skills/kit/scripts/review-materials.mjs';
import { fixtureHost } from './fixtures/host-record.mjs';

const fixture = fileURLToPath(new URL('./fixtures/transport-server.mjs', import.meta.url));
const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false };

test('machine-local CLI override resolves native and JS entry points without a shell', async t => {
  const previous = process.env.CODEX_KIT_CLI;
  t.after(() => {
    if (previous === undefined) delete process.env.CODEX_KIT_CLI;
    else process.env.CODEX_KIT_CLI = previous;
  });
  process.env.CODEX_KIT_CLI = process.execPath;
  const [native] = nativeCommand();
  assert.ok(path.isAbsolute(native));
  process.env.CODEX_KIT_CLI = fixture;
  assert.deepEqual(nativeCommand(), [process.execPath, await realpath(fixture)]);
  for (const invalid of ['relative/codex', fixture + '.cmd', fixture + '.missing']) {
    process.env.CODEX_KIT_CLI = invalid;
    assert.throws(() => nativeCommand());
  }
});

async function setup(t, scenario, created) {
  const cwd = await mkdtemp(path.join(tmpdir(), 'kit-transport-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const log = path.join(cwd, 'messages.jsonl');
  const host = fixtureHost(path.join(cwd, 'codex-home'), cwd, created);
  for (const [key, value] of Object.entries(host.env)) {
    const old = process.env[key];
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
    process.env[key] = value;
  }
  const messages = async () => (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  return { host, messages, options: { cwd, command: [process.execPath, fixture, scenario, log],
    model: 'second', effort: 'high', prompt: 'Return the result.', writing: false, schema } };
}

test('an aliased workspace sends its physical root and can read its child history', async t => {
  const { options, messages } = await setup(t, 'normal');
  const links = await mkdtemp(path.join(tmpdir(), 'kit-alias-'));
  t.after(() => rm(links, { recursive: true, force: true }));
  const alias = path.join(links, 'project');
  await symlink(options.cwd, alias, 'junction');
  const result = await runCodex({ ...options, cwd: alias });
  const request = (await messages()).find(m => m.method === 'thread/start').params;
  assert.deepEqual(request.runtimeWorkspaceRoots, [await realpath(options.cwd)]);
  assert.equal(request.cwd, request.runtimeWorkspaceRoots[0]);
  const turn = await readChildTurn({ ...options, cwd: alias, threadId: result.threadId });
  assert.equal(turn.status, 'completed');
});

test('inspection reads every catalog page and limits credential information to account type', async t => {
  const { options } = await setup(t, 'normal');
  const info = await inspectCodex(options);
  assert.equal(info.model, 'second');
  assert.equal(info.effort, 'high');
  assert.deepEqual(info.models.map(m => [m.id, m.efforts]), [['first', ['high']], ['second', ['high']]]);
  assert.equal(info.accountType, 'chatgpt');
  assert.equal(info.cliVersion, '1.2.3');
  assert.ok(path.isAbsolute(info.cliPath));
  assert.doesNotMatch(JSON.stringify(info), /do-not-emit|private@/);
});

for (const [scenario, expected] of [['live-host', { model:'host-model',effort:'xhigh' }], ['unloaded-host',null], ['normal',null]]) {
  test('host metadata inspection: ' + scenario, async t => {
    const { options, messages } = await setup(t,scenario);
    const info = await inspectCodex(options);
    assert.deepEqual(info.hostSettings,expected);
    const wire = await messages();
    assert.deepEqual(wire.find(m=>m.method==='thread/read').params,{ threadId:process.env.CODEX_THREAD_ID,includeTurns:false });
    assert.ok(!wire.some(m=>m.method==='thread/resume' || m.method==='thread/start'));
  });
}

test('an active native turn supplies the current model when the CLI has only unloaded host metadata', async t => {
  const { options, host, messages } = await setup(t, 'normal');
  host.write({ settings: { ...host.context, model: 'second', effort: 'high' } });
  assert.deepEqual((await inspectCodex(options)).hostSettings, { model: 'second', effort: 'high' });
  host.write({ settings: { ...host.context, model: 'second', effort: 'low' } });
  await assert.rejects(runCodex({ ...options, writing: true }), /思考强度/);
  assert.ok(!(await messages()).some(row => row.method === 'turn/start'));
});

test('review requests read-only isolation, forwards real answers and reads the completed item', async t => {
  const { options, messages } = await setup(t, 'questions');
  const started = [];
  const result = await runCodex({ ...options, onThread: async id => started.push(id), onQuestions: async questions => {
    assert.equal(questions[0].id, 'flavor');
    return { flavor: { answers: ['vanilla'] } };
  } });
  assert.deepEqual(started, ['kit-thread']);
  assert.equal(result.text, '{"ok":true}');
  const wire = await messages();
  const thread = wire.find(m => m.method === 'thread/start').params;
  assert.equal(thread.sandbox, 'read-only');
  assert.equal(thread.config['mcp_servers.external.enabled'], false);
  assert.equal(thread.config['features.plugins'], false);
  assert.equal(thread.approvalPolicy, 'never');
  assert.deepEqual(wire.find(m => m.id === 'ask').result, { answers: { flavor: { answers: ['vanilla'] } } });
  assert.deepEqual(wire.find(m => m.method === 'turn/start').params.outputSchema, schema);
});

for (const mode of ['readable', 'material-denied', 'inactive']) test('indexed review preflight before turn: ' + mode, async t => {
  const { options, host, messages } = await setup(t, mode);
  const descriptor = publishReviewMaterials(options.cwd, { id: '临时 项目' }, {}, { plan: 'Review this file' });
  const file = path.join(options.cwd, descriptor.file);
  const source = { ...descriptor, file, reader: fileURLToPath(new URL('../.agents/skills/kit/scripts/review-materials.mjs', import.meta.url)) };
  host.write({ settings: { ...host.context, file_system_sandbox_policy: { kind: 'restricted', entries: [
    { access: 'read', path: { type: 'special', value: { kind: 'root' } } },
  ] } }, tail: mode === 'inactive' ? [{ type: 'event_msg', payload: { type: 'task_complete', turn_id: host.context.turn_id } }] : [] });
  const review = runCodex({ ...options, preflightReview: async execute => {
    await preflightReviewMaterials(source, file, execute);
    return options.prompt;
  } });
  if (mode === 'readable') await review;
  else await assert.rejects(review, mode === 'material-denied' ? /open.*EPERM.*kit-resume/ : /active host/);
  const wire = await messages();
  const probe = wire.find(message => message.method === 'command/exec');
  if (mode === 'inactive') assert.equal(probe, undefined);
  else {
    assert.deepEqual(probe.params.sandboxPolicy, { type: 'readOnly', writableRoots: [] });
    assert.equal(probe.params.outputBytesCap, undefined);
    assert.equal(probe.params.cwd, await realpath(options.cwd));
    assert.deepEqual(probe.params.command, [process.execPath, source.reader, file, descriptor.sha256, '--probe']);
  }
  const turn = wire.findIndex(message => message.method === 'turn/start');
  if (mode === 'readable') assert.ok(turn > wire.indexOf(probe));
  else assert.equal(turn, -1);
});

test('withdrawal suppresses a late callback and only withdraws the matching typed request ID and thread', async t => {
  const { options, messages } = await setup(t, 'withdraw');
  let released;
  const withdrawn = new Promise(resolve => { released = resolve; });
  let resolvedId;
  const interactions = new Set();
  const result = await runCodex({ ...options, timeoutMs: 6000,
    onQuestionsWithdrawn: id => { resolvedId = id; released(); },
    onQuestions: async (questions, signal, id) => {
      interactions.add(id);
      await withdrawn;
      if (questions.length === 2) {
        assert.equal(signal.aborted, true);
        assert.equal(resolvedId, id);
        return { first: { answers: ['late'] }, second: { answers: ['late'] } };
      }
      assert.equal(signal.aborted, false);
      return { kept: { answers: ['real answer'] } };
    } });
  assert.equal(result.text, '{"ok":true}');
  assert.equal(interactions.size, 2);
  const wire = await messages();
  assert.ok(wire.some(row => row.id === '7' && row.result?.answers.kept));
  assert.ok(!wire.some(row => row.id === 7 && (row.result || row.error)));
});

test('completed command and search observations stay within the selected turn and can be restored from history', async t => {
  const { options } = await setup(t, 'observations');
  const observations = [];
  await runCodex({ ...options, onObservation: item => observations.push(item) });
  assert.deepEqual(observations, [
    { type: 'command', id: 'c1', command: 'npm test', exitCode: 3, status: 'failed', durationMs: 15 },
    { type: 'search', id: 's1' },
  ]);
  const historical = await setup(t, 'history-evidence');
  const read = await readChildTurn({ ...historical.options, threadId: 'kit-thread', turnId: 'kit-turn' });
  assert.deepEqual(read.observations, observations);
});

test('an approved native decision lets a workspace write stage finish', async t => {
  const { options, messages } = await setup(t, 'approved');
  const result = await runCodex({ ...options, writing:true, approvalMode:'auto' });
  assert.equal(result.text, '{"ok":true}');
  const start = (await messages()).find(m=>m.method==='thread/start').params;
  assert.equal(start.sandbox, 'workspace-write');
  assert.equal(start.approvalsReviewer, 'auto_review');
});

test('an omitted approval mode copies the active continuation, including granular restrictions', async t => {
  const lastWeek = new Date(Date.now() - 7 * 86_400_000);
  const { host, options, messages } = await setup(t, 'normal', lastWeek);
  const dir = path.join(host.env.CODEX_HOME, 'sessions', ...new Date().toISOString().slice(0, 10).split('-'));
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, path.basename(host.file).replace('.jsonl', '_01a25940-3abb-7e63-8857-eac7c27c1c80.jsonl'));
  host.write({ destination: file, settings: { ...host.context, approval_policy: { granular: {
    rules: false, sandbox_approval: true, mcp_elicitations: false } }, approvals_reviewer: 'guardian_subagent' } });
  process.env.KIT_FIXTURE_HOST_PATH = file;
  t.after(() => { delete process.env.KIT_FIXTURE_HOST_PATH; });
  await runCodex({ ...options, writing: true });
  const thread = (await messages()).find(m => m.method === 'thread/start').params;
  assert.equal(thread.approvalsReviewer, 'auto_review');
  assert.deepEqual(thread.approvalPolicy, { granular: { rules: false, sandbox_approval: true, mcp_elicitations: false,
    request_permissions: false, skill_approval: false } });
});

test('writes stop before dispatch for unverified, read-only, or conflicting host or child approval settings', async t => {
  for (const issue of ['wrong-reviewer', 'wrong-policy', 'foreign-record', 'other-workspace', 'completed', 'unknown-policy',
    'missing-reviewer', 'ambiguous', 'path-outside', 'read-only-host', 'explicit-auto', 'restricted-fs',
    'host-read-error', 'new-turn', 'other-session']) {
    const { host, options, messages } = await setup(t, issue);
    const settings = { ...host.context };
    const metadata = { ...host.meta };
    const tail = [];
    if (issue === 'foreign-record') metadata.id = 'foreign-thread';
    if (issue === 'other-session') metadata.session_id = 'other-session';
    if (issue === 'other-workspace') metadata.cwd = settings.cwd = path.dirname(options.cwd);
    if (issue === 'completed') tail.push({ type: 'event_msg', payload: { type: 'task_complete', turn_id: settings.turn_id } });
    if (issue === 'new-turn') tail.push({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'next-turn' } });
    if (issue === 'unknown-policy') settings.approval_policy = { future: true };
    if (issue === 'missing-reviewer') delete settings.approvals_reviewer;
    if (issue === 'read-only-host') settings.sandbox_policy = { type: 'read-only' };
    if (issue === 'restricted-fs') settings.file_system_sandbox_policy = {
      kind: 'restricted', entries: [{ access: 'read', path: { type: 'special', value: { kind: 'root' } } }] };
    if (issue === 'explicit-auto') settings.approvals_reviewer = 'user';
    if (issue === 'ambiguous') host.write({ destination: host.file.replace('.jsonl', '_01a25940-3abb-7e63-8857-eac7c27c1c80.jsonl') });
    if (issue === 'path-outside') {
      process.env.KIT_FIXTURE_HOST_PATH = path.join(options.cwd, path.basename(host.file));
      host.write({ destination: process.env.KIT_FIXTURE_HOST_PATH });
    }
    host.write({ metadata, settings, tail });
    try {
      await assert.rejects(runCodex({ ...options, writing: true, approvalMode: issue === 'explicit-auto' ? 'auto' : 'inherit' }),
        { code: 'KIT_APPROVAL_BLOCKED' }, issue);
      assert.ok(!(await messages()).some(m => m.method === 'turn/start'), issue);
    } finally { delete process.env.KIT_FIXTURE_HOST_PATH; }
  }
});

test('manual and never host settings override machine defaults on a writing child', async t => {
  const { host, options, messages } = await setup(t, 'normal');
  host.write({ settings: { ...host.context, approval_policy: 'never', approvals_reviewer: 'user' } });
  await runCodex({ ...options, writing: true });
  const thread = (await messages()).find(m => m.method === 'thread/start').params;
  assert.equal(thread.approvalPolicy, 'never');
  assert.equal(thread.approvalsReviewer, 'user');
});

test('only a finished writer turn with the same active approval settings is reused for a fix', async t => {
  for (const [scenario, turnId, reviewer, method] of [
    ['normal', 'kit-turn', 'auto_review', 'thread/resume'],
    ['normal', 'kit-turn', 'user', 'thread/start'],
    ['normal', 'different-turn', 'auto_review', 'thread/start'],
    ['foreign', 'kit-turn', 'auto_review', 'thread/start'],
    ['multi-turn-busy', 'kit-turn', 'auto_review', null],
  ]) {
    const { options, messages } = await setup(t, scenario);
    const priorWriter = { threadId: 'kit-thread', turnId, approvalHost: 'private-stdio',
      approvalPolicy: 'on-request', approvalsReviewer: reviewer };
    let actual;
    const attempt = runCodex({ ...options, writing: true, priorWriter, onThread: (_, details) => { actual = details; } });
    if (method) await attempt;
    else await assert.rejects(attempt, /活动回合/);
    const starts = (await messages()).filter(row => ['thread/start', 'thread/resume'].includes(row.method));
    assert.deepEqual(starts.map(row => row.method), method ? [method] : []);
    assert.equal(actual?.previousWriterTurnId, method === 'thread/resume' ? turnId : undefined);
  }
});

test('writer history attributes a lost acknowledgement only to the run that issued the fix', async t => {
  const { options, messages } = await setup(t, 'writer-history');
  const initial = await readChildTurn({ ...options, threadId: 'kit-thread', turnId: 'implementation', writerRunId: 'implementation-id' });
  assert.equal(initial.text, 'implementation receipt');
  const previous = { ...options, threadId: 'kit-thread', previousTurnId: 'implementation' };
  const result = await readChildTurn({ ...previous, writerRunId: 'repair-id' });
  assert.equal(result.text, 'repair receipt');
  assert.equal(result.writerRunId, 'repair-id');
  assert.equal(result.turnId, 'repair');
  await assert.rejects(readChildTurn({ ...previous, writerRunId: 'unrelated' }), /history does not match/);
  await assert.rejects(readChildTurn({ ...previous, turnId: 'implementation' }), /history does not match/);
  assert.ok(!(await messages()).some(row => row.method === 'turn/start'));
});

test('dispatch journal distinguishes pre-send failure, lost response, and acknowledged turn', async t => {
  for (const scenario of ['journal-failed', 'lost-ack', 'approved']) {
    const { options, messages } = await setup(t, scenario);
    const events = [];
    const run = runCodex({ ...options, writing: true,
      onThread: () => events.push('thread'),
      onTurnSending: () => {
        events.push('sending');
        if (scenario === 'journal-failed') throw Error('journal failed');
      },
      onTurnAcknowledged: turnId => events.push(turnId),
    });
    if (scenario === 'approved') await run;
    else await assert.rejects(run, scenario === 'lost-ack' ? /exited/ : /journal failed/);
    assert.equal((await messages()).some(m => m.method === 'turn/start'), scenario !== 'journal-failed');
    assert.deepEqual(events, scenario === 'approved' ? ['thread', 'sending', 'kit-turn'] : ['thread', 'sending']);
  }
});

test('history recovery reads an identified child and never starts or resumes a turn', async t => {
  const { options, messages } = await setup(t, 'normal');
  assert.deepEqual(await readChildTurn({ ...options, threadId: 'kit-thread', turnId: 'kit-turn' }),
    { turnId: 'kit-turn', status: 'completed', text: '{"ok":true}' });
  const wire = await messages();
  assert.deepEqual(wire.find(m => m.method === 'thread/read').params, { threadId: 'kit-thread', includeTurns: true });
  assert.ok(!wire.some(m => ['thread/start', 'thread/resume', 'turn/start'].includes(m.method)));
  await assert.rejects(readChildTurn({ ...options, threadId: 'kit-thread', turnId: 'different' }), /match/);
  const foreign = await setup(t, 'foreign');
  await assert.rejects(readChildTurn({ ...foreign.options, threadId: 'other-thread' }), /verify/);
});

test('a writing stage resumes the dedicated child and inherits approval settings', async t => {
  const { options, messages } = await setup(t, 'normal');
  await runCodex({ ...options, writing: true, threadId: 'kit-thread' });
  const wire = await messages();
  const thread = wire.find(m => m.method === 'thread/resume').params;
  assert.equal(thread.sandbox, 'workspace-write');
  assert.equal(thread.approvalPolicy, 'on-request');
  assert.equal(thread.approvalsReviewer, 'auto_review');
  assert.equal(thread.threadId, 'kit-thread');
});

test('browser review inherits native approvals, isolates Playwright and verifies live and historical calls', async t => {
  const { host, options, messages } = await setup(t, 'native-browser');
  host.write({ settings: { ...host.context, sandbox_policy: { type: 'read-only' } } });
  const approvals = [], observed = [], checkpoints = [];
  const browserOutputDir = path.join(options.cwd, '.codex-workflow', 'tasks', 'evidence');
  await runCodex({ ...options, browserOutputDir, browserReview: true, resultReview: true, threadId: 'kit-thread',
    onApproval: e => approvals.push(e), onObservation: e => observed.push(e),
    onProgress: e => { if (e.kind === 'review-checkpoint') checkpoints.push(e.text); } });
  const wire = await messages();
  const started = wire.find(m => m.method === 'thread/resume').params;
  assert.equal(started.approvalsReviewer, 'auto_review');
  assert.deepEqual(started.approvalPolicy, { granular: { sandbox_approval: false, rules: false,
    skill_approval: false, request_permissions: false, mcp_elicitations: true } });
  assert.equal(started.sandbox, 'read-only');
  assert.equal(started.config['mcp_servers.external.enabled'], false);
  assert.equal(started.config['mcp_servers.playwright.enabled'], undefined);
  assert.deepEqual(started.config['mcp_servers.playwright.args'], ['-y', '@playwright/mcp@latest', '--isolated', '--output-dir', browserOutputDir]);
  assert.deepEqual(checkpoints, ['Inspecting review page.']);
  assert.deepEqual(approvals.map(e => e.status), ['pending', 'resolved', 'approved']);
  assert.ok(!wire.some(m => m.id === 44 && ('result' in m || 'error' in m)));
  assert.deepEqual(observed, [{ type: 'playwright', id: 'browser-item', tool: 'browser_snapshot', status: 'completed' }]);
  const history = await readChildTurn({ ...options, review: true, browserReview: true, threadId: 'kit-thread', turnId: 'kit-turn' });
  assert.deepEqual(history.observations, observed);
  assert.doesNotMatch(JSON.stringify({ approvals, observed }), /private page data|private approval/);
});

test('browser review preserves host never and disabled MCP elicitations', async t => {
  const granular = { granular: { sandbox_approval: true, rules: true, request_permissions: true, skill_approval: true, mcp_elicitations: false } };
  for (const policy of ['never', granular]) {
    const { options, host, messages } = await setup(t, 'native-browser');
    host.write({ settings: { ...host.context, approval_policy: policy } });
    await assert.rejects(runCodex({ ...options, browserReview: true }), { code: 'KIT_APPROVAL_BLOCKED' });
    const started = (await messages()).find(m => m.method === 'thread/start').params;
    assert.deepEqual(started.approvalPolicy, policy === 'never' ? 'never' :
      { granular: { sandbox_approval: false, rules: false, request_permissions: false, skill_approval: false, mcp_elicitations: false } });
  }
});

test('browser review keeps a disconnected approval pending and never grants a failed operation', async t => {
  for (const [scenario, statuses] of [
    ['native-browser-disconnect', ['pending']],
    ['native-browser-failed', ['pending', 'resolved', 'unsupported']],
    ['native-browser-guardian-denied', ['pending', 'denied']],
  ]) {
    const { options, messages } = await setup(t, scenario);
    const approvals = [];
    const run = runCodex({ ...options, browserReview: true, onApproval: e => {
      assert.equal(e.itemId, 'browser-item');
      approvals.push(e.status);
    } });
    if (scenario === 'native-browser-disconnect') await assert.rejects(run);
    else assert.equal((await run).text, '{"ok":true}');
    assert.deepEqual(approvals, statuses);
    assert.equal((await messages()).filter(m => m.method === 'turn/start').length, 1);
    assert.ok(!(await messages()).some(m => m.id === 44 && m.result));
  }
});

test('MCP approval requires native correlation and never enters business questions', async t => {
  for (const correlated of [true, false]) {
    const { options, messages } = await setup(t, correlated ? 'native-browser-correlated' : 'native-browser-standalone');
    const approvals = [];
    await runCodex({ ...options, browserReview: true, onApproval: e => approvals.push(e),
      onQuestions: () => assert.fail('Native approval was routed to business questions') });
    assert.deepEqual(approvals.map(e => e.status), ['pending', 'resolved', correlated ? 'approved' : 'unsupported']);
    assert.ok(approvals.every(e => e.itemId === (correlated ? 'browser-item' : undefined)));
    assert.ok(!(await messages()).some(m => m.id === 44 && m.result));
  }
});

test('closing a review host detaches the daemon turn and explicit cancellation interrupts it', async t => {
  for (const detach of [true, false]) {
    const { options, messages } = await setup(t, 'native-browser');
    const stop = new AbortController();
    const reason = detach ? Object.assign(Error('Host closed'), { code: 'KIT_HOST_DETACHED' }) : Error('User cancelled run');
    const approvals = [];
    await assert.rejects(runCodex({ ...options, browserReview: true, signal: stop.signal, onApproval: event => {
      approvals.push(event.status);
      if (event.status === 'pending') setImmediate(() => stop.abort(reason));
    } }), error => error === reason);
    const wire = await messages();
    assert.deepEqual(approvals, detach ? ['pending'] : ['pending', 'withdrawn']);
    assert.equal(wire.filter(m => m.method === 'turn/start').length, 1);
    assert.equal(wire.filter(m => m.method === 'turn/interrupt').length, detach ? 0 : 1);
    assert.ok(!wire.some(m => m.id === 44 && m.result));
  }
});

test('a pending native writer stays attached to the daemon after host or proxy loss; cancellation and timeout still interrupt it', async t => {
  for (const mode of ['detach', 'disconnect', 'cancel', 'timeout']) {
    const { options, messages } = await setup(t, mode === 'disconnect' ? 'native-writer-disconnect' : 'native-cancel');
    const stop = new AbortController();
    const approvals = [];
    const detached = ['detach', 'disconnect'].includes(mode);
    await assert.rejects(runCodex({ ...options, writing: true, signal: stop.signal, timeoutMs: 6000,
      onApproval: event => {
        approvals.push(event);
        if (event.status === 'pending' && ['detach', 'cancel'].includes(mode)) {
          const reason = mode === 'detach' ? Object.assign(Error('Host closed'), { code: 'KIT_HOST_DETACHED' }) : Error('User cancelled run');
          setImmediate(() => stop.abort(reason));
        }
      } }));
    assert.deepEqual(approvals.map(e => e.status), detached ? ['pending'] : ['pending', 'withdrawn'], mode);
    const wire = await messages();
    assert.equal(wire.filter(m => m.method === 'turn/start').length, 1, mode);
    assert.equal(wire.filter(m => m.method === 'turn/interrupt').length, detached ? 0 : 1, mode);
    assert.ok(!wire.some(m => m.id === 13 && (m.result || m.error)), mode);
  }
});

test('browser review never overrides a disabled server or switches to private stdio', async t => {
  for (const scenario of ['native-browser-disabled', 'native-browser-offline', 'normal']) {
    const { options } = await setup(t, scenario);
    await assert.rejects(runCodex({ ...options, browserReview: true }), { code: 'KIT_APPROVAL_BLOCKED' });
    await assert.rejects(runCodex({ ...options, browserReview: true, approvalHost: 'private-stdio' }), { code: 'KIT_APPROVAL_BLOCKED' });
  }
});

for (const [scenario, statuses, failure] of [
  ['native-command', ['pending', 'resolved', 'approved']],
  ['native-file', ['pending', 'resolved', 'approved']],
  ['native-deny', ['pending', 'resolved', 'denied'], /denied/],
  ['native-withdraw', ['pending', 'resolved']],
  ['native-replay', ['pending', 'resolved', 'approved']],
  ['native-foreign', ['pending', 'resolved', 'approved']],
  ['native-conflict', [], /Conflicting/],
  ['native-wide', ['unsupported'], /scope/],
  ['native-permissions', ['unsupported'], /scope/],
  ['native-wrong-turn', [], /another turn/],
  ['native-cancel', ['pending', 'withdrawn'], /abort/i],
]) {
  test('native daemon owns the decision: ' + scenario, async t => {
    const { options, messages } = await setup(t, scenario);
    const records = [];
    const stop = new AbortController();
    const stage = runCodex({ ...options, writing: true, timeoutMs: 12_000, signal: stop.signal,
      onApproval: event => {
        records.push(event);
        if (scenario === 'native-cancel' && event.status === 'pending') setImmediate(() => stop.abort());
      },
      onQuestions: () => assert.fail('A business question was presented as a permission decision'),
    });
    if (failure) await assert.rejects(stage, failure);
    else assert.equal((await stage).text, '{"ok":true}');
    // A conflicting duplicate may arrive in a later event-loop read after
    // the first pending event. Neither request may have been granted.
    if (scenario === 'native-conflict') assert.ok(records.every(e => ['pending', 'withdrawn'].includes(e.status)));
    else assert.deepEqual(records.map(e => e.status), statuses);
    assert.doesNotMatch(JSON.stringify(records), /secret-/);
    const wire = await messages();
    assert.equal(wire.filter(m => m.method === 'thread/start').length, 1);
    assert.equal(wire.filter(m => m.method === 'turn/start').length, 1);
    assert.equal(wire[0].params.capabilities.requiredHumanApproval, true);
    assert.ok(!wire.some(m => m.id === 'foreign' || m.id === 13 && m.result));
    if (scenario === 'native-cancel') assert.ok(wire.some(m => m.fixture === 'interrupt-answered'));
  });
}

test('automatic refusal preserves the reason and exposes a typed approval block', async t => {
  const { options } = await setup(t, 'denied');
  const records = [];
  await assert.rejects(runCodex({ ...options, writing: true, onApproval: event => records.push(event) }),
    { code: 'KIT_APPROVAL_BLOCKED', message: /outside scope/ });
  assert.deepEqual(records.map(e => [e.kind, e.status, e.reason]), [['auto-review', 'denied', 'outside scope']]);
});

test('native daemon history is read on the original connection type without dispatch or fallback', async t => {
  const { options, messages } = await setup(t, 'native-history');
  const history = await readChildTurn({ ...options, approvalHost: 'native-daemon', threadId: 'kit-thread' });
  assert.equal(history.status, 'completed');
  const wire = await messages();
  assert.equal(wire[0].params.capabilities.requiredHumanApproval, true);
  assert.deepEqual(wire.map(m => m.method), ['initialize', 'initialized', 'thread/read']);
  const untagged = await setup(t, 'native-untagged');
  await assert.rejects(readChildTurn({ ...untagged.options, approvalHost: 'native-daemon', threadId: 'kit-thread' }), /Cannot verify child/);
  await assert.rejects(runCodex({ ...untagged.options, writing: true }), /unexpected thread identity/);
  assert.ok(!(await untagged.messages()).some(m => m.method === 'turn/start'));
  const unreachable = await setup(t, 'normal');
  await assert.rejects(readChildTurn({ ...unreachable.options, approvalHost: 'native-daemon', threadId: 'kit-thread' }), /original native Codex daemon/);
});

test('a failed acknowledgement journal interrupts an already running daemon turn', async t => {
  const { options, messages } = await setup(t, 'native-cancel');
  await assert.rejects(runCodex({ ...options, writing: true, onTurnAcknowledged: () => { throw Error('journal unavailable'); } }), /journal unavailable/);
  assert.ok((await messages()).some(m => m.fixture === 'interrupt-answered'));
});

for (const [scenario, expected, writing] of [
  ['wider', /sandbox/i, false], ['leaky', /MCP/i, false], ['restricted', /read-only/i, true], ['wrong-effort', /effort/i, true],
  ['foreign', /dedicated|originator/i, true], ['permission', /approval/i, true], ['denied', /outside scope/i, true],
  ['wider-runtime', /root/i, true], ['wider-write', /root/i, true],
  ['early-exit', /exit/i, false],
]) {
  test(scenario + ' produces a blocking error', async t => {
    const { options, messages } = await setup(t, scenario);
    await assert.rejects(runCodex({ ...options, writing, threadId: scenario === 'foreign' ? 'other-thread' : undefined }), expected);
    if (['wider', 'leaky', 'restricted', 'foreign', 'wrong-effort', 'wider-runtime', 'wider-write'].includes(scenario)) {
      assert.equal((await messages()).some(m => m.method === 'turn/start'), false);
    }
  });
}

test('abort interrupts an active turn and releases the child', async t => {
  const { options, messages } = await setup(t, 'hang');
  const controller = new AbortController();
  const run = runCodex({ ...options, signal: controller.signal });
  const timer = setInterval(async () => {
    try { if ((await messages()).some(m => m.method === 'turn/start')) controller.abort(); } catch { /* not started */ }
  }, 20);
  try { await assert.rejects(run, /abort/i); } finally { clearInterval(timer); }
  assert.ok((await messages()).some(m => m.method === 'turn/interrupt'));
});

test('an exited child cancels its outstanding question callback', async t => {
  const { options } = await setup(t, 'questions-crash');
  let signal;
  await assert.rejects(runCodex({ ...options, onQuestions: async (_questions, lifetime) => {
    signal = lifetime;
    return new Promise(() => {});
  } }), /exit/i);
  assert.equal(signal?.aborted, true);
});

test('drains trailing records after exit and distinguishes exit zero from a completed turn', async t => {
  const { options } = await setup(t, 'late-tail');
  const result = await runCodex(options);
  assert.equal(result.text, '{"ok":true}');
  const quiet = await setup(t, 'quiet-exit');
  await assert.rejects(runCodex(quiet.options), /exited \(0\)/);
});

test('releases inherited pipes after a completed turn and leaves the descendant alive', async t => {
  const { options } = await setup(t, 'held-pipes');
  const diagnostics = [];
  const result = await runCodex({ ...options, onDiagnostic: note => diagnostics.push(note.kind) });
  assert.equal(result.text, '{"ok":true}');
  assert.deepEqual(diagnostics, ['stdio-open-after-exit']);
  const descendant = Number(await readFile(path.join(options.cwd, 'descendant.pid'), 'utf8'));
  assert.doesNotThrow(() => process.kill(descendant, 0));
});

test('retry and command progress is scoped to this turn and omits command or error contents', async t => {
  const { options } = await setup(t, 'retry');
  const progress = [];
  const timer = globalThis.setTimeout;
  // Accelerate any implicit stage-wide timer while keeping individual RPC timeouts intact.
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => timer(fn, ms > 60_000 ? 1 : ms, ...args));
  assert.equal((await runCodex({ ...options, onProgress: p => progress.push(p) })).text, '{"ok":true}');
  assert.deepEqual(progress.map(p => p.kind), ['retrying', 'command', 'turn-ended']);
  assert.doesNotMatch(JSON.stringify(progress), /sensitive/);
});

test('held pipes preserve the original crash and still record the cleanup diagnostic', async t => {
  const { options } = await setup(t, 'held-pipes-crash');
  const diagnostics = [];
  await assert.rejects(runCodex({ ...options, onDiagnostic: note => diagnostics.push(note.kind) }), /exited \(7\)/);
  assert.deepEqual(diagnostics, ['stdio-open-after-exit']);
});

test('a completed turn with no final receipt is recorded and rejected', async t => {
  const { options } = await setup(t, 'no-receipt');
  const turns = [];
  await assert.rejects(runCodex({ ...options, onTurnCompleted: turn => turns.push(turn) }), /without a final answer/);
  assert.deepEqual(turns, [{ turnId: 'kit-turn', status: 'completed' }]);
});

test('cancellation interrupts a writer, stops an unresponsive child and preserves its partial write', async t => {
  const { options, messages } = await setup(t, 'cancel-write');
  const controller = new AbortController();
  await assert.rejects(runCodex({ ...options, writing: true, signal: controller.signal,
    onTurnAcknowledged: () => setTimeout(() => controller.abort(), 50),
  }), /abort/i);
  assert.ok((await messages()).some(m => m.method === 'turn/interrupt'));
  const writer = Number(await readFile(path.join(options.cwd, 'partial.txt'), 'utf8'));
  assert.throws(() => process.kill(writer, 0), { code: 'ESRCH' });
});

test('forced cancellation also stops the running CLI descendant', async t => {
  const { options } = await setup(t, 'cancel-tree');
  const abort = new AbortController();
  const run = assert.rejects(runCodex({ ...options, writing: true, signal: abort.signal }), /abort/i);
  try {
    const ready = path.join(options.cwd, 'child-ready');
    const deadline = Date.now() + 10_000;
    while (!existsSync(ready) && Date.now() < deadline) await delay(30);
    assert.ok(existsSync(ready), 'descendant started');
  } finally {
    abort.abort();
    await run;
  }
  await writeFile(path.join(options.cwd, 'release-child'), 'cancelled');
  await delay(500);
  assert.equal(existsSync(path.join(options.cwd, 'child-survived')), false);
});

test('only explicit missing-thread errors for the requested child are tagged', async t => {
  for (const scenario of ['missing-read', 'missing-other', 'missing-resume']) {
    const { options, messages } = await setup(t, scenario);
    const request = { ...options, threadId: 'kit-thread' };
    const run = scenario === 'missing-resume' ? runCodex(request) : readChildTurn(request);
    await assert.rejects(run, error => {
      assert.equal(error.code, scenario === 'missing-other' ? undefined : 'THREAD_NOT_FOUND');
      return true;
    });
    assert.ok(!(await messages()).some(m => m.method === 'turn/start'));
  }
});

test('review history selects the requested turn, surfaces a busy thread, and keeps single-turn write checks', async t => {
  const { options } = await setup(t, 'multi-turn');
  const request = { ...options, threadId: 'kit-thread' };
  assert.equal((await readChildTurn({ ...request, turnId: 'old', review: true })).status, 'failed');
  assert.equal((await readChildTurn({ ...request, review: true })).turnId, 'kit-turn');
  await assert.rejects(readChildTurn(request), /does not match/);
  const busy = await setup(t, 'multi-turn-busy');
  assert.deepEqual(await readChildTurn({ ...busy.options, threadId: 'kit-thread', turnId: 'old', review: true }),
    { turnId: 'kit-turn', status: 'inProgress' });
});
