import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { execute } from '../.agents/skills/kit/scripts/runner.mjs';
import { createTask, savePlan, updateTask } from '../.agents/skills/kit/scripts/store.mjs';
import { finishHostWrite, startHostWrite } from '../.agents/skills/kit/scripts/host-write.mjs';
import { preflightReviewMaterials, publishReviewMaterials, readReviewMaterial, verifyReviewMaterials } from '../.agents/skills/kit/scripts/review-materials.mjs';
import { reviewIndex, reviewText } from './fixtures/review-input.mjs';

function directory(t) {
  const root = mkdtempSync(join(tmpdir(), 'kit-review-materials-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('review material rejects replacement, malformed page requests and other tickets or runs', t => {
  const root = directory(t);
  const run = { id: 'run', planVersion: 1, beforeHash: 'workspace' };
  const ticket = { taskId: 'task', kind: 'result', token: 'ticket', version: 1, deliveryId: 'delivery', hash: 'workspace' };
  run.reviewMaterials = publishReviewMaterials(root, run, ticket, { plan: 'original' });
  assert.throws(() => publishReviewMaterials(root, run, ticket, {}), /EEXIST/);
  verifyReviewMaterials(root, run, ticket);
  for (const [key, value] of Object.entries({ taskId: 'other', token: 'other', version: 2, deliveryId: 'other', hash: 'changed' })) {
    assert.throws(() => verifyReviewMaterials(root, run, { ...ticket, [key]: value }), /不符/);
  }
  assert.throws(() => verifyReviewMaterials(root, { ...run, id: 'another-run' }, ticket), /不符/);
  const source = { ...run.reviewMaterials, file: join(root, run.reviewMaterials.file) };
  assert.throws(() => readReviewMaterial(source, 'plan', -1), /分页/);
  assert.throws(() => readReviewMaterial(source, 'missing'), /没有/);
  writeFileSync(source.file, '{"plan":"replacement"}');
  assert.throws(() => readReviewMaterial(source, 'plan'), /指纹/);
  assert.throws(() => verifyReviewMaterials(root, run, ticket), /指纹/);
});

test('indexed plan and repeat-fix result prompts stay bounded with 720 plan lines and 240 changed files', async t => {
  const root = directory(t);
  const host = 'material-budget-host', model = 'm', effort = 'low';
  const previous = process.env.CODEX_THREAD_ID;
  process.env.CODEX_THREAD_ID = host;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_THREAD_ID; else process.env.CODEX_THREAD_ID = previous; });
  const id = createTask(root, 'Publish the catalog and verify each entry.', host);
  const body = Array.from({ length: 720 }, (_, i) => 'Plan line ' + (i + 1) + ' — compare the exported entry with its source.').join('\n');
  const files = Array.from({ length: 240 }, (_, i) => 'entry-' + String(i).padStart(3, '0') + '.txt');
  const contract = { kind: 'modify', deliverables: [{ id: 'D1', description: 'Catalog' }],
    allowedChanges: files, excludedChanges: [], acceptanceCriteria: ['Every entry matches its source.'] };
  savePlan(root, id, { baseVersion: 0, markdown: body, contract });
  updateTask(root, id, state => { state.supplements = ['Include the final catalog entry.']; });
  const prompts = [];
  const inspect = async () => ({ models: [{ id: model, efforts: [effort] }], hostSettings: { model, effort } });
  const coverage = files.map(path => ({ path, fileRole: 'non-code', status: 'reviewed', evidence: 'Read ' + path }));
  const check = { description: 'Verify catalog', status: 'passed', evidence: 'Read all catalog entries.' };
  const finding = { id: 'R1', kind: 'defect', severity: 'medium', blocking: true,
    description: 'Correct the first entry.', evidence: 'entry-000.txt differs from the source.' };
  const browser = { required: false, status: 'not-applicable', reason: 'Plain text entries.', scenarios: [] };
  const review = (action, report) => execute(root, id, action, {}, { inspect, transport: async o => {
    prompts.push(o.prompt);
    await o.onThread('reader-' + prompts.length, { model, effort });
    assert.ok(o.schema.properties.findings.items.required.includes('severity'));
    return { model, effort, threadId: 'reader-' + prompts.length, text: JSON.stringify(report) };
  } });
  await review('review-plan', { status: 'passed', markdown: 'Read all design steps.', findings: [] });
  let fixOptions;
  for (let revision = 0; revision <= 2; revision++) {
    const { runId } = startHostWrite(root, id, revision ? 'fix' : 'implement', fixOptions);
    for (const file of revision ? files.slice(0, 1) : files) writeFileSync(join(root, file), 'Catalog revision ' + revision);
    finishHostWrite(root, id, { runId, report: { markdown: 'Published catalog revision ' + revision, outcome: 'completed',
      deliverables: [{ id: 'D1', status: 'completed', evidence: files.join(', ') }], verification: [check], unfinished: [] } });
    const result = await review('review-result', { status: revision < 2 ? 'changes-requested' : 'passed',
      markdown: 'Read the refreshed catalog.', findings: revision < 2 ? [finding] : [], coverage, checks: [check], browser });
    fixOptions = { ids: ['R1'], reviewToken: result.token };
  }
  // Complete prompts measured on 13c0afa with the same fixture and transport.
  // Absolute installation paths can vary across supported runners.
  for (const [label, prompt, previousBytes, budget] of [
    ['plan', prompts[0], 104463, 3200], ['result after two fixes', prompts.at(-1), 222826, 4400],
  ]) {
    const { materials, binding } = reviewIndex(prompt);
    const raw = JSON.parse(readFileSync(materials.file, 'utf8'));
    assert.deepEqual(raw.binding, binding);
    const promptBytes = Buffer.byteLength(prompt);
    t.diagnostic(label + ': previous prompt ' + previousBytes + ' bytes, indexed prompt ' + promptBytes + ', budget ' + budget);
    assert.ok(promptBytes <= budget, label + ' used ' + promptBytes + ' bytes');
    assert.ok(promptBytes < previousBytes / 10);
    assert.ok(!prompt.includes('Plan line 720'));
    assert.equal(reviewText(prompt, 'plan.body'), body);
    assert.deepEqual(JSON.parse(reviewText(prompt, 'plan.contract')), contract);
    const tail = spawnSync(process.execPath, [materials.reader, materials.file, materials.sha256, 'plan.body', String(body.length - 55)], { encoding: 'utf8' });
    assert.equal(tail.status, 0, tail.stderr);
    assert.equal(JSON.parse(tail.stdout).text, body.slice(-55));
  }
  const result = prompts.at(-1);
  const protocol = result.match(/先完整读取成果评审协议：([^\r\n]+)/)?.[1];
  assert.match(readFileSync(protocol, 'utf8'), /coverage\.files/);
  assert.match(result, /涉及文档、示例、配置、二进制或混合交付时，读取交付物取证规则：[^\n]+deliverables\.md/);
  assert.match(result, /涉及网页场景或票据要求浏览器验收时，读取浏览器协议：[^\n]+browser\.md/);
  assert.match(result, /涉及代码调查、设计、修改或修复时，先读取[^\n]+engineering\.md/);
  assert.match(result, /设计遗漏或过度设计至少为 medium。单独判断 blocking/);
  assert.match(reviewText(result, 'delivery.markdown'), /revision 2/);
  assert.equal(JSON.parse(reviewText(result, 'previousFindings'))[0].id, 'R1');
  assert.deepEqual(JSON.parse(reviewText(result, 'coverage.files')).map(row => row.path).sort(), files);
  assert.match(reviewText(prompts[1], 'delivery.markdown'), /revision 0/);
  assert.notEqual(reviewIndex(result).binding.ticket, reviewIndex(prompts[1]).binding.ticket);
});

