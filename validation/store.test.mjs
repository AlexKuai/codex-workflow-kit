import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as store from '../.agents/skills/kit/scripts/store.mjs';

const plan = {
  markdown: '# Delivery plan',
  contract: {
    kind: 'modify', deliverables: [{ id: 'D1', description: 'Implement the change' }],
    allowedChanges: ['src'], excludedChanges: [], acceptanceCriteria: ['tests pass'],
  },
};
const clear = { markdown: 'Verified', status: 'passed', findings: [] };
const finding = { id: 'R1', blocking: true, kind: 'defect', description: 'Missing validation', evidence: 'src/file:20' };

function workspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-store-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = store.createTask(root, 'Validate the form', 'one');
  return { root, id };
}

function review(root, id, kind, report = clear) {
  return store.saveReview(root, id, kind, store.beginReview(root, id, kind), report);
}

test('session bindings are independent and cannot traverse the store', t => {
  const { root, id } = workspace(t);
  const second = store.createTask(root, 'Another task', '../../another');
  assert.equal(store.activeTask(root, 'one'), id);
  assert.equal(store.activeTask(root, '../../another'), second);
  assert.notEqual(second, id);
  store.useTask(root, second, 'one');
  assert.equal(store.activeTask(root, 'one'), second);
  assert.throws(() => store.useTask(root, '..', 'one'));
  assert.equal(store.activeTask(root, 'one'), second);
});

test('missing identity cannot read the old shared binding or create an orphan', t => {
  const { root, id } = workspace(t);
  const defaultKey = createHash('sha256').update('default').digest('hex');
  fs.writeFileSync(path.join(root, '.codex-workflow', 'sessions', defaultKey + '.json'), JSON.stringify({ id }));
  const previous = process.env.CODEX_THREAD_ID;
  delete process.env.CODEX_THREAD_ID;
  try {
    assert.equal(store.sessionId(), null);
    assert.equal(store.activeTask(root), null);
    assert.equal(store.activeTask(root, 'default'), null);
    assert.throws(() => store.useTask(root, id));
    assert.throws(() => store.createTask(root, 'Unbound'));
    assert.throws(() => store.createPlanningTask(root, 'Unbound', { requestId: 'r' }));
    assert.deepEqual(store.listTasks(root), [id]);
    process.env.CODEX_THREAD_ID = 'one';
    assert.equal(store.sessionId(), 'one');
    assert.equal(store.activeTask(root), id);
  } finally {
    if (previous === undefined) delete process.env.CODEX_THREAD_ID;
    else process.env.CODEX_THREAD_ID = previous;
  }
});

test('creation replay preserves the deliberate selection of a later task', t => {
  const { root } = workspace(t);
  const input = { requestId: 'host/request A', title: 'Review forms' };
  const a = store.createPlanningTask(root, 'First requirement', input, 'host');
  assert.deepEqual(a, { id: a.id, creationReplay: false, boundTaskId: a.id });
  const b = store.createPlanningTask(root, 'Second requirement', { requestId: 'other' }, 'host');
  assert.notEqual(a.id, b.id);
  assert.deepEqual(store.createPlanningTask(root, 'First requirement', input, 'host'), {
    id: a.id, creationReplay: true, boundTaskId: b.id,
  });
  assert.equal(store.activeTask(root, 'host'), b.id);
  assert.throws(() => store.createPlanningTask(root, 'Mismatched requirement', input, 'host'));
  assert.throws(() => store.createPlanningTask(root, 'No request key', {}, 'host'));
  assert.equal(store.readTask(root, a.id).title, 'Review forms');
  assert.equal(store.readTask(root, a.id).requirement, 'First requirement');
  const anotherSession = store.createPlanningTask(root, 'Different session', input, 'unrelated');
  assert.notEqual(anotherSession.id, a.id);
});

