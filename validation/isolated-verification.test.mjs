import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { reviewerFixture, textReview } from './fixtures/reviewer.mjs';
import { resultReviewReport } from '../.agents/skills/kit/scripts/result-review.mjs';
import { fixtureHost } from './fixtures/host-record.mjs';
import { createTask, readTask, reportHash, savePlan, taskDir, updateTask } from '../.agents/skills/kit/scripts/store.mjs';
import { prepareTaskSnapshot } from '../.agents/skills/kit/scripts/snapshot-backup.mjs';
import { snapshot } from '../.agents/skills/kit/scripts/snapshot.mjs';
import { verificationReceipts, verifyCheck, verifyDeliveryRequests } from '../.agents/skills/kit/scripts/isolated-verification.mjs';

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

function selectChecks(root, id, specs) {
  updateTask(root, id, state => {
    state.draft = { phase: 'review', ticket: { kind: 'result', version: state.plan.version, deliveryId: state.delivery.id,
      hash: state.delivery.afterHash, copyChecks: specs.map((spec, i) => ({ id: 'C' + (i + 1), requirement: spec.name, spec })) } };
  });
}

function selectDeclared(root, id, requests) {
  updateTask(root, id, state => Object.assign(state.delivery, { executor: 'host', verificationRequests: requests }));
  selectChecks(root, id, requests);
}

function archivedWriter({ root, id, host, input }, requests) {
  const child = fixtureHost(host.env.CODEX_HOME, root, new Date(Date.now() - 2000));
  const turnId = child.context.turn_id;
  const at = Date.now();
  child.write({ tail: [...input.commands.map((argv, i) => ({ type: 'event_msg', payload: {
    type: 'item_completed', thread_id: child.id, turn_id: turnId, started_at_ms: at, completed_at_ms: at,
    item: { type: 'CommandExecution', id: 'item-' + i, command: argv, cwd: root, status: 'completed', exit_code: 0 },
  } })), { type: 'event_msg', payload: { type: 'task_complete', turn_id: turnId } }] });
  updateTask(root, id, state => {
    const writer = { id: state.delivery.id, action: 'implement', planVersion: state.plan.version, threadId: child.id, turnId };
    Object.assign(state.delivery, writer, { verificationRequests: requests });
    state.runs = [{ ...writer, hostThreadId: host.id, model: 'm', actualModel: 'm', effort: 'high', actualEffort: 'high',
      receiptSource: 'child-history', delivery: state.delivery }];
  });
  selectChecks(root, id, requests);
  return child;
}

test('writer suggestions and historical authorization gaps do not dispatch or gate a review', async t => {
  const { root, id, hash, input, host, sandbox } = fixture(t);
  const suggested = { name: input.name, commands, expectedOutput: input.expectedOutput };
  const unauthorized = { name: 'other', commands: [['node', 'other.mjs']], expectedOutput: [] };
  fs.appendFileSync(host.file, JSON.stringify({ type: 'event_msg', payload: { type: 'user_message',
    message: 'kit-verify ' + JSON.stringify(suggested) } }) + '\n');
  updateTask(root, id, state => {
    state.delivery.verificationRequests = [suggested, unauthorized];
    state.missingVerificationAuthorizations = [{ deliveryId: 'delivery', workspaceHash: hash, requestHash: reportHash(unauthorized) }];
  });
  await verifyDeliveryRequests(root, id, readTask(root, id), { sandbox });
  assert.deepEqual(verificationReceipts(readTask(root, id), hash), []);
  assert.equal(readTask(root, id).verifications?.length ?? 0, 0);
});

test('required evidence can be bound without writer suggestions and unbound requirements remain incomplete', async t => {
  const { root, id, hash, input, sandbox } = fixture(t);
  const spec = { name: input.name, commands, expectedOutput: input.expectedOutput };
  selectChecks(root, id, [spec]);
  updateTask(root, id, state => state.draft.ticket.copyChecks.push({ id: 'C2', requirement: 'Read back the saved file' }));
  await verifyDeliveryRequests(root, id, readTask(root, id), { sandbox });
  const outcomes = verificationReceipts(readTask(root, id), hash);
  assert.deepEqual(outcomes.map(item => item.status), ['passed', 'blocked']);
  assert.equal(outcomes[1].requirementId, 'C2');
  assert.equal(outcomes[1].name, 'Read back the saved file');
  const report = resultReviewReport(textReview(), { verificationOutcomes: outcomes });
  assert.equal(report.status, 'incomplete');
  assert.equal(report.verificationOutcomes[1].authorizationLine, undefined);
});