test('independent reader checks the actual bytes and retries only a missing layout', async t => {
  const root = directory(t);
  const run = { id: '材料 有空格', planVersion: 1, beforeHash: 'workspace' };
  const descriptor = publishReviewMaterials(root, run, { taskId: 'task' }, { plan: '不输出正文' });
  const projectFile = join(root, descriptor.file);
  const source = { ...descriptor, file: join(root, '旧目录', descriptor.file),
    reader: fileURLToPath(new URL('../.agents/skills/kit/scripts/review-materials.mjs', import.meta.url)) };
  const paths = [];
  const probe = argv => {
    paths.push(argv[2]);
    const { status: exitCode, stdout, stderr } = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8' });
    assert.doesNotMatch(stdout + stderr, /不输出正文/);
    return { exitCode, stdout, stderr };
  };
  assert.equal(await preflightReviewMaterials(source, projectFile, probe), projectFile);
  assert.deepEqual(paths, [source.file, projectFile]);
  for (const code of ['EPERM', 'EACCES']) {
    let count = 0;
    await assert.rejects(preflightReviewMaterials(source, projectFile, () => {
      count++;
      return { exitCode: 1, stderr: 'open ' + code, stdout: '' };
    }), new RegExp(code + '.*kit\\-resume'));
    assert.equal(count, 1);
  }
  writeFileSync(projectFile, '{}');
  await assert.rejects(preflightReviewMaterials(source, projectFile, probe), /SHA-256.*kit-resume/);
  assert.equal(paths.length, 4);
  await assert.rejects(preflightReviewMaterials(source, projectFile, () => {
    throw Error("EPERM: operation not permitted, lstat 'C:\\Users\\Test User'");
  }), /lstat.*EPERM.*Test User.*kit-resume/);
});