test('legacy UUID reservations and readable names coexist across binding and recovery', t => {
  const { root, id: readable } = workspace(t);
  const legacy = '8024677b-bb6b-461b-af69-849ac7b19bbb';
  const hash = value => createHash('sha256').update(value).digest('hex');
  const requestId = 'before-upgrade', requirement = 'Historical task';
  const binding = { id: null, requests: { [hash(requestId)]: {
    id: legacy, requirementHash: hash(requirement), title: 'Original title', selection: null, complete: false,
  } } };
  fs.writeFileSync(path.join(root, '.codex-workflow', 'sessions', hash('old') + '.json'), JSON.stringify(binding));
  const replay = () => store.createPlanningTask(root, requirement, { requestId, suggestedTask: 'new-title' }, 'old');
  assert.equal(replay().id, legacy);
  const draft = store.readTask(root, legacy).draft;
  assert.equal(store.activeTask(root, 'old'), legacy);
  assert.deepEqual(store.listTasks(root), [legacy, readable].sort());
  assert.deepEqual(store.taskSummaries(root, legacy).map(row => row.title).sort(), ['Original title', 'Validate the form']);
  store.useTask(root, readable, 'old');
  assert.equal(replay().boundTaskId, readable);
  store.useTask(root, legacy, 'old');
  assert.equal(store.continuePlan(root, legacy, 'Continue after upgrade').draftId, draft.draftId);
  assert.equal(path.basename(store.taskDir(root, legacy)), legacy);
});

test('explicit names are portable path segments and suffixes fit the length limit', t => {
  const { root, id } = workspace(t);
  for (const suggestedTask of ['../outside', 'a/b', 'a\\b', 'a--b', 'bad.', '-lead', 'aux', 'con',
    'nul', 'prn', 'com1', 'lpt9', 'A', 'a'.repeat(65), '8024677b-bb6b-461b-af69-849ac7b19bbb']) {
    assert.throws(() => store.createPlanningTask(root, 'Task', { requestId: 'bad', suggestedTask }, 'one'), /suggestedTask/);
  }
  assert.deepEqual(store.listTasks(root), [id]);
  const base = 'a'.repeat(62) + '-b';
  const create = requestId => store.createPlanningTask(root, '中文需求', { requestId, suggestedTask: base }, 'one');
  assert.equal(create('first').id, base);
  assert.equal(create('second').id, 'a'.repeat(62) + '-2');
  const occupied = path.join(root, '.codex-workflow', 'tasks', 'meeting-notes');
  fs.writeFileSync(occupied, 'Keep this file');
  assert.equal(store.createTask(root, 'Meeting notes', 'one'), 'meeting-notes-2');
  assert.ok(!store.listTasks(root).includes('meeting-notes'));
  assert.equal(fs.readFileSync(occupied, 'utf8'), 'Keep this file');
});

test('legacy task records and real thread bindings remain selectable and continuable', t => {
  const { root, id } = workspace(t);
  const directory = store.taskDir(root, id);
  const original = store.readTask(root, id);
  delete original.title;
  delete original.supplements;
  original.draft = { phase: 'plan', baseVersion: 0, focus: 'Existing draft focus', notes: 'Existing research' };
  fs.writeFileSync(path.join(directory, 'state.json'), JSON.stringify(original));
  const key = createHash('sha256').update('old-session').digest('hex');
  fs.writeFileSync(path.join(root,'.codex-workflow','sessions',key + '.json'),JSON.stringify({id}));
  assert.equal(store.activeTask(root,'old-session'),id);
  const [row] = store.taskSummaries(root);
  assert.equal(row.id, id);
  assert.equal(row.title, 'Validate the form');
  assert.equal(row.stage, 'plan');
  assert.equal(row.updatedAt, original.createdAt);
  assert.equal(row.current, false);
  assert.equal(row.nextCommand, '$kit-use ' + id);
  assert.equal(row.nextStep, row.nextMessage);
  const continued = store.continuePlan(root,id,'New context');
  assert.equal(continued.notes,'Existing research');
  assert.equal(continued.focus,'Existing draft focus');
  assert.deepEqual(continued.supplements,['New context']);
});

