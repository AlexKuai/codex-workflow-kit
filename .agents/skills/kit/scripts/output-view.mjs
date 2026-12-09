import { childExecution, readDraftBody, runView } from './store.mjs';
import { promptDecisions } from './questions.mjs';

function fields(record, keys) {
  return Object.fromEntries(keys.filter(key => record[key] !== undefined).map(key => [key, record[key]]));
}

function preview(text, limit = 180) {
  return typeof text === 'string' && text.length > limit ? text.slice(0, limit) + '…' : text;
}

function contractSummary(contract) {
  if (!contract || JSON.stringify(contract).length <= 1200) return contract;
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
    remaining: files.filter(file => file.status !== 'reviewed').length };
}

function draftReceipt(draft) {
  if (!draft) return draft;
  return { ...fields(draft, ['taskId', 'phase', 'draftId', 'baseVersion', 'draftRevision', 'draftFile',
    'ticket', 'notesRevision', 'sourceKind', 'sourceArtifact', 'evidenceVersion', 'projectChecks', 'commandSummary', 'commandLog']),
    focus: preview(draft.focus), supplementCount: draft.supplements?.length, coverage: coverageSummary(draft.coverage) };
}

function planReceipt(plan) {
  if (!plan) return plan;
  return { ...fields(plan, ['taskId', 'version', 'artifact', 'reviewCarriedOver', 'reviewCarryReason', 'reviewSource', 'stageModel', 'nextStep', 'nextCommand']),
    dispositionCount: plan.dispositions?.length ?? 0 };
}

function reportReceipt(report) {
  if (!report) return report;
  return { ...fields(report, ['id', 'action', 'kind', 'token', 'status', 'outcome', 'planVersion', 'version',
    'artifact', 'deliveryId', 'hostExecution', 'runId', 'reviewerThreadId', 'receiptSource', 'changedFiles', 'kitFilesChanged', 'childExecution', 'changesDetected', 'contractWarnings', 'commandSummary', 'commandLog', 'error', 'threadId', 'model', 'effort', 'stageModel', 'reviewScope', 'unreviewed', 'approvedSuggestionIds', 'nextStep', 'nextCommand']),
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

function recoveryReceipt(recovery) {
  if (!recovery) return recovery;
  return { ...recovery, delivery: reportReceipt(recovery.delivery), review: reportReceipt(recovery.review) };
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
    case 'review-plan':
    case 'review-result':
    case 'restart-review':
    case 'finish-write': return reportReceipt(value);
    case 'implement':
    case 'fix': return value;
    case 'review-notes': return fields(value, ['revision', 'ticket']);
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

const sections = ['requirement', 'contract', 'decisions', 'draft', 'draft-lines', 'planReview', 'delivery',
  'resultReview', 'questions', 'reviewNotes', 'run'];

export function contextView(state, taskDir, input) {
  const deliveryView = () => state.delivery?.hostExecution ? state.delivery : state.delivery && { ...state.delivery,
    childExecution: childExecution(state.runs?.findLast(r => r.id === state.delivery.id), state.delivery) };
  switch (input.section) {
    case undefined: return { id: state.id, taskDir, revision: state.revision, plan: planReceipt(state.plan),
      draft: draftReceipt(state.draft), planReview: reportReceipt(state.planReview),
      delivery: reportReceipt(deliveryView()), resultReview: reportReceipt(state.resultReview),
      questionCount: state.questions.length, sections };
    case 'requirement': return { requirement: state.requirement, supplements: state.supplements ?? [] };
    case 'contract': return state.plan?.contract ?? null;
    case 'decisions': return { answers: promptDecisions(state), dispositions: state.plan?.dispositions ?? [] };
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
      const { start = 1, count = 20 } = input;
      if (!Number.isSafeInteger(start) || start < 1 || !Number.isSafeInteger(count) || count < 1 || count > 80) {
        throw Error('start 必须是正整数，count 须为 1 到 80');
      }
      const text = readDraftBody(taskDir, draft);
      const lines = text.split(/\r?\n/);
      return { ...draftReceipt(draft), start, totalLines: lines.length, lines: lines.slice(start - 1, start - 1 + count) };
    }
    default: throw Error('未知上下文 section，可用 ' + sections.join('、'));
  }
}
