import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const excluded = new Set(['.kn', '.git', '.playwright-mcp', 'node_modules', '.venv', '__pycache__']);
const included = name => !name.split('/').some(part => excluded.has(part));

// Refuse a partial view of a Git project. A missing Git binary in a plain
// directory still permits a full ordinary-file scan.
function namesIn(root) {
  const probe = spawnSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root, encoding: 'utf8', windowsHide: true });
  if (probe.status === 0 && probe.stdout.trim() === 'true') {
    const list = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '.'],
      { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    if (list.status !== 0 || list.error) throw Error('Git 文件清单读取失败。');
    return [...new Set(list.stdout.split('\0').filter(name => name && included(name)))].sort();
  }
  for (let dir = root; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, '.git'))) throw Error('检测到 Git 工作区，但 Git 无法读取仓库状态。');
    if (path.dirname(dir) === dir) break;
  }
  const files = [];
  function visit(dir) {
    for (const item of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const name = dir ? dir + '/' + item.name : item.name;
      if (!included(name)) continue;
      if (item.isDirectory()) visit(name);
      else files.push(name);
    }
  }
  visit('');
  return files.sort();
}

export function snapshot(root) {
  const files = Object.create(null);
  const buffer = Buffer.allocUnsafe(128 * 1024);
  for (const name of namesIn(root)) {
    const file = path.join(root, name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) continue; // deleted tracked file
    if (stat.isSymbolicLink()) { files[name] = 'link:' + digest(fs.readlinkSync(file)); continue; }
    if (stat.isDirectory()) throw Error('请在子项目内单独验收嵌套仓库：' + name);
    if (!stat.isFile()) throw Error('无法核对特殊文件：' + name);
    const hash = createHash('sha256');
    const fd = fs.openSync(file, 'r');
    try {
      let length;
      while ((length = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, length));
      const end = fs.fstatSync(fd);
      if (stat.size !== end.size || stat.mtimeMs !== end.mtimeMs || stat.ino !== end.ino) throw Error('文件在读取期间变化：' + name);
    } finally { fs.closeSync(fd); }
    files[name] = (stat.mode & 0o111 ? 'x:' : 'f:') + hash.digest('hex');
  }
  return { hash: digest(JSON.stringify(files)), files };
}

function directory(name) {
  try { fs.mkdirSync(name, { mode: 0o700 }); }
  catch (err) { if (err.code !== 'EEXIST') throw err; }
  if (!fs.lstatSync(name).isDirectory()) throw Error('KN 存储路径必须是普通目录。');
}
function plainJSON(file) {
  if (!fs.lstatSync(file).isFile()) throw Error('KN 记录必须是普通文件。');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// Publish only complete files. Hard linking into the next unused revision is
// an atomic compare-and-swap, including between two different Codex sessions.
// A terminated process leaves at most an unreferenced object, never a lock.
function publish(file, bytes) {
  const staging = path.join(path.dirname(file), '.pending-' + randomUUID());
  fs.writeFileSync(staging, bytes, { flag: 'wx', mode: 0o600 });
  try { fs.linkSync(staging, file); return true; }
  catch (err) { if (err.code === 'EEXIST') return false; throw err; }
  finally { fs.unlinkSync(staging); }
}

export class Project {
  constructor(root) {
    this.dir = path.join(root, '.kn');
    directory(this.dir);
    for (const sub of ['indexes','objects','input']) directory(path.join(this.dir, sub));
    const revisions = fs.readdirSync(path.join(this.dir, 'indexes')).filter(n => /^\d{12}\.json$/.test(n)).sort();
    const last = revisions.at(-1);
    this.revision = last ? Number(last.slice(0, 12)) : 0;
    this.index = last ? plainJSON(path.join(this.dir, 'indexes', last)) : { schema: 1, tasks: {}, bindings: {} };
    this.originalIndex = JSON.stringify(this.index);
    if (this.index.schema !== 1) throw Error('不支持的 KN 状态格式。');
  }

  read(id) {
    const item = Object.hasOwn(this.index.tasks,id) && this.index.tasks[id];
    if (!item || !/^[a-f0-9]{64}$/.test(item.hash)) throw Error('找不到指定的 KN 任务。');
    return plainJSON(path.join(this.dir,'objects',item.hash + '.json'));
  }

  commit(task, owner) {
    if (task) {
      const bytes = JSON.stringify(task);
      const hash = digest(bytes);
      if (this.index.tasks[task.id]?.hash !== hash) publish(path.join(this.dir, 'objects', hash + '.json'), bytes);
      this.index.tasks[task.id] = { hash, title: task.requirement.slice(0,120), owner };
    }
    const updated = JSON.stringify(this.index);
    if (updated === this.originalIndex) return;
    const rev = String(this.revision + 1).padStart(12,'0') + '.json';
    if (!publish(path.join(this.dir, 'indexes', rev), updated)) {
      throw Error('另一个 KN 操作已先保存。请读取最新状态，再用原提交凭据重试。');
    }
  }
}
