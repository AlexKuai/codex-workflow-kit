import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function fixtureHost(home, project, now = new Date()) {
  const cwd = realpathSync.native(project);
  const time = now.getTime().toString(16).padStart(12, '0');
  const id = time.slice(0, 8) + '-' + time.slice(8) + '-7abc-8123-fededcbabcde';
  const dir = path.join(home, 'sessions', ...now.toISOString().slice(0, 10).split('-'));
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'rollout-fixture-' + id + '.jsonl');
  const meta = { id, session_id: id, cwd, originator: 'codex-tui' };
  const context = { cwd, turn_id: 'host-turn', approval_policy: 'on-request', approvals_reviewer: 'auto_review',
    sandbox_policy: { type: 'workspace-write' } };
  function write({ destination = file, metadata = meta, settings = context, tail = [] } = {}) {
    const rows = [{ type: 'session_meta', payload: metadata },
      { type: 'event_msg', payload: { type: 'task_started', turn_id: 'host-turn' } },
      { type: 'turn_context', payload: settings }, ...tail];
    writeFileSync(destination, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  }
  write();
  return { id, file, meta, context, write, env: { CODEX_HOME: home, CODEX_THREAD_ID: id, CODEX_SESSION_ID: id } };
}
