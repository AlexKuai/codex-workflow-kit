import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { beginReview, childExecution, gate, planInputHash, planReviewDelta, readSnapshot, readTask, tryRecoverArchivedPlanReview, runView, saveReview, snapshot, taskDir, Unchanged, updateTask, verifiedChild } from './store.mjs';
import { prepareTaskSnapshot } from './snapshot-backup.mjs';
import { childJournalCommands } from './host-commands.mjs';
import { installedFiles, installationChanges } from './package-files.mjs';
import { rulesDigest } from './snapshot.mjs';
import { inspectCodex, readChildTurn, runCodex } from './transport.mjs';
import { inspectExec, requireExecSettings, runExec } from './exec-transport.mjs';
import { projectTransport } from './project-config.mjs';
import { commandEvidence, matchesCommand, sameCommandWorkspace, verifyCheckObservations } from './command-evidence.mjs';
import { completeReport, declaredVerificationRequests, deliveryWithChecks, writerSchema } from './delivery-report.mjs';
import { observedPaths } from './coverage.mjs';
import { interruptedResultReport, requirementCheck, resultReviewReport, resultReviewSchema, verificationOutcome } from './result-review.mjs';
import { materialBinding, preflightReviewMaterials, publishReviewMaterials, verifyReviewMaterials } from './review-materials.mjs';
import { projectChecksView } from './named-checks.mjs';
import { verificationReceipts } from './isolated-verification.mjs';
import { addQuestions, promptDecisions, submittedAnswers } from './questions.mjs';
import { parsePlanReceipt } from './plan-receipt.mjs';
import { planReviewSchema, validatePlanReceipt, planReceiptErrorCode } from './plan-review-schema.mjs';
export { addQuestions } from './questions.mjs';

export function requireSupportedEffort(effort, supported) {
  if (typeof effort !== 'string' || !effort || !supported?.includes(effort)) {
    throw Error('模型目录未列出该思考强度，请通过 $kit model 核对。');
  }
  return effort;
}

const isReview = action => ['review-plan', 'review-result'].includes(action);
function reviewObservation(item, root, checks = []) {
  if (item.type === 'playwright') return item;
  if (item.type !== 'command' || !item.id || !sameCommandWorkspace(item.cwd, root) ||
      !['completed', 'failed'].includes(item.status) || !Number.isSafeInteger(item.exitCode)) return null;
  const checkNames = checks.filter(check => matchesCommand(item, check.command)).map(check => check.name);
  if (!checkNames.length) return null;
  return { id: item.id, type: 'command', cwd: root, command: checkNames.join('、'), checkNames,
    exitCode: item.exitCode, status: item.status };
}

function recoverReviewObservations(run, history, root) {
  const live = new Map((run.observedItems ?? []).map(item => [item.id, item]));
  const replay = new Map();
  for (const item of history) {
    const observed = reviewObservation(item, root, run.projectChecks);
    if (observed || !replay.has(item.id)) replay.set(item.id, observed);
  }
  const before = new Map();
  let pending = [];
  for (const [id, observed] of replay) {
    if (live.has(id)) {
      // Preserve live order and fill gaps before the next shared item. An
      // incomplete replay of a command must not replace its verified receipt.
      if (observed) live.set(id, observed);
      if (pending.length) {
        before.set(id, pending);
        pending = [];
      }
    } else if (observed) pending.push(observed);
  }
  const combined = [...live.values()].flatMap(item => [...(before.get(item.id) ?? []), item]);
  return combined.concat(pending);
}

function skippedPlanReview(state) {
  const delivery = state.delivery;
  // A fix keeps its implementation's plan. A retried implementation owns a new delivery.
  const implementation = state.runs?.findLast(run => run.action === 'implement' &&
    run.planVersion === delivery.planVersion && run.delivery?.id === run.id &&
    (delivery.action === 'fix' || run.id === delivery.id));
  if (implementation?.skipReview) return { runId: implementation.id, planVersion: implementation.planVersion,
    workspaceHash: implementation.beforeHash };
}

function priorWriter(state, model, effort) {
  const run = state.runs?.findLast(item => item.id === state.delivery?.id);
  const turnId = run?.turnId ?? run?.recovery?.turnId;
  if (!turnId || !['implement', 'fix'].includes(run.action) || run.planVersion !== state.plan.version ||
      run.transport !== 'app-server' || run.model !== model || run.effort !== effort || !verifiedChild(run) ||
      !childExecution(run)?.receiptSource || !run.approvalHost) return undefined;
  return { threadId: run.threadId, turnId, approvalPolicy: run.approvalPolicy, approvalsReviewer: run.approvalsReviewer,
    approvalHost: run.approvalHost };
}
function assertReviewerThread(state, threadId) {
  if (!threadId || [state.run.hostThreadId, state.plan?.hostThreadId,
      state.delivery?.hostExecution?.startedBy, state.delivery?.hostExecution?.hostThreadId, state.delivery?.hostThreadId, state.delivery?.stageModel?.hostThreadId,
      state.delivery?.stageModel?.threadId, state.delivery?.threadId, state.plan?.stageModel?.hostThreadId].includes(threadId)) {
    throw Error('成果评审必须使用独立于主会话和交付作者的线程。');
  }
}

