import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askHost, answerQuestions } from '../.agents/skills/kit/scripts/questions.mjs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execute, requireSupportedEffort, reconcile, resumeWrite } from '../.agents/skills/kit/scripts/runner.mjs';
import {
  createTask, continuePlan, beginRevision, useTask, activeTask,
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
    contract: {
      kind: 'modify', deliverables: [{ id: 'D1', description: 'note' }],
      allowedChanges: ['note.txt'], excludedChanges: [], acceptanceCriteria: ['text present'],
    },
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
    options.onTurnSending();
    options.onTurnAcknowledged('partial-turn');
    writeFileSync(join(root, 'note.txt'), 'partial');
    throw Error('child exited');
  };
  await assert.rejects(
    execute(root, id, 'implement', { skipReview: true }, { inspect, transport }),
    /child exited/,
  );
  assert.equal(readTask(root, id).run.status, 'interrupted');
  const readTurn = async () => ({ turnId: 'partial-turn', status: 'interrupted' });
  assert.equal((await resumeWrite(root, id, { readTurn })).next, 'inspect');
  const recovered = await reconcile(root, id, { readTurn, confirmedStopped: true });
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

const noteReport = {
  outcome: 'completed', markdown: 'Wrote note', unfinished: [],
  deliverables: [{ id: 'D1', status: 'completed', evidence: 'note.txt' }],
  verification: [{ description: 'read note', status: 'passed', evidence: 'note.txt' }],
};

async function interruptedWrite(options) {
  await options.onThread('child', { model: options.model, effort: options.effort });
  throw Error('interrupted before turn/start');
}

async function writeNote(options) {
  await options.onThread('retry-child', { model: options.model, effort: options.effort });
  options.onTurnSending();
  options.onTurnAcknowledged('retry-turn');
  writeFileSync(join(options.cwd, 'note.txt'), 'note');
  return { model: options.model, effort: options.effort, threadId: 'retry-child', text: JSON.stringify(noteReport) };
}

test('resume atomically replaces a verified unsent run and rechecks host settings and options', async t => {
  const { root, id, inspect } = configuredTask(t);
  await assert.rejects(execute(root, id, 'implement', { skipReview: true, approvalMode: 'auto', focus: 'note content' },
    { inspect, transport: interruptedWrite }), /before turn/);
  const interrupted = readTask(root, id).run;
  assert.equal(interrupted.dispatch, 'unsent');
  assert.equal(interrupted.threadId, 'child');
  await assert.rejects(resumeWrite(root, id, { inspect: async () => ({ models: [] }) }));
  assert.equal(readTask(root, id).run.id, interrupted.id);
  const recovered = await resumeWrite(root, id, {
    inspect, readTurn: () => assert.fail('unsent turn lookup'), transport(options) {
      assert.equal(options.approvalMode, 'auto');
      assert.match(options.prompt, /note content/);
      return writeNote(options);
    },
  });
  assert.equal(recovered.retry, true);
  assert.equal(recovered.delivery.status, 'needs-review');
  const { runs, run } = readTask(root, id);
  assert.equal(run, null);
  assert.equal(runs[0].id, interrupted.id);
  assert.equal(runs[1].retryOf, interrupted.id);
  assert.equal(runs[1].dispatch, 'acknowledged');
  assert.equal(runs[1].turnId, 'retry-turn');
});

test('an unsent retry refuses baseline drift before and during launch', async t => {
  const { root, id, inspect } = configuredTask(t);
  await assert.rejects(execute(root, id, 'implement', { skipReview: true }, { inspect, transport: interruptedWrite }));
  await assert.rejects(resumeWrite(root, id, { inspect: async () => {
    writeFileSync(join(root, 'other.txt'), 'changed during inspection');
    return inspect();
  }, transport: () => assert.fail('wrote over a changed baseline') }), /Workspace changed/);
  assert.equal(readTask(root, id).run.dispatch, 'unsent');
  const recovered = await resumeWrite(root, id, { transport: () => assert.fail('replayed') });
  assert.equal(recovered.delivery.changesDetected, true);
  assert.equal(recovered.delivery.status, 'needs-inspection');
});

