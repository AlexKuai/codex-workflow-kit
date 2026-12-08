import fs from 'node:fs';
import path from 'node:path';
import { hostname } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { snapshot } from './snapshot.mjs';
import { expectedCoverage, saveCoverage, coverageMarkdown } from './coverage.mjs';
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
  }
  return current;
}

function checkedId(id) {
  if (typeof id !== 'string' || !uuid.test(id)) throw Error('Invalid task ID');
  return id;
}

export function taskDir(root, id) {
  return directory(root, ['.codex-workflow', 'tasks', checkedId(id)]);
}

function readFile(file) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const prior = fs.lstatSync(file, { bigint: true });
    // An atomic replacement may unlink this inode while lstat is collecting its metadata.
    if (prior.isFile() && prior.nlink === 0n) continue;
    if (!prior.isFile() || prior.nlink !== 1n) throw Error('Unsafe workflow file: ' + file);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const opened = fs.fstatSync(fd, { bigint: true });
      if (opened.isFile() && opened.dev === prior.dev && opened.ino === prior.ino) return fs.readFileSync(fd, 'utf8');
      // Another writer may have published a complete replacement between
      // lstat and open. Validate the new directory entry before reading it.
    } finally { fs.closeSync(fd); }
  }
  throw Error('Workflow file changed repeatedly while opening: ' + file);
}

function renamePublished(source, target) {
  const deadline = Date.now() + 2000;
  for (;;) {
    try { fs.renameSync(source, target); return; }
    catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || Date.now() >= deadline) throw error;
      Atomics.wait(sleepBuffer, 0, 0, 10);
    }
  }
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
  if (binding.id !== null) checkedId(binding.id);
  binding.requests ??= {};
  return binding;
}

function changeBinding(root, session, operation) {
  const key = sessionKey(session);
  const folder = directory(root, ['.codex-workflow', 'sessions'], true);
  const lockDir = directory(root, ['.codex-workflow', 'sessions', key], true);
  const file = path.join(folder, key + '.json');
  return locked(lockDir, key, () => operation(readBinding(file), file), true);
}

function conciseTitle(title, requirement) {
  const line = (title?.trim() || requirement).trim().replace(/\s+/gu, ' ');
  const characters = [...line];
  return characters.length <= 48 ? line : characters.slice(0, 47).join('') + '…';
}

function publishTask(root, id, requirement, { planning, title, creationKey } = {}) {
  const parent = directory(root, ['.codex-workflow', 'tasks'], true);
  const draft = planning ? { phase: 'plan', taskId: id, draftRevision: 0, baseVersion: 0, focus: requirement } : null;
  const state = {
    id, revision: 0, createdAt: now(), requirement, title: conciseTitle(title, requirement), supplements: [], creationKey,
    model: null, plan: null, planReview: null,
    delivery: null, resultReview: null, run: null, draft, questions: [], plans: [], reviews: [], reviewTickets: {},
  };
  const staging = path.join(path.dirname(parent), '.new-' + randomUUID());
  fs.mkdirSync(staging, { mode: 0o700 });
  try {
    writeJson(path.join(staging, 'state.json'), state);
    renamePublished(staging, path.join(parent, id));
  } catch (error) {
    fs.rmSync(path.join(staging, 'state.json'), { force: true });
    fs.rmdirSync(staging);
    throw error;
  }
}

function select(binding, id) {
  binding.id = id;
  binding.selection = randomUUID();
}

export function createTask(root, requirement, session, options = {}) {
  requiredText(requirement, 'task requirement');
  return changeBinding(root, session, (binding, file) => {
    const id = randomUUID();
    publishTask(root, id, requirement, options);
    select(binding, id);
    writeJson(file, binding);
    return id;
  });
}

