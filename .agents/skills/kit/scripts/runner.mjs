import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { beginReview, childExecution, gate, readSnapshot, readTask, runView, saveReview, snapshot, taskDir, Unchanged, updateTask, verifiedChild } from './store.mjs';
import { prepareTaskSnapshot } from './snapshot-backup.mjs';
import { installedFiles, installationChanges } from './package-files.mjs';
import { rulesDigest } from './snapshot.mjs';
import { inspectCodex, readChildTurn, runCodex } from './transport.mjs';
import { inspectExec, requireExecSettings, runExec } from './exec-transport.mjs';
import { projectTransport } from './project-config.mjs';
import { commandEvidence } from './command-evidence.mjs';
import { namedCheckStatus, projectChecksView } from './named-checks.mjs';
import { addQuestions, promptDecisions, submittedAnswers } from './questions.mjs';
export { addQuestions } from './questions.mjs';

const text = { type: 'string' };
const list = (items) => ({ type: 'array', items });
const choice = (...values) => ({ type: 'string', enum: values });
const record = (properties) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required: Object.keys(properties),
});
const finding = record({
  id: text,
  kind: choice('defect', 'suggestion', 'environment', 'test'),
  blocking: { type: 'boolean' },
  description: text,
  evidence: text,
});
const reviewSchema = record({
  status: choice('passed', 'changes-requested', 'blocked'),
  markdown: text,
  findings: list(finding),
});
const partialReviewSchema = record({ ...reviewSchema.properties,
  status: choice('passed', 'changes-requested', 'blocked', 'incomplete'), unreviewed: list(text) });
const outcome = choice('completed', 'partial', 'blocked');
const deliverySchema = record({
  outcome,
  markdown: text,
  deliverables: list(record({ id: text, status: outcome, evidence: text })),
  verification: list(
    record({ description: text, status: choice('passed', 'failed', 'blocked', 'not-applicable'), evidence: text }),
  ),
  unfinished: list(text),
});

const deliveryWithChecks = record({
  ...deliverySchema.properties,
  namedChecks: list(record({
    name: text, command: list(text), status: choice('passed', 'failed', 'skipped', 'blocked'),
    exitCode: { type: ['integer', 'null'] }, evidence: text,
  })),
});

export function requireSupportedEffort(effort, supported) {
  if (typeof effort !== 'string' || !effort || !supported?.includes(effort)) {
    throw Error('模型目录未列出该思考强度，请通过 $kit model 核对。');
  }
  return effort;
}

function validateShape(value, schema, path = 'result') {
  if (schema.type === 'array') {
    if (!Array.isArray(value)) throw Error(path + ' 必须是数组');
    value.forEach((item, index) => validateShape(item, schema.items, path + '[' + index + ']'));
  } else if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(path + ' 必须是对象');
    for (const key of Object.keys(schema.properties))
      validateShape(value[key], schema.properties[key], path + '.' + key);
  } else if (
    typeof value !== schema.type ||
    (schema.enum && !schema.enum.includes(value)) ||
    (typeof value === 'string' && !value.trim())
  ) {
    throw Error('无效字段 ' + path);
  }
}

function promptFor(action, state, options) {
  const instructions = {
    'review-plan':
      '在只读沙箱中独立评审计划。对照源码、原始需求、范围、验收项及已答决策。逐条提供证据，标出阻塞问题。不要修改项目。',
    implement: '执行获准的当前计划，只修改约定范围内的交付物，实际运行适当测试，并逐项报告证据。',
    fix: '先在当前成果中核实指定问题，只修复本轮选中的范围内问题，重跑相关检查。对所有计划交付项报告当前状态。',
  };
  const payload = {
    projectChecks: options.projectChecks,
    requirement: state.requirement,
    supplements: state.supplements?.length ? state.supplements : undefined,
    plan: state.plan,
    decisions: promptDecisions(state),
    focus: options.focus || undefined,
    reviewScope: options.reviewScope,
    planReview: state.planReview || undefined,
    ...(options.reviewRunId && { previousReviewQuestions: state.questions
      .filter(q => q.runId === options.reviewRunId)
      .map(q => ({ id: q.id, prompt: q.prompt, answer: q.answer, submitted: !!q.submittedAt })) }),
  };
  if (action === 'fix') {
    const { abandonedReview, ...previousDelivery } = state.delivery;
    payload.previousDelivery = previousDelivery;
    payload.selectedFindings = state.resultReview.findings.filter((f) => options.ids.includes(f.id));
  }
  let scopeInstruction;
  if (action === 'review-plan') {
    scopeInstruction = '逐条将原始需求、补充要求、已回答决策对应到交付项 ID 和验收要求。在评审正文记录对应关系；遗漏、相互矛盾或越权的条目必须指出。';
    if (options.reviewScope === 'partial') scopeInstruction = '只评审用户指定的范围，在 unreviewed 列出未审事项。局部结论不得代表整份计划。';
  } else if (state.plan.contract.kind === 'investigate') {
    scopeInstruction = '这是只读调查。用 markdown 交付完整报告，报告由宿主保存。禁止修改项目文件。';
  } else {
    scopeInstruction = '执行 contract 授权的修改，遵守 allowedChanges 和 excludedChanges。计划正文与授权矛盾时报告 blocked。报告应说明实际改动；既有成果已满足要求时，给出无需修改的具体证据。';
  }
  return [
    instructions[action],
    scopeInstruction,
    options.projectChecks && (action === 'review-plan'
      ? '核对计划是否覆盖配置的命名检查。配置错误时记录其影响。'
      : '在项目根目录按配置的 command 参数独立运行每项检查，遵守当前沙箱、权限和只读约定。namedChecks 逐项原样记录 name、command、实际退出码 exitCode、状态与证据。无法安全运行或没有退出码时用 skipped 或 blocked、null 和具体原因。'),
    '根据实际需求、当前计划和交付物判断范围。涉及代码调查、设计、修改或修复时，先读取以下 UTF-8 文件，按十三项工程维度核对代码部分。纯文档任务按文档目标验收。工程规则文件：' +
      fileURLToPath(new URL('../references/engineering.md', import.meta.url)),
    '你是独立执行者。使用当前工作目录；工作流元数据由主终端保存。不要调用 $kit、修改技能或写 .codex-workflow。按输出 schema 用中文回复。若需用户做决定，优先调用 request_user_input；不可用则报告 blocked 并写出具体问题。',
    action === 'review-plan'
      ? '每个发现写明依据和具体影响。'
      : 'unfinished 仅记录本次子 CLI 尚未完成的职责。后续主会话独立评审和 MCP 验收不属于本轮未完成项。completed 时 unfinished 必须为空，并至少报告一项有证据的检查；partial 或 blocked 需列明原因。',
    JSON.stringify(payload),
  ].filter(Boolean).join('\n\n');
}

