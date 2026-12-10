import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { publishReviewMaterials } from '../.agents/skills/kit/scripts/review-materials.mjs';
import { answerQuestions, askHost } from '../.agents/skills/kit/scripts/questions.mjs';
import { execute } from '../.agents/skills/kit/scripts/runner.mjs';
import { beginReview, createTask, planInputHash, readTask, savePlan, snapshot, taskDir,
  tryRecoverArchivedPlanReview, updateTask } from '../.agents/skills/kit/scripts/store.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const requirement = 'Keep the note visible';
const report = { status: 'changes-requested', markdown: 'Inspect the note.',
  findings: [{ id: 'P1', kind: 'defect', severity: 'high', blocking: true,
    description: 'The plan removes the note.', evidence: 'The deletion step removes note.txt.',
    blockingBasis: [{ requirement, failureScenario: 'Reader opens an empty folder.', closesWhen: 'The note remains readable.' }] }] };

function archive(t, { legacy = true, focus, reviewScope = 'full', raw = JSON.stringify(report) } = {}) {
  const root = fs.mkdtempSync(join(tmpdir(), 'kit-archived-review-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = createTask(root, requirement, 'host');
  savePlan(root, id, { markdown: 'Update note.txt', contract: { kind: 'modify',
    deliverables: [{ id: 'D1', description: 'A note' }], allowedChanges: ['note.txt'],
    excludedChanges: [], acceptanceCriteria: [requirement] } });
  const ticket = beginReview(root, id, 'plan', { focus, reviewScope });
  const dir = taskDir(root, id);
  const runId = randomUUID(), turnId = 'review-turn';
  updateTask(root, id, state => {
    const before = snapshot(root);
    const run = { id: runId, action: 'review-plan', status: 'interrupted', planReviewProtocol: 2,
      model: 'm', actualModel: 'm', effort: 'high', actualEffort: 'high', hostThreadId: 'host', threadId: 'child',
      planVersion: state.plan.version, planReviewToken: ticket.token, planInputHash: planInputHash(state),
      ...(!legacy && { planReviewTicket: ticket }), focus, reviewScope, beforeFile: runId + '.before.json',
      beforeHash: before.hash, rawFile: runId + '.raw.txt', rawHash: hash(raw), dispatch: 'acknowledged',
      turnId, turnCompleted: { status: 'completed', turnId },
      finishedAt: new Date(Date.now() - 1000).toISOString(),
      recovery: { turnId, threadStatus: 'completed', savedResponseVerified: true, receiptError: 'original receipt failed to parse' } };
    fs.writeFileSync(join(dir, run.beforeFile), JSON.stringify(before));
    fs.writeFileSync(join(dir, run.rawFile), raw);
    run.reviewMaterials = publishReviewMaterials(dir, run, ticket, { plan: state.plan, requirement, decisions: [], focus, reviewScope });
    state.runs = [run];
    delete state.reviewTickets.plan;
  });
  return { root, id, dir, runId, ticket, recover: (options = { reviewScope, focus }) => tryRecoverArchivedPlanReview(root, id, options) };
}

test('legacy archived receipt uses the original ticket and saves its blocking conclusion exactly once', t => {
  const raw = JSON.stringify({ ...report, markdown: 'Inspect `w:val="note"`.' }).replaceAll('\\"', '"');
  const p = archive(t, { raw });
  const revision = readTask(p.root, p.id).revision;
  const { report: saved } = p.recover();
  assert.equal(saved.status, 'changes-requested');
  assert.deepEqual(saved.findings, report.findings);
  assert.equal(saved.token, p.ticket.token);
  assert.equal(saved.runId, p.runId);
  assert.equal(saved.reviewerThreadId, 'child');
  assert.match(saved.markdown, /w:val="note"/);
  assert.deepEqual(saved.receiptEvidence, { rawHash: hash(raw), repairs: ['markdown-xml-attribute-quotes'] });
  assert.deepEqual(p.recover().report, saved);
  const state = readTask(p.root, p.id);
  assert.equal(state.revision, revision + 1);
  assert.equal(state.run, null);
  assert.equal(state.runs.length, 1);
  assert.equal(state.reviews.length, 1);
  assert.equal(state.runs[0].status, 'completed');
  assert.equal(state.runs[0].recovery.rawHash, hash(raw));
  assert.equal(fs.readFileSync(join(p.dir, state.runs[0].rawFile), 'utf8'), raw);
  assert.equal(p.recover({ focus: 'different question', reviewScope: 'full' }), null);
});

test('two simultaneous recoveries of a saved full ticket publish a single review', async t => {
  const p = archive(t, { legacy: false });
  const module = new URL('../.agents/skills/kit/scripts/store.mjs', import.meta.url).href;
  const code = 'import {tryRecoverArchivedPlanReview as recover} from ' + JSON.stringify(module) +
    '; console.log(JSON.stringify(recover(process.argv[1],process.argv[2])))';
  const results = await Promise.all(Array.from({ length: 2 }, () =>
    promisify(execFile)(process.execPath, ['--input-type=module', '-e', code, p.root, p.id])));
  for (const result of results) assert.equal(JSON.parse(result.stdout).report.token, p.ticket.token);
  assert.equal(readTask(p.root, p.id).reviews.length, 1);
});

test('partial scope uses the original focus and can only save an incomplete passing review', t => {
  const p = archive(t, { legacy: false, focus: 'note only', reviewScope: 'partial',
    raw: JSON.stringify({ status: 'passed', findings: [], markdown: 'Checked the note.', unreviewed: ['Other files'] }) });
  assert.equal(p.recover({ reviewScope: 'full', focus: 'note only' }), null);
  assert.equal(p.recover({ reviewScope: 'partial', focus: 'other scope' }), null);
  assert.equal(p.recover().report.status, 'incomplete');
  assert.equal(p.recover({ reviewScope: 'full' }), null);
});

test('recovery rejects incomplete or conflicting evidence without changing the archive', async t => {
  const corruptions = {
    'raw bytes': (run, p) => fs.appendFileSync(join(p.dir, run.rawFile), ' '),
    'raw path': run => { run.rawFile = '../other.raw.txt'; },
    'missing raw': (run, p) => fs.unlinkSync(join(p.dir, run.rawFile)),
    'material bytes': (run, p) => fs.appendFileSync(join(p.dir, run.reviewMaterials.file), ' '),
    'snapshot': (run, p) => fs.writeFileSync(join(p.dir, run.beforeFile), '{}'),
    'plan input': run => { run.planInputHash = hash('other input'); },
    'plan body': (_run, _p, state) => { state.plan.body = 'another plan body'; },
    'workspace': (_run, p) => fs.writeFileSync(join(p.root, 'new-file.txt'), 'new'),
    'reviewer': run => { run.threadId = run.hostThreadId; },
    'model': run => { run.actualModel = 'other'; },
    'turn': run => { run.turnCompleted.turnId = 'older-turn'; },
    'failed turn': run => { run.turnCompleted.status = 'failed'; },
    'history turn': run => { run.recovery.turnId = 'older-turn'; },
    'original ticket': run => { run.planReviewTicket.token = randomUUID(); },
    'missing legacy scope': run => { delete run.reviewScope; },
    'missing version': run => { delete run.planVersion; },
    'superseding ticket': (run, _p, state) => { state.reviewTickets.plan = { ...run.planReviewTicket, token: randomUUID() }; },
    'schema': (run, p) => changeReport(run, p, { ...report, findings: [{ id: 'P1' }] }),
    'blocking basis': (run, p) => changeReport(run, p, { ...report,
      findings: [{ ...report.findings[0], blockingBasis: [] }] }),
    'material binding': (run, p) => {
      const file = join(p.dir, run.reviewMaterials.file);
      const material = JSON.parse(fs.readFileSync(file));
      material.binding.runId = randomUUID();
      const bytes = JSON.stringify(material);
      fs.writeFileSync(file, bytes);
      run.reviewMaterials.sha256 = hash(bytes);
    },
  };
  function changeReport(run, p, value) {
    const bytes = JSON.stringify(value);
    fs.writeFileSync(join(p.dir, run.rawFile), bytes);
    run.rawHash = hash(bytes);
  }
  for (const [label, change] of Object.entries(corruptions)) await t.test(label, t => {
    const p = archive(t, { legacy: false });
    updateTask(p.root, p.id, state => { change(state.runs[0], p, state); });
    const before = readTask(p.root, p.id);
    const recovery = p.recover();
    assert.equal(recovery.runId, p.runId);
    assert.ok(recovery.reason);
    assert.deepEqual(readTask(p.root, p.id), before);
    assert.ok(!fs.existsSync(join(p.dir, 'review-plan-' + p.ticket.token + '.md')));
  });
});

test('a later run takes precedence over every older archived receipt', t => {
  const p = archive(t);
  updateTask(p.root, p.id, state => { state.runs.push({ ...state.runs[0], id: randomUUID(), action: 'implement' }); });
  assert.equal(p.recover(), null);
  assert.equal(readTask(p.root, p.id).reviews.length, 0);
});

test('external recovery checks the expected run and refuses a competing active run', t => {
  const p = archive(t);
  const stale = randomUUID();
  assert.equal(p.recover({ expectedRunId: stale }).runId, stale);
  assert.ok(p.recover({ expectedRunId: p.runId, focus: 'other scope', reviewScope: 'full' }).reason);
  const activeId = randomUUID();
  updateTask(p.root, p.id, state => { state.run = { id: activeId, action: 'review-plan', status: 'running' }; });
  assert.equal(p.recover({ expectedRunId: p.runId }).runId, activeId);
  assert.ok(p.recover().reason);
  assert.equal(readTask(p.root, p.id).reviews.length, 0);
});

const reviewRoute = '先重新执行 $kit-review-plan 取得正式入库评审';
function routeQuestion(p, options) {
  const version = p.ticket.version;
  const question = '当前 plan-v' + version + ' 尚未在 Kit 中正式入库有效计划评审（示例评审尚待入库）。' +
    '请选择跳过本次计划评审门禁直接进入实施，还是先重新执行计划评审？';
  return askHost(p.root, p.id, { phase: 'implement', questions: [{ id: 'skip_plan_review_v' + version, question,
    options: options ?? ['跳过本次计划评审门禁，直接实施 v' + version + '（整理示例笔记）', reviewRoute] }] })[0];
}

test('choosing the saved second option routes to the archived review without starting a CLI', async t => {
  const p = archive(t);
  const q = routeQuestion(p);
  const blocked = p.recover();
  assert.ok(blocked.reason);
  assert.equal(readTask(p.root, p.id).planReview, null);
  answerQuestions(p.root, p.id, { answers: [{ id: q.id, optionNumber: 2 }] });
  const state = readTask(p.root, p.id);
  assert.notEqual(state.runs[0].planInputHash, planInputHash(state));
  const abort = () => assert.fail('unexpected CLI call');
  const saved = await execute(p.root, p.id, 'review-plan', {}, { inspect: abort, transport: abort });
  assert.equal(saved.newRunStarted, false);
  assert.equal(saved.receiptEvidence.navigationQuestionId, q.id);
  assert.deepEqual(saved.findings, report.findings);
  assert.equal(saved.planInputHash, planInputHash(readTask(p.root, p.id)));
  assert.equal(p.recover().report.runId, p.runId);
});

test('only the predefined workflow question and both routing options can exempt a standard answer', async t => {
  const options = ['先评审', '本次跳过'];
  const standard = { id: 'review-choice', question: '实施前先评审？', options };
  const variants = [
    [standard, true],
    [{ ...standard, options: [{ label: '先评审', description: '读取当前计划' }, '本次跳过'] }, true],
    [{ ...standard, question: '请选择发布顺序。', options: ['先发布', '先评审'] }, false],
    [{ ...standard, options: ['先评审', '先发布'] }, false],
    [{ ...standard, question: '是否在产品界面中显示评审和跳过两个操作？' }, false],
    [{ ...standard, id: 'product-decision' }, false],
    [{ ...standard, options: [...options, '修改产品'] }, false],
    [{ ...standard, context: '同时批准一个新的产品功能' }, false],
  ];
  for (const [i, [card, matches]] of variants.entries()) await t.test('card ' + i, t => {
    const p = archive(t);
    const [q] = askHost(p.root, p.id, { phase: 'implement', questions: [card] });
    answerQuestions(p.root, p.id, { answers: [{ id: q.id, answer: '先评审' }] });
    const result = p.recover();
    if (matches) assert.equal(result.report.receiptEvidence.navigationQuestionId, q.id);
    else assert.ok(result.reason);
  });
});

test('I/O and publication failures preserve the original code and run for retry', async t => {
  for (const [code, publication] of [['EACCES', false], ['EBUSY', false], ['EIO', false], ['ENOSPC', true]]) {
    await t.test(code, t => {
      const p = archive(t);
      const method = publication ? 'renameSync' : 'openSync';
      const original = fs[method];
      const expected = join(p.dir, publication ? 'review-plan-' + p.ticket.token + '.md' : p.runId + '.raw.txt');
      const fault = t.mock.method(fs, method, (...args) => {
        if (args[publication ? 1 : 0] === expected) {
          const cause = Object.assign(Error('Injected I/O error'), { code });
          throw code === 'EIO' ? Error('Wrapped I/O error', { cause }) : cause;
        }
        return original(...args);
      });
      try {
        assert.throws(() => p.recover(), { code, runId: p.runId });
        assert.equal(readTask(p.root, p.id).reviews.length, 0);
      } finally { fault.mock.restore(); }
      assert.equal(p.recover().report.runId, p.runId);
      assert.equal(readTask(p.root, p.id).reviews.length, 1);
    });
  }
});

test('a workflow route cannot substitute for changed product decisions or a missing saved option', async t => {
  for (const mode of ['skip', 'free-text', 'additional decision', 'before archive', 'corrected answer', 'product description',
    'unrelated old question', 'wrong gate version']) {
    await t.test(mode, t => {
      const p = archive(t);
      const options = mode === 'free-text' ? ['other option'] :
        mode === 'product description' ? ['skip', { label: '先评审', description: 'Also remove the note' }] : undefined;
      const q = routeQuestion(p, options);
      if (mode === 'free-text') answerQuestions(p.root, p.id, { answers: [{ id: q.id, answer: reviewRoute }] });
      else answerQuestions(p.root, p.id, { answers: [{ id: q.id, optionNumber: ['skip', 'corrected answer'].includes(mode) ? 1 : 2 }] });
      if (mode === 'corrected answer') answerQuestions(p.root, p.id, { answers: [{ id: q.id, optionNumber: 2 }] }, { correct: true });
      if (mode === 'before archive') updateTask(p.root, p.id, state => { state.questions[0].createdAt = state.runs[0].finishedAt; });
      if (mode === 'unrelated old question') updateTask(p.root, p.id, state => { state.questions[0].prompt = '选择发布方式'; });
      if (mode === 'wrong gate version') updateTask(p.root, p.id, state => { state.questions[0].key = 'skip_plan_review_v92'; });
      if (mode === 'additional decision') {
        const [product] = askHost(p.root, p.id, { phase: 'implement', questions: [{ id: 'format', question: 'Which format?' }] });
        answerQuestions(p.root, p.id, { answers: [{ id: product.id, answer: 'Use Markdown' }] });
      }
      assert.ok(p.recover().reason);
      assert.equal(readTask(p.root, p.id).planReview, null);
    });
  }
});
