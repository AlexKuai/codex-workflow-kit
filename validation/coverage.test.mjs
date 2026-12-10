import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { beginReview, cancelPlanDraft, checkpointReviewNotes, continuePlan, createTask, gate, readTask, saveHostReview, savePlan, saveReview, snapshot, stagedHostReview, taskDir, updateReviewCopyChecks, updateTask } from '../.agents/skills/kit/scripts/store.mjs';

const clear = { status: 'passed', markdown: 'Looks good', findings: [] };
const defect = { id: 'R1', kind: 'defect', description: 'Wrong greeting', evidence: 'a.txt line 1', blocking: true };
const reviewed = name => ({ path: name, relatedPaths: [], fileRole: 'non-code', status: 'reviewed', evidence: 'Compared before and after for ' + name });

function fixture(t, contractFields = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-coverage-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = createTask(root, 'Inspect changes', 'coverage');
  const dir = taskDir(root, id);
  savePlan(root, id, { markdown: 'Plan', contract: {
    kind: 'modify', deliverables: [{ id: 'D1', description: 'Update project files' }],
    allowedChanges: ['files'], excludedChanges: [], acceptanceCriteria: ['files inspected'], ...contractFields,
  } });
  function deliver(change, action = 'implement') {
    const runId = randomUUID();
    const before = snapshot(root);
    change();
    const after = snapshot(root);
    const delivery = { id: runId, planVersion: 1, action, beforeHash: before.hash, afterHash: after.hash,
      beforeFile: runId + '.before.json', afterFile: runId + '-' + randomUUID() + '.after.json' };
    fs.writeFileSync(path.join(dir, delivery.beforeFile), JSON.stringify(before));
    fs.writeFileSync(path.join(dir, delivery.afterFile), JSON.stringify(after));
    updateTask(root, id, state => { state.delivery = delivery; (state.runs ??= []).push({ action, delivery }); });
    return delivery;
  }
  return { root, id, dir, deliver, write: (name, data) => fs.writeFileSync(path.join(root, name), data),
    draft: () => beginReview(root, id, 'result', { draft: true, returnDraft: true }),
    save: (draft, report) => saveReview(root, id, 'result', draft.ticket, { ...clear, ...report }) };
}