test('listing tasks uses state only and sorts timestamp ties by id', t => {
  const { root, id } = workspace(t);
  const other = store.createTask(root, 'Other task', 'other');
  const ids = [id, other].sort();
  for (const taskId of ids) {
    const record = store.readTask(root, taskId);
    record.createdAt = '2026-02-01T00:00:00.000Z';
    delete record.updatedAt;
    record.questions.push({ id: 'Q1', answer: null });
    fs.writeFileSync(path.join(store.taskDir(root, taskId), 'state.json'), JSON.stringify(record));
  }
  const readDirectory = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (directory, ...args) => {
    assert.notEqual(path.resolve(directory), fs.realpathSync(root), 'list must not scan the project');
    return readDirectory(directory, ...args);
  });
  const rows = store.taskSummaries(root, other);
  assert.deepEqual(rows.map(row => row.id), ids);
  assert.deepEqual(rows.filter(row => row.current).map(row => row.id), [other]);
  for (const row of rows) {
    assert.equal(row.nextCommand, row.current ? '$kit-status' : '$kit-use ' + row.id);
    assert.equal(row.nextActions[0].command, row.nextCommand);
    assert.ok(row.nextStep.includes(row.nextCommand));
    assert.equal(row.nextStep, row.nextMessage);
  }
});

test('legacy result draft requires fresh browser evidence', t => {
  const { root, id } = workspace(t);
  store.savePlan(root, id, plan);
  store.updateTask(root, id, s => { s.delivery = { id: 'delivery', planVersion: 1 }; });
  const old = store.beginReview(root, id, 'result', { draft: true });
  store.updateTask(root, id, s => { delete s.draft.evidenceVersion; });
  assert.throws(() => store.saveReview(root, id, 'result', old, clear), /restart-review/);
  const fresh = store.beginReview(root, id, 'result', { draft: true, refresh: true });
  assert.equal(store.saveReview(root, id, 'result', fresh, clear).token, fresh.token);
});

test('concurrent requests reuse their own publications and suffix names across sessions', async t => {
  const { root } = workspace(t);
  const moduleUrl = new URL('../.agents/skills/kit/scripts/store.mjs', import.meta.url).href;
  const code = `import {createPlanningTask} from ${JSON.stringify(moduleUrl)};
    console.log(JSON.stringify(createPlanningTask(process.argv[1],'concurrent',{requestId:'one',suggestedTask:'review-forms'},process.argv[2])));`;
  const create = session => new Promise((resolve,reject) => {
    const child = spawn(process.execPath, ['--input-type=module','-e',code,root,session]);
    let output = '',errors = '';
    child.stdout.on('data', part => { output += part; });
    child.stderr.on('data', part => { errors += part; });
    child.on('error', reject);
    child.on('close', status => status ? reject(Error(errors)) : resolve(JSON.parse(output)));
  });
  const sessions = ['alpha', 'beta', 'alpha', 'gamma'];
  const results = await Promise.all(sessions.map(create));
  assert.equal(results[0].id, results[2].id);
  assert.deepEqual([...new Set(results.map(r => r.id))].sort(), ['review-forms', 'review-forms-2', 'review-forms-3']);
  assert.equal(results.filter(r => !r.creationReplay).length, 3);
  results.forEach((result, i) => assert.equal(store.activeTask(root, sessions[i]), result.id));
});