test('deselecting a writer suggestion removes its sandbox blocker but preserves an observed failure', async t => {
  const { root, id, hash, input, sandbox } = fixture(t);
  const failed = { name: input.name, commands, expectedOutput: [null, 'wrong'] };
  const blocked = { ...failed, name: 'unavailable sandbox' };
  selectDeclared(root, id, [failed, blocked]);
  await verifyCheck(root, id, { ...failed, deliveryId: 'delivery' }, { sandbox });
  await verifyCheck(root, id, { ...blocked, deliveryId: 'delivery' }, { sandbox: () => { throw Error('sandbox unavailable'); } });
  selectChecks(root, id, []);
  // A later attempt that could not launch has no result to supersede the failure.
  await verifyCheck(root, id, { ...failed, deliveryId: 'delivery', force: true },
    { sandbox: () => { throw Error('sandbox unavailable on retry'); } });
  const outcomes = verificationReceipts(readTask(root, id), hash);
  assert.deepEqual(outcomes.map(item => item.status), ['failed']);
  assert.equal(resultReviewReport(textReview(), { verificationOutcomes: outcomes }).status, 'changes-requested');
  assert.ok(readTask(root, id).verifications.some(item => item.reason === 'sandbox unavailable on retry'));
});

test('archived requests share one writer journal read and independently execute in fresh copies', async t => {
  const f = fixture(t);
  const { root, id, input, sandbox, hash } = f;
  const request = { name: input.name, commands, expectedOutput: input.expectedOutput };
  const wrongAssertion = { ...request, name: 'unexpected stock', expectedOutput: [null, '11'] };
  const child = archivedWriter(f, [request, wrongAssertion]);
  let launches = 0;
  await verifyDeliveryRequests(root, id, readTask(root, id), { sandbox: (...args) => {
    if (++launches === 1) fs.unlinkSync(child.file);
    return sandbox(...args);
  } });
  const receipts = verificationReceipts(readTask(root, id), hash);
  assert.equal(launches, 2);
  assert.deepEqual(receipts.map(r => [r.authorization, r.status, r.steps[1].stdout.trim(), r.steps[1].expectedMatched]),
    [['delivery-journal', 'passed', '10', true], ['delivery-journal', 'failed', '10', false]]);
  assert.equal(fs.existsSync(path.join(root, 'stock.json')), false);
  await verifyDeliveryRequests(root, id, readTask(root, id), { sandbox: () => assert.fail('fresh receipt already exists') });
  assert.deepEqual(verificationReceipts(readTask(root, id), hash), receipts);
});

test('a selected command omitted by the child can use its exact original journal sequence', async t => {
  const f = fixture(t);
  const { root, id, hash, input, sandbox } = f;
  archivedWriter(f, []);
  selectChecks(root, id, [{ name: input.name, commands, expectedOutput: input.expectedOutput }]);
  await verifyDeliveryRequests(root, id, readTask(root, id), { sandbox });
  const [receipt] = verificationReceipts(readTask(root, id), hash);
  assert.equal(receipt.authorization, 'delivery-journal');
  assert.equal(receipt.status, 'passed');
});

