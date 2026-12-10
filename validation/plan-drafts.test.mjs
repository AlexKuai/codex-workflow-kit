import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as store from '../.agents/skills/kit/scripts/store.mjs';

const contract = {
  kind: 'modify', deliverables: [{ id: 'D1', description: 'Handle the empty input' }],
  allowedChanges: ['src'], excludedChanges: [], acceptanceCriteria: ['Reject empty names'],
};
const body = '## Implementation\nKeep this paragraph.\n\n## Tests\nCheck names.\n';

function credentials({ taskId, draftId, draftRevision, baseVersion }) {
  return { taskId, draftId, draftRevision, baseVersion };
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-drafts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { id } = store.createPlanningTask(root, 'Handle empty names', { requestId: 'create' }, 'host');
  const draft = store.readTask(root, id).draft;
  const save = (input) => store.savePlan(root, id, input, { requireDraft: true });
  const patch = (input) => store.checkpointPlan(root, id, input);
  return { root, id, draft, save, patch };
}

test('a material request is validated, replayable, and scoped to its plan version', t => {
  const { root, id, draft, save } = fixture(t);
  const input = { ...credentials(draft), markdown: body, contract };
  const awaitingInput = { request: 'Monthly totals', howToProvide: 'Paste the totals row' };
  for (const invalid of [null, {}, { ...awaitingInput, howToProvide: ' ' }, { ...awaitingInput, alternative: 3 }]) {
    assert.throws(() => save({ ...input, awaitingInput: invalid }), /awaitingInput/);
  }
  assert.deepEqual(save({ ...input, awaitingInput }).awaitingInput, awaitingInput);
  assert.deepEqual(save(credentials(draft)).awaitingInput, awaitingInput);
  assert.throws(() => save({ ...input, awaitingInput: { ...awaitingInput, request: 'Other material' } }), /awaitingInput/);
  const revised = store.continuePlan(root, id);
  assert.equal(save({ ...credentials(revised), markdown: 'Use the supplied totals.' }).awaitingInput, undefined);
  assert.deepEqual(store.readTask(root, id).plans[0].awaitingInput, awaitingInput);
});

test('a ticket retains its named file, prefills only the exact body, and supports guarded local edits', t => {
  const { root, id, draft, save, patch } = fixture(t);
  const first = credentials(draft);
  fs.writeFileSync(draft.draftFile, body);
  assert.throws(() => save({ ...first, fromDraft: true }), /contract/);
  assert.throws(() => save({ ...first, contract }), /markdown/);
  const v1 = save({ ...first, fromDraft: true, contract });
  const next = store.continuePlan(root, id);
  assert.notEqual(next.draftId, draft.draftId);
  assert.equal(fs.readFileSync(next.draftFile, 'utf8'), body);
  assert.equal(store.continuePlan(root, id).draftFile, next.draftFile);
  assert.throws(() => save(first), /草稿/);
  const ticket = credentials(next);
  const change = { oldText: 'Check names.', newText: 'Check blank names and space-only names.' };
  for (const invalid of [{ ...ticket, taskId: 'foreign' }, { ...ticket, baseVersion: 0 },
    { ...ticket, draftId: '../foreign' }, { ...ticket, draftRevision: first.draftRevision }]) {
    assert.throws(() => patch({ ...invalid, edits: [change] }), /草稿/);
  }
  assert.throws(() => patch({ ...ticket, edits: [change, { oldText: 'absent', newText: 'x' }] }), /oldText/);
  assert.throws(() => patch({ ...ticket, edits: [{ oldText: '##', newText: '' }] }), /oldText/);
  assert.equal(fs.readFileSync(next.draftFile, 'utf8'), body);
  const edited = patch({ ...ticket, edits: [change] });
  assert.equal(edited.draftFile, next.draftFile);
  assert.ok(edited.draftRevision > ticket.draftRevision);
  assert.throws(() => save({ ...ticket, fromDraft: true }), /草稿/);
  const v2 = save({ ...credentials(edited), fromDraft: true });
  assert.equal(v2.body, body.replace(change.oldText, change.newText));
  assert.deepEqual(v2.contract, contract);
  assert.equal(fs.readFileSync(path.join(store.taskDir(root, id), v1.artifact), 'utf8'), v1.markdown);
});

test('an interrupted publication reuses the staged body and contract even after its editable file is lost', t => {
  const { root, id, draft, save } = fixture(t);
  const ticket = credentials(draft);
  fs.writeFileSync(draft.draftFile, body);
  const stateFile = path.join(store.taskDir(root, id), 'state.json');
  const rename = fs.renameSync;
  const crash = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === stateFile) throw Error('simulated state failure');
    return rename(from, to);
  });
  assert.throws(() => save({ ...ticket, contract, fromDraft: true }), /simulated state failure/);
  crash.mock.restore();
  assert.equal(store.readTask(root, id).plan, null);
  fs.rmSync(draft.draftFile);
  assert.throws(() => save({ ...ticket, contract: { ...contract, excludedChanges: ['tests'] } }), /已暂存/);
  const saved = save(ticket);
  const revision = store.readTask(root, id).revision;
  assert.equal(saved.body, body);
  assert.deepEqual(save({ ...ticket, fromDraft: true }), saved);
  assert.deepEqual(save({ ...ticket, contract, markdown: body }), saved);
  for (const changed of [{ markdown: 'different' }, { dispositions: [] }, { revisionKind: 'design' }]) {
    assert.throws(() => save({ ...ticket, ...changed }), /已暂存/);
  }
  assert.equal(store.readTask(root, id).plans.length, 1);
  assert.equal(store.readTask(root, id).revision, revision);
});