function saveFile(root, id, filename, value) {
  writeFileSync(
    join(taskDir(root, id), filename),
    typeof value === 'string' ? value : JSON.stringify(value, null, 2),
    { flag: 'wx' },
  );
  return filename;
}

function owned(root, id, runId, fn) {
  return updateTask(root, id, (s) => {
    if (s.run?.id !== runId) throw Error('当前执行已结束或被接管');
    return fn(s);
  });
}

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

export function runIsLive(run) {
  return !!run && ['running', 'waiting'].includes(run.status) && alive(run.pid);
}

export function pollRun(root, id, { runId } = {}) {
  const state = readTask(root, id);
  const run = runId && runId !== state.run?.id
    ? state.runs?.find(r => r.id === runId)
    : state.run ?? state.runs?.at(-1);
  if (runId && !run) throw Error('运行 ID 不属于当前任务。');
  const current = !!run && run.id === state.run?.id;
  return { taskId: id, runId: run?.id ?? null, run: runView(run), current,
    live: current && runIsLive(run),
    questions: current ? state.questions.filter(q => q.runId === run.id && !q.closed && !q.submittedAt) : [] };
}

function activityStatus(state) {
  return state.run.pendingApprovals?.length || state.questions.some(q => q.runId === state.run.id && !q.closed && !q.submittedAt)
    ? 'waiting' : 'running';
}

async function ask(root, id, runId, phase, questions, signal, notify, requestId) {
  const { entries, created } = owned(root, id, runId, s => {
    if (!['running', 'waiting'].includes(s.run.status)) throw Error('子运行已结束');
    const count = s.questions.length;
    const entries = addQuestions(s, phase, questions, runId, requestId);
    if (count === s.questions.length) return new Unchanged({ entries, created: false });
    s.run.status = 'waiting';
    return { entries, created: true };
  });
  if (created) notify({ event: 'questions', runId, questions: entries });
  for (;;) {
    signal?.throwIfAborted();
    const state = readTask(root, id);
    if (state.run?.id !== runId || !['waiting', 'running'].includes(state.run.status))
      throw Error('等待回答时子运行已结束');
    if (entries.every(e => state.questions.some(q => q.id === e.id && !q.closed && q.answer != null))) {
      // The last correction and the handoff are serialized by the task lock.
      return owned(root, id, runId, s => {
        signal?.throwIfAborted();
        if (!['running', 'waiting'].includes(s.run.status)) throw Error('子运行已结束');
        const replay = entries.every(e => s.questions.some(q => q.id === e.id && q.submittedAt));
        const answers = submittedAnswers(s, entries);
        if (replay) return new Unchanged(answers);
        s.run.status = activityStatus(s);
        return answers;
      });
    }
    await delay(500, undefined, { signal });
  }
}

function withdrawQuestions(root, id, runId, requestId) {
  return owned(root, id, runId, s => {
    const group = s.questions.filter(q => q.runId === runId && q.requestId === requestId && !q.closed);
    if (!group.length) return new Unchanged(null);
    for (const q of group) {
      q.closed = true;
      q.closedReason = 'request-withdrawn';
      delete q.submittedAt;
    }
    s.run.status = activityStatus(s);
  });
}