test('a Kit upgrade keeps an archived failure outstanding until the exact check is rerun', async t => {
  const { root, id, input, sandbox } = fixture(t);
  const source = fileURLToPath(new URL('../.agents/skills/', import.meta.url));
  const skills = path.join(root, '.agents', 'skills');
  fs.cpSync(source, skills, { recursive: true });
  const guide = 'kit/references/named-checks.md', manifestPath = path.join(skills, 'kit/manifest.json');
  const oldGuide = 'Prior Kit guide.\n', oldManifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  oldManifest.files[guide] = createHash('sha256').update(oldGuide).digest('hex');
  fs.writeFileSync(path.join(skills, guide), oldGuide);
  fs.writeFileSync(manifestPath, JSON.stringify(oldManifest));
  const before = prepareTaskSnapshot(root, id).publish(), afterFile = randomUUID() + '-' + randomUUID() + '.after.json';
  fs.writeFileSync(path.join(taskDir(root, id), afterFile), JSON.stringify(before));
  const spec = { name: input.name, commands, expectedOutput: input.expectedOutput };
  updateTask(root, id, state => Object.assign(state.delivery, { afterHash: before.hash, afterFile, verificationRequests: [spec] }));
  const failed = await verifyCheck(root, id, input, { sandbox: (_root, _cwd, _src, _probe, run) =>
    run(async () => ({ exitCode: 5, stdout: '', stderr: 'inventory check failed' }), 'fixture') });
  assert.equal(failed.status, 'failed');
  const otherAssertion = { ...input, expectedOutput: [] };
  await verifyCheck(root, id, otherAssertion, { sandbox });

  fs.cpSync(source, skills, { recursive: true });
  const hash = snapshot(root).hash;
  assert.notEqual(hash, before.hash);
  const archived = verificationReceipts(readTask(root, id), hash, [], root);
  assert.equal(archived.length, 1);
  assert.equal(archived[0].previousReceiptHash, failed.receiptHash);
  assert.equal(archived[0].status, 'blocked');
  assert.match(archived[0].reason, /失败/);
  assert.equal(archived[0].steps, undefined);
  const other = await verifyCheck(root, id, otherAssertion, { sandbox });
  assert.deepEqual(verificationReceipts(readTask(root, id), hash, [], root), [...archived, other]);
  const retried = await verifyCheck(root, id, input, { sandbox });
  assert.equal(retried.status, 'passed');
  assert.equal(retried.workspaceHash, hash);
  assert.deepEqual(verificationReceipts(readTask(root, id), hash, [], root), [other, retried]);
});

test('explicit verify-check can recover only registered assertions from the original independent write turn', async t => {
  const f = fixture(t);
  const { root, id, input, sandbox, hash } = f;
  const request = { name: input.name, commands, expectedOutput: input.expectedOutput };
  const child = archivedWriter(f, [request]);
  updateTask(root, id, state => { state.delivery.verifiedRequestCommands = []; });
  for (const change of [{ name: 'a different request' }, { commands: [commands[0]], expectedOutput: [] }, { expectedOutput: [] }]) {
    await assert.rejects(verifyCheck(root, id, { ...input, ...change }, { sandbox }), /authorization/);
  }
  updateTask(root, id, state => { state.runs[0].turnId = 'replacement-turn'; });
  await verifyDeliveryRequests(root, id, readTask(root, id), { sandbox: () => assert.fail('wrong turn') });
  const [unverified] = verificationReceipts(readTask(root, id), hash);
  assert.equal(unverified.authorization, null);
  assert.equal(unverified.source, 'verification-request');
  assert.match(unverified.reason, /尚未执行/);
  updateTask(root, id, state => { state.runs[0].turnId = child.context.turn_id; });
  const result = await verifyCheck(root, id, input, { sandbox });
  assert.equal(result.status, 'passed');
  assert.equal(result.authorization, 'delivery-journal');
});

test('only attributable native child commands authorize automatic replay in a verification copy', async t => {
  const { root, id, hash, input, sandbox } = fixture(t);
  const spec = { name: input.name, commands: input.commands, expectedOutput: input.expectedOutput };
  updateTask(root, id, state => {
    Object.assign(state.delivery, { verificationRequests: [spec], verifiedRequestCommands: [commands] });
    state.runs[0] = { id: state.delivery.id, action: 'implement', hostThreadId: 'host', threadId: 'worker',
      model: 'm', actualModel: 'm', effort: 'high', actualEffort: 'high' };
  });
  selectChecks(root, id, [spec]);
  await verifyDeliveryRequests(root, id, readTask(root, id), { sandbox: () => assert.fail('unverified child cannot authorize replay') });
  assert.equal(verificationReceipts(readTask(root, id), hash)[0].status, 'blocked');
  updateTask(root, id, state => { state.runs[0].receiptSource = 'child-response'; });
  await verifyDeliveryRequests(root, id, readTask(root, id), { sandbox });
  const [verified] = verificationReceipts(readTask(root, id), hash);
  assert.equal(verified.status, 'passed');
  assert.equal(verified.authorization, 'delivery-journal');
  assert.equal(verified.steps[1].expectedMatched, true);
});

