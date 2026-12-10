import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { installationChanges } from './package-files.mjs';
import { closeCommandWindow, startCommandWindow } from './host-commands.mjs';
import { compareCheckEvidence, namedCheckStatus, projectChecksView } from './named-checks.mjs';
import { hostname } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { rulesDigest, snapshot, snapshotFingerprint, snapshotPolicy } from './snapshot.mjs';
import { editBody, draftCredentials, matchesDraft, savePayload, confirmReplay } from './plan-drafts.mjs';
import { validateContract, renderPlan } from './goal-contract.mjs';
import { mergeCopyChecks } from './copy-requirements.mjs';
import { editablePlanBody, mergePlanDecisions, renderPlanDecisions, assessReviewCarry, planLineDelta, planReportStatus, repeatedPlanDisputes } from './plan-decisions.mjs';
import { expectedCoverage, saveCoverage, coverageMarkdown, scanScope } from './coverage.mjs';
import { action, formatNextMessage } from './next-actions.mjs';
import { reviewCheckSections } from './result-review.mjs';
import { addQuestions, promptDecisions } from './questions.mjs';
import { parsePlanReceipt } from './plan-receipt.mjs';
import { validatePlanReceipt } from './plan-review-schema.mjs';
import { verifyReviewMaterials } from './review-materials.mjs';
import { renderQuestionHistory } from './question-history.mjs';
export { snapshot };
export { snapshotRules } from './snapshot.mjs';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const digest = value => createHash('sha256').update(value).digest('hex');
const now = () => new Date().toISOString();
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));
const requiredText = (value, field) => {
  if (typeof value !== 'string' || !value.trim()) throw Error('Missing ' + field);
  return value;
};

export function ensureRuntimeIgnore(runtimeDir) {
  try {
    fs.writeFileSync(path.join(runtimeDir, '.gitignore'), '*\n', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}

function directory(root, parts, create = false) {
  let current = fs.realpathSync(root);
  for (const part of parts) {
    current = path.join(current, part);
    if (create) {
      try { fs.mkdirSync(current, { mode: 0o700 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Unsafe workflow directory: ' + current);
    if (create && part === '.codex-workflow') ensureRuntimeIgnore(current);
  }
  return current;
}

const shortName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const windowsDevice = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/;

function validTaskId(id) {
  return typeof id === 'string' && id.length <= 64 && shortName.test(id) && !windowsDevice.test(id);
}

function taskName(suggestedTask, title, requirement) {
  // Older callers may only have supplied an English title or requirement.
  const fromText = text => text?.toLowerCase().match(/[a-z0-9]+/g)?.join('-').slice(0, 64).replace(/-$/, '');
  const name = suggestedTask === undefined ? fromText(title) || fromText(requirement) : suggestedTask;
  if (!validTaskId(name) || uuid.test(name)) throw Error('Provide suggestedTask as a short English task name using lowercase letters, digits and hyphens (max 64); avoid reserved device names and UUIDs.');
  return name;
}

function checkedUuid(id) {
  if (typeof id !== 'string' || !uuid.test(id)) throw Error('Invalid workflow UUID');
  return id;
}

export function taskDir(root, id) {
  if (!validTaskId(id)) throw Error('Invalid task ID');
  return directory(root, ['.codex-workflow', 'tasks', id]);
}

function retryBusy(operation, file, timeoutMs, action) {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    try { return action(); }
    catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        const message = 'Cannot ' + operation + ' ' + file + ' (' + error.code + '). Release the file or check permissions, then retry.';
        throw Object.assign(Error(message, { cause: error }), { code: error.code });
      }
      Atomics.wait(sleepBuffer, 0, 0, Math.min(25, remaining));
    }
  }
}

function readFile(file, encoding = 'utf8') {
  return retryBusy('read', file, 1500, () => readVerifiedFile(file, encoding));
}

function readVerifiedFile(file, encoding) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const prior = fs.lstatSync(file, { bigint: true });
    // An atomic replacement may unlink this inode while lstat is collecting its metadata.
    if (prior.isFile() && prior.nlink === 0n) continue;
    if (!prior.isFile() || prior.nlink !== 1n) throw Error('Unsafe workflow file: ' + file);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const opened = fs.fstatSync(fd, { bigint: true });
      if (opened.isFile() && opened.dev === prior.dev && opened.ino === prior.ino) return fs.readFileSync(fd, encoding);
      // Another writer may have published a complete replacement between
      // lstat and open. Validate the new directory entry before reading it.
    } finally { fs.closeSync(fd); }
  }
  throw Error('Workflow file changed repeatedly while opening: ' + file);
}

function renamePublished(source, target) {
  retryBusy('publish', target, 5000, () => fs.renameSync(source, target));
}

function atomicWrite(file, content) {
  const temp = path.join(path.dirname(file), '.tmp-' + randomUUID());
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, content);
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    renamePublished(temp, file);
  } finally { fs.rmSync(temp, { force: true }); }
}
const writeJson = (file, value) => atomicWrite(file, JSON.stringify(value, null, 2) + '\n');

export function sessionId(explicit) {
  const session = explicit ?? process.env.CODEX_THREAD_ID;
  return typeof session === 'string' && session.trim() ? session.trim() : null;
}

function sessionKey(session) {
  const identity = requiredText(sessionId(session), 'CODEX_THREAD_ID or explicit session identity');
  // Older versions shared this name across all unidentified terminals.
  return (identity === 'default' ? 'explicit-' : '') + digest(identity);
}

function readBinding(file) {
  let raw;
  try { raw = readFile(file); }
  catch (error) {
    if (error.code === 'ENOENT') return { id: null, requests: {} };
    throw error;
  }
  const binding = JSON.parse(raw);
  if (binding.id !== null && !validTaskId(binding.id)) throw Error('Invalid task ID');
  binding.requests ??= {};
  return binding;
}

function changeBinding(root, session, operation) {
  const key = sessionKey(session);
  const folder = directory(root, ['.codex-workflow', 'sessions'], true);
  const lockDir = directory(root, ['.codex-workflow', 'sessions', key], true);
  const file = path.join(folder, key + '.json');
  return locked(lockDir, key, () => operation(readBinding(file), file));
}

function conciseTitle(title, requirement) {
  const line = (title?.trim() || requirement).trim().replace(/\s+/gu, ' ');
  const characters = [...line];
  return characters.length <= 48 ? line : characters.slice(0, 47).join('') + '…';
}

function publishTask(root, id, requirement, { planning, title, creationKey } = {}) {
  const parent = directory(root, ['.codex-workflow', 'tasks'], true);
  const draft = planning ? { phase: 'plan', taskId: id, draftId: randomUUID(), draftRevision: 0, baseVersion: 0, focus: requirement } : null;
  const state = {
    id, revision: 0, createdAt: now(), requirement, title: conciseTitle(title, requirement), supplements: [], creationKey,
    model: null, plan: null, planReview: null,
    delivery: null, resultReview: null, run: null, draft, questions: [], plans: [], reviews: [], reviewTickets: {},
  };
  const staging = path.join(path.dirname(parent), '.new-' + randomUUID());
  fs.mkdirSync(staging, { mode: 0o700 });
  try {
    if (draft) {
      const drafts = directory(staging, ['plan-drafts'], true);
      atomicWrite(path.join(drafts, draft.draftId + '.md'), '');
    }
    writeJson(path.join(staging, 'state.json'), state);
    renamePublished(staging, path.join(parent, id));
  } catch (error) {
    fs.rmSync(path.join(staging, 'state.json'), { force: true });
    if (draft) {
      fs.rmSync(path.join(staging, 'plan-drafts', draft.draftId + '.md'), { force: true });
      try { fs.rmdirSync(path.join(staging, 'plan-drafts')); } catch (cleanup) { if (cleanup.code !== 'ENOENT') throw cleanup; }
    }
    fs.rmdirSync(staging);
    throw error;
  }
}

// Publishing the complete task directory assigns the name. A replay can find
// that publication even if the process died before saving the session binding.
function publishNamedTask(root, base, requirement, options) {
  const parent = directory(root, ['.codex-workflow', 'tasks'], true);
  const allocation = directory(root, ['.codex-workflow', 'task-creation'], true);
  return locked(allocation, 'task-creation', () => {
    for (let number = 1; ; number++) {
      const suffix = number === 1 ? '' : '-' + number;
      const id = base.slice(0, 64 - suffix.length).replace(/-$/, '') + suffix;
      const entry = fs.lstatSync(path.join(parent, id), { throwIfNoEntry: false });
      if (!entry) {
        publishTask(root, id, requirement, options);
        return id;
      }
      if (options.creationKey && entry.isDirectory() && !entry.isSymbolicLink()) {
        const stateFile = path.join(parent, id, 'state.json');
        if (fs.existsSync(stateFile) && readTask(root, id).creationKey === options.creationKey) return id;
      }
    }
  });
}

function select(binding, id) {
  binding.id = id;
  binding.selection = randomUUID();
}

function checkSwitch(root, binding, nextId, session) {
  if (!binding.id || binding.id === nextId) return;
  const { run } = readTask(root, binding.id);
  if (run && ['running', 'waiting'].includes(run.status) &&
      (run.answerHostSessionId ?? run.hostThreadId) === sessionId(session)) {
    throw Error('当前会话仍负责活动运行 ' + run.id + '。先等待、取消或由其他会话接管，再切换任务。');
  }
}

export function createTask(root, requirement, session, options = {}) {
  requiredText(requirement, 'task requirement');
  return changeBinding(root, session, (binding, file) => {
    checkSwitch(root, binding, null, session);
    const base = taskName(options.suggestedTask, options.title, requirement);
    const id = publishNamedTask(root, base, requirement, options);
    select(binding, id);
    writeJson(file, binding);
    return id;
  });
}

export function createPlanningTask(root, requirement, { requestId, title, suggestedTask } = {}, session) {
  requiredText(requirement, 'task requirement');
  const key = digest(requiredText(requestId, 'creation request ID'));
  const requirementHash = digest(requirement);
  return changeBinding(root, session, (binding, file) => {
    let request = binding.requests[key];
    const creationReplay = !!request;
    if (!request?.complete && (!request || (binding.selection ?? null) === request.selection)) {
      checkSwitch(root, binding, request?.id, session);
    }
    if (!request) {
      request = { suggestedTask: taskName(suggestedTask, title, requirement), requirementHash,
        title: conciseTitle(title, requirement), selection: binding.selection ?? null, complete: false };
      binding.requests[key] = request;
      // Record the original name and selection before attempting publication.
      writeJson(file, binding);
    }
    if (request.requirementHash !== requirementHash) throw Error('Creation request ID already belongs to a different requirement');
    // Old UUID requests used the request hash alone. Read their saved IDs in place.
    const creationKey = request.suggestedTask === undefined ? key : sessionKey(session) + '/' + key;
    const options = { planning: true, title: request.title, creationKey };
    if (request.id === undefined && !request.complete) {
      const base = taskName(request.suggestedTask, request.title, requirement);
      request.id = publishNamedTask(root, base, requirement, options);
    } else {
      let existing;
      try { existing = readTask(root, request.id); }
      catch (error) {
        if (error.code !== 'ENOENT' || request.complete || !uuid.test(request.id)) throw error;
        publishTask(root, request.id, requirement, options);
      }
      if (existing && existing.creationKey !== creationKey) throw Error('Creation request does not match the published task');
      if (isPlanDraft(existing?.draft) && !existing.draft.draftId) openPlanDraft(root, request.id);
    }
    const id = request.id;
    if (!request.complete) {
      if ((binding.selection ?? null) === request.selection) select(binding, id);
      request.complete = true;
      writeJson(file, binding);
    }
    return { id, creationReplay, boundTaskId: binding.id };
  });
}

export function readTask(root, id) {
  const dir = taskDir(root, id);
  const state = JSON.parse(readFile(path.join(dir, 'state.json')));
  if (state.id !== id || !Number.isSafeInteger(state.revision) || state.revision < 0) throw Error('Invalid workflow task state');
  // Derive a stable credential for an existing planning draft on first access.
  // The next mutation persists it along with the original notes and answers.
  if (isPlanDraft(state.draft)) {
    state.draft.taskId ??= id;
    state.draft.draftRevision ??= state.revision;
    state.draft.baseVersion ??= state.plan?.version ?? 0;
  }
  if (isPlanDraft(state.draft) && state.draft.draftId) {
    // Recompute the public path when a project is moved. Never accept a path
    // from a checkpoint or save request.
    state.draft.draftFile = draftFile(dir, state.draft.draftId);
  }
  return state;
}

export function useTask(root, id, session) {
  return changeBinding(root, session, (binding, file) => {
    readTask(root, id);
    checkSwitch(root, binding, id, session);
    select(binding, id);
    writeJson(file, binding);
    return id;
  });
}

export function claimRunSession(root, id, runId, session) {
  const host = requiredText(sessionId(session), 'host session');
  return changeBinding(root, host, binding => {
    if (binding.id !== id) throw Error('先绑定需要接管的任务');
    return updateTask(root, id, state => {
      if (!runId || state.run?.id !== runId) throw Error('运行已变化，请重新查看状态');
      if ((state.run.answerHostSessionId ?? state.run.hostThreadId) === host) return new Unchanged(state.run);
      if (state.run.executor === 'host') {
        closeCommandWindow(root, state.run);
        state.run.commandWindow = startCommandWindow(host);
        state.run.authorHostIds = [...new Set([...(state.run.authorHostIds ?? [state.run.hostThreadId]), host])];
      }
      state.run.answerHostSessionId = host;
      return state.run;
    });
  });
}

export function updateBoundTask(root, id, mutate) {
  const host = requiredText(sessionId(), 'host session');
  return changeBinding(root, host, binding => {
    if (binding.id !== id) throw Error('请先在当前主会话绑定任务。');
    return updateTask(root, id, state => mutate(state, host));
  });
}

