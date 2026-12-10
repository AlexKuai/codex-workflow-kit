import { closeSync, fstatSync, openSync, readdirSync, readSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const recordLimit = 16 * 1024 * 1024;
const windowLimit = 64 * 1024 * 1024;

function journal(thread) {
  if (!uuid.test(thread)) return null;
  const sessions = path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions');
  const created = parseInt(thread.replaceAll('-', '').slice(0, 12), 16);
  const first = new Date(created - 86400000).toISOString().slice(0, 10);
  const found = [];
  function visit(dir, date, depth) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (depth === 3) {
        const stem = entry.name.slice(0, -6);
        const [base, segment, tail] = stem.split('_');
        if (entry.isFile() && entry.name.startsWith('rollout-') && entry.name.endsWith('.jsonl') &&
            base.endsWith('-' + thread) && !tail && (!segment || uuid.test(segment))) found.push(path.join(dir, entry.name));
      } else if (entry.isDirectory() && (depth === 0 ? /^\d{4}$/ : /^\d{2}$/).test(entry.name)) {
        const candidate = date ? date + '-' + entry.name : entry.name;
        if (candidate >= first.slice(0, candidate.length)) visit(path.join(dir, entry.name), candidate, depth + 1);
      }
      if (found.length > 1) return;
    }
  }
  visit(sessions, '', 0);
  return found.length === 1 ? found[0] : null;
}

// Read only complete native records. Never expose tool arguments, output, or unrelated session text.
function* records(fd, start, end) {
  const chunk = Buffer.allocUnsafe(64 * 1024);
  let parts = [], length = 0;
  for (let pos = start; pos < end;) {
    const n = readSync(fd, chunk, 0, Math.min(chunk.length, end - pos), pos);
    if (!n) throw Error('truncated journal');
    pos += n;
    const bytes = chunk.subarray(0, n);
    for (let begin = 0; begin < n;) {
      const newline = bytes.indexOf(10, begin);
      const finish = newline < 0 ? n : newline;
      length += finish - begin;
      if (length > recordLimit) throw Error('oversized journal record');
      parts.push(Buffer.from(bytes.subarray(begin, finish)));
      if (newline >= 0) {
        yield JSON.parse(Buffer.concat(parts, length).toString('utf8'));
        parts = [];
        length = 0;
      }
      begin = finish + 1;
    }
  }
  if (length) throw Error('partial journal record');
}

function hasHeader(fd, size, thread) {
  const event = records(fd, 0, size).next().value;
  return event?.type === 'session_meta' && event.payload?.id === thread;
}

export function startBrowserWindow(root, thread) {
  let fd;
  try {
    const file = journal(thread);
    if (!file) return null;
    fd = openSync(file, 'r');
    const stat = fstatSync(fd, { bigint: true }), size = Number(stat.size);
    if (!hasHeader(fd, size, thread)) return null;
    return { root: path.resolve(root), thread, file, offset: size, inode: String(stat.ino), started: Date.now() };
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

export function browserObservations(root, cursor) {
  let fd;
  try {
    if (!cursor || cursor.root !== path.resolve(root) || journal(cursor.thread) !== cursor.file) return null;
    fd = openSync(cursor.file, 'r');
    const stat = fstatSync(fd, { bigint: true }), size = Number(stat.size);
    if (String(stat.ino) !== cursor.inode || !Number.isSafeInteger(cursor.offset) || cursor.offset <= 0 ||
        size < cursor.offset || size - cursor.offset > windowLimit || !hasHeader(fd, size, cursor.thread)) return null;
    const results = new Map(), begun = new Map(), end = Date.now();
    for (const { type, payload } of records(fd, cursor.offset, size)) {
      if (type === 'session_meta') return null;
      if (type !== 'event_msg' || !payload || (payload.thread_id && payload.thread_id !== cursor.thread)) continue;
      const item = payload.item;
      if (payload.type === 'item_completed' && payload.thread_id === cursor.thread && item?.type === 'McpToolCall' &&
          item.server === 'playwright' && /^browser_[a-z0-9_]+$/.test(item.tool) && typeof item.id === 'string' &&
          Number.isSafeInteger(payload.started_at_ms) && Number.isSafeInteger(payload.completed_at_ms) &&
          payload.started_at_ms >= cursor.started && payload.completed_at_ms >= payload.started_at_ms && payload.completed_at_ms <= end) {
        const ok = item.status === 'completed' && item.result && !item.error && !item.result.isError && !item.result.is_error;
        results.set(item.id, { id: item.id, tool: item.tool, type: 'playwright', status: ok ? 'completed' : 'failed' });
      }
      if (payload.invocation?.server === 'playwright' && /^browser_[a-z0-9_]+$/.test(payload.invocation.tool) &&
          typeof payload.call_id === 'string') {
        const tool = payload.invocation.tool, id = payload.call_id;
        if (payload.type === 'mcp_tool_call_begin') begun.set(id, tool);
        if (payload.type === 'mcp_tool_call_end' && begun.get(id) === tool) {
          const ok = payload.result?.Ok;
          results.set(id, { id, tool, type: 'playwright', status: ok && !ok.isError && !ok.is_error ? 'completed' : 'failed' });
          begun.delete(id);
        }
      }
    }
    return [...results.values()];
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}