test('a crash between publication and binding can replay without overwriting a later selection', t => {
  const { root, id } = workspace(t);
  const moduleUrl = new URL('../.agents/skills/kit/scripts/store.mjs', import.meta.url).href;
  const code = `import fs from 'node:fs'; import path from 'node:path';
    import {createPlanningTask} from ${JSON.stringify(moduleUrl)};
    const rename = fs.renameSync;
    fs.renameSync = (from,to) => {
      rename(from,to);
      if(path.basename(path.dirname(to))==='tasks') process.exit(73);
    };
    createPlanningTask(process.argv[1],'Interrupted',{requestId:'retry'},process.argv[2]);`;
  for (const chooseOther of [false,true]) {
    const session = 'crash-' + chooseOther;
    const result = spawnSync(process.execPath,['--input-type=module','-e',code,root,session]);
    assert.equal(result.status, 73, String(result.stderr));
    if (chooseOther) store.useTask(root, id, session);
    const replay = store.createPlanningTask(root,'Interrupted',{requestId:'retry', suggestedTask:'changed-on-retry'},session);
    assert.equal(replay.id, chooseOther ? 'interrupted-2' : 'interrupted');
    assert.equal(replay.creationReplay, true);
    assert.equal(replay.boundTaskId, chooseOther ? id : replay.id);
    assert.equal(store.activeTask(root, session), replay.boundTaskId);
  }
  assert.equal(store.listTasks(root).length, 3);
});

test('plan continuation preserves full supplements, questions, previous plans and task identity', t => {
  const { root } = workspace(t);
  const requirement = '长需求'.repeat(40);
  const { id } = store.createPlanningTask(root, requirement, { requestId: 'new-plan', suggestedTask: 'continue-original-plan' }, 'writer');
  store.updateTask(root,id,s=>{s.draft.notes='existing draft';s.questions.push({id:'Q1',answer:'yes'});});
  const first = 'Detailed supplement\nPreserve all lines.  ';
  store.continuePlan(root, id, first);
  assert.equal(store.continuePlan(root,id).notes,'existing draft');
  const summary = store.taskSummaries(root).find(s=>s.id===id);
  assert.equal(summary.nextActions[0].command, '$kit-use ' + id);
  assert.equal(store.taskSummary(store.readTask(root,id)).nextActions[0].command, '$kit-resume');
  assert.ok(summary.title.length && summary.title.length < requirement.length);
  assert.equal(summary.stage,'plan');
  store.savePlan(root,id,{...plan,baseVersion:0,taskId:id,draftRevision:store.readTask(root,id).draft.draftRevision});
  const second = 'Second addition';
  const reopened = store.continuePlan(root,id,second);
  assert.equal(reopened.phase,'plan');
  assert.equal(reopened.baseVersion,1);
  const state=store.readTask(root,id);
  assert.equal(state.requirement,requirement);
  assert.deepEqual(state.supplements,[first,second]);
  assert.deepEqual(state.questions,[{id:'Q1',answer:'yes'}]);
  assert.equal(state.plans.length,1);
  store.updateTask(root,id,s=>{s.draft.phase='revise-plan';});
  assert.throws(()=>store.continuePlan(root,id,'conflicting'));
  store.updateTask(root,id,s=>{s.draft=null;s.run={action:'implement',status:'running'};});
  assert.throws(()=>store.continuePlan(root,id,'conflicting'));
  assert.deepEqual(store.readTask(root,id).supplements,[first,second]);
});

test('status verdict and both gates share one consistent scan while execution gates always rescan', t => {
  const { root, id } = workspace(t);
  store.savePlan(root,id,plan);
  const reviewed = review(root,id,'plan');
  const realReadDir = fs.readdirSync;
  let visits = 0;
  const mock = t.mock.method(fs,'readdirSync',function(directory,...args) {
    if (directory === fs.realpathSync(root)) visits++;
    return realReadDir.call(fs,directory,...args);
  });
  const result = store.statusGates(root,id,store.readTask(root,id));
  assert.equal(result.currentHash,reviewed.hash);
  assert.equal(result.implementation.ok,true);
  assert.equal(result.repair.ok,false);
  assert.equal(visits,2); // one inventory before and after hashing
  mock.mock.restore();
  fs.writeFileSync(path.join(root,'external.txt'),'changed');
  assert.equal(store.gate(root,id,'implement',{hash:reviewed.hash}).ok,false);
  const unstable = t.mock.method(fs,'readdirSync',function(directory,...args) {
    if (directory === fs.realpathSync(root)) throw Error('workspace unavailable');
    return realReadDir.call(fs,directory,...args);
  });
  const unavailable = store.statusGates(root,id);
  assert.equal(unavailable.currentHash,null);
  assert.equal(unavailable.implementation.ok,false);
  assert.match(unavailable.implementation.reason,/workspace unavailable/);
  unstable.mock.restore();
});