function closeRunQuestions(state, runId) {
  for (const q of state.questions) {
    if (q.runId === runId && !q.submittedAt && !q.closed) {
      Object.assign(q, { closed: true, closedReason: 'run-interrupted' });
    }
  }
}

function completeReport(parsed, state) {
  validateShape(parsed, deliverySchema);
  // An interrupted execution may belong to a plan saved before structured goals.
  const expected = (state.plan.contract?.deliverables ?? state.plan.deliverables).map((x) => x.id).sort();
  const actual = parsed.deliverables.map((x) => x.id).sort();
  if (JSON.stringify(expected) !== JSON.stringify(actual)) throw Error('执行报告未逐项覆盖计划交付物');
  if (
    parsed.outcome === 'completed' &&
    (parsed.unfinished.length ||
      !parsed.verification.length ||
      parsed.deliverables.some((d) => d.status !== 'completed') ||
      parsed.verification.some((v) => ['failed', 'blocked'].includes(v.status)))
  )
    throw Error('执行报告的完成状态与验证证据矛盾');
  if (parsed.outcome !== 'completed' && !parsed.unfinished.length) throw Error('执行报告缺少未完成原因');
  const checks = state.run.projectChecks ?? [];
  const checkStatus = namedCheckStatus(checks, parsed.namedChecks);
  if (parsed.outcome === 'completed' && checkStatus !== 'passed') {
    const reason = checkStatus === 'failed' ? '项目命名检查失败。' : '项目命名检查尚未全部验证。';
    parsed.outcome = 'partial';
    parsed.unfinished.push(reason);
    parsed.markdown += '\n\n' + reason;
  }
}

function baseline(root, id, run) {
  if (!/^[0-9a-f-]{36}$/.test(run.id) || run.beforeFile !== run.id + '.before.json')
    throw Error('执行前快照引用无效');
  return readSnapshot(root, id, run.beforeFile, run.beforeHash);
}

function deliveryRecord(root, id, run, contract, parsed, error, receiptSource, before = baseline(root, id, run), after = prepareTaskSnapshot(root, id).publish()) {
  const afterFile = saveFile(root, id, run.id + '-' + randomUUID() + '.after.json', after);
  const changesDetected = before.hash !== after.hash;
  const contractWarnings = [];
  const kitFilesChanged = installationChanges(root, run.kitFilesBefore);
  if (kitFilesChanged?.length) contractWarnings.push('本次运行期间 Kit 安装文件发生变化，请核对 kitFilesChanged 中的路径。');
  const investigationDrift = contract?.kind === 'investigate' && changesDetected;
  const scopeChanged = rulesDigest(before) !== rulesDigest(after) ||
    JSON.stringify(before.specificProjectOutputs ?? []) !== JSON.stringify(after.specificProjectOutputs ?? []);
  if (scopeChanged) {
    contractWarnings.push('执行前后扫描范围已变化，请结合两份清单核对实际文件改动。');
  } else if (investigationDrift) {
    contractWarnings.push('只读调查期间检测到项目变化。请逐文件核对来源及影响，并记录核验结论。');
  } else if (contract && contract.kind !== 'investigate' && !changesDetected) {
    contractWarnings.push('修改任务执行前后的项目快照相同。请独立核对交付项是否已满足，并记录无需修改或尚未交付的证据。');
  }
  const observed = run.observedItems && commandEvidence(run.observedItems, run.projectChecks);
  return {
    ...parsed,
    commandLog: observed ? saveFile(root, id, run.id + '-' + randomUUID() + '.commands.json', observed.log) : undefined,
    commandSummary: observed?.summary,
    id: run.id,
    action: run.action,
    planVersion: run.planVersion,
    threadId: run.threadId,
    model: run.actualModel ?? null,
    effort: run.actualEffort ?? null,
    stageModel: run.actualModel && run.actualEffort ? { model: run.actualModel, effort: run.actualEffort,
      source: 'child', threadId: run.threadId } : null,
    beforeHash: before.hash,
    afterHash: after.hash,
    beforeFile: run.beforeFile,
    afterFile,
    changesDetected,
    kitFilesChanged,
    contractWarnings,
    outcome: parsed?.outcome ?? 'blocked',
    childExecution: childExecution({ ...run, receiptSource: parsed ? receiptSource : null },
      { id: run.id, outcome: parsed?.outcome ?? 'blocked' }),
    error: error || null,
    rawFile: run.rawFile ?? null,
    status: error || investigationDrift || scopeChanged ? 'needs-inspection' : 'needs-review',
  };
}

function archiveRun(state, delivery, evidence) {
  const run = state.run;
  if (delivery) {
    state.delivery = delivery;
    run.receiptSource = delivery.childExecution.receiptSource;
    delete run.observedItems;
  }
  if (run.action === 'review-plan') delete state.reviewTickets.plan;
  (state.runs ??= []).push({ ...run, status: delivery?.childExecution.receiptSource ? delivery.outcome : 'interrupted', delivery, recovery: evidence });
  closeRunQuestions(state, run.id);
  state.run = null;
}

