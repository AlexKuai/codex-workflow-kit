import assert from 'node:assert/strict';
import { reviewText } from './fixtures/review-input.mjs';
import { mkdirSync, mkdtempSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { projectChecks, projectChecksView, namedCheckStatus } from '../.agents/skills/kit/scripts/named-checks.mjs';
import { execute, resumeWrite } from '../.agents/skills/kit/scripts/runner.mjs';
import { createTask, readTask, savePlan } from '../.agents/skills/kit/scripts/store.mjs';

const check = { name: 'unit', command: ['npm', 'run', 'test files'] };
const passed = { ...check, status: 'passed', exitCode: 0, evidence: '8 tests passed' };
const failed = { ...check, status: 'failed', exitCode: 1, evidence: 'One assertion failed' };
const skipped = { ...check, status: 'skipped', exitCode: null, evidence: 'Requires a live database' };

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'kit-checks-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.codex'));
  return { root, config: join(root, '.codex', 'kit.json') };
}

test('project check diagnostics preserve structured argv and identify invalid configuration', t => {
  const { root, config } = project(t);
  assert.deepEqual(projectChecksView(root), { checks: [] });
  for (const value of ['{', 'null', '[]', JSON.stringify({ checks: [check, check] }),
    JSON.stringify({ checks: [{ name: 'unit', command: 'npm test' }] })]) {
    writeFileSync(config, value);
    assert.match(projectChecksView(root).error, /kit\.json/);
    assert.throws(() => projectChecks(root));
  }
  writeFileSync(config, JSON.stringify({ checks: [check] }));
  assert.deepEqual(projectChecks(root), [check]);
});

test('check evidence accounts for the configured name, exact argv, exit code and skips', () => {
  assert.equal(namedCheckStatus([], undefined), 'passed');
  assert.equal(namedCheckStatus([check], [passed]), 'passed');
  assert.equal(namedCheckStatus([check], [failed]), 'failed');
  assert.equal(namedCheckStatus([check], [skipped]), 'incomplete');
  assert.equal(namedCheckStatus([check], []), 'incomplete');
  assert.equal(namedCheckStatus([check], undefined), 'incomplete');
  for (const rows of [[{ ...passed, command: ['npm', 'test'] }], [passed, passed],
    [{ ...passed, exitCode: 2 }], [{ ...failed, exitCode: null }], [{ ...skipped, evidence: ' ' }]]) {
    assert.throws(() => namedCheckStatus([check], rows));
  }
});

for (const linked of ['directory', 'file']) {
  test('diagnostics reject a linked project configuration ' + linked, t => {
    const { root, config } = project(t);
    const target = project(t);
    writeFileSync(target.config, JSON.stringify({ checks: [check] }));
    try {
      if (linked === 'directory') {
        rmdirSync(join(root, '.codex'));
        symlinkSync(join(target.root, '.codex'), join(root, '.codex'), 'junction');
      } else {
        symlinkSync(target.config, config, 'file');
      }
    } catch (error) {
      if (process.platform === 'win32' && error.code === 'EPERM') return t.skip('Creating symlinks requires Windows permission');
      throw error;
    }
    assert.match(projectChecksView(root).error, /kit\.json.*链接/u);
    if (linked === 'directory') {
      rmSync(target.config);
      assert.deepEqual(projectChecksView(root), { checks: [] });
    }
  });
}

const report = { outcome: 'completed', markdown: 'Reviewed note', unfinished: [],
  deliverables: [{ id: 'D1', status: 'completed', evidence: 'note' }],
  verification: [{ description: 'read note', status: 'passed', evidence: 'note content' }] };
const inspect = async () => ({ hostSettings: { model: 'm', effort: 'low' }, models: [{ id: 'm', efforts: ['low'] }] });

function plan(t) {
  const { root, config } = project(t);
  const id = createTask(root, 'Read note', 'checks-host');
  savePlan(root, id, { baseVersion: 0, markdown: 'Read note', contract: {
    kind: 'investigate', deliverables: [{ id: 'D1', description: 'note report' }], allowedChanges: [],
    excludedChanges: [], acceptanceCriteria: ['read note'] } });
  return { root, config, id };
}

