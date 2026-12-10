import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { deliveryRanCommands, userAuthorizedVerification } from './host-commands.mjs';
import { projectChecks } from './named-checks.mjs';
import { snapshot } from './snapshot.mjs';
import { reportHash, Unchanged, updateBoundTask } from './store.mjs';
import { withVerificationSandbox } from './transport.mjs';

const maxBytes = 64 * 1024 * 1024;
const outputLimit = 4096;
const digest = data => createHash('sha256').update(data).digest('hex');
const excluded = /^(?:\.agents|\.codex|\.codex-workflow|\.git|\.aws|\.ssh|\.gnupg|node_modules|\.env(?:\..*)?|\.npmrc|\.pypirc|.*\.(?:pem|key|pfx|p12))$/i;
const eligible = name => !name.split('/').some(part => excluded.test(part));

function specification(input) {
  const commands = input.commands ?? [input.command];
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 200 ||
      (input.commands && input.command) || !Array.isArray(commands) || !commands.length || commands.length > 16 ||
      commands.some(argv => !Array.isArray(argv) || !argv.length || argv.length > 128 ||
        argv.some(arg => typeof arg !== 'string' || !arg || arg.includes('\0') || arg.length > 8192))) throw Error('Invalid verification name or argv.');
  const expectedOutput = input.expectedOutput ?? [];
  if (!Array.isArray(expectedOutput) || expectedOutput.length > commands.length ||
      expectedOutput.some(s => s !== null && (typeof s !== 'string' || s.length > 2048))) throw Error('Invalid expected stdout for verification steps.');
  return { name: input.name, commands, expectedOutput };
}

function currentDelivery(state, id) {
  const delivery = state.delivery;
  if (state.run || !delivery || delivery.id !== id || delivery.cancelled || delivery.planVersion !== state.plan?.version) {
    throw Error('Verification requires the current completed write stage and plan.');
  }
  return delivery;
}

function authorization(root, state, spec, checks, host) {
  const run = state.runs?.findLast(item => item.id === state.delivery.id);
  const matches = check => check.name === spec.name && spec.commands.length === 1 && isDeepStrictEqual(check.command, spec.commands[0]);
  if (checks.some(matches) && run?.projectChecks?.some(matches)) return 'configured';
  if (deliveryRanCommands(root, run, spec.commands)) return 'delivery-journal';
  if (userAuthorizedVerification(root, host, spec)) return 'current-user';
  throw Error('No matching verification authorization for this command. Check the delivery journal, named checks or explicit user request.');
}

// Copy bytes through the stable snapshot reader. Never traverse links or copy
// ignored dependencies or tool/control directories into a new trusted root.
function copyWorkspace(root, cwd, baseline) {
  const entries = baseline.entries.filter(e => eligible(e.path));
  if (entries.length > 20_000 || entries.reduce((n, e) => n + (e.size ?? 0), 0) > maxBytes) throw Error('Verification copy exceeds 20,000 entries or 64 MiB.');
  if (entries.some(e => e.type === 'symlink')) throw Error('Verification copy contains a symbolic link.');
  const files = new Map(entries.filter(e => e.type === 'file').map(e => [e.path, e]));
  for (const e of entries) if (e.type === 'directory') fs.mkdirSync(path.join(cwd, e.path), { mode: 0o700 });
  const captured = snapshot(root, { backup: { maxFileBytes: maxBytes, capture(e, bytes) {
    if (!eligible(e.path)) return;
    const prior = files.get(e.path);
    if (!bytes || !prior || prior.hash !== e.hash || prior.size !== bytes.length) throw Error('Workspace changed while creating the verification copy.');
    fs.writeFileSync(path.join(cwd, e.path), bytes, { flag: 'wx', mode: 0o600 | (e.executable ?? 0) });
    files.delete(e.path);
  }, finish: () => null } });
  if (captured.hash !== baseline.hash || files.size) throw Error('Verification inputs changed while copying.');
  return { files: entries.filter(e => e.type === 'file').length, hash: reportHash(entries),
    omitted: baseline.entries.length - entries.length };
}

function seal(receipt) { return { ...receipt, receiptHash: reportHash(receipt) }; }

