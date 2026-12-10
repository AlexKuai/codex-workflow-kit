import { appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

// Offline fixture of native journal events. Never import this from the Kit.
export function observeHost(host, observation) {
  const { id = randomUUID(), type, tool, argv, cwd, exitCode, status } = observation;
  const item = type === 'playwright' ? { id, type: 'McpToolCall', server: 'playwright', tool,
    status: status ?? 'completed', result: { content: [] } } :
    { id, type: 'CommandExecution', cwd, command: argv, exit_code: exitCode, status: exitCode === 0 ? 'completed' : 'failed' };
  const at = Date.now();
  appendFileSync(host.file, JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', thread_id: host.id,
    turn_id: 'host-turn', started_at_ms: at, completed_at_ms: at, item } }) + '\n');
}
