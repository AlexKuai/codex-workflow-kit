import { childExecution, readDraftBody, runView } from './store.mjs';
import { promptDecisions } from './questions.mjs';
import { verificationOutcome } from './result-review.mjs';

const guidanceFields = ['nextStep', 'nextCommand', 'nextActions', 'nextMessage'];

function fields(record, keys) {
  return Object.fromEntries(keys.filter(key => record[key] !== undefined).map(key => [key, record[key]]));
}

function preview(text, limit = 180) {
  return typeof text === 'string' && text.length > limit ? text.slice(0, limit) + '…' : text;
}

function contractSummary(contract) {
  if (!contract || Buffer.byteLength(JSON.stringify(contract)) <= 1200) return contract;
  return { kind: contract.kind, deliverableCount: contract.deliverables?.length,
    allowedChangeCount: contract.allowedChanges?.length, excludedChangeCount: contract.excludedChanges?.length,
    acceptanceCount: contract.acceptanceCriteria?.length, detail: { section: 'contract' } };
}

function planningAdvice(advice) {
  if (!(advice?.onlyAdded?.length > 10)) return advice;
  return { ...advice, note: '仅新增 ' + advice.onlyAdded.length + ' 个文件，完整清单见 status 的完整输出。',
    onlyAdded: advice.onlyAdded.slice(0, 10), onlyAddedCount: advice.onlyAdded.length };
}

function coverageSummary(coverage) {
  if (!coverage) return coverage;
  const files = coverage.files ?? [];
  return { complete: coverage.complete, issues: coverage.issues, total: files.length,
    ...(coverage.recheck && { recheck: { ...fields(coverage.recheck, ['mode', 'reason', 'sourceToken']),
      pathCount: coverage.recheck.paths?.length } }),
    remaining: files.filter(file => file.status !== 'reviewed' || file.fileRole === 'unknown').length };
}

function draftReceipt(draft) {
  if (!draft) return draft;
  return { ...fields(draft, ['taskId', 'phase', 'draftId', 'baseVersion', 'draftRevision', 'draftFile',
    'ticket', 'notesRevision', 'sourceKind', 'sourceArtifact', 'evidenceVersion', 'projectChecks', 'commandSummary', 'commandLog', ...guidanceFields]),
    focus: preview(draft.focus), supplementCount: draft.supplements?.length, coverage: coverageSummary(draft.coverage),
    ...(draft.phase === 'review' && { executor: draft.ticket?.hostThreadId ? 'host' : undefined,
      skippedPlanReview: draft.skippedPlanReview, planArtifact: draft.plan?.artifact, planVersion: draft.ticket?.version,
      writerSuggestionCount: draft.writerSuggestionCount, writerSuggestionsDetail: draft.writerSuggestionsDetail,
      detail: { section: 'review-files', token: draft.ticket?.token },
      deliveryOutcome: draft.delivery?.outcome, verificationOutcomes: draft.verificationOutcomes?.map(verificationOutcome) }) };
}

function planReceipt(plan) {
  if (!plan) return plan;
  return { ...fields(plan, ['taskId', 'version', 'artifact', 'artifactPath', 'reviewCarriedOver', 'reviewCarryReason', 'reviewSource', 'stageModel', ...guidanceFields]),
    dispositionCount: plan.dispositions?.length ?? 0 };
}