// Receipts are historical runs. Also invalidate them when the host runtime,
// command resolution, or environment changes between review passes. External
// services and mutable dependencies require a new execution.
function runtimeHash(commands) {
  const binaries = new Set([process.execPath, ...commands.map(argv => argv[0])]);
  const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(p => path.isAbsolute(p));
  const files = [];
  const suffixes = process.platform === 'win32' ? ['', ...(process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';')] : [''];
  for (const name of binaries) {
    const locations = path.isAbsolute(name) ? [name] : name.includes('/') || name.includes('\\') ? [] : pathDirs.map(p => path.join(p, name));
    for (const location of locations.flatMap(p => suffixes.map(ext => p + ext))) {
      const stat = fs.statSync(location, { throwIfNoEntry: false, bigint: true });
      if (!stat?.isFile()) continue;
      files.push([fs.realpathSync(location), String(stat.ino), String(stat.size), String(stat.mtimeNs), String(stat.ctimeNs)]);
      break;
    }
  }
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !['CODEX_THREAD_ID', 'CODEX_SESSION_ID', 'PWD', 'OLDPWD', 'SHLVL', '_'].includes(name)));
  return reportHash({ platform: process.platform, version: process.version, release: os.release(), files, environment });
}

export function verificationReceipts(state, workspaceHash, checks = []) {
  return (state.verifications ?? []).flatMap(item => {
    if (!item || item.source !== 'isolated-verifier' || item.taskId !== state.id ||
        item.deliveryId !== state.delivery?.id || item.planVersion !== state.plan?.version ||
        item.workspaceHash !== workspaceHash || workspaceHash !== state.delivery?.afterHash) return [];
    if (item.authorization === 'configured' && !checks.some(c => c.name === item.name && isDeepStrictEqual(c.command, item.command))) return [];
    const { receiptHash, ...receipt } = item;
    let reason;
    try {
      if (reportHash(receipt) !== receiptHash || !['passed', 'failed', 'blocked'].includes(item.status)) reason = 'Verification receipt integrity check failed.';
      else if (item.runtimeHash !== runtimeHash(item.commands)) reason = 'Verification environment has changed.';
    } catch { reason = 'Verification environment could not be checked.'; }
    if (!reason) return [item];
    // A previously required check still needs a fresh result. Do not expose
    // stale stdout or silently remove the obligation from the final review.
    return [seal({ source: 'isolated-verifier', taskId: state.id, deliveryId: state.delivery.id, workspaceHash,
      name: item.name, previousReceiptHash: receiptHash, reason, status: 'blocked', exitCode: null })];
  });
}

function stepResult(argv, response, expected) {
  if (!Number.isSafeInteger(response?.exitCode) || typeof response.stdout !== 'string' || typeof response.stderr !== 'string') throw Error('Native command/exec returned no complete command result.');
  const { exitCode, stdout, stderr } = response;
  const excerpt = value => value.length <= outputLimit ? value : value.slice(0, outputLimit / 2) + '\n…\n' + value.slice(-outputLimit / 2);
  return { command: argv, exitCode, stdout: excerpt(stdout), stderr: excerpt(stderr),
    outputHash: reportHash({ stdout, stderr }), truncated: stdout.length > outputLimit || stderr.length > outputLimit,
    expectedMatched: expected == null ? null : canonicalOutput(stdout) === canonicalOutput(expected) };
}

function canonicalOutput(value) { return value.replace(/\r\n/g, '\n').replace(/\n$/, ''); }

function writableSourceSample(root, entries) {
  for (const e of entries.filter(e => e.type === 'file' && eligible(e.path))) {
    const file = path.join(root, e.path);
    if (fs.realpathSync(file) !== file) continue;
    try {
      fs.closeSync(fs.openSync(file, 'r+'));
      return file;
    } catch { /* Read-only file mode cannot establish that the sandbox denied write access. */ }
  }
  throw Error('No writable ordinary source file for the read-only sandbox probe.');
}