function savedResponse(root, id, run) {
  if (run.rawFile !== run.id + '.raw.txt' || !run.rawHash) return null;
  try {
    const response = readFileSync(join(taskDir(root, id), run.rawFile), 'utf8');
    if (createHash('sha256').update(response).digest('hex') === run.rawHash) return response;
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  return null;
}

async function readHistory(root, run, deps) {
  if (!run.threadId || run.transport === 'exec') return { status: 'unavailable' };
  try {
    return await (deps.readTurn ?? readChildTurn)({ cwd: root, threadId: run.threadId,
      turnId: run.turnId, review: run.action === 'review-plan', approvalHost: run.approvalHost, signal: deps.signal });
  } catch (error) {
    deps.signal?.throwIfAborted();
    return { status: error.code === 'THREAD_NOT_FOUND' ? 'missing' : 'unavailable', error: error.message };
  }
}

export async function recapRun(root, id, { runId } = {}, deps = {}) {
  const state = readTask(root, id);
  if (state.run || state.draft) throw Error('请先接续当前运行或草稿。');
  const run = runId ? state.runs?.find(item => item.id === runId) : state.runs?.at(-1);
  if (runId && !run) throw Error('运行 ID 不属于当前任务。');
  if (!run) return { source: 'task', taskId: id, plan: state.plan?.artifact ?? null };
  const history = await readHistory(root, run, deps);
  const receipt = history.status === 'completed' ? history.text : null;
  return { source: receipt ? 'child-history' : 'task', runId: run.id, action: run.action,
    threadId: run.threadId ?? null, turnId: history.turnId ?? run.turnId ?? null,
    threadStatus: history.status, historyError: history.error, response: receipt, childExecution: childExecution(run),
    artifact: run.delivery?.artifact ?? state.reviews?.find(review => review.token === run.planReviewToken)?.artifact ?? null };
}

function finishReview(root, id, run, report, evidence) {
  return owned(root, id, run.id, s => {
    (s.runs ??= []).push({ ...s.run, status: 'completed', recovery: evidence });
    closeRunQuestions(s, run.id);
    s.run = null;
    return { action: run.action, next: 'review-plan-completed', review: report, evidence };
  });
}

export async function recoverReview(root, id, deps = {}) {
  const state = readTask(root, id), run = state.run;
  if (!run || run.action !== 'review-plan' || runIsLive(run) || (deps.runId && deps.runId !== run.id)) {
    throw Error('仅能接续当前已停止的计划评审。');
  }
  if (deps.rebuildThread && (!deps.runId || run.missingThreadId !== run.threadId || !run.threadId)) {
    throw Error('重建需要已确认丢失的评审线程和对应运行 ID。');
  }
  if (run.planReviewToken && run.planReviewToken === state.planReview?.token) {
    return finishReview(root, id, run, state.planReview, { receipt: 'saved-review' });
  }
  const response = savedResponse(root, id, run);
  const history = await readHistory(root, run, deps);
  const evidence = { dispatch: run.dispatch ?? 'unknown', threadStatus: history.status,
    historyError: history.error, turnId: history.turnId ?? run.turnId, savedResponseVerified: response !== null };
  const inspect = { action: run.action, runId: run.id, next: 'inspect', evidence };
  if ((run.cancelRequestedAt || run.lastApprovalBlock || run.pendingApprovals?.length) && run.dispatch === 'unsent') {
    owned(root, id, run.id, s => archiveRun(s, undefined, evidence));
    return { action: run.action, next: run.action, evidence };
  }
  if (history.status === 'inProgress') return inspect;
  // A read-only continuation may have older completed turns on the same thread.
  // Attribute a history receipt only to the matching turn or a fresh thread.
  const matches = run.turnId ? history.turnId === run.turnId :
    !run.resumedThreadId && ['sending', 'acknowledged'].includes(run.dispatch);
  const receipt = response ?? (matches && history.status === 'completed' ? history.text : null);
  if (receipt && verifiedChild(run)) {
    try {
      const parsed = JSON.parse(receipt);
      validateShape(parsed, state.reviewTickets.plan?.reviewScope === 'partial' ? partialReviewSchema : reviewSchema);
      const report = saveReview(root, id, 'plan', state.reviewTickets.plan, parsed, { recoveredRunId: run.id });
      return finishReview(root, id, run, report, evidence);
    } catch (error) {
      evidence.receiptError = error.message;
    }
  }
  if (history.status === 'missing' && !deps.rebuildThread) {
    owned(root, id, run.id, s => {
      if (s.run.missingThreadId === run.threadId) return new Unchanged(null);
      s.run.missingThreadId = run.threadId;
    });
    return { ...inspect, next: 'rebuild-review', threadId: run.threadId };
  }
  if (deps.rebuildThread && history.status !== 'missing') return inspect;
  if ((run.turnCompleted || response !== null || (matches && history.status === 'completed')) &&
      !deps.reconcileOnly && !deps.rebuildThread) return inspect;
  const stopped = run.turnCompleted || response !== null ||
    (matches && ['completed', 'failed'].includes(history.status)) || deps.confirmedStopped;
  if (run.threadId && history.status === 'unavailable' && run.transport !== 'exec') return inspect;
  if (!stopped && run.dispatch !== 'unsent' && !deps.rebuildThread) return inspect;
  if (deps.reconcileOnly || run.cancelRequestedAt || (run.transport === 'exec' && run.dispatch !== 'unsent')) {
    owned(root, id, run.id, s => archiveRun(s, undefined, evidence));
    return { action: run.action, next: run.action, evidence,
      resumeReviewRunId: run.transport !== 'exec' && run.threadId ? run.id : null };
  }
  const report = await launchStage(root, id, 'review-plan', { focus: run.focus, reviewScope: run.reviewScope, approvalMode: run.approvalMode },
    deps, { run, evidence, resumeThread: deps.rebuildThread ? null : run.threadId });
  return { action: run.action, next: 'review-plan-completed', review: report, evidence };
}

async function recover(root, id, deps, retry) {
  const state = readTask(root, id),
    run = state.run;
  if (!run || runIsLive(run) || (deps.runId && deps.runId !== run.id)) throw Error('仅能核对当前已中断且已停止的运行');
  if (run.action === 'review-plan') {
    return recoverReview(root, id, { ...deps, reconcileOnly: !retry });
  }
  const before = baseline(root, id, run);
  const unsent = run.dispatch === 'unsent' && !run.turnId && !run.rawFile && !run.turnCompleted;
  const history = unsent ? { status: 'unavailable' } : await readHistory(root, run, deps);
  const prepared = prepareTaskSnapshot(root, id);
  const after = prepared.workspace;
  const response = savedResponse(root, id, run);
  const matchesTurn = !!history.turnId && (run.turnId ? history.turnId === run.turnId :
    !run.resumedThreadId && ['sending', 'acknowledged'].includes(run.dispatch));
  const evidence = { dispatch: run.dispatch ?? 'unknown', threadStatus: history.status, turnId: history.turnId ?? run.turnId,
    turnCompleted: run.turnCompleted,
    confirmedFailure: !response && !run.rawFile && !history.text && history.status !== 'completed' &&
      ((unsent && run.lastApprovalBlock?.kind === 'policy') || run.turnCompleted?.status === 'failed' ||
        (history.status === 'failed' && !!run.turnId && history.turnId === run.turnId)),
    historyError: history.error, savedResponseVerified: response !== null, beforeHash: before.hash, currentHash: after.hash };
  if (unsent && before.hash === after.hash && !run.lastApprovalBlock && !run.pendingApprovals?.length) {
    if (retry && !run.cancelRequestedAt) {
      const options = { skipReview: run.skipReview, ids: run.ids, focus: run.focus, reviewToken: run.reviewToken,
        approvalMode: run.approvalMode, retryDeliveryId: run.retryDeliveryId };
      const delivery = await launchStage(root, id, run.action, options, deps, { run, prepared, evidence });
      return { action: run.action, next: 'review', retry: true, delivery, evidence };
    }
    owned(root, id, run.id, s => archiveRun(s, undefined, evidence));
    return { action: run.action, next: run.action, evidence };
  }
  // A second app-server can reconstruct a still-running turn as interrupted.
  // Keep the writer claim until completion, a verified reply, or explicit reconciliation.
  const terminal = matchesTurn && ['completed', 'failed'].includes(history.status);
  if (history.status === 'inProgress' || (!unsent && !terminal && !run.turnCompleted && response === null && !deps.confirmedStopped)) {
    return { action: run.action, next: 'inspect', childExecution: childExecution(run), approval: run.approval, lastApprovalBlock: run.lastApprovalBlock, evidence };
  }
  return owned(root, id, run.id, s => {
    let parsed;
    let error = run.error || '运行已中断，交付情况待核对';
    const historyReceipt = matchesTurn && history.status === 'completed' ? history.text : null;
    const reportText = response ?? historyReceipt;
    if (reportText) {
      if (response === null) s.run.rawFile = saveFile(root, id, run.id + '-' + randomUUID() + '.raw.txt', reportText);
      const savedMatches = response !== null && history.status !== 'failed' && (history.status !== 'completed' || matchesTurn);
      if ((historyReceipt || savedMatches) && verifiedChild(run) && run.turnCompleted?.status !== 'failed') {
        try {
          const candidate = JSON.parse(reportText);
          completeReport(candidate, s);
          parsed = candidate;
          error = null;
        } catch (err) { error = err.message; }
      }
    }
    // A history read can restore completed items that arrived while the worker was exiting.
    if (history.observations && matchesTurn) {
      const observations = s.run.observedItems ??= [];
      const ids = new Set(observations.map(item => item.id));
      for (const item of history.observations) {
        if (item.id && !ids.has(item.id)) { observations.push(item); ids.add(item.id); }
      }
    }
    const delivery = deliveryRecord(root, id, s.run, s.plan.contract, parsed, error,
      response === null ? 'child-history' : 'saved-response', before, prepared.publish());
    if (parsed) delivery.artifact = saveFile(root, id, run.id + '-' + randomUUID() + '.md', parsed.markdown);
    archiveRun(s, delivery, evidence);
    const inspect = delivery.error && delivery.changesDetected !== true && (evidence.confirmedFailure || !delivery.rawFile);
    const next = inspect ? 'inspect' : 'review';
    return { action: run.action, delivery, next, evidence };
  });
}

export function reconcile(root, id, deps = {}) {
  return recover(root, id, deps, false);
}

export function resumeWrite(root, id, deps = {}) {
  return recover(root, id, deps, true);
}

export function execute(root, id, action, options = {}, deps = {}) {
  return launchStage(root, id, action, options, deps);
}

async function launchStage(root, id, action, options, deps, retry) {
  const writing = action !== 'review-plan';
  if (!['review-plan', 'implement', 'fix'].includes(action)) throw Error('未知执行阶段');
  const initial = readTask(root, id);
  if (retry && (initial.run?.id !== retry.run.id || (writing && initial.run.dispatch !== 'unsent') ||
      runIsLive(initial.run) || initial.plan?.version !== retry.run.planVersion)) {
    throw Error('中断的运行或计划已变化，请重新读取状态。');
  }
  const pending = q => !q.answer && !q.closed && !(retry && q.runId === retry.run.id);
  if ((!retry && initial.run) || initial.draft || initial.questions.some(pending))
    throw Error('请先 $kit resume 处理进行中的阶段');
  if (!initial.plan) throw Error('请先 $kit plan');
  if (action === 'fix' && options.focus?.trim() && (!Array.isArray(options.ids) || !options.ids.length)) {
    throw Error('请先把修复重点对应到本次成果审查的缺陷 ID；有歧义时向用户澄清。');
  }
  if (action === 'fix' && options.focus?.trim() && !options.reviewToken) {
    throw Error('解析修复重点时请传入所依据的成果审查 reviewToken。');
  }
  if (action === 'fix' && options.reviewToken !== undefined && options.reviewToken !== initial.resultReview?.token) {
    throw Error('成果审查已更新，请刷新并重新确认本次修复目标。');
  }
  let prepared = retry?.prepared;
  const workspaceHash = () => (prepared ??= prepareTaskSnapshot(root, id)).workspace.hash;
  if (writing) {
    const check = gate(root, id, action, options, retry ? { ...initial, run: null } : initial, workspaceHash);
    if (!check.ok) throw Error(check.reason);
  }
  const writeConfig = writing ? projectChecksView(root) : null;
  if (writeConfig?.error) throw Error(writeConfig.error);
  const archivedReview = options.resumeReviewRunId ? initial.runs?.at(-1) : null;
  if (options.resumeReviewRunId && (action !== 'review-plan' || archivedReview?.id !== options.resumeReviewRunId ||
      archivedReview.status !== 'interrupted' || archivedReview.action !== action ||
      archivedReview.planVersion !== initial.plan.version || !archivedReview.threadId || archivedReview.transport === 'exec')) {
    throw Error('未找到与当前计划匹配的中断评审');
  }
  const sourceRun = retry?.run ?? archivedReview;
  if (archivedReview) options = { ...options, focus: archivedReview.focus, reviewScope: archivedReview.reviewScope ?? options.reviewScope };
  const transportMode = sourceRun ? sourceRun.transport ?? 'app-server' : projectTransport(root);
  const exec = transportMode === 'exec';
  if (options.approvalMode !== undefined && !['auto', 'inherit'].includes(options.approvalMode)) throw Error('Unknown Codex approval mode.');
  if (exec && options.approvalMode === 'auto') throw Error('exec 不支持自动审批。需要自动审批时请选择 app-server。');
  const catalog = await (deps.inspect ?? (exec ? inspectExec : inspectCodex))({ cwd: root, signal: deps.signal });
  const hostThreadId = process.env.CODEX_THREAD_ID;
  const saved = initial.model;
  const confirmedHere = hostThreadId && saved?.hostThreadId === hostThreadId && ['confirmed', 'session'].includes(saved.source);
  const settings = catalog.hostSettings ?? (confirmedHere ? saved : null);
  if (!settings) throw Error('请先用 $kit model 核实当前主会话的模型和思考强度。');
  const selected = exec ? { id: settings.model } : catalog.models.find((m) => m.id === settings.model);
  if (!selected) throw Error('子 CLI 无法使用主会话模型 ' + settings.model + '，请核对登录和 $kit model');
  const effort = exec ? requireExecSettings(selected.id, settings.effort) : requireSupportedEffort(settings.effort, selected.efforts);
  const resumeThread = retry?.resumeThread ?? archivedReview?.threadId;
  let ticket = writing ? null : retry ? initial.reviewTickets.plan : beginReview(root, id, 'plan', { focus: options.focus, reviewScope: options.reviewScope });
  if (!writing && !ticket) throw Error('缺少原评审票据，请先核对中断记录。');
  const configured = writeConfig ?? projectChecksView(root);
  const hasChecks = configured.checks?.length > 0;
  const launch = readTask(root, id);
  const runId = randomUUID(),
    startedAt = new Date().toISOString();
  const run = updateTask(root, id, (s) => {
    if ((writing || retry) && s.revision !== initial.revision) {
      throw Error('执行前任务或审查已变化，请刷新当前审查并重新确认目标。');
    }
    if (retry) {
      archiveRun(s, undefined, retry.evidence);
      if (ticket) s.reviewTickets.plan = ticket;
    }
    if (
      s.run ||
      s.draft ||
      s.plan.version !== initial.plan.version ||
      JSON.stringify(s.model) !== JSON.stringify(initial.model) ||
      s.revision !== launch.revision ||
      (!writing && s.reviewTickets.plan?.token !== ticket.token) ||
      s.questions.some(pending)
    )
      throw Error('任务已变化，请读取状态后重试');
    const check = writing ? gate(root, id, action, options, s, workspaceHash) : { ok: true };
    if (!check.ok) throw Error(check.reason);
    const before = prepared?.publish() ?? snapshot(root);
    if (!writing && retry) {
      // The continuation reviews the current workspace, even when files changed while the earlier reviewer was offline.
      ticket = { ...ticket, token: randomUUID(), hash: before.hash, rulesHash: rulesDigest(before) };
      s.reviewTickets.plan = ticket;
    }
    if ((check.hash ?? ticket?.hash) !== before.hash) throw Error('开始运行前项目内容已变化');
    const beforeFile = saveFile(root, id, runId + '.before.json', before);
    for (const q of s.questions) {
      if (!q.closed && !q.runId && q.phase === action && q.answer != null) q.submittedAt ??= startedAt;
    }
    s.model = { model: selected.id, effort, source: catalog.hostSettings ? 'session' : saved.source, hostThreadId };
    s.run = {
      id: runId,
      action,
      status: 'running',
      pid: process.pid,
      startedAt,
      model: selected.id,
      effort,
      planVersion: s.plan.version,
      hostThreadId,
      transport: transportMode,
      resumedThreadId: resumeThread,
      threadId: resumeThread,
      planReviewToken: ticket?.token,
      focus: options.focus || undefined,
      reviewScope: ticket?.reviewScope,
      retryDeliveryId: options.retryDeliveryId,
      beforeHash: before.hash,
      kitFilesBefore: writing ? installedFiles(root, { fingerprint: true }) : undefined,
      beforeFile,
      projectChecks: hasChecks ? configured.checks : undefined,
      observedItems: writing ? [] : undefined,
      ids: check.ids ?? [],
      reviewToken: action === 'fix' ? initial.resultReview.token : undefined,
      skipReview: options.skipReview === true,
      approvalMode: options.approvalMode ?? 'inherit',
      dispatch: 'unsent',
      retryOf: retry?.run.id,
    };
    return s.run;
  });
  const notify = deps.notify ?? (() => {});
  let lastProgressTime = 0, lastProgressText;
  function recordEvent(type, entry) {
    if (!entry?.text) return;
    const text = String(entry.text).slice(0, 500), kind = String(entry.kind).slice(0, 64);
    const now = Date.now();
    if (type === 'progress' && (text === lastProgressText || now - lastProgressTime < 1000)) return;
    const event = { kind, text, at: new Date(now).toISOString() };
    const recorded = owned(root, id, runId, s => {
      if (type === 'progress') s.run.progress = event;
      else {
        const diagnostics = s.run.diagnostics ?? [];
        if (diagnostics.some(d => d.kind === kind && d.text === text)) return new Unchanged(false);
        s.run.diagnostics = [...diagnostics.slice(-7), event];
      }
      return true;
    });
    if (type === 'progress') {
      lastProgressTime = now;
      lastProgressText = text;
    }
    if (recorded) notify({ event: type, runId, ...event });
  }
  try {
    notify({ event: 'started', runId, run });
    if (archivedReview) {
      const history = await readHistory(root, archivedReview, deps);
      if (history.status === 'missing') {
        owned(root, id, runId, s => { s.run.missingThreadId = resumeThread; });
      }
      if (['unavailable', 'inProgress', 'missing'].includes(history.status)) {
        throw Error('原评审线程尚不能接续：' + history.status);
      }
    }
    const result = await (deps.transport ?? (exec ? runExec : runCodex))({
      cwd: root,
      model: selected.id,
      effort,
      writing: writing && launch.plan.contract.kind !== 'investigate',
      threadId: resumeThread,
      prompt: promptFor(action, launch, { ...options, reviewScope: ticket?.reviewScope, ids: run.ids,
        reviewRunId: !writing ? sourceRun?.id : undefined,
        projectChecks: hasChecks || configured.error ? configured : undefined }),
      approvalMode: run.approvalMode,
      schema: writing ? (hasChecks ? deliveryWithChecks : deliverySchema) : (ticket.reviewScope === 'partial' ? partialReviewSchema : reviewSchema),
      signal: deps.signal,
      onThread: async (threadId, details) => {
        owned(root, id, runId, (s) =>
          Object.assign(s.run, {
            threadId,
            actualModel: details?.model,
            actualEffort: details?.effort,
            approvalPolicy: details?.approvalPolicy,
            approvalsReviewer: details?.approvalsReviewer,
            approvalHost: details?.approvalHost,
          }),
        );
        if (!(exec && details?.model == null && details?.effort == null) &&
            (details?.model !== selected.id || details?.effort !== effort)) {
          throw Error('子线程启动时实际模型或思考强度与主会话不一致。');
        }
      },
      onObservation: writing ? item => owned(root, id, runId, s => {
        if (item.id && s.run.observedItems.some(row => row.id === item.id)) return new Unchanged(null);
        s.run.observedItems.push(item);
      }) : undefined,
      onProgress: entry => recordEvent('progress', entry),
      onDiagnostic: entry => recordEvent('diagnostic', entry),
      onApproval: ({ requestId, kind, status, reason, scope }) => {
        const approval = { requestId: String(requestId), kind, status, at: new Date().toISOString(),
          ...(scope && { scope: String(scope).slice(0, 300) }),
          ...(reason && { reason: String(reason).slice(0, 500) }) };
        owned(root, id, runId, s => {
          // A native tool request is evidence that a turn may already have run.
          if (s.run.dispatch === 'unsent') s.run.dispatch = 'sending';
          const pending = (s.run.pendingApprovals ?? []).filter(a => a.requestId !== approval.requestId);
          if (status === 'pending') pending.push(approval);
          s.run.pendingApprovals = pending;
          s.run.approval = approval;
          if (['denied', 'unsupported'].includes(status)) s.run.lastApprovalBlock = approval;
          if (['running', 'waiting'].includes(s.run.status)) s.run.status = activityStatus(s);
        });
        notify({ event: 'approval', runId, ...approval });
      },
      onTurnSending: () => owned(root, id, runId, s => { s.run.dispatch = 'sending'; }),
      onTurnAcknowledged: turnId => owned(root, id, runId, s => {
        Object.assign(s.run, { dispatch: 'acknowledged', turnId });
      }),
      onTurnCompleted: ({ status, turnId }) => owned(root, id, runId, s => {
        s.run.turnCompleted = { status, turnId, at: new Date().toISOString() };
      }),
      onQuestionsWithdrawn: requestId => withdrawQuestions(root, id, runId, requestId),
      onQuestions: (questions, signal, requestId) => ask(root, id, runId, action, questions, signal ?? deps.signal, notify, requestId),
    });
    const rawFile = saveFile(root, id, runId + '.raw.txt', result.text);
    const rawHash = createHash('sha256').update(result.text).digest('hex');
    owned(root, id, runId, (s) => {
      if (!result.threadId || result.threadId === s.run.hostThreadId ||
          (s.run.threadId && result.threadId !== s.run.threadId)) throw Error('阶段回执的独立子线程身份不符。');
      Object.assign(s.run, { rawFile, rawHash, threadId: result.threadId, actualModel: result.model, actualEffort: result.effort });
      if (exec) s.run.approvalPolicy = result.approvalPolicy ?? null;
    });
    if (!result.model || !result.effort || result.model !== selected.id || result.effort !== effort) {
      throw Error('子线程实际模型或思考强度与主会话不一致，已保留原始报告。');
    }
    const current = readTask(root, id),
      parsed = JSON.parse(result.text);
    let report;
    if (writing) {
      completeReport(parsed, current);
      report = deliveryRecord(root, id, current.run, current.plan.contract, parsed, null, 'child-response');
      report.artifact = saveFile(root, id, runId + '.md', parsed.markdown);
    } else {
      validateShape(parsed, ticket.reviewScope === 'partial' ? partialReviewSchema : reviewSchema);
      report = saveReview(root, id, 'plan', ticket, parsed);
    }
    owned(root, id, runId, (s) => {
      if (writing) {
        s.delivery = report;
        s.run.receiptSource = report.childExecution.receiptSource;
        delete s.run.observedItems;
      }
      (s.runs ??= []).push({ ...s.run, status: writing ? report.outcome : 'completed', delivery: writing ? report : undefined });
      s.run = null;
    });
    return report;
  } catch (e) {
    owned(root, id, runId, (s) => {
      s.run.status = 'interrupted';
      s.run.error = e.message;
      if (e.code === 'KIT_APPROVAL_BLOCKED' && !s.run.lastApprovalBlock) {
        s.run.lastApprovalBlock = { kind: 'policy', status: 'blocked', reason: e.message, at: new Date().toISOString() };
      }
      closeRunQuestions(s, runId);
    });
    throw Error(e.message + '；请用 $kit resume 核对本次运行。', { cause: e });
  }
}
