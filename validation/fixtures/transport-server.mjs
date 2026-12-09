import { createInterface } from 'node:readline';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [scenario, log] = process.argv.slice(2);
const send = value => console.log(JSON.stringify(value));
const threadId = 'kit-thread';
const turnId = 'kit-turn';
const notify = (method, body) => send({ method, params: { threadId, turnId, ...body } });
const finish = () => {
  notify('item/completed', { item: { type: 'agentMessage', phase: 'final_answer', text: '{"ok":true}' } });
  notify('turn/completed', { turn: { id: turnId, status: 'completed' } });
};

if (scenario === 'send-tail') {
  setTimeout(finish, 150);
} else if (scenario === 'hold-open') {
  const holder = setInterval(() => {
    if (!existsSync(log)) clearInterval(holder);
  }, 100);
  setTimeout(() => clearInterval(holder), 30_000).unref();
}

for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  appendFileSync(log, line + '\n');
  const { id, method, params } = message;
  const reply = result => send({ id, result });
  switch (method) {
    case 'initialize': reply({ userAgent: 'codex-cli/1.2.3' }); break;
    case 'initialized': break;
    case 'config/read':
      reply({ config: { model: 'second', model_reasoning_effort: 'high', approval_policy: 'on-request',
        approvals_reviewer: 'auto_review', sandbox_mode: scenario === 'restricted' ? 'read-only' : 'workspace-write',
        mcp_servers: { external: { command: 'external' } }, api_key: 'do-not-emit' } });
      break;
    case 'model/list': {
      const name = params.cursor ? 'second' : 'first';
      reply({ data: [{ id: name, model: name, supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
        defaultReasoningEffort: 'high', isDefault: !params.cursor }], nextCursor: params.cursor ? null : 'page2' });
      break;
    }
    case 'account/read': reply({ account: { type: 'chatgpt', email: 'private@invalid.local' }, requiresOpenaiAuth: true }); break;
    case 'thread/read':
      if (scenario.startsWith('missing-') && scenario !== 'missing-resume') {
        const target = scenario === 'missing-other' ? params.threadId + '-other' : params.threadId;
        send({ id, error: { message: 'no rollout found for thread id ' + target } });
        break;
      }
      if (scenario.startsWith('multi-turn')) {
        reply({ thread: { id: params.threadId, cwd: process.cwd(), originator: 'codex-workflow-kit',
          turns: [{ id: 'old', status: 'failed', items: [] }, { id: turnId, status: scenario === 'multi-turn-busy' ? 'inProgress' : 'completed', items: [] }] } });
        break;
      }
      reply({ thread: { id: params.threadId, cwd: process.cwd(), model: 'host-model', reasoningEffort: 'xhigh',
      ...(params.includeTurns ? { turns: [{id: turnId, status: 'completed', items: [
        {type: 'agentMessage', phase: 'final_answer', text: '{"ok":true}'},
      ]}] } : {}),
      status: {type: scenario === 'unloaded-host' ? 'notLoaded' : 'active'},
      originator: ['live-host','unloaded-host','foreign'].includes(scenario) ? 'codex-tui' : 'codex-workflow-kit' } }); break;
    case 'thread/start':
    case 'thread/resume':
      if (scenario === 'missing-resume') {
        send({ id, error: { message: 'no rollout found for thread id ' + params.threadId } });
        break;
      }
      reply({ thread: { id: threadId }, cwd: process.cwd(), model: 'second', reasoningEffort: scenario === 'wrong-effort' ? 'low' : 'high',
        runtimeWorkspaceRoots: scenario === 'wider-runtime' ? [process.cwd(), path.dirname(process.cwd())] : [process.cwd()],
        sandbox: { type: scenario === 'wider' ? 'dangerFullAccess' : params.sandbox === 'workspace-write' ? 'workspaceWrite' : 'readOnly',
          writableRoots: scenario === 'wider-write' ? [path.dirname(process.cwd())] : [] },
        approvalsReviewer: 'auto_review', approvalPolicy: params.approvalPolicy || 'on-request' });
      break;
    case 'mcpServerStatus/list':
      reply({ data: [{ name: 'external', runtimeStatus: scenario === 'leaky' ? 'ready' : 'disabled',
        tools: scenario === 'leaky' ? { send_mail: {} } : {} }], nextCursor: null });
      break;
    case 'turn/start':
      if (scenario === 'lost-ack') process.exit(7);
      reply({ turn: { id: turnId } });
      if (scenario === 'early-exit') process.exit(7);
      if (scenario === 'quiet-exit') process.exit(0);
      if (scenario === 'no-receipt') {
        notify('turn/completed', { turn: { id: turnId, status: 'completed' } });
        break;
      }
      if (scenario === 'retry') {
        notify('error', { willRetry: true, error: { message: 'sensitive-connection-details' } });
        notify('item/started', { item: { type: 'commandExecution', command: 'sensitive-command' } });
        notify('item/started', { item: { type: 'fileChange' }, turnId: 'foreign' });
        setTimeout(finish, 120);
        break;
      }
      if (scenario === 'cancel-write') {
        writeFileSync(path.join(process.cwd(), 'partial.txt'), String(process.pid));
        setInterval(() => {}, 1000);
        break;
      }
      if (['held-pipes', 'held-pipes-crash', 'late-tail'].includes(scenario)) {
        // Reproduce inherited stdio without depending on a particular shell or MCP.
        const descendant = spawn(process.execPath, [process.argv[1], scenario === 'late-tail' ? 'send-tail' : 'hold-open', log],
          { cwd: tmpdir(), stdio: ['ignore', 'inherit', 'inherit'], detached: true, windowsHide: true });
        descendant.unref();
        if (scenario === 'held-pipes') {
          writeFileSync(path.join(process.cwd(), 'descendant.pid'), String(descendant.pid));
          finish();
        }
        process.exit(scenario === 'held-pipes-crash' ? 7 : 0);
      }
      if (scenario === 'permission') send({ id: 'approve', method: 'item/commandExecution/requestApproval', params: { threadId, turnId } });
      else if (scenario === 'questions' || scenario === 'questions-crash') {
        send({ id: 'ask', method: 'item/tool/requestUserInput', params: { threadId, turnId, questions: [{ id: 'flavor', question: 'Which flavor?' }] } });
        if (scenario === 'questions-crash') setTimeout(() => process.exit(7), 50);
      }
      else if (scenario === 'denied') notify('item/autoApprovalReview/completed', { review: { status: 'denied', rationale: 'outside scope' } });
      else if (scenario === 'approved') {
        notify('item/autoApprovalReview/completed', { review: { status: 'approved', rationale: 'within scope' } });
        finish();
      }
      else if (scenario !== 'hang') finish();
      break;
    case 'turn/interrupt': reply({}); break;
    case undefined: if (id === 'ask' || id === 'approve') finish(); break;
    default: send({ id, error: { code: -32601, message: 'unknown method ' + method } });
  }
}