function reportReceipt(report) {
  if (!report) return report;
  const open = report.findings?.filter(f => f.blocking || f.kind === 'defect');
  const openFindings = open?.slice(0, 5).map(f => {
    const basis = f.blockingBasis?.[0];
    const item = { id: f.id, severity: f.severity, kind: f.kind, blocking: f.blocking };
    for (const [key, value] of Object.entries({ description: f.description, evidence: f.evidence,
      requirement: basis?.requirement, failureScenario: basis?.failureScenario, closesWhen: basis?.closesWhen })) {
      if (typeof value !== 'string') continue;
      item[key] = preview(value, key === 'evidence' ? 240 : 160);
      if (item[key] !== value) item.truncated = true;
    }
    return item;
  });
  return { ...fields(report, ['taskId', 'id', 'action', 'kind', 'token', 'status', 'outcome', 'planVersion', 'version',
    'artifact', 'artifactPath', 'deliveryId', 'hostExecution', 'receiptStatus', 'newRunStarted', 'freshReviewRunId', 'runId', 'reviewerThreadId', 'receiptSource', 'receiptEvidence', 'childExecution', 'changesDetected', 'contractWarnings', 'commandSummary', 'commandLog', 'error', 'threadId', 'model', 'effort', 'stageModel', 'reviewScope', 'unreviewed', 'scopeQuestion', 'approvedSuggestionIds', ...guidanceFields]),
    ...(report.freshReviewRunId && { focus: report.focus ?? '' }),
    changedFiles: report.changedFiles?.slice(0, 10), changedFileCount: report.changedFiles?.length,
    kitFilesChanged: report.kitFilesChanged?.slice(0, 10) ?? report.kitFilesChanged, kitFilesChangedCount: report.kitFilesChanged?.length,
    conclusion: preview(report.markdown), deliveryOutcome: report.deliveryOutcome,
    verificationOutcomes: report.verificationOutcomes?.map(verificationOutcome),
    openFindings, openFindingCount: open?.length,
    ...(open?.length && { findingsTruncated: open.length > openFindings.length || openFindings.some(f => f.truncated),
      findingDetail: { section: report.kind === 'plan' ? 'plan-findings' : 'result-findings', token: report.token } }),
    checkCounts: (report.checks ?? report.verification)?.reduce((counts, check) => {
      const status = check.status ?? 'unknown';
      counts[status] = (counts[status] ?? 0) + 1;
      return counts;
    }, Object.create(null)),
    findingCount: report.findings?.length, deliverableCount: report.deliverables?.length,
    unfinishedCount: report.unfinished?.length, firstUnfinished: preview(report.unfinished?.[0]), coverage: coverageSummary(report.coverage) };
}

function runReceipt(run) {
  if (!run) return run;
  return { ...fields(run, ['id', 'action', 'status', 'live', 'hostThreadId', 'answerHostSessionId', 'threadId',
    'turnId', 'missingThreadId', 'executor', 'stageModel', 'hostExecution', 'childExecution', 'approval', 'lastApprovalBlock', 'pendingApprovals', 'approvalCommand', 'dispatch', 'transport', 'approvalHost', 'approvalPolicy', 'approvalsReviewer',
    'model', 'effort', 'actualModel', 'actualEffort', 'progress', 'error', 'rawFile']),
    pendingApprovalCount: run.pendingApprovals?.length, latestDiagnostic: run.diagnostics?.at(-1) };
}

function hostWriteReceipt(value) {
  const detail = { section: 'host-write', taskId: value.taskId, runId: value.runId };
  const contract = contractSummary(value.plan.contract);
  return { ...fields(value, ['taskId', 'runId', 'action', 'status', 'hostExecution', 'skipReview', 'ids', 'reviewToken',
      'beforeHash', 'beforeFile', ...guidanceFields]), focus: preview(value.focus), planVersion: value.plan.version,
    planArtifact: value.plan.artifact, planArtifactHash: value.plan.artifactHash,
    contract: contract?.detail ? { ...contract, detail: { ...detail, part: 'contract' } } : contract,
    planReview: value.planReview && fields(value.planReview, ['version', 'status', 'artifact', 'token']),
    decisionCount: value.decisions?.length, dispositionCount: value.plan.dispositions?.length ?? 0,
    approvedSuggestionIds: value.selectedFindings?.filter(f => f.approval?.inScope).map(f => f.id),
    projectCheckCount: value.projectChecks?.length,
    changedFiles: value.changedFiles?.slice(0, 10), changedFileCount: value.changedFiles?.length,
    kitFilesChanged: value.kitFilesChanged?.slice(0, 10) ?? value.kitFilesChanged,
    kitFilesChangedCount: value.kitFilesChanged?.length, detail };
}

function recoveryReceipt(recovery) {
  if (!recovery) return recovery;
  if (recovery.plan && recovery.hostExecution) return hostWriteReceipt(recovery);
  return { ...recovery, delivery: reportReceipt(recovery.delivery), review: recovery.review?.phase === 'review'
    ? draftReceipt(recovery.review) : reportReceipt(recovery.review) };
}

