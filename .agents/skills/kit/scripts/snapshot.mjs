import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { configFile, readProjectConfig } from './project-config.mjs';

const fixedDirs = ['/.codex-workflow', '.git'];
const legacyDirs = [...fixedDirs, 'node_modules', '.venv', '__pycache__', '.playwright-mcp'];
const defaultDirs = ['node_modules', '.venv', '__pycache__', '.cache', '.vs', '.next', '.nuxt', '.turbo',
  'coverage', 'test-results', 'playwright-report', '.playwright-mcp', '.pytest_cache', '.mypy_cache', 'TestResults'];
const generated = [
  { directories: ['bin', 'obj'], beside: ['*.csproj', '*.fsproj', '*.vbproj'] },
  { directories: ['target'], beside: ['Cargo.toml', 'pom.xml'] },
];
const fold = value => process.platform === 'win32' ? value.toLowerCase() : value;
const digest = value => createHash('sha256').update(value).digest('hex');
const stamp = stat => [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join('/');

function paths(value, key) {
  if (!Array.isArray(value) || value.some(p => typeof p !== 'string' || !p.trim() || /[\\:*?[\]\x00-\x1f]/u.test(p) ||
      p.split('/').some(part => !part || part === '.' || part === '..'))) {
    throw Error(configFile + ' 中的 snapshot.' + key + ' 需要相对路径或名称数组。使用 / 分隔路径，禁止通配符和 ..。');
  }
  return [...new Set(value)].sort();
}

function configuredPolicy(snapshot = {}) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) ||
      Object.keys(snapshot).some(key => key !== 'excludeDirectories' && key !== 'excludeFiles')) {
    throw Error(configFile + ' 中的 snapshot 应为对象，支持 excludeDirectories 和 excludeFiles。');
  }
  const dirRules = paths(snapshot.excludeDirectories === undefined ? defaultDirs : snapshot.excludeDirectories, 'excludeDirectories');
  return {
    excludeDirs: [...fixedDirs, ...dirRules.filter(rule => !fixedDirs.includes(rule))],
    excludeFiles: paths(snapshot.excludeFiles === undefined ? [] : snapshot.excludeFiles, 'excludeFiles'),
    projectOutputs: snapshot.excludeDirectories === undefined ? structuredClone(generated) : [],
  };
}

// Named checks remain part of the approval even when the project excludes the configuration file.
const checksDigest = config => digest(JSON.stringify(config.checks === undefined ? [] : config.checks));

export function snapshotPolicy(root) {
  return configuredPolicy(readProjectConfig(root).snapshot);
}

export const snapshotRules = () => configuredPolicy().excludeDirs;

export function policyOf(saved) {
  if (!Array.isArray(saved.excludedDirectories)) throw Error('快照缺少排除目录。');
  if (saved.excludedFiles === undefined) {
    if (saved.projectOutputs !== undefined || saved.rulesHash !== undefined || saved.specificProjectOutputs !== undefined || saved.checksHash !== undefined ||
        JSON.stringify(saved.excludedDirectories) !== JSON.stringify(legacyDirs)) throw Error('旧快照的扫描规则无效。');
    return { excludeDirs: saved.excludedDirectories, excludeFiles: [], projectOutputs: [] };
  }
  if (![saved.excludedFiles, saved.projectOutputs, saved.specificProjectOutputs].every(Array.isArray)) throw Error('快照的扫描规则不完整。');
  return { excludeDirs: saved.excludedDirectories, excludeFiles: saved.excludedFiles, projectOutputs: saved.projectOutputs };
}

export function rulesDigest(saved) {
  if (!Object.hasOwn(saved, 'entries') && saved.excludedDirectories === undefined && Array.isArray(saved.excludeDirs)) {
    const { excludeDirs, excludeFiles, projectOutputs } = saved;
    return digest(JSON.stringify({ excludeDirs, excludeFiles, projectOutputs }));
  }
  const policy = policyOf(saved);
  return saved.excludedFiles === undefined ? digest(JSON.stringify(policy.excludeDirs)) : rulesDigest(policy);
}

export function snapshotFingerprint(saved) {
  if (!Array.isArray(saved.entries)) throw Error('快照缺少文件记录。');
  const rulesHash = rulesDigest(saved);
  if (saved.excludedFiles === undefined) return digest(JSON.stringify(saved.entries));
  if (rulesHash !== saved.rulesHash) throw Error('快照的扫描规则指纹无效。');
  if (typeof saved.checksHash !== 'string' || !/^[0-9a-f]{64}$/u.test(saved.checksHash)) throw Error('快照的项目检查配置指纹无效。');
  return digest(JSON.stringify({ rulesHash, checksHash: saved.checksHash, specificProjectOutputs: saved.specificProjectOutputs, entries: saved.entries }));
}

function pathMatches(rule, relative, name) {
  return fold(rule) === fold(rule.includes('/') ? relative : name);
}

function excludedItem(relative, name, directory, policy, specific) {
  // The workflow root and Git metadata (including worktree pointer files) are always outside the scan.
  if (fold(relative) === '.codex-workflow' || fold(name) === '.git') return true;
  if (directory && specific.has(fold(relative))) return true;
  const rules = directory ? policy.excludeDirs : policy.excludeFiles;
  return rules.some(rule => pathMatches(rule, relative, name));
}