function stagePayload(action, state, options) {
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
  if (action === 'review-plan') payload.planDelta = planReviewDelta(options.root, state, options.ticket);
  if (!isReview(action)) {
    const { version, artifact, body, markdown, contract, dispositions, reviewSource } = state.plan;
    payload.plan = { version, artifact, body: body ?? markdown, contract, dispositions, reviewSource };
    payload.taskDirectory = options.taskDirectory;
    const review = state.planReview;
    payload.planReview = review && { status: review.status, artifact: review.artifact };
  }
  if (action === 'fix') {
    const { id, action, outcome, artifact, changedFiles, contractWarnings, childExecution } = state.delivery;
    payload.previousDelivery = { id, action, outcome, artifact, changedFileCount: changedFiles?.length, contractWarnings, childExecution };
    payload.selectedFindings = state.resultReview.findings.filter((f) => options.ids.includes(f.id));
  }
  if (action === 'review-result') {
    const { abandonedReview, ...delivery } = state.delivery;
    const receipts = verificationReceipts(state, options.ticket?.hash, options.projectChecks?.checks ?? [], options.root);
    if (receipts.length) payload.verifiedChecks = receipts;
    Object.assign(payload, { delivery, skippedPlanReview: state.run.skippedPlanReview, ticket: options.ticket, coverage: state.draft.coverage,
      previousFindings: state.resultReview?.findings, taskDirectory: options.taskDirectory,
      backupReader: { module: new URL('./snapshot-backup.mjs', import.meta.url).href,
        method: 'readSnapshotBackup(process.cwd(), ticket.taskId, file.beforeBackup 或 file.afterBackup)' },
      checkpoints: options.checkpoints });
  }
  return payload;
}

function reviewInput(dir, run, ticket, sections) {
  const { plan, focus, requirement, coverage } = sections;
  const preview = value => value?.length > 160 ? value.slice(0, 160) + '…' : value;
  return { binding: materialBinding(run, ticket), requirement: preview(requirement), focus: preview(focus),
    reviewScope: ticket.reviewScope, taskKind: plan.contract?.kind, coverageFiles: coverage?.files.length,
    sections: Object.keys(sections).filter(key => sections[key] !== undefined),
    materials: { ...run.reviewMaterials, file: join(dir, run.reviewMaterials.file),
      reader: fileURLToPath(new URL('./review-materials.mjs', import.meta.url)) } };
}