test('host copy requirements survive resume, restart and a saved review, scoped to their plan and delivery', t => {
  const env = { CODEX_THREAD_ID: 'coverage', CODEX_KIT_CHILD: '' };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const planned = { id: 'install', requirement: 'Install the delivered files in a clean copy' };
  const added = { id: 'uninstall', requirement: 'Remove the installed files in the copy' };
  const spec = { name: 'test-install', commands: [['node', 'test-install.mjs']], expectedOutput: ['ok'] };
  const { root, id, deliver, write } = fixture(t, { requiredCopyChecks: [planned] });
  const firstDelivery = deliver(() => {});
  updateTask(root, id, state => { state.delivery.verificationRequests = [{ ...spec, name: planned.id }]; });
  const open = options => beginReview(root, id, 'result', { draft: true, hostReview: true, ...options });
  const initial = open();
  assert.deepEqual(initial.copyChecks, [planned]);
  checkpointReviewNotes(root, id, { ticket: initial, notesRevision: 0, markdown: 'Read the deliverable' });
  const bind = (ticket, changes) => updateReviewCopyChecks(root, id, ticket, changes).ticket;
  const current = bind(initial, [{ id: planned.id, ...spec }, added]);
  const expected = [{ ...planned, spec }, added];
  assert.deepEqual(current.copyChecks, expected);
  assert.deepEqual(bind(current, []), current);
  for (const invalid of [[{ id: 'unknown' }], [added, added], [{ ...planned, requirement: 'Something else' }],
    [{ id: planned.id, expectedOutput: ['wrong'] }], [{ id: planned.id, commands: [] }]]) {
    assert.throws(() => bind(current, invalid));
  }
  assert.throws(() => bind(initial, []));
  assert.throws(() => open({ refresh: true, expectedTicket: initial }));
  assert.throws(() => open({ refresh: true, copyChecks: [{ id: 'new' }] }));
  const active = readTask(root, id);
  assert.deepEqual(active.draft.ticket, current);
  assert.equal(active.reviewNotes[initial.token].markdown, 'Read the deliverable');
  assert.throws(() => checkpointReviewNotes(root, id, { ticket: initial, notesRevision: 1, markdown: 'Old input' }));
  const refreshed = open({ refresh: true, expectedTicket: current, expectedDeliveryId: firstDelivery.id });
  assert.deepEqual(refreshed.copyChecks, expected);
  assert.notEqual(refreshed.token, initial.token);
  const result = saveHostReview(root, id, { ticket: refreshed, ...clear, status: 'incomplete' }, fields => fields);
  assert.deepEqual(result.copyChecks, expected);
  assert.equal(saveHostReview(root, id, { ticket: refreshed }, fields => fields).token, refreshed.token);
  assert.throws(() => open({ copyChecks: [{ id: planned.id, name: 'missing commands' }] }));
  assert.equal(readTask(root, id).resultReview.token, refreshed.token);
  const repeat = open();
  assert.deepEqual(repeat.copyChecks, expected);
  const rebound = bind(repeat, [{ id: added.id, commands: [['node', 'test-uninstall.mjs']] }]);
  const { advice } = continuePlan(root, id);
  const planning = continuePlan(root, id, '', { ...advice, skipResultReview: true });
  cancelPlanDraft(root, id, planning);
  const restored = open();
  assert.deepEqual(restored.copyChecks, rebound.copyChecks);
  const latest = bind(restored, [{ id: added.id, commands: [['node', 'remove.mjs']] }]);
  saveHostReview(root, id, { ticket: latest, ...clear, status: 'incomplete' }, fields => fields);
  const reviewedAgain = open();
  assert.deepEqual(reviewedAgain.copyChecks, latest.copyChecks);
  saveHostReview(root, id, { ticket: reviewedAgain, ...clear, status: 'incomplete' }, fields => fields);
  deliver(() => {});
  assert.throws(() => open({ expectedDeliveryId: firstDelivery.id }));
  const next = open();
  assert.deepEqual(next.copyChecks, [planned]);
  write('more.txt', 'New bytes');
  assert.throws(() => bind(next, [added]), /restart-review/);
  assert.deepEqual(readTask(root, id).draft.ticket, next);
});

test('an interrupted report publication retries the same checked submission only once', t => {
  const { root, id, dir, deliver, draft } = fixture(t);
  deliver(() => {});
  const { ticket } = draft();
  const validate = report => { assert.ok(report.markdown); return report; };
  const destination = path.join(dir, 'review-result-' + ticket.token + '.md');
  const rename = fs.renameSync;
  const failure = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === destination) throw Object.assign(Error('final report unavailable'), { code: 'EIO' });
    return rename(from, to);
  });
  assert.throws(() => saveHostReview(root, id, { ticket, ...clear }, validate), /final report unavailable/);
  assert.equal(stagedHostReview(root, readTask(root, id)), true);
  failure.mock.restore();
  assert.throws(() => saveHostReview(root, id, { ticket, ...clear, markdown: 'changed' }, validate));
  const saved = saveHostReview(root, id, { ticket }, validate);
  assert.equal(saved.status, 'passed');
  assert.equal(saveHostReview(root, id, { ticket, ...clear }, validate).token, saved.token);
  assert.equal(readTask(root, id).reviews.length, 1);
});