test('invalid named checks in a readable configuration block writing and are available to a plan reviewer', async t => {
  const { root, config, id } = plan(t);
  writeFileSync(config, JSON.stringify({ checks: 'invalid' }));
  await assert.rejects(execute(root, id, 'implement', { skipReview: true }, {
    inspect: () => assert.fail('preflight should precede model inspection') }), /kit\.json/);
  assert.equal(readTask(root, id).run, null);
  await execute(root, id, 'review-plan', {}, { inspect, transport: async options => {
    assert.match(reviewText(options.prompt, 'projectChecks.error'), /kit\.json/);
    await options.onThread('child', { model: 'm', effort: 'low' });
    return { model: 'm', effort: 'low', threadId: 'child', text: JSON.stringify({ status: 'blocked', markdown: 'config invalid', findings: [] }) };
  } });
});

test('a malformed project configuration prevents issuing a snapshot-bound plan review ticket', async t => {
  const { root, config, id } = plan(t);
  writeFileSync(config, '{');
  await assert.rejects(execute(root, id, 'review-plan', {}, {
    inspect, transport: () => assert.fail('snapshot scope is unknown') }), /kit\.json/);
  const state = readTask(root, id);
  assert.equal(state.run, null);
  assert.ok(!state.reviewTickets.plan);
});

test('plan review receives the check configuration covered by its ticket after model inspection', async t => {
  const { root, config, id } = plan(t);
  const replacement = { name: 'replacement', command: ['node', 'new-check.mjs'] };
  writeFileSync(config, JSON.stringify({ checks: [check] }));
  await execute(root, id, 'review-plan', {}, {
    inspect: async () => {
      writeFileSync(config, JSON.stringify({ checks: [replacement] }));
      return inspect();
    },
    transport: async options => {
      assert.deepEqual(JSON.parse(reviewText(options.prompt, 'projectChecks.checks')), [replacement]);
      await options.onThread('child', { model: 'm', effort: 'low' });
      return { model: 'm', effort: 'low', threadId: 'child', text: JSON.stringify({ status: 'passed', markdown: 'Checked new configuration', findings: [] }) };
    },
  });
});

for (const [label, rows] of [['pass', [passed]], ['failure', [failed]], ['skip', [skipped]], ['omission', []]]) {
  test('implementation retains named check evidence on ' + label, async t => {
    const { root, config, id } = plan(t);
    writeFileSync(config, JSON.stringify({ checks: [check] }));
    const delivery = await execute(root, id, 'implement', { skipReview: true }, { inspect, transport: async options => {
      assert.ok(options.prompt.includes(JSON.stringify(check.command)));
      assert.ok(options.schema.properties.namedChecks);
      await options.onThread('child', { model: 'm', effort: 'low' });
      return { model: 'm', effort: 'low', threadId: 'child', text: JSON.stringify({ ...report, namedChecks: rows }) };
    } });
    assert.deepEqual(delivery.namedChecks, rows);
    assert.equal(delivery.outcome === 'completed', label === 'pass');
    assert.equal(delivery.unfinished.length > 0, label !== 'pass');
  });
}

test('recovery evaluates the exact checks captured at dispatch even if the project config changes', async t => {
  const { root, config, id } = plan(t);
  writeFileSync(config, JSON.stringify({ checks: [check] }));
  await assert.rejects(execute(root, id, 'implement', { skipReview: true }, { inspect, transport: async options => {
    await options.onThread('child', { model: 'm', effort: 'low' });
    options.onTurnSending();
    throw Error('lost ack');
  } }), /lost ack/);
  writeFileSync(config, '{}');
  const recovered = await resumeWrite(root, id, { readTurn: async () => ({
    status: 'completed', turnId: 'turn', text: JSON.stringify({ ...report, namedChecks: [failed] }) }) });
  assert.deepEqual(recovered.delivery.namedChecks, [failed]);
  assert.notEqual(recovered.delivery.outcome, 'completed');
});
