import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fixtureHost } from './fixtures/host-record.mjs';
import { createTask, readTask, savePlan, updateTask } from '../.agents/skills/kit/scripts/store.mjs';
import { snapshot } from '../.agents/skills/kit/scripts/snapshot.mjs';
import { verificationReceipts, verifyCheck } from '../.agents/skills/kit/scripts/isolated-verification.mjs';

const commands = [['node', 'inventory.mjs', 'write'], ['node', 'inventory.mjs', 'read']];
function fixture(t, configured = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-kit-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'project'), home = path.join(dir, 'host');
  fs.mkdirSync(root);
  const host = fixtureHost(home, root);
  for (const [name, val] of Object.entries(host.env)) {
    const previous = process.env[name];
    process.env[name] = val;
    t.after(() => { if (previous == null) delete process.env[name]; else process.env[name] = previous; });
  }
  const checks = configured ? [{ name: 'inventory', command: commands[0] }] : [];
  if (configured) {
    fs.mkdirSync(path.join(root, '.codex'));
    fs.writeFileSync(path.join(root, '.codex', 'kit.json'), JSON.stringify({ checks }));
  }
  fs.writeFileSync(path.join(root, '.env'), 'local secret');
  fs.writeFileSync(path.join(root, 'inventory.mjs'), [
    "import fs from 'node:fs';",
    "if (fs.existsSync('.env') || fs.existsSync('.codex-workflow') || fs.existsSync('.codex')) process.exit(11);",
    "if (process.argv[2] === 'write') fs.writeFileSync('stock.json','10');",
    "else if (process.argv[2] === 'read') console.log(fs.readFileSync('stock.json','utf8'));",
    "else process.exit(7);",
  ].join('\n'));
  const id = createTask(root, 'inventory replay');
  savePlan(root, id, { baseVersion: 0, markdown: 'replay', contract: { kind: 'modify',
    deliverables: [{ id: 'D1', description: 'inventory' }], allowedChanges: ['inventory.mjs'], excludedChanges: [], acceptanceCriteria: ['replay'] } });
  const hash = snapshot(root).hash, at = Date.now();
  for (const argv of commands) {
    fs.appendFileSync(host.file, JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', thread_id: host.id,
      started_at_ms: at, completed_at_ms: at, item: { type: 'CommandExecution', id: 'receipt-' + argv.at(-1), status: 'completed',
        cwd: root, command: argv, exit_code: 0 } } }) + '\n');
  }
  updateTask(root, id, s => {
    s.delivery = { id: 'delivery', planVersion: 1, afterHash: hash };
    s.runs = [{ id: 'delivery', executor: 'host', hostThreadId: host.id, startedAt: new Date(at - 10).toISOString(),
      finishedAt: new Date(at + 1).toISOString(), projectChecks: checks }];
  });
  const input = { name: 'inventory', commands, expectedOutput: [null, '10'], deliveryId: 'delivery' };
  const sandbox = async (_root, cwd, sourceProbe, probe, work) => {
    assert.ok(fs.existsSync(sourceProbe)); assert.ok(fs.existsSync(probe));
    return work(async argv => {
      const child = spawnSync(process.execPath, argv.slice(1), { cwd, encoding: 'utf8' });
      return { exitCode: child.status, stdout: child.stdout, stderr: child.stderr };
    }, 'fixture');
  };
  return { root, id, hash, checks, input, sandbox, host };
}