test('a new planning task can be resumed immediately from its first published state', t => {
  const { root } = workspace(t);
  const id = store.createTask(root, 'Initial plan', 'planning', { planning: true });
  const state = store.readTask(root, store.activeTask(root, 'planning'));
  assert.equal(state.id, id);
  const { draftId, draftFile, ...ticket } = state.draft;
  assert.deepEqual(ticket, { phase: 'plan', taskId: id, draftRevision: 0, baseVersion: 0, focus: 'Initial plan' });
  assert.equal(draftFile, path.join(store.taskDir(root, id), 'plan-drafts', draftId + '.md'));
  assert.equal(fs.readFileSync(draftFile, 'utf8'), '');
  assert.equal(state.revision, 0);
});

test('independent tasks can plan while a shared workspace permits one writing run', t => {
  const { root, id } = workspace(t);
  store.savePlan(root, id, plan);
  store.updateTask(root, id, s => { s.run = { id: 'first', action: 'implement', status: 'interrupted' }; });
  const other = store.createTask(root, 'Second task', 'two');
  store.savePlan(root, other, plan);
  const start = () => store.updateTask(root, other, s => { s.run = { id: 'second', action: 'fix', status: 'running' }; });
  assert.throws(start, new RegExp(id));
  assert.equal(store.readTask(root, other).run, null);
  assert.equal(store.gate(root, other, 'implement', { skipReview: true }).ok, false);
  store.updateTask(root, id, s => { s.run = null; });
  assert.equal(store.gate(root, other, 'implement', { skipReview: true }).ok, true);
  const baseline = store.snapshot(root).hash;
  fs.writeFileSync(path.join(root, 'external.txt'), 'changed before claim');
  assert.throws(() => store.updateTask(root, other, s => { s.run = { id: 'stale', action: 'implement', beforeHash: baseline }; }));
  start();
  assert.equal(store.readTask(root, other).run.id, 'second');
});

test('simultaneous claims from separate processes admit exactly one workspace writer', async t => {
  const { root, id } = workspace(t);
  const other = store.createTask(root, 'Simultaneous writer', 'second');
  const moduleUrl = new URL('../.agents/skills/kit/scripts/store.mjs', import.meta.url).href;
  const code = `import {updateTask} from ${JSON.stringify(moduleUrl)};
    import {existsSync, writeFileSync} from 'node:fs';
    import {join} from 'node:path';
    const [root,id,peer] = process.argv.slice(1);
    const end = Date.now() + 5000;
    try {
      updateTask(root,id,s=>{
        writeFileSync(join(root,id), '');
        while (!existsSync(join(root,peer))) {
          if (Date.now()>end) throw Error('peer did not prepare its claim');
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,2);
        }
        s.run={id,action:'implement',status:'running'};
      });
    } catch(e) { if(!e.message.includes(peer)) throw e; process.exitCode=72; }`;
  const claim = (task, peer) => new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['--input-type=module', '-e', code, root, task, peer], {stdio:'pipe'});
    proc.on('error', reject);
    proc.on('exit', resolve);
  });
  const statuses = await Promise.all([claim(id, other), claim(other, id)]);
  assert.deepEqual(statuses.sort((a,b) => a-b), [0, 72]);
  assert.equal([id,other].filter(task => store.readTask(root, task).run).length, 1);
});