test('result coverage uses snapshot paths including deletions, type changes, ignored files and post-delivery edits', t => {
  const { root, dir, deliver, write, draft, save } = fixture(t);
  write('removed.txt', 'old');
  write('modified.txt', 'old');
  write('replace', 'old');
  write('.gitignore', '*.log');
  deliver(() => {
    fs.unlinkSync(path.join(root, 'removed.txt'));
    fs.unlinkSync(path.join(root, 'replace'));
    fs.mkdirSync(path.join(root, 'replace'));
    fs.mkdirSync(path.join(root, 'empty-dir'));
    write('replace/added.log', 'ignored by git');
    write('modified.txt', 'new');
  });
  write('drift.txt', 'edited after delivery');
  const first = draft();
  assert.deepEqual(first.coverage.files.map(f => [f.path, f.change]), [
    ['drift.txt', 'added'], ['modified.txt', 'modified'], ['removed.txt', 'deleted'],
    ['replace', 'type-changed'], ['replace/added.log', 'added'],
  ]);
  assert.equal(first.coverage.files[0].stage, 'workspace');
  assert.deepEqual(first.coverage.issues, []);
  const result = save(first, { complete: true, coverage: [reviewed('modified.txt')],
    checks: [{ status: 'passed' }], browser: { status: 'passed' } });
  assert.equal(result.status, 'incomplete');
  assert.equal(result.coverage.complete, false);
  assert.equal(result.coverage.files.find(f => f.path === 'removed.txt').status, 'unread');
  const markdown = fs.readFileSync(path.join(dir, result.artifact), 'utf8');
  assert.equal(result.markdown, markdown);
  assert.match(markdown, /incomplete[\s\S]+removed\.txt[\s\S]+Looks good/u);
  const second = draft();
  assert.equal(second.coverage.files.find(f => f.path === 'modified.txt').status, 'reviewed');
  assert.equal(save(second, { coverage: second.coverage.files.filter(f => f.status === 'unread').map(f => reviewed(f.path)) }).status, 'passed');
});

test('partial, excluded and unread evidence stays incomplete; invalid submissions cannot consume the ticket', t => {
  const { deliver, write, draft, save } = fixture(t);
  deliver(() => write('a.txt', 'new'));
  let current = draft();
  for (const entries of [{ complete: true }, [reviewed('unrelated')], [reviewed('a.txt'), reviewed('a.txt')],
    [{ path: 'a.txt', status: 'reviewed', evidence: '' }], [{ path: 'a.txt', status: 'excluded', evidence: ' ' }],
    [{ path: 'a.txt', status: 'passed', evidence: 'tests' }], [{ ...reviewed('a.txt'), fileRole: 'source' }]]) {
    assert.throws(() => save(current, { coverage: entries }), /coverage/u);
  }
  for (const status of ['partial', 'unread', 'excluded']) {
    const result = save(current, { coverage: [{ path: 'a.txt', status, evidence: 'Remaining lines need inspection' }] });
    assert.equal(result.status, 'incomplete');
    current = draft();
    assert.equal(current.coverage.files[0].status, status);
  }
  assert.equal(save(current, {}).status, 'incomplete');
});

test('code file totals follow unique roles and completed evidence across batches and fixes', t => {
  const { root, deliver, write, draft, save } = fixture(t);
  write('removed', 'echo old');
  deliver(() => {
    fs.unlinkSync(path.join(root, 'removed'));
    for (const name of ['Makefile', 'rename.me', 'bundle.js', 'doc.md', 'notes']) write(name, 'initial');
  });
  const first = save(draft(), { coverage: [
    { ...reviewed('removed'), fileRole: 'code' },
    { ...reviewed('doc.md'), fileRole: 'non-code' },
    { ...reviewed('Makefile'), fileRole: 'code', status: 'partial' },
    { ...reviewed('rename.me'), fileRole: 'code', status: 'unread' },
    { ...reviewed('bundle.js'), fileRole: 'code', status: 'excluded' },
  ] });
  assert.equal(first.status, 'incomplete');
  assert.match(first.markdown, /代码文件总数待确认/u);
  assert.match(first.markdown, /已确认的代码文件 4 个，实际完成评审 1 个/u);
  assert.match(first.markdown, /待分类文件 1 个/u);
  assert.match(first.markdown, /unknown.*"notes"/u);
  assert.match(first.markdown, /excluded.*code.*"bundle\.js"/u);

  const second = save(draft(), { coverage: [
    { ...reviewed('notes'), fileRole: 'non-code' },
    { ...reviewed('Makefile'), fileRole: 'code' },
  ] });
  assert.match(second.markdown, /代码文件已读 2 \/ 共 4 个/u);
  assert.doesNotMatch(second.markdown, /总数待确认/u);

  deliver(() => write('Makefile', 'now a list of notes'), 'fix');
  const next = draft();
  const changed = next.coverage.files.find(f => f.path === 'Makefile');
  assert.deepEqual([changed.fileRole, changed.status], ['unknown', 'unread']);
  assert.equal(next.coverage.files.find(f => f.path === 'removed').fileRole, 'code');
  const third = save(next, { coverage: [{ ...reviewed('Makefile'), fileRole: 'non-code' }] });
  assert.match(third.markdown, /代码文件已读 1 \/ 共 3 个/u);
});

