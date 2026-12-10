import { createInterface } from 'node:readline';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { daemonFixture } from './daemon-channel.mjs';

const [scenario, log] = process.argv.slice(2);
const proxy = process.argv.at(-1) === 'proxy';
if (proxy && !scenario.startsWith('native-')) process.exit(1);
const endpoint = proxy ? daemonFixture() : { input: process.stdin, send: value => console.log(JSON.stringify(value)) };
const send = endpoint.send;
const threadId = 'kit-thread';
const turnId = 'kit-turn';
const browser = scenario.startsWith('native-browser');
const browserItem = { id: 'browser-item', type: 'mcpToolCall', tool: 'browser_snapshot',
  server: 'playwright', status: 'completed', arguments: {}, result: { content: [{ text: 'private page data' }] } };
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

for await (const line of createInterface({ input: endpoint.input })) {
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
        mcp_servers: { external: { command: 'external' }, ...(browser && { playwright: { enabled: scenario !== 'native-browser-disabled',
          command: 'npx', args: ['-y', '@playwright/mcp@latest'] } }) }, api_key: 'do-not-emit' } });
      break;
    case 'model/list': {
      const name = params.cursor ? 'second' : 'first';
      reply({ data: [{ id: name, model: name, supportedReasoningEfforts: [{ reasoningEffort: 'high' }],
        defaultReasoningEffort: 'high', isDefault: !params.cursor }], nextCursor: params.cursor ? null : 'page2' });
      break;
    }
    case 'account/read': reply({ account: { type: 'chatgpt', email: 'private@invalid.local' }, requiresOpenaiAuth: true }); break;
    case 'thread/read':
      if (scenario === 'host-read-error') { send({ id, error: { message: 'access denied' } }); break; }
      if (params.threadId === process.env.CODEX_THREAD_ID && !['live-host', 'unloaded-host'].includes(scenario)) {
        reply({ thread: { id: params.threadId, cwd: process.cwd(), originator: 'codex-tui', path: process.env.KIT_FIXTURE_HOST_PATH,
          status: { type: 'notLoaded' } } });
        break;
      }
      if (scenario.startsWith('missing-') && scenario !== 'missing-resume') {
        const target = scenario === 'missing-other' ? params.threadId + '-other' : params.threadId;
        send({ id, error: { message: 'no rollout found for thread id ' + target } });
        break;
      }
      if (scenario === 'history-evidence') {
        reply({ thread: { id: params.threadId, cwd: process.cwd(), originator: 'codex-workflow-kit',
          turns: [{ id: turnId, status: 'completed', items: [
            { id: 'c1', type: 'commandExecution', command: 'npm test', exitCode: 3, status: 'failed', durationMs: 15 },
            { id: 's1', type: 'webSearch', query: 'private query' },
            { id: 'pending', type: 'commandExecution', command: 'unfinished', status: 'inProgress' },
          ] }] } });
        break;
      }
      if (scenario.startsWith('multi-turn')) {
        reply({ thread: { id: params.threadId, cwd: process.cwd(), originator: 'codex-workflow-kit',
          turns: [{ id: 'old', status: 'failed', items: [] }, { id: turnId, status: scenario === 'multi-turn-busy' ? 'inProgress' : 'completed', items: [] }] } });
        break;
      }
      if (scenario === 'writer-history') {
        reply({ thread: { id: params.threadId, cwd: process.cwd(), originator: 'codex-workflow-kit', turns: [
          { id: 'implementation', status: 'completed', items: [
            { type: 'userMessage', content: [{ type: 'text', text: 'Workflow Kit writer run implementation-id\n\nWrite the greeting' }] },
            { type: 'agentMessage', phase: 'final_answer', text: 'implementation receipt' },
          ] },
          { id: 'repair', status: 'completed', items: [
            { type: 'userMessage', content: [{ type: 'text', text: 'Workflow Kit writer run repair-id\n\nFix the greeting' }] },
            { type: 'agentMessage', phase: 'final_answer', text: 'repair receipt' },
          ] },
        ] } });
        break;
      }
      reply({ thread: { id: params.threadId, cwd: process.cwd(), model: 'host-model', reasoningEffort: 'xhigh',
      ...(params.includeTurns ? { turns: [{id: turnId, status: 'completed', items: [
        {type: 'agentMessage', phase: 'final_answer', text: '{"ok":true}'}, ...(browser ? [browserItem] : []),
      ]}] } : {}),
      status: {type: scenario === 'unloaded-host' ? 'notLoaded' : 'active'},
      threadSource: proxy && scenario !== 'native-untagged' ? 'codex-workflow-kit' : null,
      originator: proxy || ['live-host','unloaded-host','foreign'].includes(scenario) ? 'codex-tui' : 'codex-workflow-kit' } }); break;
    case 'thread/start':
    case 'thread/resume':
      if (scenario === 'missing-resume') {
        send({ id, error: { message: 'no rollout found for thread id ' + params.threadId } });
        break;
      }
      reply({ thread: { id: threadId, threadSource: scenario === 'native-untagged' ? null : params.threadSource ?? (proxy ? 'codex-workflow-kit' : null) }, cwd: process.cwd(), model: 'second', reasoningEffort: scenario === 'wrong-effort' ? 'low' : 'high',
        runtimeWorkspaceRoots: scenario === 'wider-runtime' ? [process.cwd(), path.dirname(process.cwd())] : [process.cwd()],
        sandbox: { type: scenario === 'wider' ? 'dangerFullAccess' : params.sandbox === 'workspace-write' ? 'workspaceWrite' : 'readOnly',
          writableRoots: scenario === 'wider-write' ? [path.dirname(process.cwd())] : [] },
        approvalsReviewer: scenario === 'wrong-reviewer' ? 'user' : params.approvalsReviewer ?? 'user',
        approvalPolicy: scenario === 'wrong-policy' ? 'never' : params.approvalPolicy ?? 'on-request' });
      break;
    case 'mcpServerStatus/list':
      reply({ data: [{ name: 'external', runtimeStatus: scenario === 'leaky' ? 'ready' : 'disabled',
        tools: scenario === 'leaky' ? { send_mail: {} } : {} }, ...(browser ? [{ name: 'playwright',
        runtimeStatus: scenario === 'native-browser-offline' ? 'failed' : 'notStarted', tools: { browser_snapshot: {} } }] : [])], nextCursor: null });
      break;
    case 'command/exec': {
      if (scenario === 'material-denied') reply({ exitCode: 1, stdout: '', stderr: 'KIT_MATERIAL open EPERM' });
      else {
        const [bin, ...args] = params.command;
        const { status: exitCode, stdout, stderr } = spawnSync(bin, args, { cwd: params.cwd, encoding: 'utf8' });
        reply({ exitCode, stdout, stderr });
      }
      break;
    }
    case 'turn/start':
      if (scenario === 'lost-ack') process.exit(7);
      reply({ turn: { id: turnId } });
      if (browser) {
        notify('item/completed', { item: { type: 'agentMessage', phase: 'commentary', text: 'Inspecting review page.' } });
        if (scenario === 'native-browser-guardian-denied') {
          const review = { reviewId: 'guardian-review', targetItemId: browserItem.id };
          notify('item/autoApprovalReview/started', { ...review, review: { status: 'inProgress' } });
          notify('item/autoApprovalReview/completed', { ...review, review: { status: 'denied', rationale: 'outside scope' } });
          finish();
          break;
        }
        const id = 44;
        notify('item/started', { item: { ...browserItem, status: 'inProgress' } });
        if (['native-browser-standalone', 'native-browser-correlated'].includes(scenario)) {
          send({ id, method: 'mcpServer/elicitation/request', params: { threadId, turnId, serverName: 'playwright',
            mode: 'form', message: 'private approval', requestedSchema: { type: 'object' },
            ...(scenario === 'native-browser-correlated' && { _meta: {
              codex_approval_kind: 'mcp_tool_call', tool_name: 'browser_snapshot', tool_params: {} } }) } });
        } else {
          send({ id, method: 'item/tool/requestUserInput', params: { threadId, turnId, itemId: browserItem.id,
            questions: [{ id: 'mcp_tool_call_approval_' + browserItem.id, question: 'private approval' }] } });
        }
        setTimeout(() => {
          if (scenario === 'native-browser-disconnect') { process.exit(7); }
          notify('serverRequest/resolved', { requestId: id });
          notify('item/completed', { turnId: 'other', item: { ...browserItem, id: 'foreign' } });
          notify('item/completed', { item: { ...browserItem, status: scenario === 'native-browser-failed' ? 'failed' : 'completed' } });
          finish();
        }, 150);
        break;
      }
      if (scenario.startsWith('native-')) {
        const file = scenario === 'native-file';
        const itemId = 'native-item';
        const id = 13;
        const req = { id, method: file ? 'item/fileChange/requestApproval' : 'item/commandExecution/requestApproval',
          params: { threadId, turnId, itemId, ...(file ? {} : { command: 'secret-command', cwd: process.cwd() }) } };
        if (file) notify('item/started', { item: { id: itemId, type: 'fileChange', changes: [{path:'secret-file'}] } });
        if (scenario === 'native-wide') req.params.networkApprovalContext = {host:'secret-host'};
        if (scenario === 'native-permissions') req.method = 'item/permissions/requestApproval';
        if (scenario === 'native-wrong-turn') req.params.turnId = 'stale';
        if (scenario === 'native-foreign') send({ ...req, id:'foreign', params: { ...req.params, threadId:'other' } });
        send(req);
        if (scenario === 'native-replay') send(req);
        if (scenario === 'native-conflict') send({ ...req, params: { ...req.params, command: 'other-command' } });
        notify('serverRequest/resolved', { threadId:'foreign', requestId:id });
        notify('serverRequest/resolved', { turnId:'foreign', requestId:id });
        if (scenario === 'native-writer-disconnect') setTimeout(() => process.exit(7), 85);
        else if (scenario !== 'native-cancel') setTimeout(() => {
          notify('serverRequest/resolved', { requestId: id });
          if (scenario !== 'native-withdraw') notify('item/completed', { item: { id:itemId,
            type:file ? 'fileChange' : 'commandExecution', status:scenario === 'native-deny' ? 'declined' : 'completed' } });
          finish();
        }, 85);
        break;
      }
      if (scenario === 'early-exit') process.exit(7);
      if (scenario === 'quiet-exit') process.exit(0);
      if (scenario === 'no-receipt') {
        notify('turn/completed', { turn: { id: turnId, status: 'completed' } });
        break;
      }
      if (scenario === 'observations') {
        const item = { id: 'c1', type: 'commandExecution', command: 'npm test', exitCode: 3,
          status: 'failed', durationMs: 15, aggregatedOutput: 'private output' };
        notify('item/started', { item });
        notify('item/completed', { item, threadId: 'other' });
        notify('item/completed', { item, turnId: 'other' });
        notify('item/completed', { item });
        notify('item/completed', { item: { id: 's1', type: 'webSearch', query: 'private query' } });
        finish();
        break;
      }
      if (scenario === 'withdraw') {
        const ask = (id, keys) => send({ id, method: 'item/tool/requestUserInput',
          params: { threadId, turnId, itemId: 'shared', questions: keys.map(id => ({ id, question: 'Choose ' + id })) } });
        ask(7, ['first', 'second']);
        ask('7', ['kept']);
        notify('serverRequest/resolved', { threadId: 'foreign', requestId: '7' });
        notify('serverRequest/resolved', { turnId: 'foreign', requestId: '7' });
        setTimeout(() => send({ method: 'serverRequest/resolved', params: { threadId, requestId: 7 } }), 100);
        break;
      }
      if (scenario === 'retry') {
        notify('error', { willRetry: true, error: { message: 'sensitive-connection-details' } });
        notify('item/started', { item: { type: 'commandExecution', command: 'sensitive-command' } });
        notify('item/started', { item: { type: 'fileChange' }, turnId: 'foreign' });
        setTimeout(finish, 120);
        break;
      }
      if (scenario === 'cancel-tree') {
        const script = `const fs = require('node:fs');
          const timer = setInterval(() => {
            if (fs.existsSync('release-child')) { fs.writeFileSync('child-survived', 'yes'); clearInterval(timer); }
          }, 25);
          setTimeout(() => clearInterval(timer), 15000).unref();
          fs.writeFileSync('child-ready', 'yes');`;
        spawn(process.execPath, ['-e', script], { stdio: 'ignore', windowsHide: true }).unref();
        setInterval(() => {}, 1000);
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
    case 'turn/interrupt':
      if (scenario === 'native-cancel') setTimeout(() => {
        appendFileSync(log, '{"fixture":"interrupt-answered"}\n');
        reply({});
      }, 65);
      else reply({});
      break;
    case undefined:
      if (id === 'ask' || id === 'approve') finish();
      if (scenario === 'withdraw' && id === '7') setTimeout(finish, 100);
      break;
    default: send({ id, error: { code: -32601, message: 'unknown method ' + method } });
  }
}
