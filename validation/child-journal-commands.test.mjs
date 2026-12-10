import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { childJournalCommands } from '../.agents/skills/kit/scripts/host-commands.mjs';
import { fixtureHost } from './fixtures/host-record.mjs';

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-writer-journal-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = path.join(home, '库存 项目');
  fs.mkdirSync(root);
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  t.after(() => { if (previous === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = previous; });
  const journal = fixtureHost(home, root);
  const run = { action: 'implement', hostThreadId: 'host', threadId: journal.id, turnId: journal.context.turn_id };
  const cwd = pathToFileURL(root).href;
  function event(id, command, props = {}) {
    return { type: 'event_msg', payload: { type: 'item_completed', thread_id: run.threadId, turn_id: run.turnId,
      started_at_ms: 100, completed_at_ms: 101,
      item: { type: 'CommandExecution', id, cwd, command, status: 'completed', exit_code: 0, ...props } } };
  }
  const check = (commands, target = run) => childJournalCommands(root, target, commands.map(commands => ({ commands })));
  return { journal, root, run, event, check };
}

test('writer journal matches each requested sequence in order with unique native command IDs', t => {
  const { journal, run, event, check } = fixture(t);
  const write = ['node', '库存 工具.mjs', '入库', '10'], read = ['node', '库存 工具.mjs', '查询'];
  const shell = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
  const first = event('write', [shell, '-Command', 'node "库存 工具.mjs" 入库 10']);
  const second = event('read', [shell, '-Command', 'node "库存 工具.mjs" 查询'], { status: 'failed', exit_code: 1 });
  const requests = [[write, read], [read, write], [write, write], [read], [write, read, read]];
  journal.write({ tail: [first, first, second, first] });
  assert.deepEqual(check(requests), [[write, read], [read]]);
  assert.deepEqual(check(requests, { ...run, action: 'fix', finishedAt: new Date().toISOString() }), [[write, read], [read]]);
  journal.write({ tail: [first, second, event('write-again', write)] });
  assert.deepEqual(check(requests), [[write, read], [read, write], [write, write], [read]]);
});

test('writer journal ignores declarations, foreign scopes, unfinished commands and shell lookalikes', t => {
  const { journal, run, event, root, check } = fixture(t);
  const argv = ['node', '库存.mjs'];
  const first = event('early', argv);
  journal.write({ tail: [
    { ...first, type: 'response_item' },
    { type: 'event_msg', payload: { ...first.payload, type: 'agent_message' } },
    { type: 'event_msg', payload: { ...first.payload, type: 'item_started' } },
    { type: 'event_msg', payload: { ...first.payload, turn_id: 'previous' } },
    { type: 'event_msg', payload: { ...first.payload, thread_id: run.hostThreadId } },
    event('other-workspace', argv, { cwd: path.dirname(root) }),
    event('wrong-type', argv, { type: 'AgentMessage' }), event('', argv),
    event('running', argv, { status: 'inProgress' }), event('unknown-exit', argv, { exit_code: null }),
    event('untyped', 'node 库存.mjs'), event('malformed-argv', [null, ...argv]),
    event('extra', [...argv, '--extra']), event('compound', ['pwsh', '-Command', 'node 库存.mjs; echo yes']),
  ] });
  assert.deepEqual(check([[argv]]), []);
  journal.write({ tail: [first] });
  for (const invalid of [{ turnId: null }, { executor: 'host' }, { action: 'review-result' }, { hostThreadId: run.threadId }]) {
    assert.deepEqual(check([[argv]], { ...run, ...invalid }), []);
  }
});

test('ambiguous or malformed writer journals cannot establish commands from even a valid prefix', t => {
  const { journal, event, root, check } = fixture(t);
  const argv = ['node', '--test'];
  const tail = [event('suite', argv)];
  journal.write({ metadata: { ...journal.meta, cwd: path.dirname(root) }, tail });
  assert.deepEqual(check([[argv]]), []);
  journal.write({ metadata: { ...journal.meta, id: 'foreign' }, tail });
  assert.deepEqual(check([[argv]]), []);
  journal.write({ tail: [...tail, { type: 'session_meta', payload: journal.meta }] });
  assert.deepEqual(check([[argv]]), []);
  for (const badEnding of ['{\n', '{"truncated":']) {
    journal.write({ tail });
    fs.appendFileSync(journal.file, badEnding);
    assert.deepEqual(check([[argv]]), []);
  }
  journal.write({ tail });
  fs.copyFileSync(journal.file, journal.file.replace('rollout-fixture-', 'rollout-resumed-'));
  assert.deepEqual(check([[argv]]), []);
});
