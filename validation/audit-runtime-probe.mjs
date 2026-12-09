// Offline differential audit. Arguments are the reference's src folder and the Codex repository root.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { fixtureHost } from './fixtures/host-record.mjs';

const [referenceArg, codexArg] = process.argv.slice(2);
if (!referenceArg || !codexArg) throw Error('Usage: node validation/audit-runtime-probe.mjs <reference-src> <codex-root>');
const reference = path.resolve(referenceArg);
const codex = path.resolve(codexArg);
const { kit, SESSION } = await import(pathToFileURL(path.join(reference, 'validation/kit-fixture.mjs')));
const cleanup = [];
const ref = kit({ after: callback => cleanup.push(callback) });
const local = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-runtime-audit-'));
cleanup.push(() => fs.rmSync(local, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

// The reference reads using a pathname. The Codex store validates the inode and opens a descriptor first.
// Affect the same state file at the read boundary, independent of that implementation choice.
function inject(fs, spec) {
  let until;
  function busy(operation, file) {
    if (operation !== spec.op || typeof file !== 'string' || !/[\\/]state\.json$/.test(file)) return;
    until ??= performance.now() + spec.ms;
    if (performance.now() >= until) return;
    fs.appendFileSync(spec.log, operation + '\n');
    throw Object.assign(Error(spec.code + ': audit state.json ' + operation), { code: spec.code });
  }
  const { readFileSync, openSync, renameSync } = fs;
  fs.readFileSync = (file, ...args) => { busy('read', file); return readFileSync(file, ...args); };
  fs.openSync = (file, flags, ...args) => {
    if (flags === 'r' || typeof flags === 'number' && (flags & 3) === fs.constants.O_RDONLY) busy('read', file);
    return openSync(file, flags, ...args);
  };
  fs.renameSync = (from, to) => { busy('replace', to); return renameSync(from, to); };
}

try {
  const preload = path.join(ref.parent, 'audit-state-io.mjs');
  fs.writeFileSync(preload, "import fs from 'node:fs';\n(" + inject.toString() + ')(fs, JSON.parse(process.env.AUDIT_STATE_IO));\n');
  const skills = path.join(local, '.agents/skills');
  fs.cpSync(path.join(codex, '.agents/skills'), skills, { recursive: true });
  const localCLI = path.join(skills, 'kit/scripts/kit.mjs');
  const requirement = 'Update guide.md';
  const supplement = 'Include a usage example';
  const env = { ...process.env, CODEX_THREAD_ID: SESSION, CODEX_KIT_CHILD: '', CHATGPT_KIT_HOME: ref.home };
  delete env.CHATGPT_KIT_TRANSPORT;
  delete env.FAKE_SCENARIO;
  function run(side, action, data = {}, fault) {
    const argv = side === 'reference' ? [ref.runner, '--stdin'] : [localCLI, action, '--stdin'];
    const body = side === 'reference' ? { action, sessionId: SESSION, ...data } : data;
    const log = path.join(ref.parent, 'audit-io.log');
    fs.writeFileSync(log, '');
    const childEnv = { ...env };
    if (fault) {
      childEnv.NODE_OPTIONS = [env.NODE_OPTIONS, '--import=' + pathToFileURL(preload).href].filter(Boolean).join(' ');
      childEnv.AUDIT_STATE_IO = JSON.stringify({ ...fault, log });
    }
    // Keep doctor offline even if the operator has a real CLI on PATH.
    if (side === 'codex' && action === 'doctor') childEnv.CODEX_KIT_CLI = path.join(local, 'absent-cli');
    const result = spawnSync(process.execPath, argv, {
      cwd: side === 'reference' ? ref.root : local, env: childEnv, input: JSON.stringify(body),
      encoding: 'utf8', timeout: 60_000, windowsHide: true,
    });
    if (result.error) throw result.error;
    const hits = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length;
    if (fault) assert.ok(hits > 0, side + ': fault did not reach state.json');
    const output = result.stdout.trim() ? JSON.parse(result.stdout) : null;
    return { exit: result.status, hits, output, error: result.stderr.trim() };
  }
  function ok(result) {
    assert.equal(result.exit, 0, result.error);
    return result.output;
  }
  ok(run('reference', 'new', { text: requirement, task: 'demo' }));
  const { draft } = ok(run('codex', 'new', { requirement, title: 'Audit', requestId: 'audit-read' }));
  const contract = { kind: 'modify', deliverables: [{ id: 'D1', description: requirement }],
    allowedChanges: ['guide.md'], excludedChanges: [], acceptanceCriteria: ['Guide is updated'] };
  ok(run('codex', 'save-plan', { taskId: draft.taskId, draftId: draft.draftId, draftRevision: draft.draftRevision,
    baseVersion: draft.baseVersion, markdown: requirement, contract }));
  for (const side of ['reference', 'codex']) {
    const phase = r => side === 'reference' ? r.phase : r.planVersion;
    const baseline = phase(ok(run(side, 'status')));
    for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
      const result = run(side, 'status', {}, { op: 'read', code, ms: 400 });
      assert.equal(phase(ok(result)), baseline);
      const recovered = phase(ok(run(side, 'status')));
      assert.equal(recovered, baseline);
      console.log(JSON.stringify({ side, action: 'status', op: 'read', code, ms: 400, exit: result.exit, hits: result.hits, recovered }));
    }
    const request = side === 'reference' ? { text: supplement } : { focus: supplement };
    const result = run(side, 'plan', request, { op: 'replace', code: 'EPERM', ms: 2600 });
    ok(result);
    const after = ok(run(side, 'status'));
    console.log(JSON.stringify({ side, action: 'plan', op: 'replace', ms: 2600, exit: result.exit, hits: result.hits, after: phase(after) }));
  }
  for (const part of ['skills', 'kit-manifest.json']) {
    fs.cpSync(path.join(reference, '.claude', part), path.join(ref.root, '.claude', part), { recursive: true });
  }
  const name = 'old-audit-note.md';
  fs.writeFileSync(path.join(ref.root, '.claude/skills/chatgpt/references', name), 'obsolete');
  fs.writeFileSync(path.join(skills, 'kit/references', name), 'obsolete');
  const { checkKit } = await import(pathToFileURL(path.join(ref.root, '.claude/scripts/kit-manifest.mjs')));
  const checked = checkKit(path.join(ref.root, '.claude'));
  const doctor = run('codex', 'doctor').output;
  assert.ok(checked.extra.some(file => file.endsWith('/' + name)));
  assert.deepEqual(doctor.packageIssues, []);
  assert.deepEqual(doctor.packageExtras, ['kit/references/' + name]);
  console.log(JSON.stringify({ op: 'extra-owned-file', reference: { ok: checked.ok, extra: checked.extra },
    codex: { packageIssues: doctor.packageIssues, namedInReport: JSON.stringify(doctor).includes(name) } }));

  const { captureSnapshot } = await import(pathToFileURL(path.join(ref.root, '.claude/scripts/file-snapshot.mjs')));
  const { snapshot } = await import(pathToFileURL(path.join(skills, 'kit/scripts/snapshot.mjs')));
  for (const [side, capture] of [['reference', captureSnapshot], ['codex', snapshot]]) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(ref.parent, 'snapshot-')));
    const seed = path.join(dir, 'guide.md');
    fs.writeFileSync(seed, 'baseline');
    const originalOpen = fs.openSync;
    const originalRead = fs.readSync;
    let targetFD, injected = false, first, error;
    fs.openSync = (file, ...args) => {
      const fd = originalOpen(file, ...args);
      if (file === seed) targetFD = fd;
      return fd;
    };
    fs.readSync = (fd, ...args) => {
      const count = originalRead(fd, ...args);
      if (fd === targetFD && count && !injected) {
        injected = true;
        fs.writeFileSync(path.join(dir, 'example.md'), 'example');
      }
      return count;
    };
    try { first = capture(dir); }
    catch (cause) { error = cause.message; }
    finally { fs.openSync = originalOpen; fs.readSync = originalRead; }
    assert.ok(injected);
    assert.ok(first?.entries.some(entry => entry.path === 'example.md'), error);
    assert.ok(capture(dir).entries.some(entry => entry.path === 'example.md'));
    console.log(JSON.stringify({ side, op: 'snapshot-one-addition', firstIncluded: first?.entries.some(entry => entry.path === 'example.md') ?? null, error }));
  }

  // Extend the existing offline server by one notification and an ordering checkpoint.
  // The ordinary item/started after the withdrawal proves the client has consumed that notification.
  const fixture = pathToFileURL(path.join(codex, 'validation/fixtures/transport-server.mjs')).href;
  const wrapper = path.join(ref.parent, 'withdraw-question.mjs');
  const wire = path.join(ref.parent, 'withdraw-wire.jsonl');
  fs.writeFileSync(wrapper, `
const write = process.stdout.write.bind(process.stdout);
process.stdout.write = (chunk, ...args) => {
  const value = write(chunk, ...args);
  const message = JSON.parse(String(chunk));
  if (message.method === 'item/tool/requestUserInput') {
    const { threadId, turnId } = message.params;
    setTimeout(() => {
      console.log(JSON.stringify({ method: 'serverRequest/resolved', params: { threadId, requestId: message.id } }));
      console.log(JSON.stringify({ method: 'item/started', params: { threadId, turnId, item: { type: 'commandExecution' } } }));
      setTimeout(() => {
        console.log(JSON.stringify({ method: 'item/completed', params: { threadId, turnId, item: { type: 'agentMessage', phase: 'final_answer', text: '{"ok":true}' } } }));
        console.log(JSON.stringify({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } }));
      }, 500).unref();
    }, 100);
  }
  return value;
};
await import(${JSON.stringify(fixture)});
`);
  const { runCodex } = await import(pathToFileURL(path.join(skills, 'kit/scripts/transport.mjs')));
  Object.assign(process.env, fixtureHost(path.join(ref.parent, 'codex-home'), local).env);
  let processed;
  const withdrew = new Promise(resolve => { processed = resolve; });
  const result = await runCodex({
    cwd: local, command: [process.execPath, wrapper, 'questions', wire], model: 'second', effort: 'high',
    prompt: 'Return the result.', writing: true, schema: { type: 'object' }, timeoutMs: 10_000,
    onProgress: event => { if (event.kind === 'command') processed(); },
    onQuestions: async (_questions, signal) => {
      await withdrew;
      if (signal.aborted) return {};
      return { flavor: { answers: ['late answer'] } };
    },
  }).then(() => 'completed', error => error.message);
  const captured = fs.readFileSync(wire, 'utf8').trim().split('\n').map(JSON.parse);
  const reply = captured.find(item => item.id === 'ask' && item.result?.answers);
  assert.equal(result, 'completed');
  assert.equal(reply, undefined, 'a withdrawn question received a late answer');
  console.log(JSON.stringify({ side: 'codex', op: 'withdraw-question', result,
    lateReply: reply?.result ?? null }));

  // Restrict the cancellation probe to a timer and three files in the disposable fixture.
  // A descendant acknowledges the marker only after runCodex has returned. It exits by itself.
  const childScript = path.join(ref.parent, 'timer-child.mjs');
  const cancelServer = path.join(ref.parent, 'cancel-server.mjs');
  const ready = path.join(ref.parent, 'timer-ready');
  const released = path.join(ref.parent, 'timer-release');
  const afterCancel = path.join(ref.parent, 'timer-after-cancel');
  fs.writeFileSync(childScript, `
import fs from 'node:fs';
const [ready, release, after] = process.argv.slice(2);
fs.writeFileSync(ready, 'ready');
const timer = setInterval(() => {
  if (fs.existsSync(release)) { fs.writeFileSync(after, 'alive'); clearInterval(timer); }
}, 25);
setTimeout(() => clearInterval(timer), 8000).unref();
`);
  fs.writeFileSync(cancelServer, `
import fs from 'node:fs';
import { spawn } from 'node:child_process';
const timer = setInterval(() => {
  if (!fs.existsSync('partial.txt')) return;
  clearInterval(timer);
  spawn(process.execPath, ${JSON.stringify([childScript, ready, released, afterCancel])}, { stdio: 'ignore', windowsHide: true }).unref();
}, 25);
await import(${JSON.stringify(fixture)});
`);
  async function waitFor(file, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end && !fs.existsSync(file)) await new Promise(resolve => setTimeout(resolve, 25));
    return fs.existsSync(file);
  }
  const controller = new AbortController();
  const cancelWire = path.join(ref.parent, 'cancel-wire.jsonl');
  const pending = runCodex({ cwd: local, command: [process.execPath, cancelServer, 'cancel-write', cancelWire],
    model: 'second', effort: 'high', prompt: 'Return the result.', writing: true, schema: { type: 'object' },
    signal: controller.signal, timeoutMs: 10_000 }).then(() => 'completed', error => error.message);
  assert.ok(await waitFor(ready, 5000), 'timer did not start');
  controller.abort(Error('audit cancellation'));
  const cancelled = await pending;
  fs.writeFileSync(released, 'cancelled');
  const alive = await waitFor(afterCancel, 1200);
  const cancelMessages = fs.readFileSync(cancelWire, 'utf8').trim().split('\n').map(JSON.parse);
  console.log(JSON.stringify({ side: 'codex', op: 'cancel-with-grandchild', cancelled,
    interrupted: cancelMessages.some(msg => msg.method === 'turn/interrupt'), descendantAcknowledgedAfterCancel: alive }));
} finally {
  for (const fn of cleanup.reverse()) await fn();
}