test('older reviewed rows keep their evidence while their code role remains unknown', t => {
  const { root, id, deliver, write, draft, save } = fixture(t);
  deliver(() => write('old.js', 'old'));
  save(draft(), { coverage: [reviewed('old.js')] });
  updateTask(root, id, state => { delete state.resultReview.coverage.files[0].fileRole; });
  const next = draft();
  assert.equal(next.coverage.files[0].status, 'reviewed');
  assert.equal(next.coverage.files[0].fileRole, 'unknown');
  assert.equal(next.coverage.files[0].evidence, reviewed('old.js').evidence);
  const legacy = save(next, {});
  assert.equal(legacy.status, 'incomplete');
  assert.match(legacy.markdown, /代码文件总数待确认/u);
  assert.match(legacy.markdown, /待分类文件 1 个/u);
  assert.match(legacy.markdown, /unknown.*"old\.js"/u);
  assert.doesNotMatch(legacy.markdown, /代码文件已读 0 \/ 共 0 个/u);

  const explicit = save(draft(), { coverage: [{ ...reviewed('old.js'), fileRole: 'unknown' }] });
  assert.equal(explicit.coverage.files[0].status, 'reviewed');
  assert.equal(explicit.status, 'incomplete');
  assert.equal(save(draft(), {}).status, 'incomplete');
  const classified = save(draft(), { coverage: [{ ...reviewed('old.js'), fileRole: 'non-code' }] });
  assert.equal(classified.status, 'passed');
  assert.doesNotMatch(classified.markdown, /代码文件/u);
  const { fileRole, ...withoutRole } = reviewed('old.js');
  const resubmitted = save(draft(), { coverage: [withoutRole] });
  assert.equal(resubmitted.coverage.files[0].fileRole, 'unknown');
  assert.equal(resubmitted.status, 'incomplete');
});

test('completing later batches preserves a confirmed defect until a same-ID correction or fix', t => {
  const { root, id, deliver, write, draft, save } = fixture(t);
  deliver(() => { write('a.txt', 'wrong'); write('b.txt', 'good'); });
  let current = draft();
  const initial = save(current, { status: 'changes-requested', findings: [defect], coverage: [reviewed('a.txt')] });
  assert.equal(initial.status, 'incomplete');
  assert.deepEqual(gate(root, id, 'fix').ids, ['R1']);
  current = draft();
  const correction = { ...defect, kind: 'suggestion', blocking: false, description: 'Optional alternate greeting' };
  assert.throws(() => save(current, { findings: [correction], coverage: [reviewed('b.txt')] }), /reassesses/u);
  const complete = save(current, { coverage: [reviewed('b.txt')] });
  assert.equal(complete.status, 'changes-requested');
  assert.deepEqual(complete.findings, [defect]);
  assert.match(complete.markdown, /R1.*Wrong greeting/u);
  assert.deepEqual(gate(root, id, 'fix').ids, ['R1']);
  assert.equal(save(draft(), { findings: [{ ...correction, reassesses: 'R1', evidence: 'The plan accepts both greetings.' }] }).status, 'passed');
  assert.equal(gate(root, id, 'fix').ok, false);
});

test('fixes retain pending paths and invalidate changed paths even after a later reversion', t => {
  const { deliver, write, draft, save } = fixture(t);
  deliver(() => { write('a.txt', 'original'); write('b.txt', 'second'); write('c.txt', 'third'); });
  save(draft(), { coverage: [reviewed('a.txt'), reviewed('c.txt')] });
  write('gap.txt', 'between deliveries');
  deliver(() => write('a.txt', 'different'), 'fix');
  let current = draft();
  assert.deepEqual(current.coverage.files.map(f => [f.path, f.status]), [
    ['a.txt', 'unread'], ['b.txt', 'unread'], ['c.txt', 'unread'], ['gap.txt', 'unread'],
  ]);
  assert.equal(current.coverage.recheck.mode, 'full');
  save(current, { coverage: [reviewed('a.txt'), reviewed('b.txt'), reviewed('c.txt')] });
  deliver(() => write('a.txt', 'original'), 'fix');
  current = draft();
  assert.deepEqual(current.coverage.files.map(f => f.status), ['unread', 'reviewed', 'reviewed', 'unread']);
  const result = save(current, { coverage: [reviewed('a.txt'), reviewed('gap.txt')] });
  assert.equal(result.status, 'passed');
});

