import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execute, requireSupportedEffort, reconcile } from '../.agents/skills/kit/scripts/runner.mjs';
import {
  createTask,
  readTask,
  savePlan,
  beginReview,
  saveReview,
  updateTask,
} from '../.agents/skills/kit/scripts/store.mjs';

const hostThreadId = 'kit-runner-test-host';
process.env.CODEX_THREAD_ID = hostThreadId;

test('reasoning preserves an exact supported value and refuses unavailable values', () => {
  assert.equal(requireSupportedEffort('xhigh', ['low', 'xhigh', 'medium']), 'xhigh');
  assert.equal(requireSupportedEffort('high', ['medium', 'high']), 'high');
  assert.throws(() => requireSupportedEffort('high', ['low']));
});

function configuredTask(t) {
  const root = mkdtempSync(join(tmpdir(), 'kit-recover-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const id = createTask(root, 'Write a note', hostThreadId);
  savePlan(root, id, {
    baseVersion: 0,
    markdown: 'Write note',
    scope: ['note.txt'],
    acceptance: ['text present'],
    deliverables: [{ id: 'D1', description: 'note' }],
  });
  updateTask(root, id, (s) => {
    s.model = { model: 'm', effort: 'low', source: 'confirmed', hostThreadId };
  });
  return { root, id, inspect: async () => ({ models: [{ id: 'm', efforts: ['low'] }] }) };
}

test('interrupted writes keep actual changes for review and cannot be replayed', async (t) => {
  const { root, id, inspect } = configuredTask(t);
  const transport = async (options) => {
    await options.onThread('writer', { model: 'm', effort: 'low' });
    writeFileSync(join(root, 'note.txt'), 'partial');
    throw Error('child exited');
  };
  await assert.rejects(
    execute(root, id, 'implement', { skipReview: true }, { inspect, transport }),
    /child exited/,
  );
  assert.equal(readTask(root, id).run.status, 'interrupted');
  const recovered = reconcile(root, id);
  assert.equal(recovered.delivery.changesDetected, true);
  assert.equal(recovered.next, 'review');
  await assert.rejects(
    execute(root, id, 'implement', { skipReview: true }, { inspect, transport }),
    /already been executed/,
  );
});

test('a worker reads exact answers from the persistent question journal', async (t) => {
  const { root, id, inspect } = configuredTask(t);
  const transport = async (options) => {
    await options.onThread('reader', { model: 'm', effort: 'low' });
    const answers = await options.onQuestions([{ id: 'lang', question: 'Which language?', options: [] }]);
    assert.deepEqual(answers, { lang: { answers: ['中文'] } });
    return {
      model: 'm',
      effort: 'low',
      threadId: 'reader',
      text: JSON.stringify({ status: 'passed', markdown: 'OK', findings: [] }),
    };
  };
  const notify = (event) => {
    if (event.event === 'questions')
      updateTask(root, id, (s) => {
        s.questions.find((q) => q.id === event.questions[0].id).answer = '中文';
      });
  };
  await execute(root, id, 'review-plan', {}, { transport, inspect, notify });
  assert.equal(readTask(root, id).questions[0].answer, '中文');
});

test('child review, implementation, result review and targeted fix form a manual loop', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'kit-loop-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const id = createTask(root, 'Create the greeting', hostThreadId);
  savePlan(root, id, {
    markdown: 'Create a greeting',
    deliverables: [{ id: 'D1', description: 'Greeting' }],
    scope: ['hello.txt'],
    acceptance: ['The file says hello'],
    baseVersion: 0,
  });
  updateTask(root, id, (s) => {
    s.model = { model: 'example', effort: 'high', source: 'confirmed', childEffort: 'medium', hostThreadId };
    s.supplements = [{text:'Use plain greeting text.'}];
  });
  const calls = [];
  const inspect = async () => ({ models: [{ id: 'example', efforts: ['low', 'medium', 'high'] }] });
  const transport = async (options) => {
    calls.push(options);
    await options.onThread('example-thread', { model: 'example', effort: 'high' });
    let report;
    if (!options.writing) {
      report = { status: 'passed', markdown: 'Reviewed sources', findings: [] };
    } else {
      writeFileSync(join(root, 'hello.txt'), calls.length === 2 ? 'hi' : 'hello');
      report = {
        outcome: 'completed',
        markdown: 'Wrote greeting',
        deliverables: [{ id: 'D1', status: 'completed', evidence: 'hello.txt' }],
        verification: [{ description: 'read greeting', status: 'passed', evidence: 'hello.txt' }],
        unfinished: [],
      };
    }
    return { model: 'example', effort: 'high', text: JSON.stringify(report), threadId: 'example-thread' };
  };
  await execute(root, id, 'review-plan', { focus: 'Check the greeting acceptance' }, { inspect, transport });
  assert.equal(calls[0].writing, false);
  assert.equal(calls[0].effort, 'high');
  assert.match(calls[0].prompt, /Check the greeting acceptance/);
  assert.match(calls[0].prompt, /Use plain greeting text/);
  await execute(root, id, 'implement', {}, { inspect, transport });
  const ticket = beginReview(root, id, 'result');
  saveReview(root, id, 'result', ticket, {
    status: 'changes-requested',
    markdown: 'wrong greeting',
    findings: [
      { id: 'R1', kind: 'defect', description: 'hi instead of hello', evidence: 'hello.txt', blocking: true },
    ],
  });
  await assert.rejects(execute(root, id, 'fix', { focus: 'wrong greeting' }, { inspect, transport }), /ID/);
  await assert.rejects(execute(root, id, 'fix', { ids:['R1'],focus:'wrong greeting' }, {inspect,transport}), /reviewToken/);
  await assert.rejects(execute(root, id, 'fix', { ids:['R1'],focus:'wrong greeting',reviewToken:'prior-review' }, {inspect,transport}), /刷新/);
  const replaceReview = async () => {
    const next = beginReview(root,id,'result');
    saveReview(root,id,'result',next,{
      status:'changes-requested',markdown:'Updated diagnosis',
      findings:[{id:'R1',kind:'defect',blocking:true,description:'wrong capitalization',evidence:'hello.txt'}],
    });
    return inspect();
  };
  await assert.rejects(
    execute(root,id,'fix',{ids:['R1'],focus:'wrong greeting',reviewToken:ticket.token},{inspect:replaceReview,transport}),
    /重新读取|刷新/,
  );
  assert.equal(calls.length,2);
  assert.equal(readTask(root,id).run,null);
  const restored = beginReview(root,id,'result');
  saveReview(root,id,'result',restored,{
    status:'changes-requested',markdown:'Confirmed original issue',
    findings:[{id:'R1',kind:'defect',blocking:true,description:'wrong greeting',evidence:'hello.txt'}],
  });
  await execute(root, id, 'fix', { ids: ['R1'], focus: 'Only repair wrong greeting',reviewToken:restored.token }, { inspect, transport });
  assert.equal(calls.length, 3);
  assert.match(calls[2].prompt, /R1/);
  assert.match(calls[2].prompt, /Only repair wrong greeting/);
  assert.equal(readTask(root, id).delivery.outcome, 'completed');
  await assert.rejects(execute(root, id, 'fix', {}, { inspect, transport }));
});

test('each invocation adopts verified live host settings and preserves earlier run settings', async t => {
  const { root, id } = configuredTask(t);
  let high = true;
  const inspect = async () => ({
    hostSettings: { model: high ? 'new' : 'm', effort: high ? 'high' : 'low' },
    models: [{ id: 'new', efforts: ['medium','high'] }, { id: 'm', efforts: ['low'] }],
  });
  const transport = async ({ model, effort, onThread }) => {
    await onThread('child', {model, effort});
    return {model, effort, threadId: 'child', text: JSON.stringify({status:'passed', markdown:'Reviewed',findings:[]})};
  };
  await execute(root, id, 'review-plan', {}, {inspect, transport});
  high = false;
  await execute(root, id, 'review-plan', {}, {inspect, transport});
  assert.deepEqual(readTask(root,id).runs.map(r=>[r.model,r.effort,r.actualEffort]), [['new','high','high'],['m','low','low']]);
});

test('unbound legacy and other-session confirmation cannot authorize a fresh child', async t => {
  const { root, id, inspect } = configuredTask(t);
  for(const previousHost of [undefined,'another-host']) {
    updateTask(root,id,s=>{s.model={model:'m',effort:'low',source:'confirmed',childEffort:'minimal',hostThreadId:previousHost};});
    await assert.rejects(execute(root,id,'review-plan',{}, {inspect, transport:async()=>assert.fail('child started')}), /\$kit model/);
    assert.equal(readTask(root,id).run,null);
  }
});

test('mismatched child startup settings stop a stage before its first turn', async t => {
  const {root,id,inspect} = configuredTask(t);
  let continued = false;
  await assert.rejects(execute(root,id,'review-plan',{}, { inspect, transport: async opts => {
    await opts.onThread('wrong-child',{model:opts.model, effort:'high'});
    continued = true;
    throw Error('unexpected continuation');
  }}));
  assert.equal(continued,false);
  const run=readTask(root,id).run;
  assert.equal(run.effort,'low');
  assert.equal(run.actualEffort,'high');
});