test('delivery-journal commands share a private copy, persist exact stdout assertions and reject stale receipts', async t => {
  const { root, id, hash, input, sandbox } = fixture(t);
  const result = await verifyCheck(root, id, input, { sandbox });
  assert.equal(result.status, 'passed'); assert.equal(result.authorization, 'delivery-journal');
  assert.equal(result.steps[1].stdout.trim(), '10'); assert.equal(result.steps[1].expectedMatched, true);
  assert.equal(fs.existsSync(path.join(root, 'stock.json')), false); assert.equal(snapshot(root).hash, hash);
  const reused = await verifyCheck(root, id, input, { sandbox: () => assert.fail('verification already exists') });
  assert.equal(reused.reused, true);
  assert.equal(reused.receiptHash, result.receiptHash);
  const fresh = await verifyCheck(root, id, { ...input, force: true }, { sandbox });
  assert.equal(fresh.status, 'passed');
  assert.notEqual(fresh.receiptHash, reused.receiptHash);
  const state = readTask(root, id);
  assert.equal(verificationReceipts(state, hash, []).length, 1);
  assert.equal(verificationReceipts(state, 'different', []).length, 0);
  process.env.KIT_TEST_VERIFICATION_CONTEXT = 'changed';
  try { assert.match(verificationReceipts(state, hash)[0].reason, /environment has changed/); }
  finally { delete process.env.KIT_TEST_VERIFICATION_CONTEXT; }
  state.verifications[0].steps[1].stdout = '1';
  const invalid = verificationReceipts(state, hash)[0];
  assert.equal(invalid.status, 'blocked'); assert.equal(invalid.output, undefined);
  const mismatch = await verifyCheck(root, id, { ...input, expectedOutput: [null, '0'] }, { sandbox });
  assert.equal(mismatch.status, 'failed'); assert.equal(mismatch.exitCode, 0);
  assert.equal(mismatch.steps[1].expectedMatched, false);
  fs.writeFileSync(path.join(root, 'extra.txt'), 'changed');
  await assert.rejects(verifyCheck(root, id, input, { sandbox }), /workspace has changed/);
});

test('sandbox failures and missing native results remain blocked; configured checks bind argv', async t => {
  const { root, id, hash, input, checks } = fixture(t, true);
  const named = { name: input.name, command: commands[0], deliveryId: input.deliveryId };
  const blocked = await verifyCheck(root, id, named, { sandbox: () => { throw Error('sandbox unavailable'); } });
  assert.equal(blocked.status, 'blocked'); assert.equal(blocked.exitCode, null); assert.deepEqual(blocked.steps, []);
  assert.equal(blocked.authorization, 'configured');
  assert.equal(verificationReceipts(readTask(root, id), hash, checks).length, 1);
  assert.equal(verificationReceipts(readTask(root, id), hash, []).length, 0);
  const missing = await verifyCheck(root, id, named, { sandbox: (r, c, s, p, work) => work(async () => ({}), 'fixture') });
  assert.equal(missing.status, 'blocked'); assert.equal(missing.exitCode, null);
  await assert.rejects(verifyCheck(root, id, { ...named, command: ['node', 'other.mjs'] }), /authorization/);
});

test('a new command needs an exact user authorization; a nonzero exit stops the sequence', async t => {
  const { root, id, input, host, sandbox } = fixture(t);
  const fresh = { ...input, commands: [['node', 'inventory.mjs', 'fail'], ...commands], expectedOutput: [] };
  const line = 'kit-verify ' + JSON.stringify({ name: fresh.name, commands: fresh.commands });
  fs.appendFileSync(host.file, JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message: line } }) + '\n');
  await assert.rejects(verifyCheck(root, id, fresh, { sandbox }), /authorization/);
  fs.appendFileSync(host.file, JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: line } }) + '\n');
  const result = await verifyCheck(root, id, fresh, { sandbox });
  assert.equal(result.authorization, 'current-user'); assert.equal(result.status, 'failed');
  assert.equal(result.exitCode, 7); assert.equal(result.steps.length, 1);
});

test('known Node subprocess prerequisite failure is recorded before running the project suite', async t => {
  const { root, id, input, host } = fixture(t);
  const check = { name: 'suite', command: ['node', '--test'], deliveryId: input.deliveryId, timeoutMs: 999_000 };
  fs.appendFileSync(host.file, JSON.stringify({ type: 'event_msg', payload: { type: 'user_message',
    message: 'kit-verify ' + JSON.stringify(check) } }) + '\n');
  const result = await verifyCheck(root, id, check, { sandbox: async (r, c, s, p, work, options) => {
    assert.equal(options.timeoutMs, check.timeoutMs);
    return work(() => assert.fail('project test must not be dispatched'), 'fixture', () => { throw Error('child process unavailable: EPERM'); });
  } });
  assert.equal(result.status, 'blocked'); assert.equal(result.exitCode, null);
  assert.match(result.reason, /EPERM/); assert.deepEqual(result.steps, []);
});