export function createPlanningTask(root, requirement, { requestId, title } = {}, session) {
  requiredText(requirement, 'task requirement');
  const key = digest(requiredText(requestId, 'creation request ID'));
  const requirementHash = digest(requirement);
  return changeBinding(root, session, (binding, file) => {
    let request = binding.requests[key];
    const creationReplay = !!request;
    if (!request) {
      request = { id: randomUUID(), requirementHash, title: conciseTitle(title, requirement),
        selection: binding.selection ?? null, complete: false };
      binding.requests[key] = request;
      // Reserve an ID first. Replay can finish either remaining write after
      // a crash and cannot undo a user's subsequent choice in this session.
      writeJson(file, binding);
    }
    if (request.requirementHash !== requirementHash) throw Error('Creation request ID already belongs to a different requirement');
    const id = checkedId(request.id);
    let existing;
    try { existing = readTask(root, id); }
    catch (error) { if (error.code !== 'ENOENT' || request.complete) throw error; }
    if (existing && existing.creationKey !== key) throw Error('Creation request does not match the published task');
    if (!existing) publishTask(root, id, requirement, { planning: true, title: request.title, creationKey: key });
    if (!request.complete) {
      if ((binding.selection ?? null) === request.selection) select(binding, id);
      request.complete = true;
      writeJson(file, binding);
    }
    return { id, creationReplay, boundTaskId: binding.id };
  });
}

export function readTask(root, id) {
  const state = JSON.parse(readFile(path.join(taskDir(root, id), 'state.json')));
  if (state.id !== id || !Number.isSafeInteger(state.revision) || state.revision < 0) throw Error('Invalid workflow task state');
  // Derive a stable credential for an existing planning draft on first access.
  // The next mutation persists it along with the original notes and answers.
  if (['plan', 'revise-plan'].includes(state.draft?.phase) && state.draft.draftRevision == null) {
    Object.assign(state.draft, { taskId: id, draftRevision: state.revision });
  }
  return state;
}

export function useTask(root, id, session) {
  return changeBinding(root, session, (binding, file) => {
    readTask(root, id);
    select(binding, id);
    writeJson(file, binding);
    return id;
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
      if (error.code === 'ENOENT') return { slot, owner: null };
      throw error;
    }
    if (!uuid.test(owner.token) || !Number.isSafeInteger(owner.pid) || owner.pid <= 0 || seen.has(owner.token)) throw Error('Invalid state lock owner');
    if (!fs.existsSync(path.join(dir, 'retired-' + owner.token))) return { slot, owner };
    seen.add(owner.token);
    slot = path.join(dir, 'state-' + owner.token + '.lock');
  }
}

function recoverLock(dir, id, failIfLive = true) {
  const { owner } = currentLock(dir);
  if (!owner || (owner.taskId && owner.taskId !== id)) return { recovered: false };
  if (owner.host !== hostname()) throw Error('State lock is owned by another host');
  try { process.kill(owner.pid, 0); }
  catch (error) {
    if (error.code !== 'ESRCH') throw Error('Cannot verify state lock owner: ' + error.message);
    try { fs.writeFileSync(path.join(dir, 'retired-' + owner.token), now(), { flag: 'wx', mode: 0o600 }); }
    catch (writeError) { if (writeError.code !== 'EEXIST') throw writeError; }
    return { recovered: true, pid: owner.pid };
  }
  if (failIfLive) throw Error('State lock has a live owner (PID ' + owner.pid + ')');
  return { recovered: false };
}

export function recoverStateLock(root, id) {
  const task = recoverLock(taskDir(root, id), id);
  const workspace = recoverLock(directory(root, ['.codex-workflow']), id);
  return task.recovered ? task : workspace;
}

function acquire(dir, claim, id, recoverDead) {
  const started = Date.now();
  for (;;) {
    const { slot, owner } = currentLock(dir);
    if (owner && recoverDead && recoverLock(dir, id, false).recovered) continue;
    if (!owner) {
      try { fs.renameSync(claim, slot); return slot; }
      catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      }
    }
    if (Date.now() - started > 15000) throw Error('Task state is locked; use the recovery action to check the owner');
    Atomics.wait(sleepBuffer, 0, 0, 30);
  }
}

