import { Duplex } from 'node:stream';
import path from 'node:path';
import WebSocket from './vendor/ws-client.cjs';

// The local Codex CLI opens the OS-protected daemon socket. WebSocket frames
// travel through its anonymous stdio pipes. No TCP port is opened by Kit.
export function daemonChannel(child, receive, fail) {
  const stream = Duplex.from({ readable: child.stdout, writable: child.stdin });
  stream.setNoDelay = stream.setTimeout = () => stream;
  const socket = new WebSocket('ws://localhost/', {
    createConnection: () => stream, perMessageDeflate: false, handshakeTimeout: 3000,
    maxPayload: 16 * 1024 * 1024,
  });
  stream.on('error', fail);
  socket.on('error', fail);
  socket.on('close', () => fail(Error('Native Codex daemon connection closed.')));
  socket.on('message', (bytes, binary) => {
    if (binary) fail(Error('Unexpected binary Codex daemon message.'));
    else receive(bytes.toString('utf8'));
  });
  const ready = new Promise(resolve => socket.once('open', resolve));
  return { ready, send: message => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }, close: () => socket.terminate() };
}

const methods = new Map([
  ['mcpServer/elicitation/request', 'playwright'],
  ['item/commandExecution/requestApproval', 'command'],
  ['item/fileChange/requestApproval', 'file-change'],
]);

export function approvalKind(method, params) {
  // Some CLI versions expose tool approvals through a reserved requestUserInput question.
  // Such a question must never be answered through Kit's business-question channel.
  if (method === 'item/tool/requestUserInput' && params?.questions?.some(q => q.id?.startsWith('mcp_tool_call_approval_'))) return 'playwright';
  return methods.get(method);
}
export const privateApprovalReason = 'This private child has no native human approval client. Use a reachable local Codex daemon for human approvals and reconcile this run before retrying.';

export function describeApproval(kind, params, cwd, item) {
  if (kind === 'playwright') return null; // Only the browser-review stage can service this request.
  if (typeof params.itemId !== 'string' || !params.itemId) return null;
  if (kind === 'command') {
    // Network approvals can unblock multiple operations. Permission-profile
    // grants are distinct from the one-time approval for a displayed command.
    if (params.networkApprovalContext || params.additionalPermissions ||
        !(typeof params.command === 'string' && params.command.trim()) ||
        (params.availableDecisions && (!Array.isArray(params.availableDecisions) || !params.availableDecisions.includes('accept')))) return null;
    const working = params.cwd;
    return typeof working === 'string' && path.isAbsolute(working) && path.relative(cwd, working) === ''
      ? 'Command in project directory' : 'Command (inspect working directory in Codex)';
  }
  if (params.grantRoot || item?.type !== 'fileChange' || !Number.isSafeInteger(item.count) || item.count <= 0) return null;
  return 'File change (' + item.count + ')';
}
