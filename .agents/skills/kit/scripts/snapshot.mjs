import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

// Only generated dependency, VCS and workflow data is omitted. Project files
// are inventoried even when untracked or ignored by Git.
const excludedDirectories = ['.git', 'node_modules', '.venv', '__pycache__', '.playwright-mcp'];
export const snapshotRules = () => ['/.codex-workflow', ...excludedDirectories];
const fold = value => process.platform === 'win32' ? value.toLowerCase() : value;
const digest = value => createHash('sha256').update(value).digest('hex');
const stamp = stat => [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join('/');

function inventory(root) {
  const files = [];
  function walk(directory, prefix) {
    for (const name of fs.readdirSync(directory).sort()) {
      if (!prefix && fold(name) === '.codex-workflow') continue;
      const absolute = path.join(directory, name);
      const relative = prefix ? prefix + '/' + name : name;
      const stat = fs.lstatSync(absolute, { bigint: true });
      if (excludedDirectories.includes(fold(name)) && (stat.isDirectory() || fold(name) === '.git')) continue;
      const type = stat.isSymbolicLink() ? 'symlink' : stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : null;
      if (!type) throw Error('Cannot snapshot special file: ' + relative);
      files.push({ path: relative, type, stamp: stamp(stat), executable: Number(stat.mode & 0o111n) });
      if (type === 'directory') walk(absolute, relative);
    }
  }
  walk(root, '');
  return files;
}

export function snapshot(root) {
  const absoluteRoot = fs.realpathSync(root);
  const before = inventory(absoluteRoot);
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const entries = before.map(item => {
    const entry = { path: item.path, type: item.type };
    const file = path.join(absoluteRoot, item.path);
    if (item.type === 'symlink') {
      entry.target = fs.readlinkSync(file);
      entry.hash = digest(entry.target);
    }
    if (item.type === 'file') {
      const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      try {
        if (stamp(fs.fstatSync(fd, { bigint: true })) !== item.stamp) throw Error('File changed during snapshot: ' + item.path);
        const hash = createHash('sha256');
        let count;
        let size = 0;
        while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
          hash.update(buffer.subarray(0, count));
          size += count;
        }
        Object.assign(entry, { hash: hash.digest('hex'), size });
        if (process.platform !== 'win32') entry.executable = item.executable;
      } finally {
        fs.closeSync(fd);
      }
    }
    return entry;
  });
  if (JSON.stringify(before) !== JSON.stringify(inventory(absoluteRoot))) {
    throw Error('Workspace changed during snapshot; repeat against a stable workspace.');
  }
  return { hash: digest(JSON.stringify(entries)), entries, excludedDirectories: snapshotRules() };
}