test('brief pages contain the verified delta or the current body once and retain source access', t => {
  const root = directory(t);
  for (const mode of ['full', 'incremental']) {
    const plan = { version: 2, body: 'original body', markdown: 'generated duplicate', contract: { kind: 'modify' } };
    const planDelta = mode === 'incremental' ? { changedLines: ['updated'] } : undefined;
    const descriptor = publishReviewMaterials(root, { id: mode }, { taskId: 'test' },
      { requirement: 'intended outcome', decisions: ['confirmed'], plan, planDelta });
    const source = { ...descriptor, file: join(root, descriptor.file) };
    let offset = 0, output = '';
    do {
      const page = readReviewMaterial(source, '@brief', offset, 19);
      output += page.text;
      offset = page.nextOffset;
    } while (offset !== null);
    const brief = JSON.parse(output);
    assert.equal(brief.requirement, 'intended outcome');
    assert.deepEqual(brief.decisions, ['confirmed']);
    assert.equal(brief.plan.body, mode === 'full' ? plan.body : undefined);
    assert.deepEqual(brief.planDelta, planDelta);
    assert.equal(brief.plan.markdown, undefined);
    assert.equal(readReviewMaterial(source, 'plan.body').text, plan.body);
  }
});

test('incremental brief omits only previously reviewed unaffected rows and preserves the full ledger', t => {
  const root = directory(t);
  const coverage = { recheck: { mode: 'incremental', paths: ['src', 'caller'] }, files:
    ['src', 'caller', 'stable', 'unknown', 'unread'].map(path => ({ path,
      status: path === 'unread' ? 'unread' : 'reviewed', fileRole: path === 'unknown' ? 'unknown' : 'code' })) };
  const descriptor = publishReviewMaterials(root, { id: 'fix' }, { taskId: 'test' }, { coverage });
  const source = { ...descriptor, file: join(root, descriptor.file) };
  const brief = JSON.parse(readReviewMaterial(source, '@brief').text).coverage;
  assert.equal(brief.inheritedFiles, 1);
  assert.deepEqual(brief.files.map(row => row.path), ['src', 'caller', 'unknown', 'unread']);
  assert.deepEqual(JSON.parse(readReviewMaterial(source, 'coverage.files').text), coverage.files);
});