test('lost acknowledgements and legacy journals retain uncertainty until terminal evidence or operator inspection', async t => {
  const { root, id, inspect } = configuredTask(t);
  await assert.rejects(execute(root, id, 'implement', { skipReview: true }, { inspect, transport: async options => {
    await options.onThread('child', { model: 'm', effort: 'low' });
    options.onTurnSending();
    throw Error('lost acknowledgement');
  } }));
  const runId = readTask(root, id).run.id;
  for (const status of ['empty', 'unavailable', 'inProgress', 'interrupted']) {
    const readTurn = async () => {
      if (status === 'unavailable') throw Error('cannot access history');
      return { status };
    };
    const result = await resumeWrite(root, id, { readTurn, transport: () => assert.fail('replayed ambiguous turn') });
    assert.equal(result.next, 'inspect');
    assert.equal(result.evidence.threadStatus, status);
    assert.equal(readTask(root, id).run.id, runId);
    if (status === 'inProgress') assert.equal((await reconcile(root, id, { readTurn, confirmedStopped: true })).next, 'inspect');
  }
  updateTask(root, id, state => { delete state.run.dispatch; delete state.run.threadId; });
  assert.equal((await reconcile(root, id)).next, 'inspect');
  assert.equal(readTask(root, id).run.id, runId);
  assert.equal((await reconcile(root, id, { confirmedStopped: true })).delivery.status, 'needs-inspection');
});

for (const action of ['implement', 'fix']) {
  test(action + ' never replays an uncertain or acknowledged turn on resume', async t => {
    for (const acknowledged of [false, true]) {
      const { root, id, inspect } = configuredTask(t);
      if (action === 'fix') {
        updateTask(root, id, s => { s.delivery = { id: 'prior', planVersion: 1 }; });
        const ticket = beginReview(root, id, 'result');
        saveReview(root, id, 'result', ticket, {
          markdown: 'note.txt is missing',
          findings: [{ id: 'R1', blocking: true, kind: 'defect', description: 'Missing note', evidence: 'note.txt' }],
        });
      }
      const transport = async options => {
        await options.onThread('child', { model: options.model, effort: options.effort });
        options.onTurnSending();
        if (acknowledged) options.onTurnAcknowledged('child-turn');
        throw Error('stopped after dispatch');
      };
      await assert.rejects(execute(root, id, action, { skipReview: true }, { inspect, transport }), /after dispatch/);
      const recovery = await resumeWrite(root, id, {
        readTurn: async ({ turnId }) => {
          assert.equal(turnId, acknowledged ? 'child-turn' : undefined);
          return { status: 'inProgress', turnId: 'child-turn' };
        },
        transport: () => assert.fail('duplicate dispatch'),
      });
      assert.equal(recovery.next, 'inspect');
      assert.equal(readTask(root, id).run.dispatch, acknowledged ? 'acknowledged' : 'sending');
    }
  });
}

test('resume recovers a completed report from history after a lost acknowledgement', async t => {
  const { root, id, inspect } = configuredTask(t);
  await assert.rejects(execute(root, id, 'implement', { skipReview: true }, { inspect, transport: async options => {
    await options.onThread('child', { model: 'm', effort: 'low' });
    options.onTurnSending();
    throw Error('disconnected');
  } }));
  const readTurn = async ({ threadId, turnId }) => {
    assert.equal(threadId, 'child');
    assert.equal(turnId, undefined);
    return { turnId: 'actual-turn', status: 'completed', text: JSON.stringify(noteReport) };
  };
  const result = await resumeWrite(root, id, { readTurn, transport: () => assert.fail('replayed finished turn') });
  assert.equal(result.delivery.status, 'needs-review');
  assert.equal(result.delivery.markdown, noteReport.markdown);
  assert.equal(result.delivery.changesDetected, false);
  assert.equal(readTask(root, id).runs.at(-1).recovery.turnId, 'actual-turn');
});