function promptFor(action, state, options) {
  const instructions = {
    'review-plan':
      '在只读沙箱独立评审计划。阻塞项在 blockingBasis 写一组需求或用户决策原话、失败场景和关闭条件。可选建议用 suggestion，blocking:false，blockingBasis:[]。仅缺验证环境用 environment、blocked。',
    'review-result': '独立评审当前交付。对照交付项、验收条件、授权范围、已答决策和实际文件，逐文件取证。保持项目只读。先完整读取成果评审协议：' +
      fileURLToPath(new URL('../references/review-result.md', import.meta.url)),
    implement: '执行获准的当前计划，只修改约定范围内的交付物，实际运行适当测试，并逐项报告证据。',
    fix: '先在当前成果中核实指定问题，只修复本轮选中的范围内问题，重跑相关检查。对所有计划交付项报告当前状态。',
  };
  const payload = options.reviewInput ?? stagePayload(action, state, options);
  let scopeInstruction;
  if (action === 'review-plan') {
    scopeInstruction = '逐条将原始需求、补充要求、已回答决策对应到交付项 ID 和验收要求。在评审正文记录对应关系；遗漏、相互矛盾或越权的条目必须指出。';
    if (payload.sections?.includes('planDelta')) scopeInstruction =
      '先读 planDelta，仅复核改动、受影响调用方及全部未关闭项。证据未变时沿用原要求、场景和证据。接口契约改变或影响不明确时，读完整计划、需求及调用方重新全量核对。';
    if (options.reviewScope === 'partial') scopeInstruction = '只评审用户指定的范围，在 unreviewed 列出未审事项。局部结论不得代表整份计划。';
  } else if (action === 'review-result') {
    scopeInstruction = '按 coverage.recheck 确认本轮范围。首次或 full 通读交付，incremental 复核 paths、待审文件及旧发现，出现新增关联、无法界定影响时转全量。登记实际核对的 relatedPaths，无法界定填 null。检查内容与必要渲染；无法完整取证时标明 partial、unread 或 excluded。分批时简短汇报已读路径、证据与余项。' +
      '阻塞项引用原需求、失败证据和关闭条件。保留旧编号，修复后用检查「复核 R1」及通过证据关闭。可选优化记非阻塞建议。记录 contractWarnings 的核验依据。涉及网页或票据要求浏览器验收时，使用本线程的 Playwright MCP 实测，' +
      '在 browser.tool 填实际调用的工具名，逐场景写出步骤、预期、观察和证据。缺工具、权限、地址或运行条件时填 required:true、blocked 和原因，保存 incomplete。';
  } else if (state.plan.contract.kind === 'investigate') {
    scopeInstruction = '这是只读调查。用 markdown 交付完整报告，报告由宿主保存。禁止修改项目文件。';
  } else {
    scopeInstruction = '执行 contract 授权的修改，遵守 allowedChanges 和 excludedChanges。计划正文与授权矛盾时报告 blocked。报告应说明实际改动；既有成果已满足要求时，给出无需修改的具体证据。';
  }
  return [
    options.writerRunId && 'Workflow Kit writer run ' + options.writerRunId,
    instructions[action],
    isReview(action) && '按本轮 binding 使用材料。先运行 node "<reader>" "<file>" "<sha256>" @brief 0 16384（参数见 materials），沿 nextOffset 读至 null。一次取得需求、补充、决策、关注点、计划正文或已核实的 planDelta、契约与命名检查；成果还含交付、既有发现、检查点和覆盖清单。按协议核对实际文件。需要原文时才按 sections 读取具体字段，如 plan.body、plan.contract、coverage.files，不重复读取同一内容。材料缺失或指纹不符时报告未完成。',
    scopeInstruction,
    action === 'review-result' && payload.sections.includes('skippedPlanReview') &&
      '本次实施明确跳过计划评审。逐项对照原始需求、补充要求和已答决策，分别核对计划覆盖及实际交付证据。在 checks 中提交一项 description 为「' + requirementCheck +
      '」的检查，evidence 写明各项是否遗漏及依据。发现遗漏记 failed 并列出发现，证据不足记 blocked，全部覆盖记 passed。',
    action === 'review-result' && payload.sections.includes('verifiedChecks') &&
      '逐项核验 verifiedChecks 中与当前交付绑定的副本实跑回执。比较命令、断言、实际退出码与输出。已覆盖的步骤直接引用回执，剩余步骤仍须验收；回执不能代替浏览器 MCP 证据。',
    options.projectChecks && (action === 'review-plan'
      ? '核对计划是否覆盖配置的命名检查。配置错误时记录其影响。'
      : '无对应副本实跑回执时，在项目根目录按配置的 command 参数独立运行检查，遵守当前沙箱、权限和只读约定。namedChecks 逐项原样记录 name、command、实际退出码 exitCode、状态与证据。无法安全运行或没有退出码时用 skipped 或 blocked、null 和具体原因。'),
    '根据实际需求、当前计划和交付物判断范围。涉及代码调查、设计、修改或修复时，先读取以下 UTF-8 文件，按十三项工程维度核对代码部分。纯文档任务按文档目标验收。工程规则文件：' +
      fileURLToPath(new URL('../references/engineering.md', import.meta.url)),
    action === 'review-result' && '涉及文档、示例、配置、二进制或混合交付时，读取交付物取证规则：' +
      fileURLToPath(new URL('../references/deliverables.md', import.meta.url)),
    action === 'review-result' && '涉及网页场景或票据要求浏览器验收时，读取浏览器协议：' +
      fileURLToPath(new URL('../references/browser.md', import.meta.url)),
    '你是独立执行者。使用当前工作目录；工作流元数据由主终端保存。不要调用 $kit、修改技能或写 .codex-workflow。按输出 schema 用中文回复。若需用户做决定，优先调用 request_user_input；不可用则报告 blocked 并写出具体问题。',
    isReview(action)
      ? '每个发现写明依据、具体影响和严重度 severity。范围内重要的设计遗漏或过度设计至少为 medium。单独判断 blocking，说明它是否阻碍当前验收。'
      : 'unfinished 仅记录本次子 CLI 尚未完成的职责。后续主会话独立评审和 MCP 验收不属于本轮未完成项。completed 时 unfinished 必须为空，并至少报告一项有证据的检查；partial 或 blocked 需列明原因。',
    options.writerRunId && state.plan.contract.kind !== 'investigate' &&
      '改变行为或修复缺陷时，先用现有或新增的针对性测试确认改动前的失败，再用同一断言验证改动后的结果。无法先测时在 verification 记录原因和替代证据。',
    options.writerRunId && 'verificationRequests 仅列已在项目根目录执行、且成果评审需要在临时副本重跑的确定性命令，逐项给出 name、commands（按顺序的 argv 数组）和 expectedOutput（可为空）；没有时填 []。',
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

function baseline(root, id, run) {
  if (!/^[0-9a-f-]{36}$/.test(run.id) || run.beforeFile !== run.id + '.before.json')
    throw Error('执行前快照引用无效');
  return readSnapshot(root, id, run.beforeFile, run.beforeHash);
}

function completeWriterReport(report, state) {
  if (!report || Object.keys(report).some(key => key !== 'verificationRequests' && !Object.hasOwn(deliveryWithChecks.properties, key))) {
    throw Error('交付报告包含未知字段。');
  }
  if (report.verificationRequests !== undefined) report.verificationRequests = declaredVerificationRequests(report.verificationRequests);
  completeReport(report, state);
}

function writerCommandEvidence(root, run, report, receiptSource) {
  const items = run.observedItems ?? [];
  const checks = run.projectChecks ?? [];
  const completed = items.filter(item => item.type === 'command' && sameCommandWorkspace(item.cwd, root) &&
    ['completed', 'failed'].includes(item.status) && Number.isSafeInteger(item.exitCode));
  const commands = new Set(completed);
  const observed = commandEvidence(items.map(item => item.type === 'command' ? {
    ...item, checkNames: commands.has(item) ? checks.filter(check => matchesCommand(item, check.command)).map(c => c.name) : [],
  } : item), checks);
  observed.summary.source = 'child-turn';
  observed.summary.checks = verifyCheckObservations(observed.summary, report?.namedChecks)
    .map((row, index) => ({ ...row, command: checks[index].command }));
  const verifiedRequestCommands = [];
  const unmatched = [];
  for (const request of report?.verificationRequests ?? []) {
    let start = 0;
    const matched = request.commands.every(argv => {
      const index = completed.findIndex((item, i) => i >= start && matchesCommand(item, argv));
      start = index + 1;
      return index >= 0;
    });
    if (matched) verifiedRequestCommands.push(request.commands);
    else unmatched.push(request);
  }
  if (unmatched.length && verifiedChild(run) && ['child-response', 'child-history', 'saved-response'].includes(receiptSource)) {
    verifiedRequestCommands.push(...childJournalCommands(root, run, unmatched));
  }
  return { observed: run.observedItems ? observed : undefined, verifiedRequestCommands };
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
  const { observed, verifiedRequestCommands } = writerCommandEvidence(root, run, parsed, receiptSource);
  const conflicts = observed?.summary.checks.filter(check => check.verification === 'conflict') ?? [];
  if (parsed && conflicts.length) {
    const reason = '作者报告与子线程命令记录不一致：' + conflicts.map(check => check.name).join('、');
    if (parsed.outcome === 'completed') parsed.outcome = 'partial';
    parsed.unfinished.push(reason);
    parsed.markdown += '\n\n' + reason;
  }
  return {
    ...parsed,
    verifiedRequestCommands,
    commandLog: observed ? saveFile(root, id, run.id + '-' + randomUUID() + '.commands.json', observed.log) : undefined,
    commandSummary: observed?.summary,
    id: run.id,
    action: run.action,
    planVersion: run.planVersion,
    threadId: run.threadId,
    turnId: run.turnId,
    model: run.actualModel ?? null,
    effort: run.actualEffort ?? null,
    stageModel: run.actualModel && run.actualEffort ? { model: run.actualModel, effort: run.actualEffort,
      source: 'child', threadId: run.threadId } : null,
    beforeHash: before.hash,
    afterHash: after.hash,
    beforeFile: run.beforeFile,
    afterFile,
    changesDetected,
    changedFiles: observedPaths(before, after),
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
  (state.runs ??= []).push({ ...run, status: delivery?.childExecution.receiptSource ? delivery.outcome : 'interrupted',
    finishedAt: new Date().toISOString(), delivery, recovery: evidence });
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
      turnId: run.turnId, previousTurnId: run.previousWriterTurnId, writerRunId: run.id,
      review: isReview(run.action), browserReview: run.browserReview, approvalHost: run.approvalHost, signal: deps.signal });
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
    artifact: run.delivery?.artifact ?? state.reviews?.find(review => review.token === (run.resultReviewTicket?.token ?? run.planReviewToken))?.artifact ?? null };
}