function compactStatus(value) {
  if (!value.taskId) return value;
  const { requirement, contract, questions, lastDecision, reviewNotes, ...status } = value;
  return { ...status, requirement: preview(requirement), contract: contractSummary(contract), draft: draftReceipt(status.draft),
    planningAdvice: planningAdvice(status.planningAdvice),
    run: runReceipt(status.run), latestRun: runReceipt(status.latestRun), recovery: recoveryReceipt(status.recovery),
    partialAnswers: questions?.partialAnswers?.map(q => fields(q, ['id', 'prompt', 'answer'])),
    lastDecision: lastDecision && { id: lastDecision.id, prompt: preview(lastDecision.prompt),
      answer: Array.isArray(lastDecision.answer) ? lastDecision.answer.map(text => preview(text)) : preview(lastDecision.answer) },
    reviewNotes: reviewNotes && fields(reviewNotes, ['revision', 'ticket']) };
}

export function compactOutput(action, value) {
  if ((action === 'review-plan' || action === 'implement') && value.newRunStarted === false && !value.artifact) return value;
  switch (action) {
    case 'help': return value.task ? { ...value, task: compactStatus(value.task) } : value;
    case 'resume':
    case 'status': return compactStatus(value);
    case 'new':
    case 'answer':
    case 'correct-answer': return { ...value, draft: draftReceipt(value.draft) };
    case 'plan':
    case 'revise-plan':
    case 'checkpoint-plan': return value.requiresReviewChoice ? { ...value, advice: planningAdvice(value.advice) } : draftReceipt(value);
    case 'save-plan': return planReceipt(value);
    case 'review-result':
    case 'restart-review': return value.phase === 'review' ? draftReceipt(value) : reportReceipt(value);
    case 'review-plan':
    case 'save-review':
    case 'finish-write': return reportReceipt(value);
    case 'implement':
    case 'fix': return value.hostExecution && value.plan ? hostWriteReceipt(value) : reportReceipt(value);
    case 'review-notes': return fields(value, ['revision', 'ticket']);
    case 'verify-check': return { ...fields(value, ['taskId', 'deliveryId', 'reused']), ...verificationOutcome(value),
      stepCount: value.steps?.length, detail: { section: 'verification', receiptHash: value.receiptHash } };
    case 'poll': return { ...value, run: runReceipt(value.run) };
    case 'reconcile': return recoveryReceipt(value);
    default: return value;
  }
}

export function compactError(error) {
  return { error: error.message, latestDraft: draftReceipt(error.latestDraft),
    decisionCount: error.decisions?.length,
    ...(error.decisions ? { detail: { section: 'decisions' } } : {}) };
}

const sections = ['requirement', 'contract', 'decisions', 'draft', 'draft-lines', 'plan-lines', 'planReview', 'delivery',
  'resultReview', 'plan-findings', 'result-findings', 'review-files', 'host-write', 'questions', 'reviewNotes', 'run', 'verification'];

function windowOf(items, { start = 1, count = 20 }) {
  if (!Number.isSafeInteger(start) || start < 1 || !Number.isSafeInteger(count) || count < 1 || count > 80) {
    throw Error('start 必须是正整数，count 须为 1 至 80');
  }
  return { start, total: items.length, items: items.slice(start - 1, start - 1 + count) };
}

function rowsById(rows, input) {
  if (input.id === undefined) return windowOf(rows, input);
  const row = rows.find(row => row.id === input.id);
  if (!row) throw Error('当前范围内没有该编号。');
  return row;
}

function hostWriteDetail(state, input, readChanges) {
  const run = state.run, plan = state.plan;
  if (input.taskId !== state.id || run?.executor !== 'host' || input.runId !== run.id ||
      !plan || plan.version !== run.planVersion ||
      (run.action === 'fix' && (!run.reviewToken || run.reviewToken !== state.resultReview?.token))) {
    throw Error('写入任务、运行或批准范围已变化，请重新核对回执。');
  }
  switch (input.part) {
    case undefined:
    case 'contract': return plan.contract;
    case 'plan-lines': return windowOf((plan.body ?? plan.markdown).split(/\r?\n/), input);
    case 'requirement': return { requirement: state.requirement, supplements: state.supplements ?? [], focus: run.focus };
    case 'decisions': return rowsById(promptDecisions(state), input);
    case 'dispositions': return rowsById(plan.dispositions ?? [], input);
    case 'findings': {
      const ids = new Set(run.ids);
      return rowsById((state.resultReview?.findings ?? []).filter(row => ids.has(row.id)), input);
    }
    case 'coverage': return windowOf(run.action === 'fix' ? state.resultReview.coverage?.files ?? [] : [], input);
    case 'plan-review': return state.planReview;
    case 'checks': return windowOf(run.projectChecks ?? [], input);
    case 'changes': {
      const { changedFiles, kitFilesChanged } = readChanges(run);
      return { changedFiles: windowOf(changedFiles, input), kitFilesChanged: kitFilesChanged && windowOf(kitFilesChanged, input) };
    }
    default: throw Error('未知的写入详情 part。');
  }
}