test('a hash-verified saved response establishes a stopped turn while history is offline', async t => {
  const { root, id, inspect } = configuredTask(t);
  const malformed = async options => {
    await options.onThread('child', { model: 'm', effort: 'low' });
    options.onTurnSending();
    options.onTurnAcknowledged('turn');
    return { threadId: 'child', model: 'm', effort: 'low', text: 'incomplete report' };
  };
  await assert.rejects(execute(root, id, 'implement', { skipReview: true }, { inspect, transport: malformed }));
  const readTurn = async () => { throw Error('offline'); };
  const recovered = await resumeWrite(root, id, { readTurn, transport: () => assert.fail('replayed') });
  assert.equal(recovered.next, 'review');
  assert.equal(recovered.evidence.savedResponseVerified, true);
  assert.equal(recovered.delivery.status, 'needs-inspection');
  assert.ok(recovered.delivery.rawFile);
});

test('child review, implementation, result review and targeted fix form a manual loop', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'kit-loop-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const id = createTask(root, 'Create the greeting', hostThreadId);
  continuePlan(root, id, 'Use plain greeting text.');
  const [q] = askHost(root, id, { questions: [{ id: 'encoding', question: 'Which encoding?', options: [] }] });
  const { draft } = answerQuestions(root, id, { answers: [{ id: q.id, answer: 'Use UTF-8 without BOM.' }] });
  savePlan(root, id, { taskId: id, draftId: draft.draftId, draftRevision: draft.draftRevision,
    markdown: 'Create a greeting',
    contract: {
      kind: 'modify', deliverables: [{ id: 'D1', description: 'Greeting' }],
      allowedChanges: ['hello.txt'], excludedChanges: [], acceptanceCriteria: ['The file says hello'],
    },
    baseVersion: 0,
  });
  updateTask(root, id, (s) => {
    s.model = { model: 'example', effort: 'high', source: 'confirmed', childEffort: 'medium', hostThreadId };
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
  useTask(root, id, 'resumed-host');
  const resumedId = activeTask(root, 'resumed-host');
  const revision = beginRevision(root, resumedId);
  const revised = savePlan(root, resumedId, { taskId: id, draftId: revision.draftId, draftRevision: revision.draftRevision,
    baseVersion: revision.baseVersion, markdown: 'Create a greeting with the agreed encoding.' });
  assert.equal(revised.reviewCarriedOver, true);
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
      findings:[{id:'R1',reassesses:'R1',kind:'defect',blocking:true,description:'wrong capitalization',evidence:'Re-read capitalization in hello.txt'}],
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
    findings:[{id:'R1',reassesses:'R1',kind:'defect',blocking:true,description:'wrong greeting',evidence:'Compared hello.txt to original greeting'}],
  });
  await assert.rejects(execute(root, id, 'fix', { ids: ['R1'], focus: 'Only repair wrong greeting',reviewToken:restored.token },
    { inspect, transport: interruptedWrite }), /before turn/);
  await resumeWrite(root, id, { inspect, transport });
  assert.equal(calls.length, 3);
  assert.match(calls[2].prompt, /R1/);
  assert.match(calls[2].prompt, /Only repair wrong greeting/);
  for (const call of calls) {
    assert.ok(call.prompt.includes('Use UTF-8 without BOM.'));
    assert.ok(call.prompt.includes(q.id));
  }
  assert.ok(calls[2].prompt.includes(revised.reviewSource.artifact));
  assert.equal(readTask(root, id).delivery.outcome, 'completed');
  const retried = readTask(root, id).runs.at(-1);
  assert.equal(retried.action, 'fix');
  assert.equal(retried.reviewToken, restored.token);
  assert.deepEqual(retried.ids, ['R1']);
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
