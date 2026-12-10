import { closeSync, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { commandEvidence, matchesCommand, sameCommandWorkspace, verifyCheckObservations } from './command-evidence.mjs';
import { sessionFile } from './session-record.mjs';

export function startCommandWindow(threadId) {
  try {
    const file = sessionFile(threadId, true);
    if (!file) return null;
    const stat = statSync(file, { bigint: true });
    return { threadId, file, offset: Number(stat.size), inode: String(stat.ino), started: Date.now() };
  } catch { return null; }
}

// Read complete UTF-8 records from the pinned byte range. An oversized or
// malformed record makes the window unavailable rather than hiding a failure.
function* records(fd, start, end) {
  const chunk = Buffer.alloc(64 * 1024);
  let parts = [], length = 0;
  for (let pos = start; pos < end;) {
    const n = readSync(fd, chunk, 0, Math.min(chunk.length, end - pos), pos);
    if (!n) throw Error('journal truncated');
    pos += n;
    let index = 0;
    while (index < n) {
      let next = chunk.subarray(index, n).indexOf(10);
      const complete = next !== -1;
      next = complete ? index + next : n;
      length += next - index;
      if (length > 16 * 1024 * 1024) throw Error('journal record too large');
      parts.push(Buffer.from(chunk.subarray(index, next)));
      if (complete) {
        yield JSON.parse(Buffer.concat(parts, length).toString('utf8'));
        parts = [];
        length = 0;
      }
      index = next + 1;
    }
  }
  if (length) throw Error('incomplete journal record');
}

export function readHostObservations(root, cursor, checks = []) {
  if (!cursor) return null;
  let fd;
  try {
    // An ambiguous resumed segment cannot establish the end of this window.
    const file = sessionFile(cursor.threadId, true);
    if (!file || file !== cursor.file) return null;
    fd = openSync(file, 'r');
    const stat = fstatSync(fd, { bigint: true });
    const size = Number(stat.size);
    if (String(stat.ino) !== cursor.inode || size < cursor.offset) return null;
    const first = records(fd, 0, size).next().value;
    if (first?.type !== 'session_meta' || first.payload?.id !== cursor.threadId ||
        !sameCommandWorkspace(first.payload.cwd, root)) return null;
    const completed = new Map();
    const browserCalls = new Map();
    const end = Date.now();
    for (const { type, payload } of records(fd, cursor.offset, size)) {
      if (type === 'session_meta') return null;
      // Some native journals emit paired legacy MCP events instead of TurnItem.
      // Both records must be in this window and refer to the same tool call.
      if (type === 'event_msg' && payload?.invocation?.server === 'playwright' &&
          /^browser_[a-z0-9_]+$/.test(payload.invocation.tool) && typeof payload.call_id === 'string' &&
          (!payload.thread_id || payload.thread_id === cursor.threadId)) {
        const id = payload.call_id, tool = payload.invocation.tool;
        if (payload.type === 'mcp_tool_call_begin') browserCalls.set(id, tool);
        if (payload.type === 'mcp_tool_call_end' && browserCalls.get(id) === tool) {
          browserCalls.delete(id);
          const ok = payload.result?.Ok;
          completed.set(id, { type: 'playwright', id, tool,
            status: ok && !ok.isError && !ok.is_error ? 'completed' : 'failed',
            receipt: { completedAtMs: end } });
        }
      }
      const item = payload?.item;
      if (type !== 'event_msg' || payload.type !== 'item_completed' ||
          payload.thread_id !== cursor.threadId || !Number.isSafeInteger(payload.started_at_ms) ||
          !Number.isSafeInteger(payload.completed_at_ms) || payload.started_at_ms < cursor.started ||
          payload.completed_at_ms < payload.started_at_ms || payload.completed_at_ms > end ||
          typeof item?.id !== 'string' || !item.id) continue;
      if (item.type === 'McpToolCall' && item.server === 'playwright' && /^browser_[a-z0-9_]+$/.test(item.tool)) {
        completed.set(item.id, { type: 'playwright', id: item.id, tool: item.tool,
          status: item.status === 'completed' && item.result && !item.error && !item.result.isError && !item.result.is_error ? 'completed' : 'failed',
          receipt: { completedAtMs: payload.completed_at_ms } });
        continue;
      }
      if (item.type !== 'CommandExecution' || !sameCommandWorkspace(item.cwd, root) ||
          !Array.isArray(item.command) || !item.command.length || !item.command.every(arg => typeof arg === 'string') ||
          !['completed', 'failed'].includes(item.status) || !Number.isSafeInteger(item.exit_code)) continue;
      const seconds = item.duration?.secs, nanos = item.duration?.nanos;
      const durationMs = Number.isSafeInteger(seconds) && Number.isSafeInteger(nanos) ? seconds * 1000 + nanos / 1e6 : null;
      // The native journal may contain secrets in unrelated commands. Retain
      // only configured check names, exit codes and native receipt metadata.
      const checkNames = checks.filter(check => matchesCommand({ argv: item.command }, check.command)).map(check => check.name);
      completed.set(item.id, { type: 'command', command: checkNames.join('、') || '未配置的命令', checkNames,
        receipt: { id: item.id, threadId: cursor.threadId, startedAtMs: payload.started_at_ms, completedAtMs: payload.completed_at_ms },
        exitCode: item.exit_code, status: item.status, durationMs });
    }
    return [...completed.values()].sort((a, b) => a.receipt.completedAtMs - b.receipt.completedAtMs);
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function closeCommandWindow(root, run) {
  const observed = readHostObservations(root, run.commandWindow, run.projectChecks);
  (run.commandWindows ??= []).push(observed);
  delete run.commandWindow;
}

// Existing deliveries include native host timestamps even when the project did
// not configure named checks. Match only the requested argv, never export the
// transcript or unrelated commands.
export function deliveryRanCommands(root, run, commands) {
  if (run?.executor !== 'host' || (run.answerHostSessionId && run.answerHostSessionId !== run.hostThreadId)) return false;
  const start = Date.parse(run.startedAt), end = Date.parse(run.finishedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  let fd;
  try {
    fd = openSync(sessionFile(run.hostThreadId, true), 'r');
    let next = 0;
    let meta;
    for (const { type, payload } of records(fd, 0, fstatSync(fd).size)) {
      if (type === 'session_meta') {
        if (meta || payload.id !== run.hostThreadId || !sameCommandWorkspace(payload.cwd, root)) return false;
        meta = true;
      }
      const item = payload?.item;
      if (!meta || type !== 'event_msg' || payload.type !== 'item_completed' ||
          payload.thread_id !== run.hostThreadId || item?.type !== 'CommandExecution' ||
          !Number.isSafeInteger(payload.started_at_ms) || !Number.isSafeInteger(payload.completed_at_ms) ||
          payload.started_at_ms < start || payload.completed_at_ms > end || payload.started_at_ms > payload.completed_at_ms ||
          !sameCommandWorkspace(item.cwd, root) || !['completed', 'failed'].includes(item.status) ||
          !Number.isSafeInteger(item.exit_code)) continue;
      if (next < commands.length && matchesCommand({ argv: item.command }, commands[next])) next++;
    }
    return next === commands.length;
  } catch { return false; }
  finally { if (fd !== undefined) closeSync(fd); }
}

// Each request needs a complete sequence from this one writer turn. Keep only
// progress and native IDs in memory; unrelated argv and output stay in the journal.
export function childJournalCommands(root, run, requests) {
  if (!requests.length || !['implement', 'fix'].includes(run?.action) || run.executor === 'host' ||
      run.threadId === run.hostThreadId || typeof run.turnId !== 'string' || !run.turnId) return [];
  let fd;
  try {
    const file = sessionFile(run.threadId, true);
    if (!file) return [];
    fd = openSync(file, 'r');
    const entries = records(fd, 0, fstatSync(fd).size);
    const first = entries.next().value;
    if (first?.type !== 'session_meta' || first.payload?.id !== run.threadId ||
        !sameCommandWorkspace(first.payload.cwd, root)) return [];
    const seen = new Set();
    const progress = requests.map(({ commands }) => ({ commands, next: 0 }));
    for (const { type, payload } of entries) {
      if (type === 'session_meta') return [];
      const item = payload?.item;
      if (type !== 'event_msg' || payload?.type !== 'item_completed' || payload.thread_id !== run.threadId ||
          payload.turn_id !== run.turnId || item?.type !== 'CommandExecution' || !sameCommandWorkspace(item.cwd, root) ||
          typeof item.id !== 'string' || !item.id || seen.has(item.id) ||
          !['completed', 'failed'].includes(item.status) || !Number.isSafeInteger(item.exit_code) ||
          !Array.isArray(item.command) || !item.command.length || !item.command.every(arg => typeof arg === 'string')) continue;
      seen.add(item.id);
      for (const request of progress) {
        if (request.next < request.commands.length && matchesCommand({ argv: item.command }, request.commands[request.next])) {
          request.next++;
        }
      }
    }
    return progress.filter(({ commands, next }) => next > 0 && next === commands.length).map(({ commands }) => commands);
  } catch { return []; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function userAuthorizedVerification(root, host, spec) {
  let fd;
  try {
    fd = openSync(sessionFile(host, true), 'r');
    let active = false, authorized = false, meta = false;
    for (const { type, payload } of records(fd, 0, fstatSync(fd).size)) {
      if (type === 'session_meta') {
        if (meta || payload.id !== host || !sameCommandWorkspace(payload.cwd, root)) return false;
        meta = true;
      }
      if (type !== 'event_msg' || !meta) continue;
      if (payload.type === 'task_started') { active = true; authorized = false; }
      if (['task_complete', 'turn_aborted'].includes(payload.type)) active = false;
      if (!active || payload.type !== 'user_message' || typeof payload.message !== 'string') continue;
      // An explicitly supplied command specification on its own line. Match
      // parsed fields, not a substring in tool output or an assistant message.
      for (const line of payload.message.split(/\r?\n/)) {
        if (!line.startsWith('kit-verify ')) continue;
        try {
          const request = JSON.parse(line.slice('kit-verify '.length));
          if (request.name === spec.name && JSON.stringify(request.commands ?? [request.command]) === JSON.stringify(spec.commands)) authorized = true;
        } catch { /* Other lines do not authorize these arguments. */ }
      }
    }
    return active && authorized;
  } catch { return false; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function hostCommandEvidence(root, run, rows) {
  const windows = [...(run.commandWindows ?? []), readHostObservations(root, run.commandWindow, run.projectChecks)];
  const { summary, log } = commandEvidence(windows.flatMap(window => window ?? []), run.projectChecks);
  const missing = windows.filter(window => !window).length;
  const availability = !summary.total ? 'unavailable' : missing ? 'partial' : 'observed';
  const source = 'host-journal';
  const checks = verifyCheckObservations(summary, rows, !missing);
  const lastGap = windows.lastIndexOf(null);
  const afterGap = new Set(windows.slice(lastGap + 1).flat().flatMap(item => item.checkNames));
  checks.forEach((check, index) => {
    check.command = run.projectChecks[index].command;
    if (!afterGap.has(check.name)) check.verification = 'unverified';
  });
  return {
    log: { runId: run.id, source, ...log },
    summary: { source, availability, ...summary, checks },
  };
}