test('review preflight runs journal-authorized steps with assertions and reuses the same receipt', async t => {
  const { root, id, hash, input, sandbox } = fixture(t);
  const spec = { name: input.name, commands: input.commands, expectedOutput: input.expectedOutput };
  selectDeclared(root, id, [spec]);
  let attempts = 0;
  const options = { sandbox: (...args) => { attempts++; return sandbox(...args); } };
  await verifyDeliveryRequests(root, id, readTask(root, id), options);
  const first = verificationReceipts(readTask(root, id), hash);
  assert.equal(first.length, 1);
  assert.equal(first[0].authorization, 'delivery-journal');
  assert.equal(first[0].steps[1].expectedMatched, true);
  assert.equal(first[0].status, 'passed');
  assert.equal(fs.existsSync(path.join(root, 'stock.json')), false);
  await verifyDeliveryRequests(root, id, readTask(root, id), options);
  assert.equal(attempts, 1);
  assert.deepEqual(verificationReceipts(readTask(root, id), hash), first);
  fs.writeFileSync(path.join(root, 'workspace-changed'), 'external edit');
  await verifyDeliveryRequests(root, id, readTask(root, id), options);
  assert.equal(attempts, 1);
  assert.equal(verificationReceipts(readTask(root, id), snapshot(root).hash)[0].status, 'blocked');
});

test('an unobserved step cannot borrow a named check or self-authorize from the report', async t => {
  const { root, id, hash, input, checks, host, sandbox } = fixture(t, true);
  const extra = ['node', 'inventory.mjs', 'fail'];
  const spec = { name: 'inventory', commands: [commands[0], extra], expectedOutput: [] };
  selectDeclared(root, id, [spec]);
  fs.appendFileSync(host.file, JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message',
    message: 'kit-verify ' + JSON.stringify(spec) } }) + '\n');
  await verifyDeliveryRequests(root, id, readTask(root, id), { sandbox: () => assert.fail('unauthorized sandbox launch') });
  assert.equal(readTask(root, id).verifications?.length ?? 0, 0);
  const [unverified] = verificationReceipts(readTask(root, id), hash, checks);
  assert.equal(unverified.source, 'verification-request'); assert.equal(unverified.status, 'blocked');
  assert.equal(unverified.exitCode, null);
  fs.appendFileSync(host.file, JSON.stringify({ type: 'event_msg', payload: { type: 'user_message',
    message: 'kit-verify ' + JSON.stringify(spec) } }) + '\n');
  await verifyDeliveryRequests(root, id, readTask(root, id), { sandbox });
  const [failed] = verificationReceipts(readTask(root, id), hash, checks);
  assert.equal(failed.authorization, 'current-user');
  assert.equal(failed.status, 'failed'); assert.equal(failed.exitCode, 7);
  await verifyDeliveryRequests(root, id, readTask(root, id), { sandbox: () => assert.fail('unneeded rerun') });
  assert.deepEqual(verificationReceipts(readTask(root, id), hash, checks), [failed]);
});

test('a preflight skipped for invalid configuration does not diagnose missing command authorization', async t => {
  const { root, id, input } = fixture(t, true);
  fs.writeFileSync(path.join(root, '.codex', 'kit.json'), JSON.stringify({ checks: 42 }));
  const hash = snapshot(root).hash;
  const request = { name: input.name, commands, expectedOutput: input.expectedOutput };
  updateTask(root, id, state => Object.assign(state.delivery, { afterHash: hash, verificationRequests: [request] }));
  selectChecks(root, id, [request]);
  await verifyDeliveryRequests(root, id, readTask(root, id), { sandbox: () => assert.fail('invalid configuration') });
  const [pending] = verificationReceipts(readTask(root, id), hash, [], root);
  assert.equal(pending.source, 'verification-request');
  assert.equal(pending.status, 'blocked');
  assert.ok(!Object.hasOwn(pending, 'authorization'));
  assert.match(pending.reason, /尚无当前交付的副本执行回执/);
});

