import { isDeepStrictEqual } from 'node:util';
import { beginReview, currentReviewHost, readTask, reviewHostBinding, saveHostReview, sessionId, stagedHostReview } from './store.mjs';
import { projectChecksView } from './named-checks.mjs';
import { promptDecisions } from './questions.mjs';
import { verificationReceipts, verifyDeliveryRequests } from './isolated-verification.mjs';
import { readHostObservations } from './host-commands.mjs';
import { resultReviewReport, resultReviewSchema } from './result-review.mjs';

function hostState(root, id) {
  const state = readTask(root, id);
  reviewHostBinding(root, state);
  if (state.run) throw Error('请先接续或结束当前运行，再由主会话评审。');
  return state;
}

function skippedPlanReview(state) {
  const write = state.runs?.findLast(run => run.action === 'implement' && run.planVersion === state.plan.version &&
    run.delivery?.id === run.id && (state.delivery.action === 'fix' || run.id === state.delivery.id));
  if (write?.skipReview) return { runId: write.id, planVersion: write.planVersion, workspaceHash: write.beforeHash };
}

export async function openHostReview(root, id, options = {}) {
  let state = hostState(root, id);
  if (state.draft?.phase === 'review' && !options.restart && !currentReviewHost(root, state, state.draft.ticket)) {
    throw Error('此草稿属于此前的评审者，请用 restart-review 建立当前主会话的评审票据。');
  }
  if (state.draft?.phase === 'review' && !options.restart && stagedHostReview(root, state)) {
    return submitHostReview(root, id, { ticket: state.draft.ticket });
  }
  if (state.delivery?.verificationRequests?.length) {
    await verifyDeliveryRequests(root, id, state, { signal: options.signal });
    state = hostState(root, id);
  }
  if (state.draft?.phase !== 'review' || options.restart || options.fromPlan) {
    beginReview(root, id, 'result', { draft: true, hostReview: true, refresh: options.restart === true,
      focus: options.focus, browserRequired: options.browserRequired, browserReview: options.browserReview,
      fromPlan: options.fromPlan });
    state = hostState(root, id);
  }
  const { commandWindow, ...draft } = state.draft;
  if ((options.browserRequired && !draft.ticket.browserRequired) || (options.focus && options.focus !== draft.focus)) {
    throw Error('当前草稿已有验收范围，要更新请用 restart-review。');
  }
  const projectChecks = projectChecksView(root);
  return { ...draft, taskId: id, executor: 'host', requirement: state.requirement,
    supplements: state.supplements, decisions: promptDecisions(state), plan: state.plan, delivery: state.delivery,
    previousFindings: state.resultReview?.findings ?? [], notes: state.reviewNotes?.[draft.ticket.token],
    skippedPlanReview: skippedPlanReview(state), projectChecks,
    verificationOutcomes: verificationReceipts(state, draft.ticket.hash, projectChecks.checks) };
}

export function submitHostReview(root, id, input) {
  const state = hostState(root, id), ticket = input.ticket;
  if (ticket?.hostThreadId !== sessionId()) throw Error('请使用当前主会话的成果评审票据。');
  return saveHostReview(root, id, input, fields => {
    if (!isDeepStrictEqual(state.draft?.ticket, ticket)) throw Error('成果评审票据已变化。');
    const projectChecks = projectChecksView(root).checks ?? [];
    const observations = readHostObservations(root, state.draft.commandWindow, projectChecks) ?? [];
    const outcomes = verificationReceipts(state, ticket.hash, projectChecks);
    // Only the public report schema is supplied by the reviewer. Attribution,
    // native observations and isolated execution receipts come from the task.
    const report = Object.fromEntries(Object.keys(resultReviewSchema.properties)
      .filter(key => Object.hasOwn(fields, key)).map(key => [key, fields[key]]));
    const checked = resultReviewReport(report, { ...ticket, hostReview: true, reviewMaterials: true,
      skippedPlanReview: skippedPlanReview(state),
      verificationOutcomes: outcomes.map(({ name, receiptHash, status, exitCode }) => ({ name, receiptHash, status, exitCode })), projectChecks },
    observations.map(item => item.type === 'command' ? { ...item, cwd: root } : item), root, state);
    for (const check of checked.reviewerCommandChecks ?? []) {
      const copy = outcomes.find(item => item.source === 'isolated-verifier' && item.name === check.name &&
        item.commands?.length === 1 && isDeepStrictEqual(item.commands[0], check.command));
      if (!check.ran && copy && ['passed', 'failed'].includes(copy.status)) {
        Object.assign(check, { ran: 1, lastExitCode: copy.exitCode, verification: copy.status,
          source: 'isolated-verifier', receiptHash: copy.receiptHash });
      }
    }
    const observed = checked.reviewerCommandChecks ?? [];
    if (observed.some(check => check.lastExitCode === null || check.verification === 'unverified')) checked.status = 'incomplete';
    else if (checked.status === 'passed' && observed.some(check => check.lastExitCode !== 0)) checked.status = 'changes-requested';
    return checked;
  });
}
