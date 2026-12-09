import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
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