test('a stale user-authorized receipt exposes the authorization needed to run it in a new turn', async t => {
  const { root, id, host, hash, sandbox } = fixture(t);
  const command = ['node', '-e', 'console.log(7)'];
  const spec = { name: 'print seven', commands: [command], expectedOutput: ['7'] };
  selectDeclared(root, id, [spec]);
  const authorizationLine = 'kit-verify ' + JSON.stringify({ name: spec.name, command });
  const event = payload => fs.appendFileSync(host.file, JSON.stringify({ type: 'event_msg', payload }) + '\n');
  event({ type: 'user_message', message: authorizationLine });
  await verifyDeliveryRequests(root, id, readTask(root, id), { sandbox });
  const [passed] = verificationReceipts(readTask(root, id), hash);
  assert.equal(passed.authorization, 'current-user');
  assert.equal(passed.status, 'passed');
  event({ type: 'task_started', turn_id: 'next-turn' });
  const previous = process.env.KIT_TEST_COPY_RUNTIME;
  process.env.KIT_TEST_COPY_RUNTIME = 'different runtime';
  try {
    await verifyDeliveryRequests(root, id, readTask(root, id), { sandbox: () => assert.fail('missing authorization') });
    const outcomes = verificationReceipts(readTask(root, id), hash);
    assert.equal(outcomes.length, 1);
    const [outcome] = resultReviewReport(textReview(), { verificationOutcomes: outcomes }).verificationOutcomes;
    assert.equal(outcome.status, 'blocked');
    assert.equal(outcome.authorizationLine, authorizationLine);
    event({ type: 'user_message', message: outcome.authorizationLine });
    await verifyDeliveryRequests(root, id, readTask(root, id), { sandbox });
    const [retried] = verificationReceipts(readTask(root, id), hash);
    assert.equal(retried.status, 'passed');
    assert.notEqual(retried.receiptHash, passed.receiptHash);
  } finally {
    if (previous === undefined) delete process.env.KIT_TEST_COPY_RUNTIME;
    else process.env.KIT_TEST_COPY_RUNTIME = previous;
  }
});

test('the automatic verifier keeps the original environment blocker and an explicit retry replaces it', async t => {
  const { root, id, hash, checks, sandbox } = fixture(t, true);
  const spec = { name: 'inventory', commands: [commands[0]], expectedOutput: [] };
  selectDeclared(root, id, [spec]);
  let attempts = 0;
  const options = { sandbox: () => { attempts++; throw Error('copy sandbox denied'); } };
  await verifyDeliveryRequests(root, id, readTask(root, id), options);
  await verifyDeliveryRequests(root, id, readTask(root, id), options);
  assert.equal(attempts, 1);
  const [blocked] = verificationReceipts(readTask(root, id), hash, checks);
  assert.equal(blocked.authorization, 'configured'); assert.equal(blocked.status, 'blocked');
  assert.equal(blocked.reason, 'copy sandbox denied');
  const context = process.env.KIT_TEST_COPY_RUNTIME;
  process.env.KIT_TEST_COPY_RUNTIME = 'new test runtime';
  try {
    const stale = verificationReceipts(readTask(root, id), hash, checks);
    assert.equal(stale.length, 1);
    assert.notEqual(stale[0].receiptHash, blocked.receiptHash);
    await verifyDeliveryRequests(root, id, readTask(root, id), options);
    assert.equal(attempts, 2);
  } finally {
    if (context === undefined) delete process.env.KIT_TEST_COPY_RUNTIME;
    else process.env.KIT_TEST_COPY_RUNTIME = context;
  }
  const result = await verifyCheck(root, id, { ...spec, deliveryId: 'delivery' }, { sandbox });
  assert.equal(result.status, 'passed');
  assert.deepEqual(verificationReceipts(readTask(root, id), hash, checks), [result]);
});

