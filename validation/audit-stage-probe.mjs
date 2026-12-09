// Manual comparison against the trusted reference checkout specified by the caller.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

if (process.argv.length !== 3) throw Error('Usage: node validation/audit-stage-probe.mjs <trusted-reference-checkout>');
const reference = resolve(process.argv[2]);
const { kit } = await import(pathToFileURL(join(reference, 'validation/kit-fixture.mjs')));
const cleanup = [];
const t = { after: fn => cleanup.push(fn) };
const root = mkdtempSync(join(tmpdir(), 'kit-stage-comparison-'));
const source = fileURLToPath(new URL('../.agents/skills/', import.meta.url));
const skills = join(root, '.agents/skills');
const host = randomUUID();
// The stage transitions below use an installed copy and deterministic offline child responses.
const env = { ...process.env, CODEX_THREAD_ID: host, CODEX_KIT_CHILD: '', CODEX_KIT_TRANSPORT: 'app-server',
  CODEX_KIT_CLI: process.execPath };
const suggestion = '用户已批准：将范围内的按钮文案改为「查看详情」。';
try {
  const ref = kit(t);
  await ref.approved();
  const stage = await ref.call({ action: 'plan-start', kind: 'plan' });
  const cancelled = await ref.call({ action: 'plan-cancel', ticket: stage.ticket });
  await ref.call({ action: 'approve' });
  const delivery = await ref.call({ action: 'implement' }, { steps: [
    { write: join(ref.root, 'app.txt'), content: '查看' },
    { note: 'item/completed', params: { item: { type: 'commandExecution', id: 'cmd1',
      command: 'node --version', status: 'completed', exitCode: 0, durationMs: 1 } } },
  ] });
  const review = await ref.call({ action: 'review-start', kind: 'result' });
  await ref.call({ action: 'review-save', kind: 'result', ticket: review.ticket, text: 'R1 ' + suggestion });
  const fixed = await ref.call({ action: 'fix', text: 'R1' }, { steps: [{ write: join(ref.root, 'app.txt'), content: '查看详情' }] });
  assert.equal(readFileSync(join(ref.root, 'app.txt'), 'utf8'), '查看详情');
  console.log('reference', JSON.stringify({ afterCancel: cancelled.phase, afterFix: fixed.phase,
    observedCommands: delivery.delivery.commandSummary, reviewHandoff: review.delivery.commandSummary }));

  const manifest = JSON.parse(readFileSync(join(source, 'kit/manifest.json')));
  for (const file of [...Object.keys(manifest.files), 'kit/manifest.json']) {
    mkdirSync(dirname(join(skills, file)), { recursive: true });
    copyFileSync(join(source, file), join(skills, file));
  }
  const scripts = join(skills, 'kit/scripts');
  function cli(action, input = {}, expected = 0) {
    const r = spawnSync(process.execPath, [join(scripts, 'kit.mjs'), action, '--stdin'], {
      cwd: root, env, windowsHide: true, input: JSON.stringify(input), encoding: 'utf8',
    });
    assert.equal(r.status, expected, r.stderr || r.stdout);
    return JSON.parse(expected ? r.stderr : r.stdout);
  }
  const contract = { kind: 'modify', deliverables: [{ id: 'D1', description: '按钮文案' }],
    allowedChanges: ['app.txt'], excludedChanges: [], acceptanceCriteria: ['文案可读'] };
  const newPlan = () => {
    const task = cli('new', { requestId: randomUUID(), requirement: '调整按钮文案' });
    cli('save-plan', { ...task.draft, markdown: '核对 app.txt 中的按钮文案', contract });
    return task.id;
  };
  const reviewedId = newPlan();
  const store = await import(pathToFileURL(join(scripts, 'store.mjs')));
  const planTicket = store.beginReview(root, reviewedId, 'plan');
  store.saveReview(root, reviewedId, 'plan', planTicket, { status: 'passed', markdown: '已核对计划。', findings: [] });
  assert.equal(cli('status').implementation.ok, true);
  const draft = cli('plan');
  const cancelledDraft = cli('plan-cancel', draft);
  assert.equal(cancelledDraft.cancelledDraftId, draft.draftId);
  assert.equal(cli('status').implementation.ok, true);
  const id = newPlan();
  const { execute } = await import(pathToFileURL(join(scripts, 'runner.mjs')));
  // Supply a deterministic child response. State transitions and review/fix gates are the installed Kit.
  async function writeStage(action, options, label) {
    const originalHost = process.env.CODEX_THREAD_ID;
    process.env.CODEX_THREAD_ID = host;
    try {
      return await execute(root, id, action, options, {
        inspect: async () => ({ models: [{ id: 'fixture', efforts: ['high'] }], hostSettings: { model: 'fixture', effort: 'high' } }),
        transport: async options => {
          await options.onThread('fixture-thread', { model: 'fixture', effort: 'high' });
          writeFileSync(join(root, 'app.txt'), label);
          return { threadId: 'fixture-thread', model: 'fixture', effort: 'high', text: JSON.stringify({
            outcome: 'completed', markdown: '已写入文案', deliverables: [{ id: 'D1', status: 'completed', evidence: 'app.txt' }],
            verification: [{ description: '读取文案', status: 'passed', evidence: label }], unfinished: [],
          }) };
        },
      });
    } finally {
      if (originalHost === undefined) delete process.env.CODEX_THREAD_ID;
      else process.env.CODEX_THREAD_ID = originalHost;
    }
  }
  await writeStage('implement', { skipReview: true }, '查看');
  const next = cli('review-result');
  cli('save-review', { ticket: next.ticket, status: 'passed', markdown: suggestion,
    checks: [{ description: '读取文案', status: 'passed', evidence: 'app.txt' }],
    coverage: next.coverage.files.map(row => ({ path: row.path, fileRole: 'non-code', status: 'reviewed', evidence: '已读文件' })),
    findings: [{ id: 'R1', kind: 'suggestion', blocking: false, description: suggestion, evidence: '用户明确选择此文案。',
      approval: { inScope: true, userRequest: suggestion, deliverableId: 'D1', scopeEvidence: '允许修改 app.txt 的按钮文案。' } }],
    browser: { required: false, status: 'not-applicable', reason: '纯文本夹具', scenarios: [] } });
  assert.match(cli('fix', { ids: ['R1'] }, 1).error, /current review token/);
  const fixedDelivery = await writeStage('fix', { ids: ['R1'], reviewToken: next.ticket.token }, '查看详情');
  assert.equal(readFileSync(join(root, 'app.txt'), 'utf8'), '查看详情');
  console.log('codex', JSON.stringify({ cancelled: !!cancelledDraft.cancelledDraftId, afterFix: fixedDelivery.outcome,
    fileAfterFix: readFileSync(join(root, 'app.txt'), 'utf8') }));
} finally {
  for (const fn of cleanup.reverse()) await fn();
  rmSync(root, { recursive: true, force: true });
}