export function contextView(state, taskDir, input, readChanges) {
  const deliveryView = () => state.delivery?.hostExecution ? state.delivery : state.delivery && { ...state.delivery,
    childExecution: childExecution(state.runs?.findLast(r => r.id === state.delivery.id), state.delivery) };
  switch (input.section) {
    case undefined: return { id: state.id, taskDir, revision: state.revision, plan: planReceipt(state.plan),
      draft: draftReceipt(state.draft), planReview: reportReceipt(state.planReview),
      delivery: reportReceipt(deliveryView()), resultReview: reportReceipt(state.resultReview),
      questionCount: state.questions.length, sections };
    case 'requirement': return { requirement: state.requirement, supplements: state.supplements ?? [] };
    case 'contract': return state.plan?.contract ?? null;
    case 'plan-lines': {
      if (!state.plan || (input.version !== undefined && input.version !== state.plan.version)) throw Error('请核对当前计划版本。');
      const window = windowOf((state.plan.body ?? state.plan.markdown).split(/\r?\n/), input);
      return { version: state.plan.version, artifact: state.plan.artifact, start: window.start, totalLines: window.total, lines: window.items };
    }
    case 'decisions': return { answers: promptDecisions(state), dispositions: state.plan?.dispositions ?? [] };
    case 'host-write': return hostWriteDetail(state, input, readChanges);
    case 'review-files': {
      if (state.draft?.phase !== 'review' || input.token !== state.draft.ticket?.token) throw Error('请核对当前成果评审票据。');
      if (input.part === 'recheck') return windowOf(state.draft.coverage.recheck?.paths ?? [], input);
      if (input.part === 'verification-requests') return windowOf(state.delivery?.verificationRequests ?? [], input);
      return windowOf(state.draft.coverage.files, input);
    }
    case 'plan-findings':
    case 'result-findings': {
      const review = input.section === 'plan-findings' ? state.planReview : state.resultReview;
      if (!review || (input.token !== undefined && input.token !== review.token)) throw Error('请核对当前评审票据。');
      const findings = input.id === undefined ? review.findings.map(row => ({ ...fields(row, ['id', 'kind', 'severity', 'blocking']),
        description: preview(row.description), approved: review.approvedSuggestionIds?.includes(row.id) === true })) : review.findings;
      return { reviewToken: review.token, findings: rowsById(findings, input) };
    }
    case 'verification': {
      const item = state.verifications?.find(v => v.receiptHash === input.receiptHash);
      if (!item) throw Error('本任务没有该验证回执。');
      return input.start === undefined ? item : windowOf(item.steps, input);
    }
    case 'delivery': return deliveryView();
    case 'draft':
    case 'planReview':
    case 'resultReview':
    case 'questions': return state[input.section] ?? null;
    case 'run': {
      if (!input.runId) return runView(state.run ?? state.runs?.at(-1));
      if (input.runId === state.run?.id) return runView(state.run);
      return runView(state.runs?.find(run => run.id === input.runId));
    }
    case 'reviewNotes': {
      const token = input.token ?? state.draft?.ticket?.token;
      return token && Object.hasOwn(state.reviewNotes ?? {}, token) ? state.reviewNotes[token] : null;
    }
    case 'draft-lines': {
      const draft = state.draft;
      if (!draft?.draftFile || !['plan', 'revise-plan'].includes(draft.phase)) throw Error('请先打开计划草稿');
      const window = windowOf(readDraftBody(taskDir, draft).split(/\r?\n/), input);
      return { ...draftReceipt(draft), start: window.start, totalLines: window.total, lines: window.items };
    }
    default: throw Error('未知上下文 section，可用 ' + sections.join('、'));
  }
}
