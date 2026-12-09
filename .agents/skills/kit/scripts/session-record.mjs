import { createReadStream, readdirSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

export const uuid7 = /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const sessions = () => path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'sessions');
export function sameWorkspace(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !path.isAbsolute(a) || !path.isAbsolute(b)) return false;
  if (path.relative(a, b) === '') return true;
  try { return path.relative(realpathSync.native(a), realpathSync.native(b)) === ''; }
  catch { return false; }
}

function list(dir) {
  try { return readdirSync(dir, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

function matchesThread(filename, id) {
  if (!filename.startsWith('rollout-') || !filename.endsWith('.jsonl')) return false;
  const stem = filename.slice(0, -'.jsonl'.length);
  if (stem.endsWith('-' + id)) return true;
  const split = stem.lastIndexOf('_');
  return stem.slice(0, split).endsWith('-' + id) && uuid7.test(stem.slice(split + 1));
}

// The server's path identifies the current segment, including after a resume.
// Only open a native file under this CODEX_HOME, and verify its payload below.
function checkedPath(file, id) {
  if (!path.isAbsolute(file)) return null;
  const root = realpathSync.native(sessions());
  const resolved = realpathSync.native(file);
  const parts = path.relative(root, resolved).split(path.sep);
  if (parts.length !== 4 || !/^\d{4}$/.test(parts[0]) || !/^\d{2}$/.test(parts[1]) ||
      !/^\d{2}$/.test(parts[2]) || !matchesThread(parts[3], id)) return null;
  return resolved;
}

function recordFile(id, active) {
  const root = sessions(), found = [];
  const created = Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16);
  const first = new Date(created - 86400000).toISOString().slice(0, 10);
  const last = new Date((active ? Math.max(Date.now(), created) : created) + 86400000).toISOString().slice(0, 10);
  // Without a server-selected path, inspect directory entries only. A host can
  // resume on a later date. Multiple candidate segments require a native path.
  function search(dir, prefix, depth) {
    for (const entry of list(dir)) {
      if (depth === 3) {
        if (entry.isFile() && matchesThread(entry.name, id)) found.push(path.join(dir, entry.name));
      } else if (entry.isDirectory() && (depth === 0 ? /^\d{4}$/ : /^\d{2}$/).test(entry.name)) {
        const date = prefix ? prefix + '-' + entry.name : entry.name;
        if (date >= first.slice(0, date.length) && date <= last.slice(0, date.length)) {
          search(path.join(dir, entry.name), date, depth + 1);
        }
      }
      if (found.length > 1) return;
    }
  }
  search(root, '', 0);
  return found.length === 1 ? checkedPath(found[0], id) : null;
}

export function sessionFile(id, active, nativePath) {
  if (!uuid7.test(id ?? '')) return null;
  return nativePath == null ? recordFile(id, active) : checkedPath(nativePath, id);
}

export async function journal(id, active, nativePath) {
  const file = sessionFile(id, active, nativePath);
  if (!file) return null;
  const input = createReadStream(file, { encoding: 'utf8' });
  const lines = createInterface({ input, crlfDelay: Infinity });
  let meta, context, contexts = 0, current;
  try {
    for await (const line of lines) {
      if (!/"type"\s*:\s*"(?:session_meta|turn_context|event_msg)"/u.test(line)) continue;
      const { type, payload } = JSON.parse(line);
      if (type === 'session_meta') {
        if (meta || payload?.id !== id) return null;
        meta = payload;
      }
      if (type === 'turn_context') { context = payload; contexts++; }
      if (type === 'event_msg') {
        if (payload.type === 'task_started') { current = payload.turn_id; if (active) context = null; }
        if (['task_complete', 'turn_aborted'].includes(payload.type) && current === payload.turn_id) current = null;
      }
    }
  } finally { lines.close(); input.destroy(); }
  if (!meta || !context?.turn_id || !sameWorkspace(meta.cwd, context.cwd)) return null;
  if (active ? current !== context.turn_id : contexts !== 1 || meta.source !== 'exec') return null;
  return { meta, context };
}

export async function hostRecord(nativePath) {
  if (process.env.CODEX_KIT_CHILD === '1') return null;
  return journal(process.env.CODEX_THREAD_ID, true, nativePath).catch(() => null);
}

export function checkHostScope(host, cwd, writing) {
  if (!host) {
    throw Error('无法核实当前主会话的文件读写权限，已停止派发。');
  }
  const { context } = host;
  const mode = context.sandbox_policy?.type;
  if (mode === 'danger-full-access' && (!context.file_system_sandbox_policy || context.file_system_sandbox_policy.kind === 'unrestricted')) return;
  const entries = context.file_system_sandbox_policy?.entries;
  if (!['workspace-write', 'read-only'].includes(mode) || context.file_system_sandbox_policy?.kind !== 'restricted' || !Array.isArray(entries) ||
      !entries.some(e => e.path?.type === 'special' && e.path.value?.kind === 'root' && e.access === 'read') ||
      entries.some(e => !['read', 'write'].includes(e.access))) throw Error('无法复现当前主会话的文件读取限制。');
  if (!writing) return;
  const protectedPaths = ['.git', '.agents', '.codex', '.aws'].map(name => path.join(cwd, name));
  if (mode !== 'workspace-write' || !sameWorkspace(context.cwd, cwd) ||
      !entries.some(e => e.access === 'write' && sameWorkspace(e.path?.path, cwd)) ||
      entries.some(e => e.access === 'read' && e.path?.type === 'path' && !protectedPaths.some(p => sameWorkspace(p, e.path.path)))) {
    throw Error('当前主会话未授予子线程可复现的项目写入权限。');
  }
}