test('an unclassified or unevidenced finding cannot authorize a fix', t => {
  const { root, id } = workspace(t);
  store.savePlan(root, id, plan);
  store.updateTask(root, id, s => { s.delivery = { id: 'run', planVersion: 1 }; });
  const ticket = store.beginReview(root, id, 'result');
  for (const invalid of [{ ...finding, kind: 'task' }, { ...finding, description: '' }, { ...finding, evidence: '' }]) {
    assert.throws(() => store.saveReview(root, id, 'result', ticket, { markdown: 'Review', status: 'changes-requested', findings: [invalid] }));
  }
});

test('plan revisions, markdown and one-shot review tickets are bound to current content', t => {
  const { root, id } = workspace(t);
  const first = store.savePlan(root, id, { ...plan, baseVersion: 0 });
  const dir = store.taskDir(root, id);
  assert.equal(fs.readFileSync(path.join(dir, first.artifact), 'utf8'), first.markdown);
  assert.ok(first.markdown.endsWith(plan.markdown));
  assert.equal(store.gate(root, id, 'implement').ok, false);
  assert.equal(store.gate(root, id, 'implement', { skipReview: true }).ok, true);
  const ticket = store.beginReview(root, id, 'plan');
  fs.writeFileSync(path.join(root, 'file'), 'work');
  assert.throws(() => store.saveReview(root, id, 'plan', ticket, clear));
  const fresh = store.beginReview(root, id, 'plan');
  const saved = store.saveReview(root, id, 'plan', fresh, clear);
  assert.equal(fs.readFileSync(path.join(dir, saved.artifact), 'utf8'), clear.markdown);
  assert.throws(() => store.saveReview(root, id, 'plan', fresh, clear));
  assert.equal(store.gate(root, id, 'implement').ok, true);
  assert.throws(() => store.savePlan(root, id, { ...plan, baseVersion: 0 }));
  const second = store.savePlan(root, id, { ...plan, baseVersion: 1 });
  assert.equal(second.version, 2);
  assert.equal(store.gate(root, id, 'implement').ok, false);
  assert.ok(fs.existsSync(path.join(dir, first.artifact)));
  fs.appendFileSync(path.join(dir, second.artifact), 'edited');
  assert.throws(() => store.beginReview(root, id, 'plan'));
  assert.equal(store.gate(root, id, 'implement', { skipReview: true }).ok, false);
});

test('blocking findings, unanswered decisions and running writes cannot be skipped', t => {
  const { root, id } = workspace(t);
  store.savePlan(root, id, plan);
  review(root, id, 'plan', { markdown: 'Needs changes', status: 'changes-requested', findings: [finding] });
  fs.writeFileSync(path.join(root, 'changed'), '');
  assert.equal(store.gate(root, id, 'implement', { skipReview: true }).ok, false);
  review(root, id, 'plan');
  store.updateTask(root, id, state => { state.questions.push({ id: 'Q1', answer: null }); });
  assert.equal(store.gate(root, id, 'implement', { skipReview: true }).ok, false);
  store.updateTask(root, id, state => { state.questions[0].answer = 'yes'; state.run = { status: 'running' }; });
  assert.equal(store.gate(root, id, 'implement').ok, false);
  store.updateTask(root, id, state => { state.run = null; });
  assert.equal(store.gate(root, id, 'implement').ok, true);
});

test('an active child pins its plan and only its pending review may finish', t => {
  const { root, id } = workspace(t);
  store.savePlan(root, id, plan);
  const ticket = store.beginReview(root, id, 'plan');
  store.updateTask(root, id, s => { s.run = { status: 'running', action: 'review-plan' }; });
  assert.throws(() => store.beginReview(root, id, 'plan'));
  assert.throws(() => store.savePlan(root, id, { ...plan, baseVersion: 1 }));
  store.saveReview(root, id, 'plan', ticket, clear);
  store.updateTask(root, id, s => {
    s.run = null;
    s.questions.push({ id: 'old', answer: null, closed: true });
  });
  assert.equal(store.gate(root, id, 'implement').ok, true);
});