test('a fix reopens the dependency component and outstanding findings while retaining independent evidence', t => {
  const { deliver, draft, save, write } = fixture(t);
  write('caller.js', 'imports public.js');
  deliver(() => {
    for (const name of ['core.js', 'public.js', 'test.js', 'guide.md', 'todo.txt']) write(name, name);
  });
  const evidence = (name, relatedPaths) => ({ ...reviewed(name), relatedPaths });
  const first = draft();
  assert.ok(first.coverage.files.every(row => row.status === 'unread'));
  const initial = save(first, { status: 'changes-requested', findings: [{ ...defect, paths: ['core.js'] }],
    coverage: [evidence('core.js', ['public.js']), evidence('public.js', ['caller.js']),
      evidence('test.js', ['caller.js']), reviewed('guide.md')] });
  deliver(() => write('core.js', 'corrected'), 'fix');
  const repair = draft();
  assert.deepEqual(repair.coverage.recheck, { mode: 'incremental', sourceToken: initial.token,
    paths: ['caller.js', 'core.js', 'public.js', 'test.js', 'todo.txt'] });
  assert.deepEqual(repair.coverage.files.filter(row => row.status === 'reviewed').map(row => row.path), ['guide.md']);
  const unclosed = save(repair, { coverage: repair.coverage.files.filter(row => row.status === 'unread').map(row => reviewed(row.path)) });
  assert.equal(unclosed.status, 'changes-requested');
  assert.deepEqual(unclosed.findings, initial.findings);
  const closed = save(draft(), { checks: [{ description: '复核 R1', status: 'passed', evidence: 'Verified corrected core.js against caller.js.' }] });
  assert.equal(closed.status, 'passed');
  assert.equal(closed.coverage.files.find(row => row.path === 'guide.md').evidence, reviewed('guide.md').evidence);
});

test('a newly discovered or unbounded dependency reopens the full ledger at submission', t => {
  for (const relatedPaths of [['stable.txt'], null]) {
    const { deliver, draft, save, write } = fixture(t);
    deliver(() => { write('change.txt', 'old'); write('stable.txt', 'stable'); });
    save(draft(), { coverage: [reviewed('change.txt'), reviewed('stable.txt')] });
    deliver(() => write('change.txt', 'fixed'), 'fix');
    const partial = draft();
    assert.deepEqual(partial.coverage.recheck.paths, ['change.txt']);
    const expanded = save(partial, { coverage: [{ ...reviewed('change.txt'), relatedPaths }] });
    assert.equal(expanded.coverage.recheck.mode, 'full');
    assert.equal(expanded.status, 'incomplete');
    const next = draft();
    assert.equal(next.coverage.recheck.mode, 'full');
    assert.deepEqual(next.coverage.files.map(row => row.status), ['reviewed', 'unread']);
    assert.equal(save(next, { coverage: [reviewed('stable.txt')] }).status, 'passed');
  }
});