test('an interrupted checkpoint is recovered on resume with its new revision', t => {
  const { root, id, draft, patch, save } = fixture(t);
  const rename = fs.renameSync;
  const crash = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === draft.draftFile) throw Error('interrupted checkpoint');
    return rename(from, to);
  });
  assert.throws(() => patch({ ...credentials(draft), markdown: body }), /interrupted checkpoint/);
  crash.mock.restore();
  const resumed = store.openPlanDraft(root, id);
  assert.ok(resumed.draftRevision > draft.draftRevision);
  assert.equal(resumed.pendingEdit, undefined);
  assert.equal(fs.readFileSync(resumed.draftFile, 'utf8'), body);
  assert.throws(() => save({ ...credentials(draft), markdown: body, contract }), /草稿/);
  assert.equal(save({ ...credentials(resumed), fromDraft: true, contract }).body, body);
});

test('opening a pre-upgrade draft preserves notes, answers, artifact and prefilled body', t => {
  const { root, id, draft, save } = fixture(t);
  const saved = save({ ...credentials(draft), markdown: body, contract });
  store.updateTask(root, id, state => {
    delete state.plan.body;
    state.questions.push({ id: 'answer', answer: 'Include whitespace' });
    state.draft = { phase: 'plan', taskId: id, draftRevision: state.revision + 1, baseVersion: 1, notes: 'keep' };
  });
  const opened = store.openPlanDraft(root, id);
  assert.equal(opened.notes, 'keep');
  assert.equal(fs.readFileSync(opened.draftFile, 'utf8'), body);
  assert.deepEqual(store.openPlanDraft(root, id), opened);
  assert.equal(store.readTask(root, id).questions[0].answer, 'Include whitespace');
  assert.equal(fs.readFileSync(path.join(store.taskDir(root, id), saved.artifact), 'utf8'), saved.markdown);
});

test('reopening an obsolete ticket archives its file and decisions and issues fresh credentials', t => {
  const { root, id, draft, patch, save } = fixture(t);
  save({ ...credentials(draft), markdown: body, contract });
  // Simulate an older writer publishing a plan while the original ticket is open.
  fs.writeFileSync(draft.draftFile, 'unfinished edits');
  store.updateTask(root, id, state => {
    state.draft = draft;
    state.questions.push({ id: 'Q', phase: 'plan', answer: null,
      scope: { draftId: draft.draftId, baseVersion: draft.baseVersion } });
  });
  assert.throws(() => patch({ ...credentials(draft), markdown: 'wrong base' }), /草稿/);
  const next = store.continuePlan(root, id);
  assert.notEqual(next.draftId, draft.draftId);
  assert.equal(next.baseVersion, 1);
  assert.equal(fs.readFileSync(next.draftFile, 'utf8'), body);
  const state = store.readTask(root, id);
  assert.equal(fs.readFileSync(state.archivedPlanDrafts[0].draftFile, 'utf8'), 'unfinished edits');
  assert.equal(state.questions[0].closedReason, 'draft-superseded');
  assert.throws(() => save(credentials(draft)), /草稿/);
});

test('replacement links cannot redirect a checked edit or from-draft save', t => {
  const { root, draft, save, patch } = fixture(t);
  const outside = path.join(root, 'unrelated.md');
  fs.writeFileSync(outside, body);
  fs.rmSync(draft.draftFile);
  fs.linkSync(outside, draft.draftFile);
  assert.throws(() => patch({ ...credentials(draft), markdown: 'replace' }), /Unsafe workflow file/);
  assert.throws(() => save({ ...credentials(draft), fromDraft: true, contract }), /Unsafe workflow file/);
  assert.equal(fs.readFileSync(outside, 'utf8'), body);
});

test('concurrent identical saves publish one version and return the same receipt', async t => {
  const { root, id, draft } = fixture(t);
  const module = new URL('../.agents/skills/kit/scripts/store.mjs', import.meta.url).href;
  const program = `import {savePlan} from ${JSON.stringify(module)};
    const [root,id,data]=process.argv.slice(1);
    const plan=savePlan(root,id,JSON.parse(data),{requireDraft:true});
    console.log(JSON.stringify(plan.saveReceipt));`;
  const run = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', program, root, id,
      JSON.stringify({ ...credentials(draft), markdown: body, contract })], { windowsHide: true });
    let out = '', err = '';
    child.stdout.on('data', data => { out += data; });
    child.stderr.on('data', data => { err += data; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(JSON.parse(out)) : reject(Error(err)));
  });
  const [a, b] = await Promise.all([run(), run()]);
  assert.deepEqual(a, b);
  assert.ok(a.payloadHash);
  assert.equal(store.readTask(root, id).plans.length, 1);
});
