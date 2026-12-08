import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';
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
    case 'thread/read': reply({ thread: { id: params.threadId, cwd: process.cwd(), model: 'host-model', reasoningEffort: 'xhigh',
      ...(params.includeTurns ? { turns: [{id: turnId, status: 'completed', items: [
        {type: 'agentMessage', phase: 'final_answer', text: '{"ok":true}'},
      ]}] } : {}),
      status: {type: scenario === 'unloaded-host' ? 'notLoaded' : 'active'},
      originator: ['live-host','unloaded-host','foreign'].includes(scenario) ? 'codex-tui' : 'codex-workflow-kit' } }); break;
    case 'thread/start':
    case 'thread/resume':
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