for (const cause of ['legacy relationships', 'unknown relationship', 'changed ledger', 'new file', 'focus', 'contract', 'environment', 'unmapped finding']) {
  test('fix re-review falls back to all files for ' + cause, t => {
    const { root, id, deliver, write, draft, save } = fixture(t);
    deliver(() => { write('first.txt', 'old'); write('second.txt', 'unrelated'); });
    const first = reviewed('first.txt');
    if (cause === 'legacy relationships') delete first.relatedPaths;
    if (cause === 'unknown relationship') first.relatedPaths = ['absent.js'];
    const findings = cause === 'environment' ? [{ ...defect, kind: 'environment', paths: ['first.txt'] }] :
      cause === 'unmapped finding' ? [defect] : [];
    save(draft(), { status: findings.length ? 'changes-requested' : 'passed', findings, coverage: [first, reviewed('second.txt')] });
    deliver(() => write(cause === 'new file' ? 'third.txt' : 'first.txt', 'fixed'), 'fix');
    if (cause === 'changed ledger') updateTask(root, id, state => { state.resultReview.coverage.files[0].evidence = 'Edited index'; });
    if (cause === 'contract') updateTask(root, id, state => { state.plan.contract.acceptanceCriteria.push('additional check'); });
    const next = beginReview(root, id, 'result', { draft: true, returnDraft: true, focus: cause === 'focus' ? 'new focus' : '' });
    assert.equal(next.coverage.recheck.mode, 'full');
    assert.ok(next.coverage.files.every(row => row.status === 'unread'));
    assert.equal(save(next, {}).status, 'incomplete');
  });
}

test('a post-delivery edit that disappears still requires a review of its restoration', t => {
  const { root, deliver, write, draft, save } = fixture(t);
  deliver(() => {});
  write('temporary.txt', 'added');
  assert.equal(save(draft(), { coverage: [reviewed('temporary.txt')] }).status, 'passed');
  fs.unlinkSync(path.join(root, 'temporary.txt'));
  const restore = draft();
  assert.deepEqual(restore.coverage.files.map(f => [f.path, f.change, f.status]), [['temporary.txt', 'deleted', 'unread']]);
  assert.equal(save(restore, {}).status, 'incomplete');
});

test('safe matching snapshots are required even for an apparently empty delivery', t => {
  const { root, id, dir, deliver, draft, save } = fixture(t);
  const delivery = deliver(() => {});
  assert.equal(save(draft(), {}).status, 'passed');
  const baseline = fs.readFileSync(path.join(dir, delivery.beforeFile), 'utf8');
  const snapshotWith = entries => { const original = JSON.parse(baseline); return { ...original, entries,
    hash: createHash('sha256').update(JSON.stringify(entries)).digest('hex') }; };
  for (const bad of ['traversal', 'symlink-or-hardlink', 'wrong-hash', 'unsafe-path', 'legacy']) {
    updateTask(root, id, state => { state.delivery = { ...delivery }; });
    fs.writeFileSync(path.join(dir, delivery.beforeFile), baseline);
    if (bad === 'traversal' || bad === 'legacy') {
      updateTask(root, id, state => { state.delivery.beforeFile = bad === 'legacy' ? undefined : '../state.json'; });
    } else if (bad === 'symlink-or-hardlink') {
      fs.linkSync(path.join(dir, delivery.beforeFile), path.join(dir, 'second-name'));
    } else if (bad === 'wrong-hash') {
      fs.writeFileSync(path.join(dir, delivery.beforeFile), JSON.stringify(snapshotWith([{ path: 'extra', type: 'directory' }])));
    } else {
      const malformed = snapshotWith([{ path: '../escape', type: 'directory' }]);
      fs.writeFileSync(path.join(dir, delivery.beforeFile), JSON.stringify(malformed));
      updateTask(root, id, state => { state.delivery.beforeHash = malformed.hash; });
    }
    const current = draft();
    assert.equal(current.coverage.issues.length, 1, bad);
    assert.equal(save(current, { coverage: [] }).status, 'incomplete', bad);
    if (bad === 'symlink-or-hardlink') fs.unlinkSync(path.join(dir, 'second-name'));
  }
});

test('legacy drafts require a fresh ticket; legacy passed reports cannot provide file evidence', t => {
  const { root, id, deliver, write, draft, save } = fixture(t);
  deliver(() => write('legacy.txt', 'content'));
  const stale = draft();
  updateTask(root, id, state => { state.draft.evidenceVersion = 1; delete state.draft.coverage; });
  assert.throws(() => save(stale, { coverage: [reviewed('legacy.txt')] }), /restart-review/u);
  const fresh = beginReview(root, id, 'result', { refresh: true, draft: true, returnDraft: true });
  save(fresh, { coverage: [reviewed('legacy.txt')] });
  updateTask(root, id, state => { delete state.resultReview.coverage; delete state.resultReview.coverageVersion; });
  assert.equal(readTask(root, id).resultReview.status, 'passed');
  const migrated = draft();
  assert.equal(migrated.coverage.files[0].status, 'unread');
  assert.equal(save(migrated, {}).status, 'incomplete');
});