function locked(dir, id, mutate, recoverDead = false) {
  const token = randomUUID();
  const claim = path.join(dir, '.claim-' + token);
  fs.mkdirSync(claim, { mode: 0o700 });
  let slot;
  try {
    writeJson(path.join(claim, 'owner.json'), { token, taskId: id, pid: process.pid, host: hostname(), createdAt: now() });
    slot = acquire(dir, claim, id, recoverDead);
    return mutate();
  } finally {
    if (slot) renamePublished(slot, claim);
    fs.rmSync(path.join(claim, 'owner.json'), { force: true });
    fs.rmdirSync(claim);
  }
}

const writingRun = run => run?.action === 'implement' || run?.action === 'fix';

export function listTasks(root) {
  try { return fs.readdirSync(directory(root, ['.codex-workflow', 'tasks'])).filter(name => uuid.test(name)).sort(); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

function nextStep(state, verified) {
  const pending = state.questions.filter(q => !q.closed && q.answer == null).length;
  if (pending) return '等待回答 ' + pending + ' 个问题';
  if (state.run) return state.run.status === 'interrupted' || verified?.live === false ? '接续中断的运行' : '查看运行状态';
  if (state.draft) return { plan: '继续规划', 'revise-plan': '继续修订计划', review: '继续成果评审' }[state.draft.phase];
  if (!state.plan) return '开始规划';
  if (state.delivery?.planVersion === state.plan.version) {
    const review = state.resultReview;
    if (!review || review.deliveryId !== state.delivery.id) return '交付已就绪，待评审';
    if (verified?.resultReview === 'stale') return '重新评审当前交付';
    if (verified?.resultReview === 'unverified') return '核对成果评审是否仍有效';
    if (review.status === 'passed' && (review.coverageVersion !== 1 || !review.coverage?.complete)) return '重新核对逐文件评审覆盖';
    if (review.status === 'passed') return verified ? '成果评审已通过' : '核对已通过的成果评审是否仍有效';
    if (review.findings.some(f => f.kind === 'defect')) return verified?.repair?.ok ? '按成果评审修复缺陷' : '核对已记录的待修缺陷';
    return '继续核对成果评审';
  }
  if (!state.planReview) return '评审计划';
  if (verified?.planReview === 'stale') return '重新评审当前计划';
  if (state.planReview.status !== 'passed') return '根据评审修订计划';
  return verified?.implementation?.ok ? '按已评审计划实现' : '核对计划评审是否仍有效';
}

export function taskSummary(state, currentId = null, verified) {
  let stage = 'plan';
  if (state.planReview) stage = 'review-plan';
  if (state.delivery && state.delivery.planVersion === state.plan?.version) stage = state.delivery.action || 'implement';
  if (state.resultReview && state.resultReview.deliveryId === state.delivery?.id) stage = 'review';
  stage = state.run?.action || state.draft?.phase || stage;
  return { id: state.id, title: conciseTitle(state.title, state.requirement), stage, current: state.id === currentId,
    updatedAt: state.updatedAt ?? state.createdAt, nextStep: nextStep(state, verified) };
}

export function taskSummaries(root, currentId = null) {
  return listTasks(root).map(id => taskSummary(readTask(root, id), currentId))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}

export function continuePlan(root, id, focus = '') {
  if (typeof focus !== 'string') throw Error('Planning supplement must be text');
  return updateTask(root, id, state => {
    if (state.run || (state.draft && state.draft.phase !== 'plan') || Object.keys(state.reviewTickets ?? {}).length) {
      throw Error('Finish the current run, revision, or review before continuing the plan');
    }
    state.supplements ??= [];
    if (focus.trim()) state.supplements.push(focus);
    if (!state.draft) {
      state.draft = { phase: 'plan', taskId: id, draftRevision: state.revision + 1,
        baseVersion: state.plan?.version ?? 0, focus: focus.trim() ? focus : state.requirement };
    } else if (focus.trim()) {
      state.draft.draftRevision = state.revision + 1;
    }
    state.draft.supplements = [...state.supplements];
    return state.draft;
  });
}

function checkOtherWriters(root, id) {
  for (const other of listTasks(root)) {
    if (other !== id && writingRun(readTask(root, other).run)) {
      throw Error('Workspace has a writing run in task ' + other + '; finish it or use $kit use and $kit resume to reconcile it.');
    }
  }
}

export function updateTask(root, id, mutate) {
  const dir = taskDir(root, id);
  return locked(dir, id, () => {
    const state = readTask(root, id);
    const wasWriting = writingRun(state.run);
    const previousRunId = state.run?.id;
    const revision = state.revision;
    const result = mutate(state);
    if (result && typeof result.then === 'function') throw Error('Task state updates must be synchronous');
    if (state.id !== id) throw Error('Cannot change task ID');
    state.revision = revision + 1;
    state.updatedAt = now();
    const publish = () => writeJson(path.join(dir, 'state.json'), state);
    if (writingRun(state.run) && (!wasWriting || previousRunId !== state.run.id)) {
      // Another task has its own state lock. Serialize only the transition
      // into writing so both tasks cannot pass the check before publishing.
      locked(directory(root, ['.codex-workflow']), id, () => {
        checkOtherWriters(root, id);
        if (state.run.beforeHash && snapshot(root).hash !== state.run.beforeHash) throw Error('Workspace changed before the writing run could start');
        publish();
      });
    } else publish();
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

export function savePlan(root, id, input, { requireDraft = false } = {}) {
  requiredText(input.markdown, 'plan markdown');
  checkedItems(input.deliverables, 'deliverable');
  if (!input.deliverables.length) throw Error('At least one deliverable is required');
  for (const item of input.deliverables) requiredText(item.description, 'deliverable description');
  for (const key of ['scope', 'acceptance']) {
    if (!Array.isArray(input[key]) || !input[key].length) throw Error('Plan requires ' + key);
    for (const item of input[key]) requiredText(item, key);
  }
  return updateTask(root, id, state => {
    if (state.run) throw Error('Complete or recover the active run before replacing its plan');
    if (pendingQuestions(state)) throw Error('Answer pending decisions before saving the plan');
    const draft = state.draft;
    if ((requireDraft || draft || input.draftRevision !== undefined) &&
        (!draft || !['plan', 'revise-plan'].includes(draft.phase) || input.taskId !== id ||
         input.draftRevision !== draft.draftRevision || input.baseVersion !== draft.baseVersion)) {
      const error = Error('计划草稿已变化或属于其他任务，请核对任务并合并最新草稿和答复。');
      error.latestDraft = draft;
      error.decisions = state.questions.filter(q => !q.runId && q.answer && !q.closed);
      throw error;
    }
    const current = state.plan?.version ?? 0;
    if (input.baseVersion !== undefined && input.baseVersion !== current) throw Error('Plan version changed; reload the latest plan.');
    const version = current + 1;
    const artifact = 'plan-v' + version + '.md';
    const baseline = snapshot(root);
    const plan = { ...input, version, hash: baseline.hash, artifact, artifactHash: digest(input.markdown), createdAt: now() };
    atomicWrite(path.join(taskDir(root, id), artifact), plan.markdown);
    state.plans.push(plan);
    state.plan = plan;
    state.planReview = null;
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

function coverageFor(root, state, workspace) {
  const dir = taskDir(root, state.id);
  let reuseEvidence = false;
  if (state.resultReview?.version === state.plan.version && state.resultReview.coverageVersion === 1) {
    try { ensureArtifact(root, state, state.resultReview); reuseEvidence = true; }
    catch { /* Review the files afresh when the previous artifact was edited or removed. */ }
  }
  return expectedCoverage(state, workspace, name => readFile(path.join(dir, name)), reuseEvidence);
}

export function beginReview(root, id, kind, { draft = false, focus = '', refresh = false, returnDraft = false } = {}) {
  return updateTask(root, id, state => {
    if (state.run) throw Error('Complete or recover the active run before opening a review');
    if (draft && kind !== 'result') throw Error('Only the result review has a host review draft');
    if (refresh && !(draft && state.draft?.phase === 'review')) throw Error('No result review draft to refresh');
    if (!refresh && (state.draft || pendingQuestions(state))) throw Error('Finish the active draft and unanswered decisions first');
    const target = subject(state, kind);
    ensureArtifact(root, state, state.plan);
    const workspace = snapshot(root);
    const ticket = { taskId: id, kind, ...target, token: randomUUID(), hash: workspace.hash };
    if (kind === 'result') ticket.coverageVersion = 1;
    state.reviewTickets[kind] = ticket;
    if (draft) state.draft = { phase: 'review', baseVersion: target.version, focus: refresh ? state.draft.focus : focus,
      ticket, evidenceVersion: 2, coverage: coverageFor(root, state, workspace) };
    return returnDraft ? state.draft : ticket;
  });
}

function continueFindings(previous, issued, findings) {
  if (!previous || previous.deliveryId !== issued.deliveryId ||
      previous.version !== issued.version || previous.hash !== issued.hash) return findings;
  const submitted = new Map(findings.map(item => [item.id, item]));
  const merged = [...findings];
  for (const defect of previous.findings.filter(item => item.kind === 'defect')) {
    const item = submitted.get(defect.id);
    if (!item) merged.push(defect);
    else if (item.reassesses !== defect.id &&
        (item.kind !== defect.kind || item.description !== defect.description || item.blocking !== defect.blocking)) {
      throw Error(defect.id + ' 已用于已确认缺陷。新问题使用新编号；重新认定该缺陷请标明 reassesses 并写明核验依据。');
    }
  }
  return merged;
}

export function saveReview(root, id, kind, ticket, report) {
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
  if (!(kind === 'plan' ? ['passed', 'changes-requested', 'blocked'] : ['passed', 'changes-requested', 'incomplete']).includes(status)) {
    throw Error('Invalid review status: ' + status);
  }
  if (status === 'passed' && blocking) throw Error('Passed review conflicts with its findings');
  return updateTask(root, id, state => {
    if (pendingQuestions(state)) throw Error('Answer pending decisions before saving the review');
    if (kind === 'result' && state.draft?.phase === 'review' &&
        (state.draft.evidenceVersion !== 2 || !state.draft.coverage)) {
      throw Error('请先 restart-review 并重新验证升级前的评审草稿。');
    }
    if (state.draft && !(kind === 'result' && state.draft.phase === 'review' && state.draft.ticket?.token === ticket?.token)) {
      throw Error('Review does not match the active draft');
    }
    if (state.run && !(state.run.action === 'review-plan' && kind === 'plan' && state.run.status === 'running')) {
      throw Error('An active run owns this task');
    }
    const target = subject(state, kind);
    const issued = state.reviewTickets[kind];
    if (!issued || !ticket || Object.keys(issued).some(k => issued[k] !== ticket[k]) ||
        issued.version !== target.version || issued.deliveryId !== target.deliveryId) throw Error('Review ticket expired or superseded');
    ensureArtifact(root, state, state.plan);
    if (kind === 'result' && issued.coverageVersion !== 1) throw Error('重新开始成果评审以生成逐文件清单（restart-review）。');
    const workspace = snapshot(root);
    if (workspace.hash !== issued.hash) throw Error('Workspace changed during review; start a fresh review');
    const artifact = 'review-' + kind + '-' + issued.token + '.md';
    const review = { ...report, ...issued, status, artifact, createdAt: now() };
    if (kind === 'result') {
      review.coverage = saveCoverage(coverageFor(root, state, workspace), report.coverage);
      delete review.complete;
      review.findings = continueFindings(state.resultReview, issued, review.findings);
      if (!review.coverage.complete) review.status = 'incomplete';
      else if (review.status === 'passed' && review.findings.some(f => f.kind === 'defect')) review.status = 'changes-requested';
      review.markdown = coverageMarkdown(report.markdown, review.status, review.coverage, review.findings);
    }
    review.artifactHash = digest(review.markdown);
    atomicWrite(path.join(taskDir(root, id), artifact), review.markdown);
    state.reviews.push(review);
    state[kind + 'Review'] = review;
    delete state.reviewTickets[kind];
    if (kind === 'result') state.draft = null;
    return review;
  });
}

function evaluateGate(root, state, action, { skipReview = false, ids }, workspaceHash) {
  const denied = reason => ({ ok: false, reason });
  if (!['implement', 'fix'].includes(action)) return denied('Unknown execution action');
  if (['running', 'starting', 'waiting', 'queued', 'interrupted'].includes(state.run?.status)) return denied('A run requires completion or recovery');
  if (pendingQuestions(state)) return denied('Answer the pending decisions');
  if (state.draft || Object.keys(state.reviewTickets).length) return denied('Complete the pending draft or review');
  if (!state.plan) return denied('Save a plan first');
  try {
    checkOtherWriters(root, state.id);
    ensureArtifact(root, state, state.plan);
    const { version: planVersion } = state.plan;
    const receipt = () => ({ ok: true, hash: workspaceHash(), planVersion });
    if (action === 'implement') {
      if (state.delivery?.planVersion === planVersion) return denied('This plan has already been executed');
      const review = state.planReview;
      if (review) {
        ensureArtifact(root, state, review);
        if (review.status !== 'passed' || review.findings.some(f => f.blocking)) return denied('Revise the plan or resolve its review findings');
        if (review.version === planVersion) {
          const check = receipt();
          if (skipReview === true || review.hash === check.hash) return check;
        }
      }
      if (skipReview === true) return receipt();
      return denied('Review the current plan and workspace, or explicitly skip plan review');
    }
    const review = state.resultReview;
    const delivery = state.delivery;
    if (!delivery || delivery.planVersion !== planVersion || !review || review.version !== planVersion ||
        review.deliveryId !== delivery.id) return denied('Review the current delivery and workspace');
    ensureArtifact(root, state, review);
    const defects = review.findings.filter(f => f.kind === 'defect').map(f => f.id);
    const selected = ids ?? defects;
    if (!Array.isArray(selected) || !selected.length || new Set(selected).size !== selected.length ||
        selected.some(key => !defects.includes(key))) return denied('Select confirmed in-scope defect IDs from the current review');
    const check = receipt();
    if (review.hash !== check.hash) return denied('Review the current delivery and workspace');
    return { ...check, deliveryId: delivery.id, ids: selected };
  } catch (error) { return denied(error.message); }
}

export function gate(root, id, action, options = {}, state = readTask(root, id), workspaceHash = () => snapshot(root).hash) {
  return evaluateGate(root, state, action, options, workspaceHash);
}

export function statusGates(root, id, state = readTask(root, id)) {
  if (state.id !== id) throw Error('Status state belongs to a different task');
  let currentHash = null;
  let failure;
  function workspaceHash() {
    if (failure) throw failure;
    try { return currentHash ??= snapshot(root).hash; }
    catch (error) { failure = error; throw error; }
  }
  const implementation = evaluateGate(root, state, 'implement', {}, workspaceHash);
  const repair = evaluateGate(root, state, 'fix', {}, workspaceHash);
  if (!currentHash && !failure && !state.run && (state.planReview || state.resultReview)) {
    // A pending decision may block both actions, while the saved verdict still
    // needs a current fingerprint. An unavailable fingerprint is unverified.
    try { workspaceHash(); } catch { /* currentHash remains null */ }
  }
  return { implementation, repair, currentHash };
}
