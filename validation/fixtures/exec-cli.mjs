import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = name => args[args.indexOf(name) + 1];
const mode = process.env.KIT_TEST_EXEC;
const cwd = process.cwd();
if (args[0] === 'sandbox') {
  if (flag('--cd') !== cwd || flag('--permission-profile') !== ':read-only' || !args.includes('--include-managed-config')) process.exit(2);
  const [bin, ...argv] = args.slice(args.indexOf('--') + 1);
  const child = spawnSync(bin, argv, { stdio: 'inherit' });
  process.exit(child.status ?? 1);
} else if (args.includes('--version')) {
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
  if (mode === 'premature-failure') send({ type: 'turn.failed', error: { message: 'early' } });
  send({ type: 'turn.started', turn_id: 'turn' });
  const item = { type: 'command_execution', id: 'cmd', command: 'npm test', status: 'failed', exit_code: 2,
    duration_ms: 11, aggregated_output: 'private output' };
  if (mode !== 'engineering-review') {
    send({ type: 'item.started', item });
    send({ type: 'item.completed', thread_id: 'foreign', item });
    send({ type: 'item.completed', turn_id: 'foreign', item });
    send({ type: 'item.completed', item });
    send({ type: 'item.completed', item: { id: 's1', type: 'web_search', query: 'private query' } });
  }
  if (['error', 'foreign-failure', 'malformed-failure'].includes(mode)) {
    send({ type: 'turn.failed', ...(mode === 'foreign-failure' && { thread_id: 'foreign' }),
      ...(mode !== 'malformed-failure' && { error: { message: 'native failure' } }) });
    process.exit(1);
  }
  if (mode === 'bad-jsonl') console.log('{');
  send({ type: 'item.completed', item: { type: 'agent_message', text: 'intermediate message' } });
  let receipt = '{"answer":"final"}';
  const writingStage = Object.hasOwn(JSON.parse(fs.readFileSync(flag('--output-schema'), 'utf8')).properties ?? {}, 'outcome');
  if (mode === 'review-report' && !writingStage) receipt = fs.readFileSync(path.join(process.env.CODEX_HOME, 'review.json'), 'utf8');
  const writerFixture = path.join(process.env.CODEX_HOME, 'writer-fixture.json');
  if (writingStage && fs.existsSync(writerFixture)) {
    const { files, modes, report } = JSON.parse(fs.readFileSync(writerFixture, 'utf8'));
    for (const [name, content] of Object.entries(files)) {
      const destination = path.resolve(cwd, name);
      if (!destination.startsWith(cwd + path.sep)) throw Error('Invalid fixture path');
      if (content === null) fs.unlinkSync(destination);
      else {
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.writeFileSync(destination, content);
      }
    }
    for (const [name, mode] of Object.entries(modes)) fs.chmodSync(path.join(cwd, name), mode);
    receipt = JSON.stringify(report);
  } else if (mode === 'engineering-review') {
    const { reviewFormatter } = await import('./engineering-reviewer.mjs');
    receipt = JSON.stringify(reviewFormatter(prompt, item => send({ type: 'item.completed', item })));
  }
  if (mode !== 'no-receipt') fs.writeFileSync(flag('--output-last-message'), receipt);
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