test('fixes with no archived implementation cannot establish the original change scope', t => {
  const { deliver, write, draft, save } = fixture(t);
  deliver(() => write('fix.txt', 'fixed'), 'fix');
  const current = draft();
  assert.equal(current.coverage.issues.length, 1);
  assert.equal(save(current, { coverage: [reviewed('fix.txt')] }).status, 'incomplete');
});

test('an edited review artifact cannot contribute old evidence to the next review', t => {
  const { dir, deliver, write, draft, save } = fixture(t);
  deliver(() => write('a.txt', 'new'));
  const first = save(draft(), { coverage: [reviewed('a.txt')] });
  fs.appendFileSync(path.join(dir, first.artifact), 'edited externally');
  const current = draft();
  assert.equal(current.coverage.files[0].status, 'unread');
  assert.equal(save(current, { coverage: [reviewed('a.txt')] }).status, 'passed');
});

test('symlink retargets and executable-bit-only changes appear as review obligations', t => {
  const { root, deliver, write, draft } = fixture(t);
  for (const name of ['original', 'updated']) fs.mkdirSync(path.join(root, name));
  const link = path.join(root, 'link');
  fs.symlinkSync(path.join(root, 'original'), link, 'junction');
  write('script', 'echo ok');
  fs.chmodSync(path.join(root, 'script'), 0o644);
  deliver(() => {
    fs.unlinkSync(link);
    fs.symlinkSync(path.join(root, 'updated'), link, 'junction');
    fs.chmodSync(path.join(root, 'script'), 0o755);
  });
  const expected = [['link', 'retargeted']];
  if (process.platform !== 'win32') expected.push(['script', 'permissions-changed']);
  assert.deepEqual(draft().coverage.files.map(f => [f.path, f.change]), expected);
});

test('ongoing environment failure may expand evidence for the same blocked paths after a fix', t => {
  const { deliver, write, draft, save } = fixture(t);
  deliver(() => write('guide.md', 'first'));
  const issue = { id: 'R2', kind: 'environment', blocking: true, description: 'examples need a writable copy',
    paths: ['guide.md'], evidence: 'read-only runner' };
  const first = save(draft(), { status: 'incomplete', findings: [issue], coverage: [reviewed('guide.md')] });
  deliver(() => write('guide.md', 'second'), 'fix');
  const next = draft();
  const expanded = { ...issue, description: 'example and suite still need an isolated run', paths: ['guide.md', 'tests.mjs'] };
  assert.throws(() => save(next, { status: 'incomplete', findings: [{ ...expanded, paths: ['unrelated'] }] }), /reassesses/);
  const saved = save(next, { status: 'incomplete', findings: [expanded], coverage: [reviewed('guide.md')] });
  assert.equal(saved.status, 'incomplete');
  assert.equal(saved.findings[0].id, 'R2');
  assert.deepEqual(saved.findings[0].priorOpenFinding,
    { token: first.token, description: issue.description, evidence: issue.evidence });
});

test('an explicit blocked recheck can update a still-open defect without closing or replacing its original basis', t => {
  const { deliver, write, draft, save } = fixture(t);
  deliver(() => write('a.txt', 'wrong'));
  const original = { ...defect, paths: ['a.txt'] };
  const first = save(draft(), { status: 'changes-requested', findings: [original], coverage: [reviewed('a.txt')] });
  deliver(() => write('a.txt', 'candidate fix'), 'fix');
  const next = draft();
  const updated = { ...original, description: 'Correction is present but its verification remains blocked.' };
  const report = { status: 'incomplete', findings: [updated], coverage: [reviewed('a.txt')] };
  assert.throws(() => save(next, report), /reassesses/);
  const saved = save(next, { ...report, checks: [{ description: '复核 R1', status: 'blocked', evidence: 'Cannot run the specified test.' }] });
  assert.equal(saved.findings[0].blocking, true);
  assert.equal(saved.findings[0].priorOpenFinding.token, first.token);
  assert.equal(saved.findings[0].priorOpenFinding.description, original.description);
});