export function activeTask(root, session) {
  if (!sessionId(session)) return null;
  let binding;
  try {
    const dir = directory(root, ['.codex-workflow', 'sessions']);
    binding = readBinding(path.join(dir, sessionKey(session) + '.json'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const { id } = binding;
  if (!id) return null;
  readTask(root, id);
  return id;
}

// An owner publishes a fully populated directory by rename. A retired lock
// remains in place: another recoverer can never unlink a successor's lock.
function currentLock(dir) {
  let slot = path.join(dir, 'state.lock');
  const seen = new Set();
  for (;;) {
    let owner;
    try {
      const st = fs.lstatSync(slot);
      if (!st.isDirectory() || st.isSymbolicLink()) throw Error('Invalid state lock: ' + slot);
      owner = JSON.parse(readFile(path.join(slot, 'owner.json')));
    } catch (error) {
      if (error.code === 'ENOENT') {
        // Only a missing directory is free. An existing slot may contain an
        // incomplete owner record, or have just been claimed by a successor.
        return { slot, owner: null, occupied: !!fs.lstatSync(slot, { throwIfNoEntry: false }) };
      }
      throw error;
    }
    if (!uuid.test(owner.token) || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 || seen.has(owner.token)) throw Error('Invalid state lock owner');
    if (!fs.existsSync(path.join(dir, 'retired-' + owner.token))) return { slot, owner };
    seen.add(owner.token);
    slot = path.join(dir, 'state-' + owner.token + '.lock');
  }
}

function recoverLock(dir, id, observed = currentLock(dir), explicit = true) {
  const { slot, owner } = observed;
  if (!owner || (owner.taskId !== id && (!explicit || owner.taskId))) return { recovered: false };
  if (owner.host !== hostname()) {
    if (explicit) throw Error('State lock is owned by another host');
    return { recovered: false };
  }
  try { process.kill(owner.pid, 0); }
  catch (error) {
    if (error.code !== 'ESRCH') {
      if (explicit) throw Error('Cannot verify state lock owner: ' + error.message);
      return { recovered: false };
    }
    const latest = currentLock(dir);
    if (latest.slot !== slot || !isDeepStrictEqual(latest.owner, owner)) return { recovered: false };
    try { fs.writeFileSync(path.join(dir, 'retired-' + owner.token), now(), { flag: 'wx', mode: 0o600 }); }
    catch (writeError) {
      if (writeError.code === 'EEXIST') return { recovered: false };
      throw writeError;
    }
    return { recovered: true, pid: owner.pid };
  }
  if (explicit) throw Error('State lock has a live owner (PID ' + owner.pid + ')');
  return { recovered: false };
}

export function recoverStateLock(root, id) {
  const task = recoverLock(taskDir(root, id), id);
  const workspace = recoverLock(directory(root, ['.codex-workflow']), id);
  return task.recovered ? task : workspace;
}

function acquire(dir, claim, id, sharedWorkspace) {
  const deadline = performance.now() + 15_000;
  for (;;) {
    const observed = currentLock(dir);
    const { slot, owner, occupied } = observed;
    if (owner) {
      // The workspace transition lock may have been left by another task.
      // Its persisted writing run is still checked after acquiring this lock.
      const ownerTaskId = sharedWorkspace && validTaskId(owner.taskId) ? owner.taskId : id;
      if (recoverLock(dir, ownerTaskId, observed, false).recovered) continue;
    } else if (!occupied) {
      try { fs.renameSync(claim, slot); return slot; }
      catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      }
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      const holder = owner ? ' (PID ' + owner.pid + ', host ' + owner.host + ')' : '';
      throw Error('Task state is locked' + holder + '; use $kit-unlock to verify the owner');
    }
    Atomics.wait(sleepBuffer, 0, 0, Math.min(30, remaining));
  }
}

function locked(dir, id, mutate, { sharedWorkspace = false } = {}) {
  const token = randomUUID();
  const claim = path.join(dir, '.claim-' + token);
  fs.mkdirSync(claim, { mode: 0o700 });
  let slot;
  try {
    writeJson(path.join(claim, 'owner.json'), { token, taskId: id, pid: process.pid, host: hostname(), createdAt: now() });
    slot = acquire(dir, claim, id, sharedWorkspace);
    return mutate();
  } finally {
    if (slot) renamePublished(slot, claim);
    fs.rmSync(path.join(claim, 'owner.json'), { force: true });
    fs.rmdirSync(claim);
  }
}

const writingRun = run => run?.action === 'implement' || run?.action === 'fix';

export function listTasks(root) {
  try {
    const entries = fs.readdirSync(directory(root, ['.codex-workflow', 'tasks']), { withFileTypes: true });
    return entries.filter(entry => validTaskId(entry.name) && (entry.isDirectory() || entry.isSymbolicLink()))
      .map(entry => entry.name).sort();
  } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

function verifiedDeliverySnapshot(root, state, side) {
  const d = state.delivery;
  const file = d[side + 'File'];
  const prefix = d.id + '-';
  const suffix = '.after.json';
  if (!uuid.test(d.id) || typeof file !== 'string' || !/^[0-9a-f]{64}$/u.test(d[side + 'Hash']) ||
      (side === 'before' ? file !== d.id + '.before.json' :
        !(file.startsWith(prefix) && file.endsWith(suffix) && uuid.test(file.slice(prefix.length, -suffix.length))))) {
    throw Error('交付快照引用无效');
  }
  return readSnapshot(root, state.id, file, d[side + 'Hash']);
}

function hostDeliveryReceiptFile(root, id, run) {
  return path.join(taskDir(root, id), checkedUuid(run.id) + '.delivery.json');
}

// The task lock serializes staging and archival. State publication may be retried
// later, even after further project edits or a takeover by another host session.
export function stageHostDeliveryReceipt(root, id, run, receipt) {
  writeJson(hostDeliveryReceiptFile(root, id, run), { receipt, hash: reportHash(receipt) });
}

export function readHostDeliveryReceipt(root, id, run) {
  let saved;
  try { saved = JSON.parse(readFile(hostDeliveryReceiptFile(root, id, run))); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const receipt = saved?.receipt, d = receipt?.delivery;
  if (!d || saved.hash !== reportHash(receipt) || d.id !== run.id || d.planVersion !== run.planVersion ||
      d.action !== run.action || d.beforeFile !== run.beforeFile || d.beforeHash !== run.beforeHash ||
      typeof d.artifact !== 'string' || !d.artifact.startsWith(run.id + '-') || !d.artifact.endsWith('.md') ||
      !uuid.test(d.artifact.slice(run.id.length + 1, -3))) throw Error('暂存的主会话交付回执无效。');
  verifiedDeliverySnapshot(root, { id, delivery: d }, 'before');
  verifiedDeliverySnapshot(root, { id, delivery: d }, 'after');
  if (readFile(path.join(taskDir(root, id), d.artifact)) !== d.markdown) throw Error('暂存的交付正文已变化。');
  return receipt;
}

export function readSnapshot(root, id, file, hash) {
  if (typeof file !== 'string' || !/^[a-zA-Z0-9.-]+\.json$/u.test(file)) throw Error('无效的快照文件名');
  const saved = JSON.parse(readFile(path.join(taskDir(root, id), file)));
  if ((hash !== undefined && saved.hash !== hash) || snapshotFingerprint(saved) !== saved.hash) throw Error('保存的快照指纹无效');
  return saved;
}

function executionSource(root, state, workspace) {
  const d = state.delivery;
  if (!d || d.planVersion !== state.plan?.version || !['implement', 'fix'].includes(d.action) ||
      !['modify', 'investigate-and-modify'].includes(state.plan?.contract?.kind) ||
      !['blocked', 'partial'].includes(d.outcome) || d.changesDetected !== false ||
      d.error || !d.markdown?.trim() || d.beforeHash !== d.afterHash || workspace.hash !== d.afterHash) return null;
  const before = verifiedDeliverySnapshot(root, state, 'before');
  const after = verifiedDeliverySnapshot(root, state, 'after');
  if ([before, after].some(s => rulesDigest(s) !== rulesDigest(workspace))) {
    throw Error('执行快照的扫描规则已经变化');
  }
  const file = d.artifact;
  const suffix = '.md';
  if (typeof file !== 'string' || !(file === d.id + suffix ||
      (file.startsWith(d.id + '-') && file.endsWith(suffix) && uuid.test(file.slice(d.id.length + 1, -suffix.length))))) {
    throw Error('执行报告引用无效');
  }
  if (readFile(path.join(taskDir(root, state.id), file)) !== d.markdown) throw Error('执行报告已变化');
  return { sourceKind: 'execution', sourceArtifact: file, sourceArtifactHash: digest(d.markdown), deliveryId: d.id };
}

function reviewedSnapshot(root, state, review) {
  if (review.coverageVersion !== 1 || !Array.isArray(review.coverage?.files) ||
      !Array.isArray(review.coverage?.issues) || !Array.isArray(review.findings)) throw Error('成果评审缺少逐文件记录');
  if (!/^[0-9a-f]{64}$/u.test(review.hash)) throw Error('成果评审缺少有效的快照指纹');
  if (!review.snapshotFile) {
    // Per-file reports from an earlier installation can use the delivery's
    // post-run inventory only when it describes exactly the reviewed bytes.
    if (state.delivery.afterHash !== review.hash) throw Error('旧评审缺少与评审时文件一致的快照');
    const saved = verifiedDeliverySnapshot(root, state, 'after');
    if (review.rulesHash !== undefined && rulesDigest(saved) !== review.rulesHash) throw Error('成果评审的扫描规则记录已变化');
    return saved;
  }
  if (!uuid.test(review.token) || review.snapshotFile !== 'review-result-' + review.token + '.snapshot.json') {
    throw Error('成果评审的快照引用无效');
  }
  const saved = readSnapshot(root, state.id, review.snapshotFile, review.hash);
  if (rulesDigest(saved) !== review.rulesHash) throw Error('成果评审的扫描规则记录已变化');
  return saved;
}

function additionsSince(saved, current) {
  const entries = new Map(current.entries.map(item => [item.path, item]));
  for (const entry of saved.entries) {
    if (JSON.stringify(entries.get(entry.path)) !== JSON.stringify(entry)) return [];
    entries.delete(entry.path);
  }
  return [...entries.values()].filter(entry => entry.type !== 'directory').map(entry => entry.path);
}

export function resultPlanningAdvice(root, state, getWorkspace = () => snapshot(root)) {
  const d = state.delivery;
  const readWorkspace = workspaceReader(() => {
    const current = getWorkspace();
    if (!current?.hash || !Array.isArray(current.entries)) throw Error('项目快照不可用');
    return current;
  });
  let workspace;
  const result = (status, note, recommended, extra = {}) => {
    const needsChoice = !['current', 'unavailable'].includes(status);
    const advice = { status, note, recommended, needsChoice, deliveryId: d?.id ?? null, planVersion: state.plan?.version ?? null, ...extra };
    if (needsChoice) {
      let scan;
      try { scan = readWorkspace().hash; }
      catch (error) { scan = { error: error.message }; }
      advice.choiceKey = digest(JSON.stringify([state.id, state.revision, advice, scan,
        state.reviewTickets?.result?.token, state.resultReview?.artifactHash]));
    }
    return advice;
  };
  if (!d || d.planVersion !== state.plan?.version || ['plan', 'revise-plan'].includes(state.draft?.phase)) {
    return result('unavailable', '当前计划没有待评审的交付。', 'continue');
  }
  if (state.draft?.phase === 'review' || state.reviewTickets?.result) {
    try {
      const current = readWorkspace();
      if (state.reviewTickets?.result?.rulesHash !== rulesDigest(current) ||
          (state.draft?.coverage?.rules && !isDeepStrictEqual(state.draft.coverage.rules, scanScope(current)))) {
        return result('stale', '扫描规则已变化，请运行 restart-review 重新生成成果评审草稿。', 'review');
      }
    } catch (error) { return result('unknown', '无法核对扫描规则：' + error.message, 'inspect'); }
    return result('in-progress', '成果评审尚未保存，可接续原评审。', 'resume');
  }
  try { ensureArtifact(root, state, state.plan); }
  catch (error) { return result('invalid', error.message, 'inspect'); }
  const review = state.resultReview;
  const matching = review && review.version === d.planVersion && review.deliveryId === d.id;
  let baseline;
  if (matching) {
    try {
      ensureArtifact(root, state, review);
      baseline = reviewedSnapshot(root, state, review);
    } catch (error) { return result('invalid', error.message, 'review'); }
  }
  try { workspace = readWorkspace(); }
  catch (error) { return result('unknown', '无法扫描项目文件：' + error.message, 'inspect'); }
  if (!matching) {
    try {
      if (executionSource(root, state, workspace)) {
        return result('none', '执行受阻且没有改动文件，可用 $kit-revise-plan 按执行报告修订计划。', 'continue',
          { noChanges: true, revisableFromRun: true });
      }
    } catch (error) { return result('invalid', error.message, 'inspect'); }
    if (d.error && d.changesDetected !== true) {
      const run = state.runs?.findLast(item => item.id === d.id);
      if (run?.recovery?.confirmedFailure && d.changesDetected === false) {
        return result('none', '独立执行失败，未检测到文件改动。查看错误和执行记录。', 'inspect', { confirmedFailure: true });
      }
      if (!d.rawFile) return result('unknown', '执行回执异常。先核对原运行、错误和实际文件，再决定如何处理。', 'inspect');
    }
    return result('none', '当前交付尚未评审。', 'review');
  }
  if (rulesDigest(baseline) !== rulesDigest(workspace) || !isDeepStrictEqual(scanScope(baseline), scanScope(workspace))) {
    return result('stale', '扫描范围已变化，请按当前规则重新评审成果。', 'review',
      { previousRules: scanScope(baseline), rules: scanScope(workspace) });
  }
  if (review.hash !== workspace.hash) {
    const added = review.status === 'passed' && review.coverage.complete ? additionsSince(baseline, workspace) : [];
    if (added.length) return result('stale', '已评审文件未变，仅新增：' + added.join('、'), 'continue', { onlyAdded: added });
    return result('stale', '评审后的项目文件或扫描规则已变化。', 'review');
  }
  if (!review.coverage.complete || review.status === 'incomplete') return result('incomplete', '当前报告仍有未完成的评审或验收项。', 'review');
  return result('current', '成果报告与当前计划、交付和项目文件一致。', 'continue');
}

const reviewPlan = (label = '评审当前计划', condition) => action('review-plan', '$kit-review-plan', label,
  '独立评审会核对计划并给出实施或修订意见', condition);
const reviewResult = (label = '评审本次交付', condition) => action('review-result', '$kit-review-result', label,
  '主会话核对实际文件、交付目标和验证证据，保存成果评审', condition);
const planAgain = (condition = '希望在同一任务中调整方案') => action('plan', '$kit-plan <补充需求>', '调整当前任务的计划',
  '带入补充需求并打开规划草稿', condition);
const inspect = (label, condition) => action('status', '$kit-status', label, '查看当前任务的状态、证据和可用操作', condition);
const resume = (label, outcome) => action('resume', '$kit-resume', label, outcome);

function repairActions(verified, numbered) {
  const actions = [];
  const { repair, approvedRepair } = verified;
  if (repair?.ok && repair.ids?.length) {
    const command = numbered ? '$kit-fix ' + repair.ids[0] : '$kit-fix';
    actions.push(action('fix', command, numbered ? '先修已确认的缺陷 ' + repair.ids[0] : '修复已确认缺陷 ' + repair.ids.join('、'),
      '按当前评审修复选定缺陷，修复后用 $kit-review-result 复核'));
  }
  if (approvedRepair?.ok && approvedRepair.ids?.length) {
    const id = approvedRepair.ids[0];
    actions.push(action('fix', '$kit-fix ' + id, '处理范围内建议 ' + id,
      '仅处理指定的已批准建议，完成后重新评审', '希望采纳这条已批准的建议'));
  }
  return actions;
}

function pendingCoverage(review, delivery) {
  const files = review.coverage?.files ?? [];
  const unread = files.filter(file => file.status !== 'reviewed').length;
  const unclassified = files.filter(file => file.status === 'reviewed' && file.fileRole === 'unknown').length;
  const blocked = reviewCheckSections(files, review.checks).engineering.filter(check => check.status === 'blocked').length;
  const pending = [];
  if (unread) pending.push(unread + ' 个文件待补读');
  if (unclassified) pending.push(unclassified + ' 个已读文件待确认用途');
  if (blocked) pending.push(blocked + ' 项工程维度待补评');
  const missing = review.verificationOutcomes?.filter(check => check.status === 'blocked') ?? [];
  if (missing.length) {
    pending.push('副本检查待取证：' + missing.map(check => '「' + check.name + '」').join('、'));
    if (delivery.outcome === 'completed') return '本次交付已完成，成果评审尚有' + pending.join('，');
  }
  if (pending.length) return '继续成果评审，还有 ' + pending.join('，');
  return review.findings?.some(f => f.kind === 'environment') ? '恢复环境后继续成果评审' : '继续核对尚未完成的成果评审';
}

function deliveryGuidance(state, verified) {
  const { delivery, resultReview: review } = state;
  const { advice, retry } = verified;
  if (advice?.revisableFromRun) return [action('revise-plan', '$kit-revise-plan', '根据执行报告修订计划',
    '将本次未产生文件改动的原因带入修订草稿'), reviewResult('核对本次执行报告和工作区')];
  if (advice?.recommended === 'inspect') {
    const actions = [inspect(advice.note)];
    if (advice.confirmedFailure && retry?.ok) actions.push(action('implement', '$kit-implement', '重试本次实现',
      '核对原交付后重新执行当前计划', '已排除失败原因并明确选择重试'));
    return actions;
  }
  if (advice?.onlyAdded?.length) return [planAgain('仅新增文件且要继续规划，按提示确认继续'), reviewResult('评审新增文件')];
  if (advice?.status === 'invalid' || advice?.status === 'stale') return [reviewResult('重新评审当前交付', advice.note)];
  if (!review || review.deliveryId !== delivery.id || review.version !== delivery.planVersion) {
    const label = delivery.error ? '核对执行异常、原始回执和实际文件，评审已有交付' : '评审本次交付';
    return [reviewResult(label), planAgain('要换方案，并明确选择跳过本次成果评审')];
  }
  const repairs = repairActions(verified, advice?.status === 'incomplete');
  if (advice?.status === 'incomplete') return [reviewResult(pendingCoverage(review, delivery)), ...repairs];
  if (advice?.status === 'current' && review.status === 'passed') {
    return [action('finish', null, '结束本轮任务', '本轮交付已通过成果评审，可在此结束'), ...repairs,
      action('review-result', '$kit-review-result <具体内容>', '复核自测问题或范围内微调',
        '按补充的复现步骤或要求重新核对交付', '发现了需要复核的具体问题'),
      planAgain(), action('new', '$kit-new <需求>', '新建独立任务', '创建新任务并进入规划', '有独立的新需求')];
  }
  if (repairs.length) return [...repairs, reviewResult('补充或重新核对成果评审')];
  if (review.findings?.some(f => f.kind === 'environment')) return [reviewResult('恢复环境后重新评审成果', '环境已恢复')];
  return [reviewResult('继续核对成果评审')];
}

function nextGuidance(state, verified = {}) {
  const pending = state.questions.filter(q => !q.closed && q.answer == null).length;
  if (pending) return [action('answer', null, '等待回答 ' + pending + ' 个问题', '在原问题卡片作答后继续当前阶段'),
    resume('重新打开待答问题', '恢复原问题和选项')];
  if (state.run?.pendingApprovals?.some(item => item.status === 'pending')) {
    const command = runView(state.run).approvalCommand?.join(' ') ?? null;
    return [action('approval', command, '处理当前运行的待审批请求', '在原审批界面查看请求并选择允许或拒绝'),
      resume('核对审批后的运行', '查看原运行的回执与进度')];
  }
  if (state.run?.executor === 'host') return [resume('接续主会话写入', '核对已改文件并保存本次交付报告')];
  if (state.run) {
    const interrupted = state.run.status === 'interrupted' || verified.live === false;
    return [resume(interrupted ? '接续中断的运行' : '查看运行状态',
      interrupted ? '核对原运行回执、进程和实际文件改动后继续' : '查看原运行的进度与待处理事项')];
  }
  if (state.draft) {
    const label = { plan: '继续规划', 'revise-plan': '继续修订计划', review: '继续成果评审' }[state.draft.phase] ?? '继续当前草稿';
    return [resume(label, '恢复已保存的草稿并从上次进度继续')];
  }
  if (Object.keys(state.reviewTickets ?? {}).length) return [resume('继续未完成的评审', '接续当前评审票据并保存结论')];
  if (!state.plan?.contract) return [action('plan', '$kit-plan', state.plan ? '补充旧计划的任务类型和修改范围' : '开始规划',
    '在当前任务中打开规划草稿')];
  if (state.delivery?.planVersion === state.plan.version) {
    const actions = deliveryGuidance(state, verified);
    const review = state.resultReview;
    if (review?.returnToPlan && review.deliveryId === state.delivery.id && ['current', 'incomplete'].includes(verified.advice?.status)) {
      const condition = actions.some(item => item.kind === 'fix') ? '若要先修旧成果，须修复并复核后再重发原命令' : '希望继续原来的规划';
      const outcome = (verified.advice.needsChoice ? '选择继续规划后' : '重发后') + '打开新规划，旧成果不能再单独修复';
      return [...actions.filter(item => item.kind !== 'plan'), action('plan', review.returnToPlan, '重发原规划命令', outcome, condition)];
    }
    return actions;
  }
  if (!verified.planReview && state.planReview?.status === 'passed') return [inspect('核对计划评审是否仍有效')];

  if (verified.planReview === 'blocked' && state.planReview?.findings.some(item => item.kind === 'environment' && item.blocking) &&
      !state.planReview.findings.some(item => item.kind !== 'environment' && item.blocking)) {
    return [reviewPlan('恢复评审所需环境后重新核验当前计划', '环境已恢复')];
  }
  if (['blocked', 'changes-requested'].includes(verified.planReview)) return [action('revise-plan', '$kit-revise-plan',
    '根据评审修订计划', '打开修订草稿，逐项处理阻塞意见并保存新版本，再次评审'), planAgain()];
  if (verified.planReview === 'incomplete') return [reviewPlan('补齐未审范围并重新评审完整计划')];
  if (verified.planReview === 'passed' && !verified.implementation?.ok) {
    return [inspect('核对阻碍实施的原因', verified.implementation?.reason)];
  }
  const input = state.plan.awaitingInput;
  const actions = [];
  if (input) {
    actions.push(action('provide-input', null, input.request,
      input.howToProvide + '。主会话将材料纳入当前任务并更新计划'));
    if (input.alternative) actions.push(action('alternative-input', null, '采用替代方式',
      input.alternative + '。主会话据此核对仍需补充的材料', '暂时无法直接提供所需材料'));
  }
  if (verified.implementation?.ok) {
    actions.push(action('implement', '$kit-implement', '按已评审计划实现', '执行当前版本计划并保存交付报告',
      input ? '所需材料已补齐，更新后的计划仍具备实施条件' : undefined));
  } else {
    actions.push(reviewPlan(state.planReview ? '重新评审当前计划' : '评审当前计划'));
    if (verified.skipAllowed) actions.push(action('implement', '$kit-implement', '直接进入实现选择',
      '选择「本次跳过」后按当前计划执行并保存交付报告',
      input ? '已提供所需材料，且明确选择本次跳过计划评审' : '已决定本次跳过计划评审'));
  }
  actions.push(planAgain('需要补充或修改已保存的计划'));
  return actions;
}

function legacyCommand(actions) {
  if (actions[0].kind === 'finish') return '$kit-plan';
  return actions.find(item => item.command)?.command.split(/\s/u)[0] ?? null;
}

export function nextCommand(state, verified) {
  return legacyCommand(nextGuidance(state, verified));
}

export function verifiedChild(run) {
  return typeof run?.threadId === 'string' && !!run.threadId && run.threadId !== run.hostThreadId &&
    typeof run.model === 'string' && !!run.model && typeof run.effort === 'string' && !!run.effort &&
    run.actualModel === run.model && run.actualEffort === run.effort;
}

export function hostExecution(run, delivery = run?.delivery) {
  if (run?.executor !== 'host') return null;
  if (delivery?.id === run.id && delivery.hostExecution) return delivery.hostExecution;
  return { runId: run.id, executor: 'host', startedBy: run.hostThreadId,
    hostThreadId: run.answerHostSessionId ?? run.hostThreadId,
    status: delivery?.outcome ?? run.status, receiptSource: delivery ? 'host-report' : null };
}

// Only the runner can bind a validated response to an independent write run.
// Older archives can still be reviewed, but a passed review establishes no authorship.
export function childExecution(run, delivery = run?.delivery) {
  if (run?.executor === 'host') return null;
  if (!(delivery || ['implement', 'fix'].includes(run?.action))) return null;
  const receiptSource = delivery && run?.id === delivery.id && verifiedChild(run) &&
    ['child-response', 'child-history', 'saved-response'].includes(run.receiptSource) ? run.receiptSource : null;
  let status = 'unverified';
  if (delivery) {
    if (receiptSource || ['blocked', 'partial'].includes(delivery.outcome)) status = delivery.outcome;
  } else if (['running', 'waiting'].includes(run.status)) {
    status = run.pendingApprovals?.length ? 'waiting-approval' : run.status;
  } else if (run.lastApprovalBlock) status = 'blocked';
  else if (run.status === 'interrupted') status = 'interrupted';
  return { runId: run?.id ?? delivery?.id ?? null, threadId: run?.threadId ?? delivery?.threadId ?? null,
    executor: run?.threadId && run.threadId !== run.hostThreadId ? 'independent-cli' : 'unknown',
    status, receiptSource };
}

export function runView(run) {
  if (!run) return null;
  if (run.executor === 'host') return { ...run, hostExecution: hostExecution(run) };
  const execution = childExecution(run);
  const hasNativeRequest = run.pendingApprovals?.some(a => ['command', 'file-change', 'playwright'].includes(a.kind));
  const canAttach = ['waiting', 'running'].includes(run.status) || (run.status === 'interrupted' && run.approvalHost === 'native-daemon');
  const attach = canAttach && hasNativeRequest && run.threadId !== run.hostThreadId &&
    typeof run.threadId === 'string' && /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(run.threadId);
  return { ...run, ...(execution && { childExecution: execution, status: run.status === 'completed' ? execution.status : run.status }),
    ...(attach && { approvalCommand: ['codex', 'resume', '--remote', 'unix://', run.threadId] }) };
}

export function taskSummary(state, currentId = null, verified) {
  let stage = 'plan';
  if (state.planReview) stage = 'review-plan';
  if (state.delivery && state.delivery.planVersion === state.plan?.version) stage = state.delivery.action || 'implement';
  if (state.resultReview && state.resultReview.version === state.plan?.version && state.resultReview.deliveryId === state.delivery?.id) stage = 'review';
  stage = state.run?.action || state.draft?.phase || stage;
  const activeWrite = writingRun(state.run);
  const delivery = !activeWrite && state.delivery?.planVersion === state.plan?.version ? state.delivery : null;
  const run = activeWrite ? state.run : delivery && state.runs?.findLast(r => r.id === delivery.id);
  const execution = childExecution(run, delivery);
  const host = hostExecution(run, delivery);
  const actions = nextGuidance(state, verified);
  const command = legacyCommand(actions);
  let step = actions[0].label;
  if (actions.length > 1 && actions[0].kind !== 'answer') step = formatNextMessage(actions).replaceAll('\n', ' ');
  const replay = state.resultReview?.returnToPlan;
  if (replay && actions.at(-1).command === replay) step += '\n' + replay;
  const nextMessage = formatNextMessage(actions);
  return { id: state.id, title: conciseTitle(state.title, state.requirement), stage, current: state.id === currentId,
    ...(host && { hostExecution: host }), ...(execution && { childExecution: execution }),
    updatedAt: state.updatedAt ?? state.createdAt, nextStep: step,
    ...(verified ? { nextCommand: command } : {}), nextActions: actions, nextMessage };
}

export function taskSummaries(root, currentId = null) {
  const getWorkspace = workspaceReader(() => snapshot(root));
  return listTasks(root).map(id => {
    const state = readTask(root, id);
    let verified;
    if (id === currentId && state.delivery && state.delivery.planVersion === state.plan?.version) {
      verified = statusGates(root, id, state, getWorkspace);
      verified.planReview = verifiedPlanReviewStatus(root, state, verified.currentHash);
    }
    const row = taskSummary(state, currentId, verified);
    if (!verified || !row.current) {
      const actions = row.current ? [inspect('核对当前任务的可选操作')] : [
        action('use', '$kit-use ' + id, '选择此任务', '切换到此任务，再输入 $kit-status 查看当前可选操作')];
      row.nextActions = actions;
      row.nextMessage = formatNextMessage(actions);
      row.nextStep = row.nextMessage;
      row.nextCommand = actions[0].command;
    }
    return row;
  })
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}

export class Unchanged {
  constructor(value) { this.value = value; }
}

const isPlanDraft = draft => ['plan', 'revise-plan'].includes(draft?.phase);

function draftFile(dir, draftId) {
  return path.join(directory(dir, ['plan-drafts']), checkedUuid(draftId) + '.md');
}

export function readDraftBody(dir, draft) {
  const file = draftFile(dir, draft.draftId);
  return draft.pendingEdit?.markdown ?? readFile(file);
}

function initializeDraft(root, state) {
  const draft = state.draft;
  if (!isPlanDraft(draft)) throw Error('需要当前任务的计划草稿');
  if (draft.draftId) return draft;
  let body = '';
  if (state.plan) {
    ensureArtifact(root, state, state.plan);
    body = state.plan.body ?? state.plan.markdown;
    if (state.plan.body == null && state.plan.contract) {
      const header = renderPlan(validateContract(state.plan.contract), '');
      if (body.startsWith(header)) body = body.slice(header.length);
    }
  }
  draft.draftId = randomUUID();
  const folder = directory(taskDir(root, state.id), ['plan-drafts'], true);
  draft.draftFile = path.join(folder, draft.draftId + '.md');
  atomicWrite(draft.draftFile, typeof draft.markdown === 'string' ? draft.markdown : body);
  return draft;
}

// Used by resume to upgrade an already-open planning draft from an older kit.
export function openPlanDraft(root, id) {
  return updateTask(root, id, state => {
    if (isPlanDraft(state.draft) && state.draft.draftId) return new Unchanged(state.draft);
    return initializeDraft(root, state);
  });
}

function archiveStaleDraft(state, phase) {
  const draft = state.draft;
  if (draft?.phase !== phase || draft.baseVersion === (state.plan?.version ?? 0)) return;
  (state.archivedPlanDrafts ??= []).push({ ...draft, reason: 'base-version-changed', archivedAt: now() });
  for (const q of state.questions) {
    if (!q.closed && !q.runId && q.phase === phase && (q.scope ?
        q.scope.baseVersion === draft.baseVersion && (!q.scope.draftId || q.scope.draftId === draft.draftId) :
        q.answer == null)) Object.assign(q, { closed: true, closedReason: 'draft-superseded' });
  }
  state.draft = null;
}

export function beginRevision(root, id, focus = '') {
  if (typeof focus !== 'string') throw Error('Revision focus must be text');
  return updateTask(root, id, state => {
    archiveStaleDraft(state, 'revise-plan');
    if (!state.run && state.draft?.phase === 'revise-plan' && state.plan?.version === state.draft.baseVersion &&
        (!focus || focus === state.draft.focus)) {
      return state.draft.draftId ? new Unchanged(state.draft) : initializeDraft(root, state);
    }
    if (!state.plan || state.run || state.draft || pendingQuestions(state) || Object.keys(state.reviewTickets ?? {}).length) {
      throw Error('先完成当前运行、草稿和待答决策，再修订已保存的计划。');
    }
    ensureArtifact(root, state, state.plan);
    const workspace = snapshot(root);
    const execution = executionSource(root, state, workspace);
    let source = execution;
    if (!source) {
      const review = state.planReview;
      if (review?.version !== state.plan.version || review.hash !== workspace.hash) {
        throw Error('需要当前计划的有效评审，或同一计划执行受阻且确认没有改动文件的执行报告。');
      }
      verifyPlanReview(root, state, review);
      source = { sourceKind: 'plan-review', sourceArtifact: review.artifact, sourceArtifactHash: review.artifactHash };
    }
    state.draft = { phase: 'revise-plan', taskId: id, draftRevision: state.revision + 1,
      baseVersion: state.plan.version, focus, sourcePlanHash: state.plan.artifactHash, ...source };
    return initializeDraft(root, state);
  });
}

export function continuePlan(root, id, focus = '', options = {}) {
  if (typeof focus !== 'string') throw Error('Planning supplement must be text');
  // A choice prompt is read-only, including when it races with another host
  // session. Leave the transaction before updateTask increments the revision.
  return updateTask(root, id, state => {
    archiveStaleDraft(state, 'plan');
    const ticket = state.reviewTickets?.result;
    const reviewActive = state.draft?.phase === 'review' || !!ticket;
    const reviewDecision = q => !q.closed && !q.runId && q.phase === 'review' &&
      (q.reviewToken ? q.reviewToken === ticket?.token : q.answer == null);
    if (reviewActive && (!ticket || ticket.deliveryId !== state.delivery?.id || ticket.version !== state.plan?.version ||
        (state.draft && state.draft.ticket?.token !== ticket.token))) throw Error('成果评审票据已变化，请先核对原评审。');
    if (state.run || (state.draft && !['review', 'plan'].includes(state.draft.phase)) || state.reviewTickets?.plan ||
        (state.draft?.phase !== 'plan' && state.questions.some(q => !q.closed && q.answer == null && !(reviewActive && reviewDecision(q))))) {
      throw Error('Finish the current run, revision, or unanswered decisions before continuing the plan');
    }
    const advice = resultPlanningAdvice(root, state);
    if (options.skipResultReview === true) {
      if (!advice.needsChoice || options.deliveryId !== advice.deliveryId || options.choiceKey !== advice.choiceKey) {
        throw Error('规划前的成果评审选择已变化，请重新核对当前交付。');
      }
    } else if (advice.needsChoice) {
      return new Unchanged({ requiresReviewChoice: true, advice });
    }
    if (reviewActive) {
      if (options.skipResultReview !== true) throw Error('放弃正在进行的成果评审需要本次明确选择。');
      const decisions = state.questions.filter(reviewDecision);
      state.delivery.abandonedReview = { draft: state.draft, ticket, decisions: structuredClone(decisions),
        ...(ticket.copyChecks?.length && { previousReviewToken: state.resultReview?.token ?? null }) };
      for (const question of decisions) Object.assign(question, { closed: true, closedReason: 'review-superseded' });
      state.draft = null;
      delete state.reviewTickets.result;
    }
    if (!state.draft && state.delivery?.planVersion === state.plan?.version && state.delivery) {
      state.delivery.reviewAtPlanning = { status: advice.status, note: advice.note, skipped: options.skipResultReview === true };
      const run = state.runs?.findLast(run => run.delivery?.id === state.delivery.id);
      if (run) run.delivery = state.delivery;
    }
    state.supplements ??= [];
    const supplementStart = state.draft?.supplementStart ?? state.supplements.length;
    if (focus.trim()) state.supplements.push(focus);
    if (!state.draft) {
      state.draft = { phase: 'plan', taskId: id, draftRevision: state.revision + 1,
        baseVersion: state.plan?.version ?? 0, focus: focus.trim() ? focus : state.requirement };
    } else if (focus.trim()) {
      state.draft.draftRevision = state.revision + 1;
    }
    state.draft.supplementStart = supplementStart;
    state.draft.supplements = [...state.supplements];
    return initializeDraft(root, state);
  });
}

function checkOtherWriters(root, id) {
  for (const other of listTasks(root)) {
    if (other !== id && writingRun(readTask(root, other).run)) {
      throw Error('Workspace has a writing run in task ' + other + '; finish it or use $kit use and $kit resume to reconcile it.');
    }
  }
}

function writeQuestionHistory(dir, state) {
  const artifact = 'questions.md';
  try {
    atomicWrite(path.join(dir, artifact), renderQuestionHistory(state));
    return { artifact };
  } catch (error) {
    return { artifact, warning: '权威问答已保存在 state.json。导出 questions.md 失败，请使用 export-questions 重试。' + error.message };
  }
}

export function exportQuestionHistory(root, id) {
  const dir = taskDir(root, id);
  return locked(dir, id, () => writeQuestionHistory(dir, readTask(root, id)));
}

export function updateTask(root, id, mutate) {
  const dir = taskDir(root, id);
  return locked(dir, id, () => {
    const state = readTask(root, id);
    const previousQuestions = JSON.stringify(state.questions);
    finishCheckpoint(dir, state);
    const wasWriting = writingRun(state.run);
    const previousRunId = state.run?.id;
    const revision = state.revision;
    const result = mutate(state);
    if (result instanceof Unchanged) return result.value;
    if (result && typeof result.then === 'function') throw Error('Task state updates must be synchronous');
    if (state.id !== id) throw Error('Cannot change task ID');
    state.revision = revision + 1;
    state.updatedAt = now();
    const publish = () => {
      writeJson(path.join(dir, 'state.json'), state);
      finishCheckpoint(dir, state);
    };
    if (writingRun(state.run) && (!wasWriting || previousRunId !== state.run.id)) {
      // Another task has its own state lock. Serialize only the transition
      // into writing so both tasks cannot pass the check before publishing.
      locked(directory(root, ['.codex-workflow']), id, () => {
        checkOtherWriters(root, id);
        if (state.run.beforeHash && snapshot(root).hash !== state.run.beforeHash) throw Error('Workspace changed before the writing run could start');
        publish();
      }, { sharedWorkspace: true });
    } else publish();
    if (previousQuestions !== JSON.stringify(state.questions)) {
      // state.json is authoritative. Export while holding the same lock so an older view cannot win a race.
      const { warning } = writeQuestionHistory(dir, state);
      if (warning) {
        process.stderr.write(JSON.stringify({ event: 'question-export-warning', saved: true, warning }) + '\n');
        if (Array.isArray(result?.pending)) return { ...result, questionHistoryWarning: warning };
      }
    }
    return result;
  });
}

function checkedItems(items, label) {
  if (!Array.isArray(items)) throw Error(label + ' must be an array');
  const ids = new Set();
  for (const item of items) {
    const id = requiredText(item?.id, label + ' ID');
    if (ids.has(id)) throw Error('Duplicate ' + label + ' ID: ' + id);
    ids.add(id);
  }
}

function ensureArtifact(root, state, record) {
  if (!record || typeof record.artifact !== 'string' || !/^(?:plan-v\d+|review-(?:plan|result)-[a-f0-9-]+)\.md$/.test(record.artifact)) {
    throw Error('Missing or invalid workflow artifact');
  }
  const stored = readFile(path.join(taskDir(root, state.id), record.artifact));
  if (stored !== record.markdown || digest(stored) !== record.artifactHash) throw Error('Workflow artifact changed: ' + record.artifact);
}

const pendingQuestions = state => state.questions.some(q => !q.closed && q.answer == null);

// A carried record points to the independent review and the plan it actually read.
function verifyPlanReview(root, state, review) {
  ensureArtifact(root, state, review);
  if (review.sourcePlanVersion === undefined) return;
  const sourcePlan = state.plans.find(plan => plan.version === review.sourcePlanVersion);
  const sourceReview = state.reviews.find(item => item.kind === 'plan' && item.token === review.token &&
    item.version === review.sourcePlanVersion);
  if (!sourceReview || !sourcePlan || sourceReview.status !== 'passed' ||
      sourceReview.findings.some(item => item.blocking) || sourceReview.hash !== review.hash ||
      sourceReview.artifact !== review.artifact || sourceReview.artifactHash !== review.artifactHash ||
      sourcePlan.artifactHash !== review.sourcePlanHash ||
      JSON.stringify(validateContract(sourcePlan.contract)) !== JSON.stringify(validateContract(state.plan.contract))) {
    throw Error('沿用的计划评审与原始证据不一致，请重新评审。');
  }
  ensureArtifact(root, state, sourcePlan);
  if (!sourcePlan.markdown.startsWith(renderPlan(validateContract(sourcePlan.contract), ''))) {
    throw Error('来源计划的正文与交付目标不一致。');
  }
}

export function planInputHash(state) {
  return digest(JSON.stringify([state.requirement, state.supplements ?? [], promptDecisions(state)]));
}

// A delta is only a reading shortcut. The full current plan stays in the
// immutable materials, and a new independent receipt still owns the verdict.
export function planReviewDelta(root, state, ticket) {
  const review = state.reviews.findLast(row => row.kind === 'plan');
  const source = state.plan.reviewSource;
  if (!review?.planInputHash || review.planInputHash !== planInputHash(state) ||
      ticket.reviewScope !== 'full' || review.reviewScope !== 'full' ||
      review.focus !== ticket.focus || review.hash !== ticket.hash || review.rulesHash !== ticket.rulesHash ||
      !['passed', 'changes-requested'].includes(review.status) ||
      !(review.version === state.plan.version || (source?.artifact === review.artifact &&
        source.artifactHash === review.artifactHash && source.planVersion === review.version))) return;
  const base = state.plans.find(plan => plan.version === review.version);
  if (!base || typeof base.body !== 'string' || typeof state.plan.body !== 'string' ||
      base.artifactHash !== review.planArtifactHash || !isDeepStrictEqual(base.contract, state.plan.contract)) return;
  try {
    ensureArtifact(root, state, review);
    ensureArtifact(root, state, base);
    if (renderPlan(base.contract, renderPlanDecisions(base.body, base.dispositions ?? [])) !== base.markdown) return;
  } catch { return; }
  return { sourcePlanVersion: base.version, sourceArtifact: review.artifact,
    ...planLineDelta(base.body, state.plan.body),
    priorFindings: review.findings.filter(item => item.blocking),
    dispositions: (state.plan.dispositions ?? []).filter(row => row.sourceArtifact === review.artifact) };
}

function recordPlanDispute(state, review) {
  const previous = state.reviews.findLast(row => row.kind === 'plan');
  if (!previous || previous.planInputHash !== review.planInputHash ||
      state.plan.reviewSource?.artifact !== previous.artifact || previous.hash !== review.hash ||
      previous.reviewScope !== 'full' || previous.focus !== review.focus ||
      !isDeepStrictEqual(state.plans.find(plan => plan.version === previous.version)?.contract, state.plan.contract)) return;
  const disputeKey = item => digest(JSON.stringify([item.blockingBasis[0].requirement, item.blockingBasis[0].failureScenario,
    item.evidence].map(value => value.trim().replace(/\s+/gu, ' '))));
  const asked = new Set(state.questions.flatMap(q => q.planDisputeKeys ?? []));
  const disputes = repeatedPlanDisputes(previous, review, state.plan.dispositions ?? []).filter(item => !asked.has(disputeKey(item)));
  if (!disputes.length) return;
  const prompt = disputes.map(item => item.id + '（' + item.blockingBasis[0].requirement + '）：' +
    item.blockingBasis[0].failureScenario + '。关闭条件：' + item.blockingBasis[0].closesWhen).join('\n');
  const [question] = addQuestions(state, 'review-plan', [{ id: 'plan-scope', header: '确认验收范围',
    question: '连续两轮对以下范围有分歧，证据相同。请确认哪些情形属于本次验收，并说明边界。\n' + prompt,
    options: ['全部属于本次验收', '全部移出本次范围'] }], null, review.token);
  question.planDisputeKeys = disputes.map(disputeKey);
  review.scopeQuestionId = question.id;
}

export function verifiedPlanReviewStatus(root, state, currentHash) {
  const review = state.planReview;
  if (!review) return 'none';
  if (review.version !== state.plan?.version || (review.planInputHash && review.planInputHash !== planInputHash(state))) return 'stale';
  try {
    ensureArtifact(root, state, state.plan);
    verifyPlanReview(root, state, review);
  } catch { return 'invalid'; }
  if (!currentHash) return 'unverified';
  return currentHash === review.hash ? review.status : 'stale';
}

function preparePlanReview(root, state, draft, input, contract, baseline) {
  const previous = state.plan?.dispositions ?? [];
  const body = editablePlanBody(input.markdown, previous);
  const priorReview = state.planReview;
  const reviewRequired = priorReview
    ? priorReview.status !== 'passed' || priorReview.findings.some(finding => finding.blocking)
    : state.plan?.reviewRequired === true;
  const planFields = { reviewCarriedOver: false, reviewSource: null, reviewRequired,
    reviewCarryReason: state.plan ? '普通重新规划需要评审当前计划。' : '首次保存计划。' };
  let review = null, source = null, ids = [];
  if (draft?.phase === 'revise-plan' && draft.sourceKind === 'execution') {
    const d = state.delivery;
    if (d?.id !== draft.deliveryId || d.artifact !== draft.sourceArtifact) throw Error('修订来源执行报告已变更。');
    source = { sourceKind: 'execution', sourceVersion: draft.baseVersion, sourceArtifact: d.artifact, sourceArtifactHash: digest(d.markdown) };
    ids = ['execution'];
    planFields.reviewSource = { artifact: d.artifact, artifactHash: draft.sourceArtifactHash ?? source.sourceArtifactHash,
      planVersion: draft.baseVersion, planArtifact: state.plan.artifact, planArtifactHash: draft.sourcePlanHash ?? state.plan.artifactHash,
      workspaceHash: d.afterHash };
    planFields.reviewCarryReason = '修订依据是执行受阻报告，需要评审新计划。';
    try {
      if (!executionSource(root, state, baseline) || planFields.reviewSource.artifactHash !== source.sourceArtifactHash) {
        throw Error('执行报告或工作区指纹已变化。');
      }
    } catch (error) {
      planFields.reviewCarryReason = '执行受阻证据已失效，需要重新评审。' + error.message;
    }
  } else if (draft?.phase === 'revise-plan' && draft.sourceKind === 'plan-review') {
    const prior = state.planReview;
    if (!prior || prior.artifact !== draft.sourceArtifact || prior.version !== draft.baseVersion) {
      throw Error('修订来源评审已更换，请重新核对草稿。');
    }
    const sourceVersion = prior.sourcePlanVersion ?? prior.version;
    const sourcePlan = state.plans.find(p => p.version === sourceVersion);
    source = { sourceKind: 'plan-review', sourceVersion, sourceArtifact: prior.artifact,
      sourceArtifactHash: prior.artifactHash };
    ids = prior.findings.map(finding => finding.id);
    planFields.reviewSource = { artifact: prior.artifact, artifactHash: prior.artifactHash,
      planVersion: sourceVersion, planArtifact: sourcePlan?.artifact, planArtifactHash: sourcePlan?.artifactHash,
      workspaceHash: prior.hash };
    planFields.reviewRequired = prior.status !== 'passed' || prior.findings.some(f => f.blocking);
    if (input.revisionKind !== undefined && !['wording', 'design'].includes(input.revisionKind)) {
      throw Error('revisionKind 需要是 wording 或 design。');
    }
    const result = assessReviewCarry(state.plan, contract, prior, input.revisionKind);
    planFields.reviewCarryReason = result.reason;
    try {
      ensureArtifact(root, state, state.plan);
      verifyPlanReview(root, state, prior);
      if (!sourcePlan || !state.plan.markdown.startsWith(renderPlan(validateContract(state.plan.contract), '')) ||
          (draft.sourcePlanHash && draft.sourcePlanHash !== state.plan.artifactHash) ||
          (draft.sourceArtifactHash && draft.sourceArtifactHash !== prior.artifactHash) || prior.hash !== baseline.hash) {
        throw Error('来源计划、评审或工作区指纹已变化。');
      }
      if (result.carry && prior.planInputHash && prior.planInputHash !== planInputHash(state)) {
        planFields.reviewCarryReason = '用户要求、补充或已答决策已变化，需要重新评审。';
      } else if (result.carry) {
        const linked = { ...prior, version: state.plan.version + 1, sourcePlanVersion: sourceVersion, sourcePlanHash: sourcePlan.artifactHash };
        verifyPlanReview(root, state, linked);
        review = linked;
        planFields.reviewCarriedOver = true;
      }
    } catch (error) {
      planFields.reviewCarryReason = '原评审证据已失效，需要重新评审。' + error.message;
    }
  }
  planFields.dispositions = mergePlanDecisions(previous, input.dispositions ?? [], source, ids);
  return { body, planFields, review };
}

function staleDraft(state) {
  const error = Error('计划草稿已变化或属于其他任务。请核对任务并合并最新草稿和答复。');
  error.latestDraft = state.draft;
  error.decisions = state.questions.filter(q => !q.runId && q.answer && !q.closed);
  throw error;
}

function currentPlanDraft(state, input) {
  const draft = state.draft;
  if (!isPlanDraft(draft) || input.taskId !== state.id || !matchesDraft(input, draft) ||
      (input.draftFile !== undefined && draft.draftFile !== input.draftFile) ||
      draft.baseVersion !== (state.plan?.version ?? 0)) staleDraft(state);
  return draft;
}

function stagedFile(dir, ticket) {
  if (!Number.isSafeInteger(ticket.draftRevision) || ticket.draftRevision < 0) throw Error('Invalid draft revision');
  return path.join(path.dirname(draftFile(dir, ticket.draftId)), ticket.draftId + '-' + ticket.draftRevision + '.save.json');
}

function readStaged(dir, ticket) {
  let raw;
  try { raw = readFile(stagedFile(dir, ticket)); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const staged = JSON.parse(raw);
  if (!matchesDraft(staged, ticket) || staged.draftId !== ticket.draftId ||
      (ticket.payloadHash && digest(JSON.stringify(staged.payload)) !== ticket.payloadHash)) {
    throw Error('暂存请求与计划草稿不匹配');
  }
  return staged;
}

// A checkpoint commits its new revision and intended text together. If the
// process stops before updating the editable file, the next writer finishes
// the same change under the task lock.
function finishCheckpoint(dir, state) {
  const pending = state.draft?.pendingEdit;
  if (!pending) return;
  const file = draftFile(dir, state.draft.draftId);
  const current = readFile(file);
  if (current !== pending.markdown) {
    if (digest(current) !== pending.previousHash) throw Error('中断后草稿又被编辑，请核对 pendingEdit 与草稿文件');
    atomicWrite(file, pending.markdown);
  }
  delete state.draft.pendingEdit;
  writeJson(path.join(dir, 'state.json'), state);
}

export function cancelPlanDraft(root, id, input) {
  return updateTask(root, id, state => {
    const draft = currentPlanDraft(state, input);
    if (!input.draftId || input.draftId !== draft.draftId || state.run) throw Error('取消需要当前草稿的完整票据');
    if (draft.supplementStart != null) state.supplements.splice(draft.supplementStart);
    for (const question of state.questions) {
      if (!question.closed && !question.runId && question.phase === draft.phase &&
          (question.scope?.draftId === draft.draftId || (!question.scope?.draftId && !question.submittedAt &&
          (question.scope?.baseVersion ?? draft.baseVersion) === draft.baseVersion))) {
        Object.assign(question, { closed: true, closedReason: 'draft-cancelled' });
      }
    }
    (state.archivedPlanDrafts ??= []).push({ ...draft, reason: 'cancelled', archivedAt: now() });
    state.draft = null;
    return { cancelledDraftId: draft.draftId, planVersion: state.plan?.version ?? null };
  });
}

export function hostStageModel(state) {
  const current = state.model;
  if (!sessionId() || current?.hostThreadId !== sessionId() || !['confirmed', 'session'].includes(current.source)) return null;
  return { model: current.model, effort: current.effort, source: current.source, hostThreadId: current.hostThreadId };
}

export function checkpointPlan(root, id, input) {
  return updateTask(root, id, state => {
    if (state.run) throw Error('请先完成当前运行');
    const draft = currentPlanDraft(state, input);
    initializeDraft(root, state);
    const dir = taskDir(root, id);
    if (readStaged(dir, draft)) throw Error('草稿已暂存待保存，请先重试 save-plan');
    const current = readDraftBody(dir, draft);
    const markdown = editBody(current, input);
    if (markdown === current) return draft;
    draft.pendingEdit = { previousHash: digest(current), markdown };
    draft.draftRevision = state.revision + 1;
    return draft;
  });
}

export function savePlan(root, id, input, { requireDraft = false } = {}) {
  // Give a pre-upgrade ticket a persistent identity before its first outbox
  // write, so even a failure publishing state.json can be retried by identity.
  if (input.taskId === id && !input.draftId) {
    const { draft } = readTask(root, id);
    if (isPlanDraft(draft) && !draft.draftId) openPlanDraft(root, id);
  }
  return updateTask(root, id, state => {
    const dir = taskDir(root, id);
    const receipt = state.plan?.saveReceipt;
    if (!state.draft && receipt && input.taskId === id && matchesDraft(input, receipt) &&
        state.plan.version === receipt.baseVersion + 1) {
      const saved = readStaged(dir, receipt);
      if (!saved) throw Error('缺少草稿的保存回执');
      confirmReplay(input, saved.payload);
      ensureArtifact(root, state, state.plan);
      return new Unchanged(state.plan);
    }
    if (state.run) throw Error('Complete or recover the active run before replacing its plan');
    if (pendingQuestions(state)) throw Error('Answer pending decisions before saving the plan');
    const guarded = requireDraft || state.draft || input.draftRevision !== undefined || input.draftId !== undefined || input.taskId !== undefined;
    const draft = guarded ? currentPlanDraft(state, input) : null;
    const current = state.plan?.version ?? 0;
    if (input.baseVersion !== undefined && input.baseVersion !== current) throw Error('Plan version changed; reload the latest plan.');
    const staged = draft && readStaged(dir, draft);
    let payload;
    if (staged) {
      confirmReplay(input, staged.payload);
      payload = staged.payload;
    } else {
      payload = savePayload(input);
      if (input.fromDraft === true && draft) payload.markdown = readDraftBody(dir, draft);
      if (payload.contract === undefined && draft && state.plan) payload.contract = state.plan.contract;
    }
    requiredText(payload.markdown, 'plan markdown');
    const contract = validateContract(payload.contract);
    const aliases = { deliverables: contract.deliverables, scope: contract.allowedChanges, acceptance: contract.acceptanceCriteria };
    for (const [key, value] of Object.entries(aliases)) {
      if (payload[key] !== undefined && JSON.stringify(payload[key]) !== JSON.stringify(value)) {
        throw Error('旧计划字段 ' + key + ' 与结构化交付目标冲突，请核对后保存');
      }
    }
    const baseline = snapshot(root);
    const { body, planFields, review } = preparePlanReview(root, state, draft, payload, contract, baseline);
    const markdown = renderPlan(contract, renderPlanDecisions(body, planFields.dispositions));
    const version = current + 1;
    const artifact = 'plan-v' + version + '.md';
    const ticket = draft ? draftCredentials(draft) : null;
    const stageModel = staged ? staged.stageModel ?? null : hostStageModel(state);
    const hostThreadId = staged ? staged.hostThreadId ?? staged.stageModel?.hostThreadId ?? null : sessionId();
    if (ticket && !staged) writeJson(stagedFile(dir, ticket), { ...ticket, payload, stageModel, hostThreadId });
    const plan = { ...payload, ...aliases, ...ticket, ...planFields, contract, body, markdown, version, hash: baseline.hash,
      artifact, artifactHash: digest(markdown), stageModel, hostThreadId, createdAt: now(),
      saveReceipt: ticket && { ...ticket, payloadHash: digest(JSON.stringify(payload)) } };
    atomicWrite(path.join(dir, artifact), markdown);
    state.plans.push(plan);
    state.plan = plan;
    state.planReview = review;
    state.resultReview = null;
    state.reviewTickets = {};
    state.draft = null;
    return plan;
  });
}

function subject(state, kind) {
  if (!['plan', 'result'].includes(kind)) throw Error('Unknown review kind');
  if (!state.plan) throw Error('Save a plan first');
  const version = state.plan.version;
  if (kind === 'plan') return { version };
  if (!state.delivery || state.delivery.planVersion !== version) throw Error('A delivery for the current plan is required');
  return { version, deliveryId: requiredText(state.delivery.id, 'delivery ID') };
}

// Pin structured evidence in the independently archived report. A changed task
// index must not silently narrow the next fix review's dependency scope.
function reuseMarker(review) {
  const hash = digest(JSON.stringify([review.contextHash, review.hash, review.deliveryId, review.coverage, review.findings]));
  return '<!-- kit-result-evidence ' + hash + ' -->';
}

function resultContextHash(state, focus, ticket) {
  return digest(JSON.stringify([state.plan.artifactHash, state.plan.contract, state.requirement, state.supplements,
    state.questions.filter(q => q.answer && !q.closed).map(q => [q.id, q.prompt, q.answer]),
    state.planReview?.token, focus, ticket.browserRequired, ticket.browserReview,
    ...(ticket.hostThreadId ? [ticket.hostThreadId] : []),
    hostname(), process.platform, process.arch, process.version]));
}

function coverageFor(root, state, workspace, ticket, focus) {
  const dir = taskDir(root, state.id);
  let reuseEvidence = false;
  let previousRules, baseline;
  if (state.resultReview?.version === state.plan.version && state.resultReview.coverageVersion === 1) {
    try {
      ensureArtifact(root, state, state.resultReview);
      const saved = reviewedSnapshot(root, state, state.resultReview);
      previousRules = scanScope(saved);
      const previous = state.resultReview;
      const fix = state.delivery.action === 'fix' && previous.deliveryId !== state.delivery.id;
      reuseEvidence = (!fix || previous.markdown.endsWith(reuseMarker(previous))) &&
        previous.contextHash === ticket.contextHash && ticket.contextHash === resultContextHash(state, focus, ticket) &&
        (fix || (previous.deliveryId === state.delivery.id && saved.hash === workspace.hash)) &&
        saved.checksHash === workspace.checksHash && rulesDigest(saved) === rulesDigest(workspace) &&
        isDeepStrictEqual(previousRules, scanScope(workspace));
      if (reuseEvidence) baseline = saved;
    }
    catch { /* Review the files afresh when the previous artifact was edited or removed. */ }
  }
  const coverage = expectedCoverage(state, workspace, name => readFile(path.join(dir, name)), reuseEvidence, baseline);
  if (previousRules && !isDeepStrictEqual(previousRules, coverage.rules)) {
    coverage.ruleChanges.push({ deliveryId: state.resultReview.deliveryId, stage: 'review', before: previousRules, after: coverage.rules });
  }
  return coverage;
}

function copyChecksFor(state, target, changes) {
  const checks = state.plan.contract?.requiredCopyChecks ?? [];
  const abandoned = state.delivery.abandonedReview;
  // Replanning can be cancelled after archiving the active review. Restore its
  // obligations unless a newer review has since been saved for the delivery.
  const archivedTicket = abandoned?.previousReviewToken === (state.resultReview?.token ?? null) && abandoned.ticket;
  const previous = [state.reviewTickets.result, archivedTicket, state.resultReview].find(record => record?.version === target.version &&
    record.deliveryId === target.deliveryId && record.copyChecks);
  return mergeCopyChecks(previous?.copyChecks ?? checks, changes);
}

export function beginReview(root, id, kind, { draft = false, focus = '', reviewScope, freshReviewRunId, refresh = false, returnDraft = false, fromPlan, browserRequired = false, browserReview = false, hostReview = false, copyChecks, expectedTicket, expectedDeliveryId } = {}) {
  return updateTask(root, id, state => {
    if (state.run) throw Error('Complete or recover the active run before opening a review');
    if ((expectedTicket !== undefined && !isDeepStrictEqual(expectedTicket, state.draft?.ticket ?? null)) ||
        (expectedDeliveryId !== undefined && expectedDeliveryId !== state.delivery?.id)) throw Error('评审票据或交付已变化，请核对当前交付。');
    if (copyChecks !== undefined && !(kind === 'result' && draft && hostReview)) throw Error('仅主会话成果评审可以绑定副本验收要求。');
    if (freshReviewRunId !== undefined) {
      const previous = state.runs?.at(-1);
      if (kind !== 'plan' || !previous || previous.id !== freshReviewRunId || previous.action !== 'review-plan' ||
          previous.planVersion !== state.plan?.version) throw Error('原评审运行已变化，请重新查看恢复结果。');
    }
    if (draft && kind !== 'result') throw Error('Only the result review has a host review draft');
    if (refresh && !(draft && state.draft?.phase === 'review')) throw Error('No result review draft to refresh');
    if (fromPlan !== undefined) {
      if (!draft || kind !== 'result' || typeof fromPlan?.command !== 'string' ||
          !/^\$kit(?:-plan|\s+plan)(?:\s|$)/u.test(fromPlan.command) ||
          !fromPlan.choiceKey || fromPlan.choiceKey !== resultPlanningAdvice(root, state).choiceKey) {
        throw Error('规划选择已变化，请重发原规划命令。');
      }
      if (state.draft?.phase === 'review' && !refresh) {
        if (copyChecks !== undefined) amendReviewCopyChecks(root, state, state.draft.ticket, copyChecks);
        state.draft.returnToPlan = fromPlan.command;
        return state.draft;
      }
    }
    if (!refresh && (state.draft || pendingQuestions(state))) throw Error('Finish the active draft and unanswered decisions first');
    const target = subject(state, kind);
    ensureArtifact(root, state, state.plan);
    const workspace = snapshot(root);
    const ticket = { taskId: id, kind, ...target, token: randomUUID(), hash: workspace.hash, rulesHash: rulesDigest(workspace) };
    if (kind === 'plan') {
      const scope = reviewScope ?? (focus.trim() ? null : 'full');
      if (!['full', 'partial'].includes(scope) || (scope === 'partial' && !focus.trim())) {
        throw Error('计划评审有关注点时须明确 reviewScope 为 full 或 partial，局部评审需要说明范围');
      }
      ticket.reviewScope = scope;
      if (focus.trim()) ticket.focus = focus.trim();
    }
    const resultFocus = refresh && !focus ? state.draft.focus : focus;
    if (kind === 'result') {
      if (typeof browserRequired !== 'boolean' || typeof browserReview !== 'boolean') throw Error('浏览器评审选项须为布尔值。');
      const previous = state.resultReview;
      const priorTicket = refresh && state.draft.ticket;
      ticket.coverageVersion = 1;
      const checks = copyChecksFor(state, target, copyChecks);
      if (checks.length) ticket.copyChecks = checks;
      if (hostReview) {
        if (!draft) throw Error('主会话成果评审需要草稿。');
        Object.assign(ticket, reviewHostBinding(root, state));
        (state.hostReviewActivity ??= []).push({ hostThreadId: ticket.hostThreadId, token: ticket.token, at: now() });
      }
      ticket.browserRequired = browserRequired || (previous?.version === target.version && previous.browser?.required === true) ||
        priorTicket?.browserRequired === true;
      ticket.browserReview = browserReview || ticket.browserRequired || priorTicket?.browserReview === true;
      ticket.contextHash = resultContextHash(state, resultFocus, ticket);
    }
    if (refresh) {
      const previous = state.reviewTickets.result;
      if (!previous || previous.token !== state.draft.ticket?.token) throw Error('评审票据已变化');
      for (const q of state.questions) {
        if (!q.closed && q.phase === 'review' && (q.reviewToken === previous.token || (!q.reviewToken && !q.runId))) {
          Object.assign(q, { closed: true, closedReason: 'review-superseded' });
        }
      }
    }
    state.reviewTickets[kind] = ticket;
    const prior = state.resultReview;
    const continuingReview = draft && prior?.status === 'incomplete' && prior.version === target.version &&
      prior.deliveryId === target.deliveryId && prior.hash === ticket.hash;
    const returnToPlan = fromPlan?.command ?? state.draft?.returnToPlan ?? (continuingReview ? prior.returnToPlan : undefined);
    if (draft) state.draft = { phase: 'review', baseVersion: target.version, focus: resultFocus,
      ...(returnToPlan && { returnToPlan }),
      ticket, evidenceVersion: 2, coverage: coverageFor(root, state, workspace, ticket, resultFocus),
      ...(hostReview && { commandWindow: startCommandWindow(ticket.hostThreadId) }),
      ...(state.delivery?.commandSummary && { commandSummary: state.delivery.commandSummary }),
      ...(state.delivery?.commandLog && { commandLog: state.delivery.commandLog }) };
    return returnDraft ? state.draft : ticket;
  });
}

function amendReviewCopyChecks(root, state, ticket, changes) {
  const issued = state.reviewTickets.result;
  if (state.run || state.draft?.phase !== 'review' || !issued?.hostThreadId ||
      !isDeepStrictEqual(issued, ticket) || !isDeepStrictEqual(issued, state.draft.ticket) ||
      !currentReviewHost(root, state, issued) || issued.version !== state.plan?.version ||
      issued.deliveryId !== state.delivery?.id || state.delivery.planVersion !== issued.version) {
    throw Error('副本验收的评审票据或任务绑定已变化，请核对当前草稿。');
  }
  const workspace = snapshot(root);
  if (workspace.hash !== issued.hash || rulesDigest(workspace) !== issued.rulesHash) {
    throw Error('工作区或扫描规则已变化，请用 restart-review 重新评审。');
  }
  const checks = copyChecksFor(state, issued, changes);
  if (isDeepStrictEqual(checks, issued.copyChecks ?? [])) return false;
  if (stagedHostReview(root, state)) throw Error('此票据已有暂存报告，请先恢复报告或使用 restart-review。');
  issued.copyChecks = checks;
  state.draft.ticket = issued;
  return true;
}

export function updateReviewCopyChecks(root, id, ticket, changes) {
  return updateTask(root, id, state => amendReviewCopyChecks(root, state, ticket, changes)
    ? state.draft : new Unchanged(state.draft));
}

export function currentReviewHost(root, state, ticket) {
  const binding = reviewHostBinding(root, state);
  return binding.hostThreadId === ticket?.hostThreadId && binding.hostSelection === ticket.hostSelection;
}

export function reviewHostBinding(root, state) {
  const host = sessionId();
  const dir = directory(root, ['.codex-workflow', 'sessions']);
  const binding = host && readBinding(path.join(dir, sessionKey(host) + '.json'));
  if (binding?.id !== state.id || process.env.CODEX_KIT_CHILD === '1' ||
      state.runs?.some(run => run.threadId === host && run.executor !== 'host')) {
    throw Error('请在绑定当前任务的主会话进行成果评审。');
  }
  return { hostThreadId: host, hostSelection: binding.selection ?? null };
}

function continueFindings(previous, issued, findings, checks, isFix) {
  if (!previous || previous.version !== issued.version || (!isFix &&
      (previous.deliveryId !== issued.deliveryId || previous.hash !== issued.hash))) return findings;
  const submitted = new Map(findings.map(item => [item.id, item]));
  const merged = [...findings];
  for (const defect of previous.findings.filter(item => item.kind === 'defect' || (isFix && item.blocking))) {
    const item = submitted.get(defect.id);
    if (!item && isFix && checks?.some(check => check.description === '复核 ' + defect.id &&
        check.status === 'passed' && typeof check.evidence === 'string' && check.evidence.trim())) continue;
    if (!item) merged.push(defect);
    else if (isFix && item.kind === defect.kind && item.blocking && defect.blocking && item.reassesses == null &&
        defect.paths?.length && defect.paths.every(path => item.paths?.includes(path)) &&
        (item.kind === 'environment' || checks?.some(check => check.description === '复核 ' + defect.id &&
          ['failed', 'blocked'].includes(check.status) && typeof check.evidence === 'string' && check.evidence.trim()))) {
      // Keep the original obligation open when its explicit recheck failed.
      // A new description or expanded affected paths can add evidence, but
      // cannot silently replace the original issue or mark it resolved.
      merged[merged.indexOf(item)] = { ...item, priorOpenFinding: defect.priorOpenFinding ??
        { token: previous.token, description: defect.description, evidence: defect.evidence } };
    } else if (item.reassesses !== defect.id &&
        (item.kind !== defect.kind || item.description !== defect.description || item.blocking !== defect.blocking)) {
      throw Error(defect.id + ' 已用于此前的' + defect.kind + ' 发现。新问题使用新编号；改变原结论请标明 reassesses 并写明核验依据。');
    }
  }
  return merged;
}

// Host notes are scoped to the original ticket. A refreshed ticket starts with no notes.
export function checkpointReviewNotes(root, id, { ticket, notesRevision, markdown }) {
  requiredText(markdown, 'review notes');
  return updateTask(root, id, state => {
    const issued = state.draft?.ticket;
    if (issued?.hostThreadId && !currentReviewHost(root, state, issued)) throw Error('主会话或任务绑定已变化，请用 restart-review 重新取证。');
    if (state.run || state.draft?.phase !== 'review' || !issued || !ticket ||
        !isDeepStrictEqual(issued, ticket) || snapshot(root).hash !== issued.hash) {
      throw Error('评审来源已变化，请重新核对当前票据。');
    }
    state.reviewNotes ??= {};
    const old = state.reviewNotes[issued.token];
    const revision = old?.revision ?? 0;
    if (old && markdown === old.markdown && (notesRevision === revision || notesRevision === revision - 1)) return new Unchanged(old);
    if (notesRevision !== revision) throw Error('评审笔记已更新，请读取当前笔记后重试。');
    const note = { revision: revision + 1, ticket: issued, markdown };
    if (issued.hostThreadId) (state.hostReviewActivity ??= []).push({ hostThreadId: issued.hostThreadId, token: issued.token, at: now() });
    state.draft.notesRevision = note.revision;
    state.reviewNotes[issued.token] = note;
    return note;
  });
}

// A validated final submission can be recovered even if publishing the report or
// state failed. The task lock serializes staging and publication for this token.
function hostReviewReceipt(root, id, ticket) {
  if (ticket?.taskId !== id || ticket.kind !== 'result' || !uuid.test(ticket.token)) throw Error('无效的成果评审票据');
  return path.join(taskDir(root, id), 'review-result-' + ticket.token + '.submission.json');
}

export function stagedHostReview(root, state) {
  const ticket = state.draft?.ticket;
  return state.draft?.phase === 'review' && ticket?.coverageVersion === 1 && fs.existsSync(hostReviewReceipt(root, state.id, ticket));
}

export function reportHash(report) {
  const json = JSON.stringify(report, (_key, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  return digest(json);
}

function reviewProjectChecks(root, input, requireObserved = false) {
  const { projectCheckReview: _storedSummary, ...report } = input;
  const project = projectChecksView(root);
  if (project.error) return { ...report, status: 'incomplete', projectCheckReview: { error: project.error } };
  let status = namedCheckStatus(project.checks, report.namedChecks);
  if (status === 'passed' && report.reviewerCommandChecks?.some(check => check.verification === 'failed' ||
      (check.lastExitCode !== null && check.lastExitCode !== 0))) status = 'failed';
  if (requireObserved && report.reviewerCommandChecks?.some(check => check.lastExitCode === null || check.verification === 'unverified')) status = 'incomplete';
  if (!project.checks.length) return report;
  const reported = new Set((report.namedChecks ?? []).map(row => row.name));
  report.projectCheckReview = { status, missing: project.checks.filter(row => !reported.has(row.name)) };
  if (status === 'incomplete') report.status = 'incomplete';
  else if (status === 'failed' && (!report.status || report.status === 'passed')) report.status = 'changes-requested';
  return report;
}

export function saveHostReview(root, id, input, validate) {
  const { ticket, ...fields } = input;
  const file = hostReviewReceipt(root, id, ticket);
  const receipt = fs.existsSync(file) ? JSON.parse(readFile(file)) : null;
  if (receipt && !isDeepStrictEqual(receipt.ticket, ticket)) throw Error('评审票据已变化');
  if (!receipt && !Object.keys(fields).length) throw Error('此票据尚无待重试的正式报告');
  const validateResult = fields => reviewProjectChecks(root, validate(fields), !!ticket.hostThreadId);
  if (ticket.hostThreadId && receipt) {
    if (receipt.reportHash !== reportHash(receipt.report)) throw Error('暂存的主评审报告校验失败，请用 restart-review 重新核实。');
    if (Object.keys(fields).length && receipt.inputHash !== reportHash(fields)) throw Error('重试的正式报告与已暂存内容不同');
    return saveReview(root, id, 'result', ticket, receipt.report, { hostReceipt: file, inputHash: receipt.inputHash });
  }
  let report = validateResult(Object.keys(fields).length ? fields : receipt.report);
  if (receipt) {
    const stored = validateResult(receipt.report);
    if (!isDeepStrictEqual(stored, report)) throw Error('重试的正式报告与已暂存内容不同');
    report = stored;
  }
  return saveReview(root, id, 'result', ticket, report, { hostReceipt: file, inputHash: reportHash(fields) });
}

function verifyResultReviewer(state, ticket, receiptSource, report) {
  const { run, delivery, plan } = state;
  const authors = new Set([plan.hostThreadId, plan.stageModel?.hostThreadId, delivery.threadId,
    delivery.stageModel?.threadId, delivery.stageModel?.hostThreadId]);
  for (const write of state.runs ?? []) {
    if (write.planVersion !== plan.version || !writingRun(write)) continue;
    if (write.executor === 'host') {
      for (const id of write.authorHostIds ?? [write.hostThreadId, write.answerHostSessionId]) authors.add(id);
    } else authors.add(write.threadId);
  }
  const interrupted = receiptSource === 'child-interruption' && report.status === 'incomplete' && run?.browserReview &&
    (run.lastApprovalBlock || run.pendingApprovals?.length);
  if (run?.action !== 'review-result' || !verifiedChild(run) || authors.has(run.threadId) ||
      !isDeepStrictEqual(run.resultReviewTicket, ticket) ||
      (!interrupted && !['child-response', 'child-history', 'saved-response'].includes(receiptSource))) {
    throw Error('成果评审须由本轮独立评审线程提交匹配票据的回执。');
  }
}

export function saveReview(root, id, kind, ticket, report, options = {}) {
  return updateTask(root, id, reviewMutation(root, id, kind, ticket, report, options));
}

function reviewMutation(root, id, kind, ticket, report, { hostReceipt, recoveredRunId, receiptSource, inputHash, receiptEvidence }, archive) {
  if (kind === 'result' && !hostReceipt) report = reviewProjectChecks(root, report);
  requiredText(report.markdown, 'review markdown');
  checkedItems(report.findings, 'finding');
  for (const f of report.findings) {
    if (typeof f.blocking !== 'boolean' || !['defect', 'suggestion', 'environment', 'test'].includes(f.kind)) {
      throw Error('Each finding needs a classification and boolean blocking flag');
    }
    requiredText(f.description, 'finding description');
    requiredText(f.evidence, 'finding evidence');
  }
  const blocking = report.findings.some(f => f.blocking || (kind === 'result' && f.kind === 'defect'));
  const status = report.status ?? (blocking ? 'changes-requested' : 'passed');
  if (!(kind === 'plan' ? (ticket?.reviewScope === 'partial' ? ['passed', 'changes-requested', 'blocked', 'incomplete'] :
      ['passed', 'changes-requested', 'blocked']) : ['passed', 'changes-requested', 'incomplete']).includes(status)) {
    throw Error('Invalid review status: ' + status);
  }
  if (status === 'passed' && blocking) throw Error('Passed review conflicts with its findings');
  return state => {
    if (kind === 'result' && ticket?.hostThreadId && (!hostReceipt || state.run || receiptSource ||
        !currentReviewHost(root, state, ticket))) throw Error('主会话或任务绑定已变化，请用 restart-review 重新取证。');
    if (hostReceipt && !state.draft) {
      const previous = state.resultReview;
      if (state.run || !previous || previous.token !== ticket.token || previous.version !== state.plan?.version ||
          previous.deliveryId !== state.delivery?.id || previous.hash !== ticket.hash || previous.hash !== snapshot(root).hash ||
          previous.submissionHash !== reportHash(report)) throw Error('成果评审票据或重试内容已变化');
      for (const key of ['taskId','kind','version','deliveryId','coverageVersion','rulesHash','copyChecks']) {
        if (!isDeepStrictEqual(ticket[key], previous[key])) throw Error('无效的成果评审票据');
      }
      ensureArtifact(root, state, previous);
      reviewedSnapshot(root, state, previous);
      return new Unchanged(previous);
    }
    if (pendingQuestions(state)) throw Error('Answer pending decisions before saving the review');
    if (kind === 'result' && state.draft?.phase === 'review' &&
        (state.draft.evidenceVersion !== 2 || !state.draft.coverage)) {
      throw Error('请先 restart-review 并重新验证升级前的评审草稿。');
    }
    if (state.draft && !(kind === 'result' && state.draft.phase === 'review' && state.draft.ticket?.token === ticket?.token)) {
      throw Error('Review does not match the active draft');
    }
    const run = archive?.run ?? state.run;
    if (recoveredRunId !== undefined && (!run || run.id !== recoveredRunId ||
        run.action !== 'review-' + kind || (kind === 'plan' && run.planReviewToken && run.planReviewToken !== ticket?.token))) {
      throw Error('待恢复的评审运行或票据已变化');
    }
    if (run && (run.action !== 'review-' + kind || (run.status !== 'running' && recoveredRunId === undefined))) {
      throw Error('An active run owns this task');
    }
    if (kind === 'result' && !ticket?.hostThreadId && (run || state.delivery?.executor === 'host' || receiptSource)) {
      verifyResultReviewer(state, ticket, receiptSource, report);
    }
    const target = subject(state, kind);
    const issued = archive ? ticket : state.reviewTickets[kind];
    if (!issued || !ticket || !isDeepStrictEqual(issued, ticket) ||
        issued.version !== target.version || issued.deliveryId !== target.deliveryId) throw Error('Review ticket expired or superseded');
    ensureArtifact(root, state, state.plan);
    if (kind === 'result' && issued.coverageVersion !== 1) throw Error('重新开始成果评审以生成逐文件清单（restart-review）。');
    const workspace = snapshot(root);
    if (rulesDigest(workspace) !== issued.rulesHash) {
      throw Error(kind === 'result' ? '扫描规则已变化，请运行 restart-review 重新评审成果。' : '扫描规则已变化，请重新运行计划评审。');
    }
    if (workspace.hash !== issued.hash) throw Error('Workspace changed during review; start a fresh review');
    const artifact = 'review-' + kind + '-' + issued.token + '.md';
    const stageModel = run?.actualModel && run?.actualEffort
      ? { model: run.actualModel, effort: run.actualEffort, source: 'child', threadId: run.threadId }
      : kind === 'result' && hostReceipt ? hostStageModel(state) : null;
    const review = { ...report, ...issued, status, artifact, stageModel, createdAt: now() };
    if (kind === 'result' && issued.hostThreadId) {
      Object.assign(review, { executor: 'host', receiptSource: 'host-review', reviewerThreadId: issued.hostThreadId });
    }
    if (kind === 'plan' && run?.planReviewProtocol === 2) {
      if (!verifiedChild(run) || run.planReviewToken !== issued.token ||
          [state.plan.hostThreadId, state.plan.stageModel?.hostThreadId].includes(run.threadId) ||
          !['child-response', 'child-history', 'saved-response'].includes(receiptSource)) {
        throw Error('计划评审须提交绑定本轮票据的独立子线程回执。');
      }
      Object.assign(review, { runId: run.id, reviewerThreadId: run.threadId, receiptSource });
      if (receiptEvidence) review.receiptEvidence = receiptEvidence;
      const answered = state.questions.filter(q => q.runId === run.id && q.submittedAt && !q.closed);
      const inputs = archive?.inputs ?? state;
      const decisions = [...promptDecisions(inputs), ...answered].flatMap(q => [q.prompt, ...[q.answer].flat()]);
      review.status = planReportStatus(report, [state.requirement, ...(state.supplements ?? []), ...decisions]);
      for (const item of review.findings.filter(f => f.blocking)) {
        const [basis] = item.blockingBasis;
        review.markdown += '\n\n' + item.id + ' · 要求：' + basis.requirement + '\n\n失败场景：' + basis.failureScenario +
          '\n\n证据：' + item.evidence + '\n\n关闭条件：' + basis.closesWhen;
      }
      if (planInputHash(inputs) !== run.planInputHash) throw Error('用户要求或决策在评审期间发生变化，请重新核验。');
      review.planInputHash = planInputHash({ ...state, planReview: review });
      review.planArtifactHash = state.plan.artifactHash;
      if (issued.reviewScope === 'full') recordPlanDispute(state, review);
    }
    if (kind === 'result' && run) {
      Object.assign(review, { receiptSource, runId: run.id, reviewerThreadId: run.threadId });
    }
    delete review.returnToPlan;
    if (kind === 'result' && state.draft?.returnToPlan) review.returnToPlan = state.draft.returnToPlan;
    if (kind === 'plan' && issued.reviewScope === 'partial') {
      if (!Array.isArray(report.unreviewed) || !report.unreviewed.length ||
          report.unreviewed.some(area => typeof area !== 'string' || !area.trim())) throw Error('局部评审需要列出未审范围');
      if (review.status === 'passed') review.status = 'incomplete';
      review.markdown += '\n\n## 未审范围\n' + report.unreviewed.map(area => '- ' + area).join('\n');
    }
    if (kind === 'result') {
      review.deliveryOutcome = state.delivery.outcome;
      review.approvedSuggestionIds = [];
      for (const item of review.findings) {
        if (item.approval !== undefined && !(item.kind === 'suggestion' && item.approval?.inScope === true &&
            typeof item.approval.userRequest === 'string' && item.approval.userRequest.trim() &&
            typeof item.approval.scopeEvidence === 'string' && item.approval.scopeEvidence.trim() &&
            state.plan.contract.deliverables.some(d => d.id === item.approval.deliverableId))) {
          throw Error('建议授权需要用户原话、当前交付项编号和范围内依据');
        }
        if (item.approval) review.approvedSuggestionIds.push(item.id);
      }
      review.coverage = saveCoverage(coverageFor(root, state, workspace, issued, state.draft?.focus ?? ''), report.coverage);
      if (run && review.coverage.recheck) run.resultReviewMode = review.coverage.recheck.mode;
      review.snapshotFile = 'review-result-' + issued.token + '.snapshot.json';
      writeJson(path.join(taskDir(root, id), review.snapshotFile), workspace);
      delete review.complete;
      review.findings = continueFindings(state.resultReview, issued, review.findings, report.checks, state.delivery.action === 'fix');
      const { general, engineering } = reviewCheckSections(review.coverage.files, report.checks);
      if (engineering.length) review.checks = [...general, ...engineering];
      if (!review.coverage.complete || engineering.some(check => check.status === 'blocked')) review.status = 'incomplete';
      else if (review.findings.some(f => f.kind === 'environment' && f.blocking)) review.status = 'incomplete';
      else if (review.status === 'passed' && review.findings.some(f => f.kind === 'defect' || f.blocking)) review.status = 'changes-requested';
      const warnings = state.delivery.contractWarnings ?? [];
      if (report.changeAssessment !== undefined && typeof report.changeAssessment !== 'string') throw Error('changeAssessment 需要提供文字依据');
      if (warnings.length && review.status === 'passed' && !report.changeAssessment?.trim()) {
        review.status = 'incomplete';
      }
      const scopeNotes = warnings.length ? ['## 任务目标与实际变化', ...warnings,
        report.changeAssessment || '待核对实际变化及交付证据。'].join('\n\n') : '';
      const checkLines = [];
      if (report.projectCheckReview) {
        checkLines.push('## 成果评审复核项目检查');
        if (report.projectCheckReview.error) checkLines.push(report.projectCheckReview.error);
        else {
          const evidence = compareCheckEvidence(state.delivery, report);
          review.projectCheckReview = { ...report.projectCheckReview, source: hostReceipt ? 'host-review' : 'independent-review', evidence };
          const describe = row => row ? [row.status, row.exitCode ?? '无退出码', JSON.stringify(row.evidence)].join('  ') : '缺少记录';
          for (const { name, command, author, observed, reviewer, reviewerObserved } of evidence) {
            checkLines.push('    ' + name + '  ' + JSON.stringify(command),
              '    作者报告  ' + describe(author),
              '    本轮命令记录  ' + observed.verification + '  ' + (observed.lastExitCode ?? '无退出码'),
              '    评审复跑  ' + describe(reviewer),
              '    复跑命令记录  ' + reviewerObserved.verification + '  ' + (reviewerObserved.lastExitCode ?? '无退出码'));
          }
        }
      }
      const notes = [report.markdown, scopeNotes, checkLines.join('\n')].filter(Boolean).join('\n\n');
      review.markdown = coverageMarkdown(notes, review.status, review.coverage, review.findings, general, engineering);
    }
    if (hostReceipt) {
      review.submissionHash = reportHash(report);
      if (fs.existsSync(hostReceipt)) {
        const staged = JSON.parse(readFile(hostReceipt));
        review.stageModel = staged.stageModel ?? null;
        if (!isDeepStrictEqual(staged.report, report)) throw Error('正式报告已暂存，请使用原票据重试或重新开始评审');
      } else writeJson(hostReceipt, { ticket: issued, report, stageModel, inputHash, reportHash: reportHash(report) });
    }
    const ratings = review.findings.filter(finding => finding.severity);
    if (ratings.length) {
      review.markdown += '\n\n## 发现严重度与是否阻塞\n\n' + ratings.map(finding =>
        [finding.id, finding.severity, finding.blocking ? '阻塞' : '不阻塞'].join(' · ')).join('\n\n');
    }
    if (kind === 'result') review.markdown += '\n\n' + reuseMarker(review);
    review.artifactHash = digest(review.markdown);
    atomicWrite(path.join(taskDir(root, id), artifact), review.markdown);
    state.reviews.push(review);
    state[kind + 'Review'] = review;
    delete state.reviewTickets[kind];
    if (kind === 'result') state.draft = null;
    return review;
  };
}

function completedArchivedReviewTurn(run) {
  if (run.dispatch !== 'acknowledged' || !run.turnId) return false;
  const { turnCompleted, recovery } = run;
  if (recovery?.turnId && recovery.turnId !== run.turnId) return false;
  if (['failed', 'interrupted', 'inProgress'].includes(recovery?.threadStatus)) return false;
  if (!turnCompleted) return recovery?.threadStatus === 'completed' && recovery.turnId === run.turnId;
  // exec verifies the turn ID in its native journal after reporting completion.
  return turnCompleted.status === 'completed' && (turnCompleted.turnId === run.turnId ||
    (run.transport === 'exec' && turnCompleted.turnId === undefined));
}

function selectedReviewRoute(state, q) {
  if (!Array.isArray(q.options) || q.options.length !== 2 ||
      [q.header, q.context, q.explanation, q.impact].some(value => value !== undefined)) return false;
  const [first, second] = q.options;
  if (q.key === 'review-choice' && q.prompt === '实施前先评审？' && q.answer === '先评审' && second === '本次跳过') {
    return first === q.answer || isDeepStrictEqual(first, { label: q.answer, description: '读取当前计划' });
  }
  // A legacy gate may include details about the missing review and describe
  // the implementation scope in its unselected option.
  const version = state.plan.version;
  const skip = '跳过本次计划评审门禁，直接实施 v' + version;
  const introduction = '当前 plan-v' + version + ' 尚未在 Kit 中正式入库有效计划评审';
  if (q.key !== 'skip_plan_review_v' + version || second !== '先重新执行 $kit-review-plan 取得正式入库评审' ||
      q.answer !== second || typeof first !== 'string' || !first.startsWith(skip) ||
      !/^(?:（[^（）\r\n]+）)?$/u.test(first.slice(skip.length)) || !q.prompt?.startsWith(introduction)) return false;
  return /^(?:（[^（）\r\n]+）)?。请选择跳过本次计划评审门禁直接进入[^。！？，；\r\n]*实施，还是先重新执行计划评审？$/u.test(q.prompt.slice(introduction.length));
}

// A routing answer entered after the turn was archived chooses how to continue.
// The reviewer never saw it. All other decisions must match the original inputs.
function archivedPlanInputs(state, run) {
  if (planInputHash(state) === run.planInputHash) return { inputs: state };
  const candidates = state.questions.filter(q => {
    const scope = q.scope;
    const created = Date.parse(q.createdAt);
    const history = q.history?.length === 1 && q.history[0];
    return !q.closed && q.phase === 'implement' && q.runId === null && q.reviewToken === null &&
      scope?.phase === 'implement' && scope.runId === null && scope.baseVersion === state.plan.version &&
      scope.reviewToken === null && scope.draftId === null && scope.deliveryId === null &&
      created > Date.parse(run.finishedAt) && history?.previous === null && history.answer === q.answer &&
      Date.parse(history.at) >= created && selectedReviewRoute(state, q);
  });
  if (candidates.length !== 1) return { inputs: state };
  const [route] = candidates;
  return { inputs: { ...state, questions: state.questions.filter(q => q !== route) }, navigationQuestionId: route.id };
}

function archivedPlanTicket(root, state, run, inputs) {
  if (!uuid.test(run.id) || !uuid.test(run.planReviewToken) || run.planReviewProtocol !== 2 ||
      !verifiedChild(run) || !run.hostThreadId || !completedArchivedReviewTurn(run)) {
    throw Error('归档缺少匹配的独立子线程、完成回合或原始票据。');
  }
  if (run.beforeFile !== run.id + '.before.json' || !run.beforeHash || !run.reviewMaterials) {
    throw Error('归档缺少本轮评审材料或执行前快照。');
  }
  const before = readSnapshot(root, state.id, run.beforeFile, run.beforeHash);
  const focus = run.focus?.trim();
  const ticket = { taskId: state.id, kind: 'plan', version: run.planVersion, token: run.planReviewToken,
    hash: before.hash, rulesHash: rulesDigest(before), reviewScope: run.reviewScope, ...(focus && { focus }) };
  if (!['full', 'partial'].includes(ticket.reviewScope) || (ticket.reviewScope === 'partial' && !focus) ||
      (run.planReviewTicket !== undefined && !isDeepStrictEqual(run.planReviewTicket, ticket)) ||
      (state.reviewTickets.plan && !isDeepStrictEqual(state.reviewTickets.plan, ticket))) {
    throw Error('归档评审范围或原始票据不一致。');
  }
  const sections = verifyReviewMaterials(taskDir(root, state.id), run, ticket);
  if (!sections || sections.reviewScope !== ticket.reviewScope || (sections.focus ?? '').trim() !== (focus ?? '') ||
      !isDeepStrictEqual(sections.plan, state.plan) || sections.requirement !== state.requirement ||
      !isDeepStrictEqual(sections.supplements ?? [], state.supplements ?? []) ||
      !isDeepStrictEqual(sections.decisions, JSON.parse(JSON.stringify(promptDecisions(inputs)))) ||
      !isDeepStrictEqual(sections.planReview ?? null, state.planReview ?? null)) {
    throw Error('归档材料与当前计划、要求、决策或评审范围不一致。');
  }
  return ticket;
}

export function tryRecoverArchivedPlanReview(root, id, options = {}) {
  let runId = options.expectedRunId;
  try {
    return updateTask(root, id, state => {
      const run = state.runs?.at(-1);
      runId ??= run?.id;
      return recoverArchivedPlanReview(root, id, state, run, options);
    });
  } catch (error) {
    if (runId) error.runId ??= runId;
    throw error;
  }
}

function recoverArchivedPlanReview(root, id, state, run, { focus = '', reviewScope, expectedRunId }) {
  if (expectedRunId !== undefined && (!uuid.test(expectedRunId) || run?.id !== expectedRunId)) {
    return new Unchanged({ reason: '指定的运行与最近归档不匹配，请重新核对运行 ID。', runId: expectedRunId });
  }
  if (state.run) return new Unchanged({ reason: '当前任务仍有活动运行，请先接续原运行。', runId: state.run.id });
  if (pendingQuestions(state)) return new Unchanged({ reason: '请先回答当前任务的待答决策。', runId: run?.id ?? null });
  const noMatch = new Unchanged(expectedRunId === undefined ? null :
    { reason: '指定归档与当前计划、请求范围或待恢复状态不匹配。', runId: expectedRunId });
  const scope = reviewScope ?? (focus.trim() ? undefined : 'full');
  if (!state.plan || run?.action !== 'review-plan' || !scope ||
      (Number.isInteger(run.planVersion) && run.planVersion !== state.plan.version) ||
      ((typeof run.focus === 'string' || run.focus == null) && (run.focus ?? '').trim() !== focus.trim()) ||
      (['full', 'partial'].includes(run.reviewScope) && run.reviewScope !== scope)) return noMatch;
  try {
    const previous = state.planReview;
    if (run.status === 'completed' && run.recovery?.archivedReceipt && previous?.runId === run.id &&
        previous.token === run.planReviewToken && !state.reviewTickets.plan && !state.draft &&
        previous.planInputHash === planInputHash(state) && previous.hash === snapshot(root).hash) {
      ensureArtifact(root, state, state.plan);
      verifyPlanReview(root, state, previous);
      return new Unchanged({ report: previous });
    }
    if (run.status !== 'interrupted' || !(run.rawFile || run.rawHash || run.recovery?.receiptError ||
        run.turnCompleted?.status === 'completed' || run.recovery?.threadStatus === 'completed')) return noMatch;
    const { inputs, navigationQuestionId } = archivedPlanInputs(state, run);
    const ticket = archivedPlanTicket(root, state, run, inputs);
    if (run.rawFile !== run.id + '.raw.txt' || !run.rawHash) throw Error('归档缺少本轮原始回执。');
    const bytes = readFile(path.join(taskDir(root, id), run.rawFile), null);
    if (digest(bytes) !== run.rawHash) throw Error('归档原始回执的 SHA-256 指纹不符。');
    const { report, repairs } = parsePlanReceipt(bytes.toString('utf8'));
    validatePlanReceipt(report, ticket, run);
    const receiptSource = 'saved-response';
    const receiptEvidence = { rawHash: run.rawHash, repairs, ...(navigationQuestionId && { navigationQuestionId }) };
    const saved = reviewMutation(root, id, 'plan', ticket, report, { recoveredRunId: run.id, receiptSource, receiptEvidence }, { run, inputs })(state);
    run.status = 'completed';
    run.recovery = { ...run.recovery, archivedReceipt: true, runId: run.id, receiptSource, ...receiptEvidence, recoveredAt: now() };
    return { report: saved };
  } catch (error) {
    // A transient I/O or publication failure can be retried with the same
    // evidence. Only a missing input file or a rejected receipt calls for review.
    const cause = error.code ? error : error.cause;
    const missingEvidence = cause?.code === 'ENOENT' && typeof cause.path === 'string' &&
      path.dirname(cause.path) === taskDir(root, id) && [run.rawFile, run.beforeFile, run.reviewMaterials?.file,
        state.plan.artifact, state.planReview?.artifact].includes(path.basename(cause.path));
    const receiptErrors = ['KIT_EMPTY_PLAN_RECEIPT', 'KIT_INVALID_PLAN_RECEIPT', 'KIT_INVALID_PLAN_SHAPE', 'FINGERPRINT'];
    if (cause?.code && !missingEvidence && !receiptErrors.includes(cause.code)) {
      error.code ??= cause.code;
      throw error;
    }
    return new Unchanged({ reason: error.message, runId: run.id });
  }
}

function evaluateGate(root, state, action, { skipReview = false, ids, reviewToken, retryDeliveryId }, workspaceHash) {
  const denied = reason => ({ ok: false, reason });
  if (!['implement', 'fix'].includes(action)) return denied('Unknown execution action');
  if (['running', 'starting', 'waiting', 'queued', 'interrupted'].includes(state.run?.status)) return denied('A run requires completion or recovery');
  if (pendingQuestions(state)) return denied('Answer the pending decisions');
  if (state.draft || Object.keys(state.reviewTickets).length) return denied('Complete the pending draft or review');
  if (!state.plan) return denied('Save a plan first');
  try {
    const contract = validateContract(state.plan.contract);
    if (!state.plan.markdown.startsWith(renderPlan(contract, ''))) return denied('交付目标与保存的计划正文不一致，请重新规划');
    checkOtherWriters(root, state.id);
    ensureArtifact(root, state, state.plan);
    const { version: planVersion } = state.plan;
    const receipt = () => ({ ok: true, hash: workspaceHash(), planVersion });
    if (action === 'implement') {
      if (state.delivery?.planVersion === planVersion) {
        const d = state.delivery;
        const run = state.runs?.findLast(item => item.id === d.id);
        if (retryDeliveryId !== d.id || d.action !== 'implement' || d.changesDetected !== false || !d.error ||
            run?.id !== d.id || run.status !== 'interrupted' || !run.recovery?.confirmedFailure ||
            !Array.isArray(d.kitFilesChanged) || d.kitFilesChanged.length || installationChanges(root, run.kitFilesBefore)?.length !== 0 ||
            !d.beforeHash || d.beforeHash !== d.afterHash || state.reviews.some(r => r.deliveryId === d.id) ||
            verifiedDeliverySnapshot(root, state, 'before').hash !== verifiedDeliverySnapshot(root, state, 'after').hash ||
            workspaceHash() !== d.afterHash) return denied('This plan has already been executed');
      } else if (retryDeliveryId !== undefined) return denied('待重试的交付已经变化');
      const review = state.planReview;
      if (!review && state.plan.reviewRequired) return denied('来源评审含阻塞项，请先重新评审修订结果。');
      if (review) {
        verifyPlanReview(root, state, review);
        if (review.status !== 'passed' || review.findings.some(f => f.blocking)) return denied('Revise the plan or resolve its review findings');
        if (review.version === planVersion) {
          const check = receipt();
          if (review.hash === check.hash && (!review.planInputHash || review.planInputHash === planInputHash(state))) return check;
          if (skipReview === true) return { ...check, skippedPlanReview: true };
        }
      }
      if (skipReview === true) return { ...receipt(), skippedPlanReview: true };
      return denied('Review the current plan and workspace, or explicitly skip plan review');
    }
    const review = state.resultReview;
    const delivery = state.delivery;
    if (!delivery || delivery.planVersion !== planVersion || !review || review.version !== planVersion ||
        review.deliveryId !== delivery.id) return denied('Review the current delivery and workspace');
    ensureArtifact(root, state, review);
    const baseline = reviewedSnapshot(root, state, review);
    if (rulesDigest(baseline) !== rulesDigest(snapshotPolicy(root))) return denied('扫描规则已变化，请重新评审成果');
    const defects = review.findings.filter(f => f.kind === 'defect').map(f => f.id);
    const suggestions = reviewToken && reviewToken === review.token ? review.findings.filter(f => f.kind === 'suggestion' &&
      review.approvedSuggestionIds?.includes(f.id) && f.approval?.inScope === true &&
      contract.deliverables.some(d => d.id === f.approval.deliverableId)).map(f => f.id) : [];
    const selected = ids ?? defects;
    if (!Array.isArray(selected) || !selected.length || new Set(selected).size !== selected.length ||
        selected.some(key => !defects.includes(key) && !suggestions.includes(key))) return denied('Select confirmed in-scope defect IDs or approved suggestions with the current review token');
    const check = receipt();
    if (review.hash !== check.hash) return denied('Review the current delivery and workspace');
    return { ...check, deliveryId: delivery.id, ids: selected };
  } catch (error) { return denied(error.message); }
}

export function gate(root, id, action, options = {}, state = readTask(root, id), workspaceHash = () => snapshot(root).hash) {
  return evaluateGate(root, state, action, options, workspaceHash);
}

function workspaceReader(read) {
  let workspace, failure;
  return () => {
    if (failure) throw failure;
    try { return workspace ??= read(); }
    catch (error) { failure = error; throw error; }
  };
}

export function statusGates(root, id, state = readTask(root, id), readWorkspace = () => snapshot(root)) {
  if (state.id !== id) throw Error('Status state belongs to a different task');
  let scanned;
  const getWorkspace = workspaceReader(() => scanned = readWorkspace());
  let currentHash = null;
  const workspaceHash = () => currentHash = getWorkspace().hash;
  const implementation = evaluateGate(root, state, 'implement', {}, workspaceHash);
  const repair = evaluateGate(root, state, 'fix', {}, workspaceHash);
  if (!currentHash && !state.run && (state.planReview || state.resultReview)) {
    try { workspaceHash(); } catch { /* Report the unverified fingerprint. */ }
  }
  const advice = resultPlanningAdvice(root, state, getWorkspace);
  const delivery = state.delivery?.planVersion === state.plan?.version ? state.delivery : null;
  const retry = delivery?.error && delivery.action === 'implement' && delivery.changesDetected === false
    ? evaluateGate(root, state, 'implement', { retryDeliveryId: delivery.id, skipReview: true }, workspaceHash) : null;
  const skipAllowed = !delivery && !implementation.ok && evaluateGate(root, state, 'implement', { skipReview: true }, workspaceHash).ok;
  const approved = state.resultReview?.approvedSuggestionIds;
  const approvedRepair = approved?.length ? evaluateGate(root, state, 'fix', {
    ids: approved, reviewToken: state.resultReview.token,
  }, workspaceHash) : null;
  return { implementation, repair, approvedRepair, retry, skipAllowed, currentHash, advice, specificProjectOutputs: scanned?.specificProjectOutputs ?? null };
}