export function isSnapshotExcluded(relative, type, policy, saved) {
  const parts = relative.split('/');
  const specific = new Set((saved?.specificProjectOutputs ?? []).map(fold));
  let current = '';
  for (const [i, part] of parts.entries()) {
    current = current ? current + '/' + part : part;
    if (excludedItem(current, part, i < parts.length - 1 || type === 'directory', policy, specific)) return true;
  }
  return false;
}

function hasProducer(names, patterns) {
  return names.some(entry => entry.isFile() && patterns.some(pattern =>
    pattern.startsWith('*.') ? entry.name.toLowerCase().endsWith(pattern.slice(1)) : fold(entry.name) === fold(pattern)));
}

function inventory(root, policy) {
  const files = [];
  const specific = new Set();
  function walk(directory, prefix) {
    const children = fs.readdirSync(directory, { withFileTypes: true });
    const childPath = name => prefix ? prefix + '/' + name : name;
    for (const group of policy.projectOutputs) {
      if (hasProducer(children, group.beside)) {
        for (const name of group.directories) specific.add(fold(childPath(name)));
      }
    }
    for (const name of children.map(entry => entry.name).sort()) {
      const relative = childPath(name);
      const absolute = path.join(directory, name);
      const stat = fs.lstatSync(absolute, { bigint: true });
      if (excludedItem(relative, name, stat.isDirectory(), policy, specific)) continue;
      const type = stat.isSymbolicLink() ? 'symlink' : stat.isDirectory() ? 'directory' : stat.isFile() ? 'file' : null;
      if (!type) throw Error('Cannot snapshot special file: ' + relative);
      files.push({ path: relative, type, stamp: stamp(stat), size: Number(stat.size), executable: Number(stat.mode & 0o111n) });
      if (type === 'directory') walk(absolute, relative);
    }
  }
  walk(root, '');
  return { files, specificProjectOutputs: [...specific].sort() };
}

class UnstableSnapshot extends Error {}

// Between enumeration and open/readlink, a workspace entry can disappear or
// change type. Errors from configuration validation and backup storage are final.
function readWorkspace(action) {
  try { return action(); }
  catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'EISDIR', 'ELOOP', 'EINVAL'].includes(error.code)) throw error;
    throw new UnstableSnapshot('Workspace changed during snapshot: ' + error.message, { cause: error });
  }
}

export function snapshot(root, { backup } = {}) {
  const absoluteRoot = fs.realpathSync(root);
  const config = readProjectConfig(absoluteRoot);
  const policy = configuredPolicy(config.snapshot);
  const checksHash = checksDigest(config);
  function verifyPolicy() {
    const current = readProjectConfig(absoluteRoot);
    if (checksDigest(current) !== checksHash || rulesDigest(configuredPolicy(current.snapshot)) !== rulesDigest(policy)) {
      throw Error('Workspace configuration changed during snapshot; repeat against a stable workspace.');
    }
  }
  try { return capture(absoluteRoot, policy, checksHash, verifyPolicy, backup); }
  catch (error) {
    // Legacy collectors cannot discard partially collected bytes.
    if (!(error instanceof UnstableSnapshot) || (backup && !backup.reset)) throw error;
    verifyPolicy();
    backup?.reset();
    return capture(absoluteRoot, policy, checksHash, verifyPolicy, backup);
  }
}

function capture(absoluteRoot, policy, checksHash, verifyPolicy, backup) {
  const before = readWorkspace(() => inventory(absoluteRoot, policy));
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const entries = before.files.map(item => {
    const entry = { path: item.path, type: item.type };
    const file = path.join(absoluteRoot, item.path);
    if (item.type === 'symlink') {
      entry.target = readWorkspace(() => fs.readlinkSync(file));
      entry.hash = digest(entry.target);
    }
    if (item.type === 'file') {
      const fd = readWorkspace(() => fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)));
      try {
        if (stamp(fs.fstatSync(fd, { bigint: true })) !== item.stamp) throw new UnstableSnapshot('File changed during snapshot: ' + item.path);
        const hash = createHash('sha256');
        const chunks = backup && item.size <= backup.maxFileBytes ? [] : null;
        let count;
        let size = 0;
        while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
          const chunk = buffer.subarray(0, count);
          hash.update(chunk);
          size += count;
          if (chunks && size <= backup.maxFileBytes) chunks.push(Buffer.from(chunk));
        }
        if (size !== item.size) throw new UnstableSnapshot('File changed during snapshot: ' + item.path);
        Object.assign(entry, { hash: hash.digest('hex'), size });
        if (process.platform !== 'win32') entry.executable = item.executable;
        if (backup) backup.capture({ ...entry }, chunks && Buffer.concat(chunks, size));
      } finally {
        fs.closeSync(fd);
      }
    }
    return entry;
  });
  const after = readWorkspace(() => inventory(absoluteRoot, policy));
  verifyPolicy();
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    throw new UnstableSnapshot('Workspace changed during snapshot; repeat against a stable workspace.');
  }
  const saved = { entries, checksHash, excludedDirectories: policy.excludeDirs, excludedFiles: policy.excludeFiles,
    projectOutputs: policy.projectOutputs, specificProjectOutputs: before.specificProjectOutputs, rulesHash: rulesDigest(policy) };
  saved.hash = snapshotFingerprint(saved);
  if (backup) saved.backup = backup.finish();
  return saved;
}