function readPlanReport(raw, ticket, run) {
  const { report, repairs } = parsePlanReceipt(raw);
  validatePlanReceipt(report, ticket, run);
  const rawHash = createHash('sha256').update(raw).digest('hex');
  return { report, receiptEvidence: { rawHash, repairs } };
}

function finishReview(root, id, run, report, evidence) {
  return owned(root, id, run.id, s => {
    (s.runs ??= []).push({ ...s.run, status: 'completed', finishedAt: new Date().toISOString(), recovery: evidence });
    closeRunQuestions(s, run.id);
    s.run = null;
    return { action: run.action, next: run.action + '-completed', review: report, evidence };
  });
}

export async function recoverReview(root, id, deps = {}) {
  const state = readTask(root, id), run = state.run;
  if (!run || !isReview(run.action) || runIsLive(run) || (deps.runId && deps.runId !== run.id)) {
    throw Error('仅能接续当前已停止的独立评审。');
  }
  if (deps.rebuildThread && (!deps.runId || run.missingThreadId !== run.threadId || !run.threadId)) {
    throw Error('重建需要已确认丢失的评审线程和对应运行 ID。');
  }
  const resultReview = run.action === 'review-result';
  const issued = resultReview ? run.resultReviewTicket : state.reviewTickets.plan;
  const published = resultReview ? state.resultReview : state.planReview;
  if (published && (resultReview ? issued?.token === published.token && published.runId === run.id :
      run.planReviewToken === published.token)) {
    return finishReview(root, id, run, published, { receipt: 'saved-review' });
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
  const terminal = matches && ['completed', 'failed', 'interrupted'].includes(history.status) ||
    !!run.turnId && run.turnCompleted?.turnId === run.turnId &&
    ['completed', 'failed', 'interrupted'].includes(run.turnCompleted.status) && history.status === 'unavailable';
  const approvalInterrupted = resultReview && run.browserReview && (run.lastApprovalBlock || run.pendingApprovals?.length);
  const observations = resultReview ? recoverReviewObservations(run, matches ? history.observations ?? [] : [], root) : [];
  if (!resultReview && matches && history.status === 'completed' && !history.text && !response) {
    evidence.receiptError = '计划评审回执为空。';
    evidence.receiptErrorCode = 'KIT_EMPTY_PLAN_RECEIPT';
  }
  const receipt = response ?? (matches && history.status === 'completed' ? history.text : null);
  if (typeof receipt === 'string' && verifiedChild(run) && !['failed', 'interrupted'].includes(run.turnCompleted?.status) &&
      !(['failed', 'interrupted'].includes(history.status) && matches) && !(history.status === 'completed' && !matches)) {
    try {
      verifyReviewMaterials(taskDir(root, id), run, issued);
      let report;
      if (resultReview) {
        assertReviewerThread(state, run.threadId);
        const checked = resultReviewReport(JSON.parse(receipt), run, observations, root, state);
        report = saveReview(root, id, 'result', issued, checked, {
          recoveredRunId: run.id, receiptSource: response === null ? 'child-history' : 'saved-response' });
      } else {
        let parsed, source = response === null ? 'child-history' : 'saved-response';
        try { parsed = readPlanReport(receipt, issued, run); }
        catch (error) {
          if (!['KIT_INVALID_PLAN_RECEIPT', 'KIT_EMPTY_PLAN_RECEIPT'].includes(error.code) ||
              !run.turnId || history.turnId !== run.turnId || history.status !== 'completed' ||
              !history.text || history.text === receipt) throw error;
          parsed = readPlanReport(history.text, issued, run);
          source = 'child-history';
        }
        report = saveReview(root, id, 'plan', issued, parsed.report, { recoveredRunId: run.id,
          receiptSource: source, receiptEvidence: parsed.receiptEvidence });
      }
      return finishReview(root, id, run, report, evidence);
    } catch (error) {
      evidence.receiptError = error.message;
      if (error.code) evidence.receiptErrorCode = error.code;
    }
  }
  if (approvalInterrupted && terminal && verifiedChild(run)) {
    assertReviewerThread(state, run.threadId);
    try {
      const report = saveReview(root, id, 'result', issued, interruptedResultReport(run, observations, root),
        { recoveredRunId: run.id, receiptSource: 'child-interruption' });
      return finishReview(root, id, run, report, evidence);
    } catch (error) {
      evidence.receiptError = error.message;
      if (!deps.reconcileOnly) return inspect;
    }
  }
  if (approvalInterrupted && !terminal) return inspect;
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
  const stopped = run.turnCompleted || response !== null || terminal || deps.confirmedStopped;
  if (run.threadId && history.status === 'unavailable' && run.transport !== 'exec' &&
      !(resultReview && (stopped || run.dispatch === 'unsent'))) return inspect;
  if (!stopped && run.dispatch !== 'unsent' && !deps.rebuildThread) return inspect;
  if (deps.reconcileOnly || run.cancelRequestedAt || (run.transport === 'exec' && run.dispatch !== 'unsent')) {
    owned(root, id, run.id, s => archiveRun(s, undefined, evidence));
    return { action: run.action, next: run.action, evidence,
      resumeReviewRunId: run.transport !== 'exec' && run.threadId ? run.id : null };
  }
  const report = await launchStage(root, id, run.action, { focus: run.focus, reviewScope: run.reviewScope, approvalMode: run.approvalMode },
    deps, { run, evidence, resumeThread: deps.rebuildThread ? null : run.threadId });
  return { action: run.action, next: run.action + '-completed', review: report, evidence };
}

async function recover(root, id, deps, retry) {
  const state = readTask(root, id),
    run = state.run;
  if (!run || runIsLive(run) || (deps.runId && deps.runId !== run.id)) throw Error('仅能核对当前已中断且已停止的运行');
  if (isReview(run.action)) {
    return recoverReview(root, id, { ...deps, reconcileOnly: !retry });
  }
  const before = baseline(root, id, run);
  const unsent = run.dispatch === 'unsent' && !run.turnId && !run.rawFile && !run.turnCompleted;
  const history = unsent ? { status: 'unavailable' } : await readHistory(root, run, deps);
  const prepared = prepareTaskSnapshot(root, id);
  const after = prepared.workspace;
  const response = savedResponse(root, id, run);
  const matchesTurn = !!history.turnId && (run.turnId ? history.turnId === run.turnId :
    (!run.resumedThreadId || (run.previousWriterTurnId && history.writerRunId === run.id)) && ['sending', 'acknowledged'].includes(run.dispatch));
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
          completeWriterReport(candidate, s);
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
    if (matchesTurn) s.run.turnId ??= history.turnId;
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

export async function execute(root, id, action, options = {}, deps = {}) {
  if (action === 'review-plan' && !options.resumeReviewRunId) {
    const state = readTask(root, id);
    if (state.run || state.draft || state.questions.some(q => !q.closed && q.answer == null)) {
      throw Error('请先用 $kit-resume 继续当前运行、草稿或待答问题。');
    }
    if (options.freshReview !== undefined && typeof options.freshReview !== 'boolean') throw Error('freshReview 必须是布尔值');
    if (options.freshReview === true) {
      const latestId = state.runs?.at(-1)?.id;
      if (!latestId || options.freshReviewRunId !== latestId) throw Error('原评审运行已变化，请重新查看恢复结果。');
    } else {
      const archived = tryRecoverArchivedPlanReview(root, id, options);
      if (archived?.report) return { ...archived.report, newRunStarted: false, freshReviewRunId: archived.report.runId };
      if (archived) return { receiptStatus: 'requires-fresh-review', newRunStarted: false,
        reason: archived.reason, runId: archived.runId, freshReviewRunId: archived.runId,
        nextCommand: '$kit-review-plan', nextStep: '请确认是否按原范围重新评审。' };
    }
  }
  if (action === 'review-result' && options.restart) {
    const { run } = readTask(root, id);
    if (run) {
      if (run.action !== action || runIsLive(run)) throw Error('请先接续当前活动运行。');
      const recovery = await recoverReview(root, id, { ...deps, runId: run.id, reconcileOnly: true });
      if (readTask(root, id).run) throw Error('原评审线程尚未确认结束，请先用 resume 核对：' + recovery.next);
    }
  }
  return launchStage(root, id, action, options, deps);
}

async function launchStage(root, id, action, options, deps, retry) {
  const writing = !isReview(action);
  const resultReview = action === 'review-result';
  if (!isReview(action) && !['implement', 'fix'].includes(action)) throw Error('未知执行阶段');
  const initial = readTask(root, id);
  if (retry && (initial.run?.id !== retry.run.id || (writing && initial.run.dispatch !== 'unsent') ||
      runIsLive(initial.run) || initial.plan?.version !== retry.run.planVersion)) {
    throw Error('中断的运行或计划已变化，请重新读取状态。');
  }
  const pending = q => !q.answer && !q.closed && !(retry && q.runId === retry.run.id);
  const resultDraft = resultReview && initial.draft?.phase === 'review';
  if ((!retry && initial.run) || (initial.draft && !resultDraft) || initial.questions.some(pending))
    throw Error('请先 $kit resume 处理进行中的阶段');
  if (resultDraft && !options.restart && options.browserRequired === true && !initial.draft.ticket?.browserRequired)
    throw Error('当前票据未包含新指定的浏览器验收，请用 restart-review 更新要求。');
  if (resultReview && (!initial.delivery || initial.delivery.planVersion !== initial.plan?.version))
    throw Error('当前计划缺少待评审的交付。');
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
  if (options.resumeReviewRunId && (!isReview(action) || archivedReview?.id !== options.resumeReviewRunId ||
      archivedReview.status !== 'interrupted' || archivedReview.action !== action ||
      archivedReview.planVersion !== initial.plan.version ||
      (resultReview && archivedReview.resultReviewTicket?.token !== initial.reviewTickets.result?.token) || !archivedReview.threadId || archivedReview.transport === 'exec')) {
    throw Error('未找到与当前计划匹配的中断评审');
  }
  const sourceRun = retry?.run ?? archivedReview;
  if (archivedReview) options = { ...options, focus: archivedReview.focus, reviewScope: archivedReview.reviewScope ?? options.reviewScope };
  const transportMode = sourceRun ? sourceRun.transport ?? 'app-server' : projectTransport(root);
  const exec = transportMode === 'exec';
  if (options.approvalMode !== undefined && !['auto', 'inherit'].includes(options.approvalMode)) throw Error('Unknown Codex approval mode.');
  if (exec && options.approvalMode === 'auto') throw Error('exec 不支持自动审批。需要自动审批时请选择 app-server。');
  let catalog;
  try {
    catalog = await (deps.inspect ?? (exec ? inspectExec : inspectCodex))({ cwd: root, signal: deps.signal });
  } catch (error) {
    if (!writing && ['EPERM', 'EACCES'].includes(error.code)) {
      throw Error('评审派发前探测 ' + transportMode + ' 失败（' + (error.syscall ?? '启动 CLI') + '，' +
        error.code + '）。请核对启动权限后重试 $kit-' + action + '。', { cause: error });
    }
    throw error;
  }
  const hostThreadId = process.env.CODEX_THREAD_ID;
  const saved = initial.model;
  const confirmedHere = hostThreadId && saved?.hostThreadId === hostThreadId && ['confirmed', 'session'].includes(saved.source);
  const settings = catalog.hostSettings ?? (confirmedHere ? saved : null);
  if (!settings) throw Error('请先用 $kit model 核实当前主会话的模型和思考强度。');
  const selected = exec ? { id: settings.model } : catalog.models.find((m) => m.id === settings.model);
  if (!selected) throw Error('子 CLI 无法使用主会话模型 ' + settings.model + '，请核对登录和 $kit model');
  const effort = exec ? requireExecSettings(selected.id, settings.effort) : requireSupportedEffort(settings.effort, selected.efforts);
  const resumeThread = retry?.resumeThread ?? archivedReview?.threadId;
  const writer = action === 'fix' && !exec ? priorWriter(initial, selected.id, effort) : undefined;
  const kind = resultReview ? 'result' : 'plan';
  let ticket;
  if (!writing) {
    if (resultReview && (options.restart || !resultDraft || options.fromPlan)) {
      const draft = beginReview(root, id, 'result', { draft: true, returnDraft: true, refresh: !!(resultDraft && options.restart),
        fromPlan: options.fromPlan, focus: options.focus, browserRequired: options.browserRequired === true, browserReview: options.browserReview === true });
      ticket = draft.ticket;
    } else if (resultReview) ticket = initial.draft.ticket;
    else ticket = retry ? initial.reviewTickets.plan : beginReview(root, id, 'plan', { focus: options.focus, reviewScope: options.reviewScope,
      freshReviewRunId: options.freshReview === true ? options.freshReviewRunId : undefined });
  }
  if (!writing && !ticket) throw Error('缺少原评审票据，请先核对中断记录。');
  const configured = writeConfig ?? projectChecksView(root);
  const hasChecks = configured.checks?.length > 0;
  const launch = readTask(root, id);
  const runId = randomUUID(),
    startedAt = new Date().toISOString();
  let reviewPromptInput;
  const run = updateTask(root, id, (s) => {
    if ((writing || retry) && s.revision !== initial.revision) {
      throw Error('执行前任务或审查已变化，请刷新当前审查并重新确认目标。');
    }
    if (retry) {
      archiveRun(s, undefined, retry.evidence);
      if (ticket) s.reviewTickets[kind] = ticket;
    }
    if (
      s.run ||
      (s.draft && !(resultReview && s.draft.ticket?.token === ticket.token)) ||
      s.plan.version !== initial.plan.version ||
      JSON.stringify(s.model) !== JSON.stringify(initial.model) ||
      s.revision !== launch.revision ||
      (!writing && s.reviewTickets[kind]?.token !== ticket.token) ||
      s.questions.some(pending)
    )
      throw Error('任务已变化，请读取状态后重试');
    const check = writing ? gate(root, id, action, options, s, workspaceHash) : { ok: true };
    if (!check.ok) throw Error(check.reason);
    const before = prepared?.publish() ?? snapshot(root);
    if (action === 'review-plan' && retry) {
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
      planReviewToken: action === 'review-plan' ? ticket.token : undefined,
      ...(action === 'review-plan' && { planReviewProtocol: 2, planReviewTicket: ticket, planInputHash: planInputHash(s) }),
      resultReviewTicket: resultReview ? ticket : undefined,
      ...(resultReview && { resultReviewMode: s.draft.coverage.recheck?.mode ?? 'full' }),
      browserRequired: resultReview ? ticket.browserRequired : undefined,
      browserReview: resultReview ? ticket.browserReview : undefined,
      focus: (resultReview ? s.draft.focus : options.focus) || undefined,
      reviewScope: ticket?.reviewScope,
      retryDeliveryId: options.retryDeliveryId,
      beforeHash: before.hash,
      kitFilesBefore: writing ? installedFiles(root, { fingerprint: true }) : undefined,
      beforeFile,
      projectChecks: hasChecks ? configured.checks : undefined,
      observedItems: writing || resultReview ? [] : undefined,
      reviewCheckpoints: resultReview && sourceRun?.resultReviewTicket?.token === ticket.token ? sourceRun.reviewCheckpoints : undefined,
      ids: check.ids ?? [],
      reviewToken: action === 'fix' ? initial.resultReview.token : undefined,
      skipReview: check.skippedPlanReview === true,
      ...(resultReview && { skippedPlanReview: skippedPlanReview(s) }),
      approvalMode: options.approvalMode ?? 'inherit',
      dispatch: 'unsent',
      retryOf: retry?.run.id,
    };
    if (!writing) {
      const dir = taskDir(root, id);
      const sections = stagePayload(action, s, { root, ticket, taskDirectory: dir, focus: s.run.focus,
        reviewScope: ticket.reviewScope, reviewRunId: sourceRun?.id, checkpoints: s.run.reviewCheckpoints,
        projectChecks: hasChecks || configured.error ? configured : undefined });
      if (action === 'review-plan') s.run.planReviewMode = ticket.reviewScope === 'partial' ? 'partial' : sections.planDelta ? 'incremental' : 'full';
      if (sections.verifiedChecks?.length) {
        s.run.verificationOutcomes = sections.verifiedChecks.map(verificationOutcome);
      }
      s.run.reviewMaterials = publishReviewMaterials(dir, s.run, ticket, sections);
      reviewPromptInput = reviewInput(dir, s.run, ticket, sections);
    }
    return s.run;
  });
  const notify = deps.notify ?? (() => {});
  let lastProgressTime = 0, lastProgressText;
  function recordEvent(type, entry) {
    if (!entry?.text) return;
    const text = String(entry.text).slice(0, 500), kind = String(entry.kind).slice(0, 64);
    const now = Date.now();
    const checkpoint = resultReview && kind === 'review-checkpoint';
    if (type === 'progress' && (text === lastProgressText || (!checkpoint && now - lastProgressTime < 1000))) return;
    const event = { kind, text, at: new Date(now).toISOString() };
    const recorded = owned(root, id, runId, s => {
      if (type === 'progress') {
        s.run.progress = event;
        if (checkpoint) s.run.reviewCheckpoints = [...(s.run.reviewCheckpoints ?? []).slice(-15), event];
      } else {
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
    const renderPrompt = reviewInput => promptFor(action, launch, { ...options, reviewInput, focus: run.focus,
      writerRunId: writing ? runId : undefined, taskDirectory: writing ? taskDir(root, id) : undefined,
      reviewScope: ticket?.reviewScope, ids: run.ids,
      projectChecks: hasChecks || configured.error ? configured : undefined });
    const result = await (deps.transport ?? (exec ? runExec : runCodex))({
      cwd: root,
      model: selected.id,
      effort,
      writing: writing && launch.plan.contract.kind !== 'investigate',
      authorStage: writing,
      threadId: resumeThread,
      priorWriter: writer,
      resultReview,
      browserReview: run.browserReview,
      browserOutputDir: run.browserReview ? join(taskDir(root, id), run.id + '.browser') : undefined,
      prompt: renderPrompt(reviewPromptInput),
      preflightReview: reviewPromptInput && (async (executeProbe, physicalRoot) => {
        const projectFile = join(taskDir(physicalRoot, id), run.reviewMaterials.file);
        const file = await preflightReviewMaterials(reviewPromptInput.materials, projectFile, executeProbe);
        return renderPrompt({ ...reviewPromptInput, materials: { ...reviewPromptInput.materials, file } });
      }),
      approvalMode: run.approvalMode,
      schema: resultReview ? resultReviewSchema : writing ? writerSchema(hasChecks) : planReviewSchema(ticket, run),
      signal: deps.signal,
      onThread: async (threadId, details) => {
        if (resultReview) assertReviewerThread(readTask(root, id), threadId);
        if (!threadId || [hostThreadId, process.env.CODEX_SESSION_ID].includes(threadId)) throw Error('阶段必须在独立子线程执行。');
        if (details?.previousWriterTurnId && (threadId !== writer?.threadId || details.previousWriterTurnId !== writer.turnId)) {
          throw Error('修复线程与当前交付的写入回执不匹配。');
        }
        owned(root, id, runId, (s) =>
          Object.assign(s.run, {
            threadId,
            ...(details?.previousWriterTurnId && { resumedThreadId: threadId, previousWriterTurnId: details.previousWriterTurnId }),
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
      onObservation: writing || resultReview ? item => owned(root, id, runId, s => {
        if (resultReview) item = reviewObservation(item, root, s.run.projectChecks);
        if (!item) return new Unchanged(null);
        if (item.id && s.run.observedItems.some(row => row.id === item.id)) return new Unchanged(null);
        s.run.observedItems.push(item);
      }) : undefined,
      onProgress: entry => recordEvent('progress', entry),
      onDiagnostic: entry => recordEvent('diagnostic', entry),
      onApproval: ({ requestId, itemId, kind, status, reason, scope }) => {
        const approval = { requestId: String(requestId), kind, status, at: new Date().toISOString(),
          ...(typeof itemId === 'string' && itemId && { itemId }),
          ...(scope && { scope: String(scope).slice(0, 300) }),
          ...(reason && { reason: String(reason).slice(0, 500) }) };
        owned(root, id, runId, s => {
          // A native tool request is evidence that a turn may already have run.
          if (s.run.dispatch === 'unsent') s.run.dispatch = 'sending';
          const pending = (s.run.pendingApprovals ?? []).filter(a => a.requestId !== approval.requestId);
          if (status === 'pending' || (resultReview && status === 'resolved')) pending.push(approval);
          if (resultReview && status === 'withdrawn') s.run.lastApprovalBlock = approval;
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
      if (resultReview) assertReviewerThread(s, result.threadId);
      if (!result.threadId || result.threadId === s.run.hostThreadId ||
          (s.run.threadId && result.threadId !== s.run.threadId)) throw Error('阶段回执的独立子线程身份不符。');
      Object.assign(s.run, { rawFile, rawHash, threadId: result.threadId, actualModel: result.model, actualEffort: result.effort });
      if (exec) s.run.approvalPolicy = result.approvalPolicy ?? null;
    });
    if (!result.model || !result.effort || result.model !== selected.id || result.effort !== effort) {
      throw Error('子线程实际模型或思考强度与主会话不一致，已保留原始报告。');
    }
    const current = readTask(root, id);
    const planReceipt = action === 'review-plan' ? readPlanReport(result.text, ticket, current.run) : null;
    const parsed = planReceipt ? planReceipt.report : JSON.parse(result.text);
    if (!writing) verifyReviewMaterials(taskDir(root, id), run, ticket);
    let report;
    if (writing) {
      completeWriterReport(parsed, current);
      report = deliveryRecord(root, id, current.run, current.plan.contract, parsed, null, 'child-response');
      report.artifact = saveFile(root, id, runId + '.md', parsed.markdown);
    } else if (resultReview) {
      const checked = resultReviewReport(parsed, current.run, current.run.observedItems, root, current);
      report = saveReview(root, id, 'result', ticket, checked, { receiptSource: 'child-response' });
    } else {
      report = saveReview(root, id, 'plan', ticket, parsed, {
        receiptSource: 'child-response', receiptEvidence: planReceipt.receiptEvidence });
    }
    owned(root, id, runId, (s) => {
      if (writing) {
        s.delivery = report;
        s.run.receiptSource = report.childExecution.receiptSource;
        delete s.run.observedItems;
      }
      (s.runs ??= []).push({ ...s.run, status: writing ? report.outcome : 'completed',
        finishedAt: new Date().toISOString(), delivery: writing ? report : undefined });
      s.run = null;
    });
    return report;
  } catch (e) {
    owned(root, id, runId, (s) => {
      s.run.status = 'interrupted';
      s.run.error = e.message;
      if (action === 'review-plan') {
        const code = e.code ?? planReceiptErrorCode(s.run);
        if (['KIT_INVALID_PLAN_RECEIPT', 'KIT_INVALID_PLAN_SHAPE', 'KIT_EMPTY_PLAN_RECEIPT'].includes(code)) s.run.receiptErrorCode = code;
      }
      if (e.code === 'KIT_APPROVAL_BLOCKED' && !s.run.lastApprovalBlock) {
        s.run.lastApprovalBlock = { kind: 'policy', status: 'blocked', reason: e.message, at: new Date().toISOString() };
      }
      closeRunQuestions(s, runId);
    });
    const code = e.code ?? planReceiptErrorCode({ action, error: e.message });
    const receiptStatus = ['KIT_INVALID_PLAN_RECEIPT', 'KIT_INVALID_PLAN_SHAPE'].includes(code) ? 'invalid-reply' :
      code === 'KIT_EMPTY_PLAN_RECEIPT' ? 'no-final-reply' : undefined;
    throw Object.assign(Error(e.message + '。运行 ' + runId + '，请用 $kit-resume 核对。', { cause: e }),
      { runId, code, receiptStatus, archived: false });
  }
}