for (const action of ['review-result', 'resume']) {
  test(action + ' exposes the isolated verification receipt to the host reviewer', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-review-preflight-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const skills = path.join(root, '.agents', 'skills');
    fs.cpSync(fileURLToPath(new URL('../.agents/skills/', import.meta.url)), skills, { recursive: true });
    const reviewer = reviewerFixture(t, root);
    function cli(cmd, input = {}) {
      const result = spawnSync(process.execPath, [path.join(skills, 'kit', 'scripts', 'kit.mjs'), cmd, '--stdin'], {
        cwd: root, env: { ...process.env, ...reviewer.env }, encoding: 'utf8', input: JSON.stringify(input),
      });
      assert.equal(result.status, 0, result.stderr || result.stdout);
      return JSON.parse(result.stdout);
    }
    const check = { name: 'suite', command: ['node', '--test'] };
    fs.mkdirSync(path.join(root, '.codex'));
    fs.writeFileSync(path.join(root, '.codex', 'kit.json'), JSON.stringify({ checks: [check] }));
    const { taskId, draft } = cli('new', { requestId: 'suite', requirement: 'Run the configured suite' });
    cli('save-plan', { taskId, baseVersion: 0, draftId: draft.draftId, draftRevision: draft.draftRevision, markdown: 'Run suite.',
      contract: { kind: 'investigate', deliverables: [{ id: 'D1', description: 'Suite result' }],
        allowedChanges: [], excludedChanges: [], acceptanceCriteria: ['Observe the exit code'],
        requiredCopyChecks: [{ id: 'C1', requirement: 'Run the configured suite in a fresh copy' }] } });
    const namedChecks = [{ ...check, status: 'passed', exitCode: 0, evidence: 'Author reported a passed suite.' }];
    reviewer.write({ outcome: 'completed', markdown: 'Suite inspected.',
      deliverables: [{ id: 'D1', status: 'completed', evidence: 'Inspected project' }], unfinished: [], namedChecks,
      verification: [{ description: 'suite', status: 'passed', evidence: 'Author reported completion.' }],
      verificationRequests: [check] });
    assert.equal(cli('implement', { skipReview: true }).outcome, 'completed');
    if (action === 'resume') cli('review-result');
    const report = { ...textReview(), namedChecks, checks: [{ description: '原始需求逐项核对', status: 'passed', evidence: 'The suite was requested.' }] };
    const result = cli(action, { copyChecks: [{ id: 'C1', name: 'suite', commands: [check.command] }] });
    const opened = action === 'resume' ? result.recovery.review : result;
    const saved = cli('save-review', { ticket: opened.ticket, ...report });
    const [receipt] = readTask(root, taskId).verifications;
    assert.equal(receipt.authorization, 'configured');
    // Only Kit and configuration exist, so the native read-only-source probe
    // cannot be established. The command must never be claimed as executed.
    assert.match(receipt.reason, /No writable ordinary source file/);
    assert.deepEqual(receipt.steps, []);
    assert.equal(saved.status, 'incomplete');
    assert.deepEqual(opened.verificationOutcomes, [receipt]);
    assert.equal(saved.verificationOutcomes[0].receiptHash, receipt.receiptHash);
    const [previous] = cli('status').lastVerificationOutcomes;
    assert.equal(previous.reason, receipt.reason);
    assert.equal(previous.authorizationLine, undefined);
  });
}

test('equal names with different assertions keep independent receipts and outcomes', async t => {
  const { root, id, hash, input, sandbox } = fixture(t);
  const spec = { name: 'replay', commands: input.commands, expectedOutput: [null, '10'] };
  selectDeclared(root, id, [spec, { ...spec, expectedOutput: [null, 'unexpected'] }]);
  await verifyDeliveryRequests(root, id, readTask(root, id), { sandbox });
  const receipts = verificationReceipts(readTask(root, id), hash);
  assert.deepEqual(receipts.map(item => [item.name, item.expectedOutput[1], item.status]), [
    ['replay', '10', 'passed'], ['replay', 'unexpected', 'failed'],
  ]);
  assert.notEqual(receipts[0].receiptHash, receipts[1].receiptHash);
  const outcomes = receipts.map(({ name, receiptHash, status, exitCode }) => ({ name, receiptHash, status, exitCode }));
  const final = resultReviewReport(textReview(), { verificationOutcomes: outcomes });
  assert.equal(final.status, 'changes-requested');
  assert.deepEqual(final.verificationOutcomes, outcomes);
});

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
  fs.appendFileSync(host.file, JSON.stringify({ type: 'event_msg', payload: { type: 'user_message',
    message: '请看 ' + line + '\n' + line + ' 同时检查输出' } }) + '\n');
  await assert.rejects(verifyCheck(root, id, fresh, { sandbox }), /authorization/);
  fs.appendFileSync(host.file, JSON.stringify({ type: 'event_msg', payload: { type: 'user_message',
    message: '请继续成果评审。\r\n' + line + '\r\n请保留首个失败步骤。' } }) + '\n');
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

test('a failing README subprocess test requires an independent denial before it becomes an environment block', async t => {
  const { root, id, input } = fixture(t);
  const stdout = "not ok 1 - example\n  error: 'spawnSync /tools/node EPERM'\n# fail 1\n";
  const invoke = probe => verifyCheck(root, id, input, { sandbox: (_r, _c, _src, _probe, run) =>
    run(async () => ({ stdout, stderr: '', exitCode: 1 }), 'fixture', probe) });
  assert.equal((await invoke(async () => {})).status, 'failed');
  const denied = await invoke(async () => { throw Object.assign(Error('Independent child probe returned EPERM'), { code: 'KIT_NODE_SPAWN_DENIED' }); });
  assert.equal(denied.status, 'blocked');
  assert.equal(denied.exitCode, null);
  assert.equal(denied.steps[0].exitCode, 1);
  assert.equal(denied.steps[0].stdout, stdout);
});
