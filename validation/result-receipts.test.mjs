import assert from 'node:assert/strict';
import test from 'node:test';
import { resultReviewReport, resultReviewSchema } from '../.agents/skills/kit/scripts/result-review.mjs';
import { compactOutput } from '../.agents/skills/kit/scripts/output-view.mjs';

const environment = { id: 'E1', kind: 'environment', severity: 'high', blocking: true,
  description: 'The test service did not start.', evidence: 'Log entry E1: address already in use.' };
const report = { status: 'incomplete', markdown: 'See E1 in the service log.', findings: [environment],
  checks: [{ description: 'Run integration tests', status: 'blocked', evidence: 'Service startup failed.' }],
  coverage: [], browser: { required: false, status: 'not-applicable', reason: 'CLI only.', scenarios: [] } };
const run = { reviewMaterials: {} };

test('result schema requires R numbers for every kind and reassessment', () => {
  const fields = resultReviewSchema.properties.findings.items.properties;
  for (const field of [fields.id, fields.reassesses.anyOf[0]]) {
    assert.ok(field.pattern);
    const pattern = new RegExp(field.pattern);
    for (const valid of ['R1', 'R37']) assert.ok(pattern.test(valid));
    for (const invalid of ['E1', 'R0', 'R01', 'r1', 'R1x']) assert.ok(!pattern.test(invalid));
  }
});

test('a legacy E1 receipt keeps its original evidence and incomplete conclusion', () => {
  const source = structuredClone(report);
  const checked = resultReviewReport(source, run);
  assert.deepEqual(checked.findings, [{ ...environment, id: 'R1' }]);
  assert.deepEqual(checked.checks, report.checks);
  assert.equal(checked.status, 'incomplete');
  assert.ok(checked.markdown.startsWith(report.markdown));
  assert.match(checked.markdown, /E1 → R1/);
  assert.deepEqual(checked.findingIdRepairs, [{ from: 'E1', to: 'R1' }]);
  assert.deepEqual(source, report);
});

test('a child cannot claim a format repair in the saved receipt', () => {
  const findingIdRepairs = [{ from: 'E9', to: 'R9' }];
  assert.equal(resultReviewReport({ ...report, findings: [], findingIdRepairs }, run).findingIdRepairs, undefined);
  assert.deepEqual(resultReviewReport({ ...report, findingIdRepairs }, run).findingIdRepairs, [{ from: 'E1', to: 'R1' }]);
});

test('format repair reserves submitted, prior and fix target R numbers', () => {
  const defect = { ...environment, id: 'R1', kind: 'defect', description: 'Current defect' };
  const state = { resultReview: { findings: [{ id: 'R2' }] }, delivery: { id: 'fix-run', action: 'fix' },
    runs: [{ id: 'fix-run', action: 'fix', ids: ['R3'] }] };
  const checked = resultReviewReport({ ...structuredClone(report), findings: [environment, defect] }, run, [], undefined, state);
  assert.deepEqual(checked.findings, [{ ...environment, id: 'R4' }, defect]);
});

test('ambiguous duplicate IDs and reassessments cannot silently change identities', () => {
  for (const findings of [[environment, environment], [{ ...environment, id: 'R1' }, { ...environment, id: 'R1' }],
    [{ ...environment, reassesses: 'R1' }], [{ ...environment, id: 'R2', reassesses: 'E1' }]]) {
    assert.throws(() => resultReviewReport({ ...structuredClone(report), findings }, run));
  }
});

test('format repair still requires substantive finding and check evidence', () => {
  for (const field of ['description', 'evidence', 'severity', 'blocking']) {
    const source = structuredClone(report);
    delete source.findings[0][field];
    assert.throws(() => resultReviewReport(source, run));
  }
  const source = structuredClone(report);
  source.checks[0].evidence = '';
  assert.throws(() => resultReviewReport(source, run));
});

test('the independent conclusion respects bound execution and assertion outcomes', () => {
  const child = { ...report, status: 'passed', findings: [], checks: [{ description: 'Inspect product', status: 'passed', evidence: 'source reviewed' }], verificationOutcomes: [{ status: 'passed' }] };
  for (const [status, exitCode, verdict] of [['blocked', null, 'incomplete'], ['failed', 0, 'changes-requested'], ['passed', 0, 'passed']]) {
    const outcome = { name: 'README', receiptHash: 'abc', status, exitCode };
    const result = resultReviewReport(child, { ...run, verificationOutcomes: [outcome] });
    assert.deepEqual(result.verificationOutcomes, [outcome]);
    assert.equal(result.status, verdict);
    assert.equal(result.checks.at(-1).status, status);
  }
  assert.equal(resultReviewReport(child, run).verificationOutcomes, undefined);
});

test('open and saved reviews identify the missing copy evidence and preserve the actual failure', () => {
  const commands = [['node', 'seed.mjs'], ['node', 'replay.mjs', 'two words']];
  const pending = { source: 'verification-request', name: 'replay', status: 'blocked', receiptHash: 'pending',
    exitCode: null, reason: '缺少匹配的命令证据。', commands, authorization: null };
  const failed = { source: 'isolated-verifier', name: 'suite', status: 'failed', receiptHash: 'failed',
    exitCode: 7, authorization: 'delivery-journal', steps: [
      { command: commands[0], exitCode: 0 }, { command: commands[1], exitCode: 7, stdout: '', stderr: 'missing fixture' },
    ] };
  const mismatch = { ...failed, name: 'assert', exitCode: 0, expectedOutput: ['expected'], steps: [
    { command: commands[0], exitCode: 0, expectedMatched: false, stdout: 'actual', stderr: '' },
  ] };
  const blocked = { ...failed, name: 'sandbox', status: 'blocked', exitCode: null, steps: [],
    reason: 'Cannot start isolated process: EPERM' };
  const verificationOutcomes = [pending, failed, mismatch, blocked];
  const draft = compactOutput('review-result', { phase: 'review', delivery: { outcome: 'completed' }, verificationOutcomes });
  const checked = resultReviewReport(report, { ...run, verificationOutcomes });
  const saved = compactOutput('save-review', { ...checked, deliveryOutcome: 'completed' });
  for (const receipt of [draft, saved]) {
    assert.equal(receipt.deliveryOutcome, 'completed');
    const [request, error, assertion, sandbox] = receipt.verificationOutcomes;
    assert.deepEqual(JSON.parse(request.authorizationLine.slice('kit-verify '.length)), { name: 'replay', commands });
    assert.ok(request.authorizationLine.startsWith('kit-verify '));
    assert.match(error.reason, /第 2 步.*missing fixture/s);
    assert.match(assertion.reason, /预期.*expected.*实际.*actual/s);
    assert.match(sandbox.reason, /EPERM/);
    for (const row of [error, assertion, sandbox]) assert.equal(row.authorizationLine, undefined);
  }
  assert.match(checked.checks.find(check => check.description.endsWith('suite')).evidence, /missing fixture/);
  assert.match(compactOutput('verify-check', failed).reason, /missing fixture/);
});