test('saving a draft consumes its questions, ticket and phase in the same state transition', t => {
  const { root, id } = workspace(t);
  store.updateTask(root, id, s => {
    s.draft = { phase: 'plan', baseVersion: 0 };
    s.questions.push({ id: 'Q1', answer: null });
  });
  assert.throws(() => store.savePlan(root, id, { ...plan, baseVersion: 0 }));
  store.updateTask(root, id, s => { s.questions[0].answer = 'yes'; });
  store.savePlan(root, id, { ...plan, baseVersion: 0, taskId: id, draftRevision: store.readTask(root, id).draft.draftRevision });
  assert.equal(store.readTask(root, id).draft, null);
  store.updateTask(root, id, s => { s.delivery = { id: 'run', planVersion: 1 }; });
  const ticket = store.beginReview(root, id, 'result', { draft: true, focus: 'forms' });
  assert.equal(store.readTask(root, id).draft.ticket.token, ticket.token);
  store.updateTask(root, id, s => { s.questions.push({ id: 'Q2', answer: null }); });
  assert.throws(() => store.saveReview(root, id, 'result', ticket, clear));
  store.updateTask(root, id, s => { s.questions[1].answer = 'yes'; });
  const fresh = store.beginReview(root, id, 'result', { draft: true, refresh: true });
  assert.equal(store.readTask(root, id).draft.focus, 'forms');
  assert.throws(() => store.saveReview(root, id, 'result', ticket, clear));
  store.saveReview(root, id, 'result', fresh, clear);
  assert.equal(store.readTask(root, id).draft, null);
});

test('owner recovery keeps live writers locked and resumes after a killed writer', t => {
  const { root, id } = workspace(t);
  store.updateTask(root, id, () => {
    assert.throws(() => store.recoverStateLock(root, id), /live/i);
  });
  const moduleUrl = new URL('../.agents/skills/kit/scripts/store.mjs', import.meta.url).href;
  const code = `import { updateTask } from ${JSON.stringify(moduleUrl)};
    updateTask(process.argv[1],process.argv[2],s => {s.requirement='lost'; process.exit(72);});`;
  assert.equal(spawnSync(process.execPath, ['--input-type=module', '-e', code, root, id]).status, 72);
  assert.equal(store.recoverStateLock(root, id).recovered, true);
  assert.equal(store.recoverStateLock(root, id).recovered, false);
  assert.equal(store.readTask(root, id).requirement, 'Validate the form');
  store.updateTask(root, id, s => { s.requirement = 'recovered'; });
  assert.equal(store.readTask(root, id).requirement, 'recovered');
});

test('result reviews bind the delivery and current workspace, and fixes accept only identified defects', t => {
  const { root, id } = workspace(t);
  store.savePlan(root, id, plan);
  const beforeHash = store.snapshot(root).hash;
  fs.writeFileSync(path.join(root, 'file'), 'new');
  const afterHash = store.snapshot(root).hash;
  store.updateTask(root, id, state => { state.delivery = { id: 'run1', planVersion: 1, beforeHash, afterHash }; });
  assert.equal(store.gate(root, id, 'implement', { skipReview: true }).ok, false);
  const report = { markdown: 'Two findings', status: 'changes-requested', findings: [finding,
    { ...finding, id: 'R2', kind: 'suggestion', blocking: false }] };
  review(root, id, 'result', report);
  assert.deepEqual(store.gate(root, id, 'fix').ids, ['R1']);
  assert.equal(store.gate(root, id, 'fix', { ids: ['R2'] }).ok, false);
  assert.equal(store.gate(root, id, 'fix', { ids: ['R3'] }).ok, false);
  fs.writeFileSync(path.join(root, 'file'), 'changed');
  assert.equal(store.gate(root, id, 'fix', { skipReview: true }).ok, false);
  review(root, id, 'result', report);
  assert.equal(store.gate(root, id, 'fix').ok, true);
  store.updateTask(root, id, state => { state.delivery.id = 'run2'; });
  assert.equal(store.gate(root, id, 'fix').ok, false);
});

