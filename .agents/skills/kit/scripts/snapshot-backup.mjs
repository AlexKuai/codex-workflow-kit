import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { ensureRuntimeIgnore, readSnapshot, readTask, taskDir } from './store.mjs';
import { snapshot } from './snapshot.mjs';

export const textBackupMaxBytes = 1024 * 1024;
export const newBackupMaxBytes = 32 * 1024 * 1024;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const hashPattern = /^[a-f0-9]{64}$/;
const uuid = '[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}';
const snapshotName = new RegExp('^(?:' + uuid + '\\.before|' + uuid + '-' + uuid + '\\.after)\\.json$');

function textContent(bytes) {
  return isUtf8(bytes) && !bytes.some(byte => byte < 32 && ![9, 10, 12, 13].includes(byte));
}

function objectDirectory(root, id, create = false) {
  const task = taskDir(root, id);
  const folder = path.join(task, 'objects');
  if (create) {
    ensureRuntimeIgnore(path.dirname(path.dirname(task)));
    try { fs.mkdirSync(folder, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const stat = fs.lstatSync(folder, { throwIfNoEntry: false });
  if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) throw Error('Unsafe backup directory: ' + folder);
  return stat ? folder : null;
}

function verifiedObject(folder, hash, size) {
  if (!folder) return null;
  const file = path.join(folder, hash);
  const prior = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!prior) return null;
  if (!prior.isFile() || prior.nlink !== 1n || prior.size !== BigInt(size) || size > textBackupMaxBytes) {
    throw Error('Unsafe or corrupt backup object: ' + hash);
  }
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || opened.dev !== prior.dev || opened.ino !== prior.ino ||
        opened.size !== prior.size) throw Error('Backup object changed: ' + hash);
    const bytes = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const count = fs.readSync(fd, bytes, offset, size - offset, offset);
      if (!count) throw Error('Incomplete backup object: ' + hash);
      offset += count;
    }
    if (fs.fstatSync(fd, { bigint: true }).size !== prior.size || digest(bytes) !== hash || !textContent(bytes)) {
      throw Error('Corrupt backup object: ' + hash);
    }
    return bytes;
  } finally { fs.closeSync(fd); }
}

// Hold at most one snapshot's new text until the stable scan is accepted.
// Permission/model checks and unsuccessful gates can discard the prepared data.
export function prepareTaskSnapshot(root, id) {
  const folder = objectDirectory(root, id);
  const pending = new Map(), existing = new Set(), files = [];
  let newBytes = 0;
  const workspace = snapshot(root, { backup: {
    maxFileBytes: textBackupMaxBytes,
    capture(entry, content) {
      const record = { path: entry.path, hash: entry.hash };
      files.push(record);
      if (entry.size > textBackupMaxBytes) record.reason = 'file-size-limit';
      else if (!textContent(content)) record.reason = 'binary';
      else if (!pending.has(entry.hash) && !existing.has(entry.hash)) {
        if (verifiedObject(folder, entry.hash, entry.size)) existing.add(entry.hash);
        else if (newBytes + entry.size > newBackupMaxBytes) record.reason = 'snapshot-budget';
        else {
          pending.set(entry.hash, content);
          newBytes += entry.size;
        }
      }
    },
    reset() {
      pending.clear();
      existing.clear();
      files.length = 0;
      newBytes = 0;
    },
    finish() { return { newBytes, files }; },
  } });
  return { workspace, publish() {
    if (pending.size) {
      const destination = objectDirectory(root, id, true);
      for (const [hash, bytes] of pending) {
        if (verifiedObject(destination, hash, bytes.length)) {
          workspace.backup.newBytes -= bytes.length;
          continue;
        }
        const file = path.join(destination, hash);
        const temp = path.join(destination, '.tmp-' + randomUUID());
        const fd = fs.openSync(temp, 'wx', 0o600);
        try {
          try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); }
          finally { fs.closeSync(fd); }
          fs.renameSync(temp, file);
        } finally { fs.rmSync(temp, { force: true }); }
      }
      pending.clear();
    }
    return workspace;
  } };
}

function snapshotReferences(state) {
  const refs = new Map();
  function add(record) {
    if (!record) return;
    for (const side of ['before', 'after']) {
      const file = record[side + 'File'], hash = record[side + 'Hash'];
      if (typeof file === 'string' && snapshotName.test(file) && hashPattern.test(hash)) refs.set(file, hash);
    }
  }
  add(state.run);
  add(state.delivery);
  for (const run of (state.runs ?? []).slice().reverse()) {
    add(run.delivery);
    add(run);
  }
  return refs;
}

export function readSnapshotBackup(root, id, { snapshotFile, path: projectPath, hash } = {}) {
  if (typeof projectPath !== 'string' || !projectPath || projectPath.includes('\0') ||
      projectPath.split('/').some(part => !part || part === '.' || part === '..')) throw Error('Invalid backup source path');
  if (snapshotFile !== undefined && (typeof snapshotFile !== 'string' || !snapshotName.test(snapshotFile))) {
    throw Error('Invalid backup snapshot filename');
  }
  if ((!snapshotFile || hash !== undefined) && (typeof hash !== 'string' || !hashPattern.test(hash))) {
    throw Error('Expected a SHA-256 backup hash');
  }
  const refs = snapshotReferences(readTask(root, id));
  if (snapshotFile && !refs.has(snapshotFile)) throw Error('Unknown task snapshot: ' + snapshotFile);
  let reason;
  for (const [file, expected] of refs) {
    if (snapshotFile && file !== snapshotFile) continue;
    const saved = readSnapshot(root, id, file, expected);
    const entry = saved.entries.find(item => item.path === projectPath && item.type === 'file');
    if (!entry || (hash && entry.hash !== hash)) continue;
    const record = saved.backup?.files?.find(item => item.path === projectPath && item.hash === entry.hash);
    if (!record || record.reason) { reason = record?.reason ?? 'fingerprint-only'; continue; }
    if (!hashPattern.test(entry.hash) || !Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > textBackupMaxBytes) {
      throw Error('Invalid backup snapshot entry');
    }
    const bytes = verifiedObject(objectDirectory(root, id), entry.hash, entry.size);
    if (!bytes) throw Error('Missing backup object: ' + entry.hash);
    return { snapshotFile: file, path: projectPath, hash: entry.hash, content: bytes.toString('utf8') };
  }
  throw Error('No text backup for ' + projectPath + (reason ? ' (' + reason + ')' : ' at the requested version'));
}