export async function verifyCheck(root, id, input, { sandbox = withVerificationSandbox, signal } = {}) {
  const state = updateBoundTask(root, id, s => new Unchanged(s)), spec = specification(input);
  if (input.timeoutMs != null && (!Number.isSafeInteger(input.timeoutMs) || input.timeoutMs < 1 || input.timeoutMs > 2_147_483_647)) throw Error('Invalid verification timeoutMs.');
  const delivery = currentDelivery(state, input.deliveryId);
  const baseline = snapshot(root);
  if (baseline.hash !== delivery.afterHash) throw Error('Delivery workspace has changed before verification.');
  const checks = projectChecks(root);
  const granted = authorization(root, state, spec, checks, process.env.CODEX_THREAD_ID);
  if (input.force !== true) {
    const prior = verificationReceipts(state, baseline.hash, checks).find(item => item.status === 'passed' &&
      item.name === spec.name && isDeepStrictEqual(item.commands, spec.commands) &&
      isDeepStrictEqual(item.expectedOutput, spec.expectedOutput));
    if (prior) return { ...prior, reused: true };
  }
  const receipt = { source: 'isolated-verifier', taskId: id, deliveryId: delivery.id, planVersion: state.plan.version,
    workspaceHash: baseline.hash, ...spec, ...(spec.commands.length === 1 && { command: spec.commands[0] }),
    authorization: granted, runtimeHash: runtimeHash(spec.commands), startedAt: new Date().toISOString(), steps: [], exitCode: null, status: 'blocked' };
  let parent, tempRoot;
  try {
    tempRoot = fs.realpathSync(os.tmpdir());
    const source = fs.realpathSync(root), tempRelative = path.relative(source, tempRoot);
    if (!tempRelative || (!tempRelative.startsWith('..' + path.sep) && tempRelative !== '..' && !path.isAbsolute(tempRelative))) throw Error('Verification needs a temporary root outside the source workspace.');
    parent = fs.mkdtempSync(path.join(tempRoot, 'kit-verification-'));
    const cwd = path.join(parent, 'project');
    fs.mkdirSync(cwd, { mode: 0o700 });
    const sourceProbe = writableSourceSample(source, baseline.entries);
    const probe = path.join(cwd, '.kit-probe-' + randomUUID());
    fs.writeFileSync(probe, '', { flag: 'wx', mode: 0o600 });
    await sandbox(root, cwd, sourceProbe, probe, async (execute, cli, checkNodeTestChildren) => {
      receipt.environment = { cli, platform: process.platform, architecture: process.arch, node: process.version,
        sandboxNetworkAccess: false, writeScope: 'copy-only' };
      fs.unlinkSync(probe);
      receipt.inputs = copyWorkspace(root, cwd, baseline);
      // Default node --test runs files in subprocesses. Probe this known
      // prerequisite separately from application output and assertions.
      if (spec.commands.some(([bin, ...args]) => /^node(?:\.exe)?$/i.test(path.basename(bin)) && args.includes('--test') &&
          !args.some(arg => /^(?:--experimental-test-isolation|--test-isolation)=none$/.test(arg)))) await checkNodeTestChildren();
      for (const [i, argv] of spec.commands.entries()) {
        const step = stepResult(argv, await execute(argv), spec.expectedOutput[i]);
        receipt.steps.push(step);
        receipt.exitCode = step.exitCode;
        if (step.exitCode !== 0 || step.expectedMatched === false) { receipt.status = 'failed'; return; }
      }
      receipt.status = 'passed';
    }, { timeoutMs: input.timeoutMs, signal });
  } catch (error) {
    receipt.status = 'blocked'; receipt.exitCode = null;
    receipt.reason = String(error.message).slice(0, 2000);
  } finally {
    if (parent) {
      try {
        if (path.dirname(parent) !== tempRoot || !path.basename(parent).startsWith('kit-verification-')) throw Error('Unexpected verification cleanup path.');
        fs.rmSync(parent, { recursive: true, force: true });
      } catch (error) {
        receipt.status = 'blocked'; receipt.exitCode = null;
        receipt.reason = 'Verification cleanup failed: ' + String(error.message).slice(0, 2000);
      }
    }
  }
  receipt.finishedAt = new Date().toISOString();
  receipt.output = receipt.steps.map(s => [s.stdout, s.stderr].filter(Boolean).join('\n')).join('\n').slice(0, outputLimit);
  receipt.outputHash = digest(JSON.stringify(receipt.steps.map(s => s.outputHash)));
  return updateBoundTask(root, id, s => {
    currentDelivery(s, delivery.id);
    if (snapshot(root).hash !== baseline.hash) throw Error('Delivery workspace changed during verification.');
    const saved = seal(receipt);
    s.verifications = (s.verifications ?? []).filter(v => v.deliveryId === delivery.id &&
      !(v.name === spec.name && isDeepStrictEqual(v.commands, spec.commands) && isDeepStrictEqual(v.expectedOutput, spec.expectedOutput)));
    s.verifications.push(saved);
    return saved;
  });
}
