import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { distributionId } from './distribution-id.mjs';
import { commands } from './commands.mjs';
import { isDeepStrictEqual } from 'node:util';
import { readSnapshotBackup } from './snapshot-backup.mjs';
import { snapshot, snapshotFingerprint } from './snapshot.mjs';
import { readSnapshot } from './store.mjs';

const skills = '.agents/skills/';
const manifestName = 'kit/manifest.json';
const owners = new Set(commands.map(command => command.command.slice(1)));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const normalizedDigest = text => digest(text.replace(/\r\n/g, '\n'));

// The verifier never copies Kit files. After an install, prove that every
// changed entry belongs to the old/new packages before accepting a new hash.
// All review and run receipts still bind to the actual current workspace.
export function verificationBaselineMatches(root, state, workspaceHash, currentSnapshot) {
  const delivery = state.delivery;
  if (!workspaceHash || !delivery) return false;
  if (workspaceHash === delivery.afterHash) return true;
  if (!root || !delivery.afterFile || delivery.kitFilesChanged?.length) return false;
  try {
    const current = currentSnapshot ?? snapshot(root);
    const saved = readSnapshot(root, state.id, delivery.afterFile, delivery.afterHash);
    if (current.hash !== workspaceHash ||
        snapshotFingerprint({ ...current, entries: saved.entries }) !== saved.hash) return false;
    const oldEntries = new Map(saved.entries.map(entry => [entry.path, entry]));
    const newEntries = new Map(current.entries.map(entry => [entry.path, entry]));
    const changed = [...new Set([...oldEntries.keys(), ...newEntries.keys()])]
      .filter(path => !isDeepStrictEqual(oldEntries.get(path), newEntries.get(path)));
    const manifestPath = skills + manifestName;
    if (!changed.includes(manifestPath) || changed.some(path => !path.startsWith(skills) ||
      !owners.has(path.slice(skills.length).split('/')[0]) || delivery.changedFiles?.includes(path))) return false;

    const oldText = path => readSnapshotBackup(root, state.id, { snapshotFile: delivery.afterFile, path }).content;
    const newText = path => readFileSync(join(root, path), 'utf8');
    if (oldEntries.get(manifestPath)?.type !== 'file' || newEntries.get(manifestPath)?.type !== 'file') return false;
    const installedManifest = newText(manifestPath);
    if (digest(installedManifest) !== newEntries.get(manifestPath).hash) return false;
    const before = JSON.parse(oldText(manifestPath)).files;
    const after = JSON.parse(installedManifest).files;
    const identityName = 'kit/scripts/distribution-id.mjs';
    const { [identityName]: identityHash, ...fileTable } = after;
    if (digest(JSON.stringify(fileTable)) !== distributionId ||
        identityHash !== digest("export const distributionId = '" + distributionId + "';\n")) return false;
    // A partially copied release can have the new manifest and stale scripts.
    for (const name of Object.keys(after)) {
      const entry = newEntries.get(skills + name);
      if (entry?.type !== 'file' || !packageEntry(entry, name, after, newText)) return false;
    }
    const writer = state.runs?.findLast(run => run.id === delivery.id);
    for (const path of changed) {
      if (path === manifestPath) continue;
      const name = path.slice(skills.length), prior = oldEntries.get(path);
      // An older local installation may have had a customized distributed file.
      // Accept its exact bytes only if both ends of the original write recorded them.
      const unchangedInstallation = prior?.type === 'file' && Object.hasOwn(before, name) &&
        writer?.kitFilesBefore?.[name] === prior.hash && delivery.kitFilesChanged?.length === 0;
      if (!unchangedInstallation && !packageEntry(prior, name, before, oldText)) return false;
      if (!Object.hasOwn(after, name) && !packageEntry(newEntries.get(path), name, after, newText)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function packageEntry(entry, name, manifest, readText) {
  if (!entry) return !Object.hasOwn(manifest, name);
  if (entry.type === 'directory') return Object.keys(manifest).some(file => file.startsWith(name + '/'));
  if (entry.type !== 'file' || !Object.hasOwn(manifest, name)) return false;
  // Distribution hashes normalize CRLF. Confirm the raw snapshot, too.
  if (entry.hash === manifest[name]) return true;
  const text = readText(entry.path);
  return digest(text) === entry.hash && normalizedDigest(text) === manifest[name];
}