test('snapshot includes untracked files, empty directories, and omits workflow data', t => {
  const { root, id } = workspace(t);
  const empty = store.snapshot(root).hash;
  store.savePlan(root, id, plan);
  assert.equal(store.snapshot(root).hash, empty);
  fs.mkdirSync(path.join(root, 'src'));
  const directory = store.snapshot(root).hash;
  assert.notEqual(directory, empty);
  fs.writeFileSync(path.join(root, 'src', 'file'), 'a');
  const withFile = store.snapshot(root);
  assert.deepEqual(withFile.excludedDirectories, store.snapshotRules());
  const entry = withFile.entries.find(item => item.path === 'src/file');
  assert.equal(entry.type, 'file');
  fs.writeFileSync(path.join(root, 'src', 'file'), 'b');
  assert.notEqual(store.snapshot(root).hash, withFile.hash);
});

test('workflow directory links are refused and source links are inventoried without following them', t => {
  const { root, id } = workspace(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-store-target-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.symlinkSync(outside, path.join(root, 'source-link'), 'junction');
  const old = store.snapshot(root).hash;
  fs.writeFileSync(path.join(outside, 'private'), 'private');
  assert.equal(store.snapshot(root).hash, old);
  const dir = store.taskDir(root, id);
  fs.renameSync(dir, dir + '-old');
  fs.symlinkSync(outside, dir, 'junction');
  assert.throws(() => store.updateTask(root, id, state => { state.model = 'test'; }));
  assert.deepEqual(fs.readdirSync(outside), ['private']);
});

test('state readers retry an unlinked inode but reject a multiply linked file', t => {
  const { root, id } = workspace(t);
  const file = path.join(store.taskDir(root, id), 'state.json');
  const lstat = fs.lstatSync;
  let hits = 0;
  t.mock.method(fs, 'lstatSync', (name, options) => {
    const stat = lstat(name, options);
    if (name === file && ++hits === 1) stat.nlink = 0n;
    return stat;
  });
  assert.equal(store.readTask(root, id).id, id);
  assert.equal(hits, 2);
  fs.linkSync(file, path.join(root, 'second-link'));
  assert.throws(() => store.readTask(root, id), /Unsafe workflow file/);
});

test('independent writer processes serialize updates and failed updates roll back', async t => {
  const { root, id } = workspace(t);
  const before = store.readTask(root, id).revision;
  const moduleUrl = new URL('../.agents/skills/kit/scripts/store.mjs', import.meta.url).href;
  const code = `import { updateTask } from ${JSON.stringify(moduleUrl)};
    for (let i = 0; i < 8; i++) updateTask(process.argv[1],process.argv[2],s => {s.count=(s.count??0)+1;});`;
  const run = source => new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['--input-type=module', '-e', source, root, id], { stdio: ['ignore','ignore','pipe'] });
    let errors = '';
    proc.stderr.on('data', data => { errors += data; });
    proc.on('error', reject);
    proc.on('exit', status => status === 0 ? resolve() : reject(new Error(errors)));
  });
  const reader = `import { readTask } from ${JSON.stringify(moduleUrl)};
    for (let i=0; i<600; i++) readTask(process.argv[1],process.argv[2]);`;
  await Promise.all([run(code), run(code), run(code), run(reader)]);
  assert.throws(() => store.updateTask(root, id, s => { s.count = -1; throw Error('stop'); }));
  assert.equal(store.readTask(root, id).count, 24);
  assert.equal(store.readTask(root, id).revision, before + 24);
});
