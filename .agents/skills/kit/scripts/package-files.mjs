import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { commands } from './commands.mjs';

// Only the skill directories distributed by this Kit belong to the installation.
const owners = commands.map(command => command.command.slice(1));

function fileDigest(file, buffer) {
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    if (!fstatSync(fd).isFile()) throw Error('安装文件类型已变化：' + file);
    const hash = createHash('sha256');
    let count;
    while ((count = readSync(fd, buffer, 0, buffer.length)) > 0) hash.update(buffer.subarray(0, count));
    return hash.digest('hex');
  } finally { closeSync(fd); }
}

export function installedFiles(root, { fingerprint = false } = {}) {
  const skills = join(root, '.agents', 'skills');
  const files = {};
  const buffer = fingerprint ? Buffer.allocUnsafe(64 * 1024) : null;
  function visit(name, entry) {
    const file = join(skills, name);
    if (entry.isDirectory()) {
      for (const child of readdirSync(file, { withFileTypes: true })) visit(name + '/' + child.name, child);
    } else if (entry.isFile()) {
      files[name] = fingerprint ? fileDigest(file, buffer) : true;
    } else {
      files[name] = entry.isSymbolicLink() ? 'link:' + readlinkSync(file) : 'special';
    }
  }
  for (const owner of owners) {
    const stat = lstatSync(join(skills, owner), { throwIfNoEntry: false });
    if (stat) visit(owner, stat);
  }
  return files;
}

export function installationChanges(root, before) {
  if (!before) return null; // Runs started by older installations have no baseline.
  const after = installedFiles(root, { fingerprint: true });
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(name => before[name] !== after[name]).sort();
}
