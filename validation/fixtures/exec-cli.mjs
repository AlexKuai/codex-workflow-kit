import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = name => args[args.indexOf(name) + 1];
const mode = process.env.KIT_TEST_EXEC;
const cwd = process.cwd();
if (args.includes('--version')) {
  console.log('codex-cli-exec 0.174.0');
} else if (args.includes('list')) {
  console.log(JSON.stringify([{ name: 'fixture', enabled: mode === 'active-mcp' || !args.includes('mcp_servers.fixture.enabled=false') }]));
} else {
  const prompt = fs.readFileSync(0, 'utf8');
  fs.writeFileSync(path.join(process.env.CODEX_HOME, 'invocation.json'), JSON.stringify({ args, cwd, prompt }));
  const now = new Date();
  const time = now.getTime().toString(16).padStart(12, '0');
  const threadId = mode === 'host' ? process.env.CODEX_THREAD_ID
    : time.slice(0, 8) + '-' + time.slice(8) + '-7abc-8def-' + randomUUID().slice(-12);
  const send = event => console.log(JSON.stringify(event));
  send({ type: 'thread.started', thread_id: threadId });
  send({ type: 'turn.started' });
  send({ type: 'item.completed', item: { type: 'command_execution', exit_code: 0 } });
  if (mode === 'error') { send({ type: 'turn.failed' }); process.exit(1); }
  if (mode === 'bad-jsonl') console.log('{');
  send({ type: 'item.completed', item: { type: 'agent_message', text: 'intermediate message' } });
  if (mode !== 'no-receipt') fs.writeFileSync(flag('--output-last-message'), '{"answer":"final"}');
  if (!['no-record', 'host'].includes(mode)) {
    const day = now.toISOString().slice(0, 10).split('-');
    const dir = path.join(process.env.CODEX_HOME, 'sessions', ...day);
    fs.mkdirSync(dir, { recursive: true });
    const log = [
      { type: 'session_meta', payload: { id: threadId, source: mode === 'foreign' ? 'vscode' : 'exec',
        cwd, timestamp: now.toISOString(), runtime_workspace_roots: [cwd] } },
      { type: 'turn_context', payload: { turn_id: 'turn', cwd, approval_policy: 'never',
        sandbox_policy: { type: flag('--sandbox') }, model: flag('--model'),
        effort: mode === 'changed-model' ? 'low' : 'high' } },
    ];
    fs.writeFileSync(path.join(dir, 'rollout-fixture-' + threadId + '.jsonl'), log.map(row => JSON.stringify(row)).join('\n'));
  }
  if (mode !== 'missing-completion') send({ type: 'turn.completed' });
  if (mode === 'nonzero') process.exitCode = 1;
}
