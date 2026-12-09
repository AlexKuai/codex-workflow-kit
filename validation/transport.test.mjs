import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectCodex, nativeCommand, readChildTurn, runCodex } from '../.agents/skills/kit/scripts/transport.mjs';

const fixture = fileURLToPath(new URL('./fixtures/transport-server.mjs', import.meta.url));
process.env.CODEX_THREAD_ID = 'kit-host-for-inspect';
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

async function setup(t, scenario) {
  const cwd = await mkdtemp(path.join(tmpdir(), 'kit-transport-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const log = path.join(cwd, 'messages.jsonl');
  const messages = async () => (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  return { messages, options: { cwd, command: [process.execPath, fixture, scenario, log],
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
    assert.deepEqual(wire.find(m=>m.method==='thread/read').params,{ threadId:'kit-host-for-inspect',includeTurns:false });
    assert.ok(!wire.some(m=>m.method==='thread/resume' || m.method==='thread/start'));
  });
}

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

test('an approved native decision lets a workspace write stage finish', async t => {
  const { options, messages } = await setup(t, 'approved');
  const result = await runCodex({ ...options, writing:true, approvalMode:'auto' });
  assert.equal(result.text, '{"ok":true}');
  const start = (await messages()).find(m=>m.method==='thread/start').params;
  assert.equal(start.sandbox, 'workspace-write');
  assert.equal(start.approvalsReviewer, 'auto_review');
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
  assert.equal(thread.approvalPolicy, undefined);
  assert.equal(thread.approvalsReviewer, undefined);
  assert.equal(thread.threadId, 'kit-thread');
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
