import { isDeepStrictEqual } from 'node:util';
import { beginReview, currentReviewHost, readTask, reviewHostBinding, saveHostReview, sessionId, stagedHostReview, updateReviewCopyChecks } from './store.mjs';
import { projectChecksView } from './named-checks.mjs';
import { promptDecisions } from './questions.mjs';
import { verificationReceipts, verifyDeliveryRequests } from './isolated-verification.mjs';
import { readHostObservations } from './host-commands.mjs';
import { resultReviewReport, resultReviewSchema } from './result-review.mjs';

function hostState(root, id, expectedTicket) {
  const state = readTask(root, id);
  reviewHostBinding(root, state);
  if (expectedTicket && !isDeepStrictEqual(state.draft?.ticket, expectedTicket)) throw Error('成果评审票据已变化。');
  if (state.run) throw Error('请先接续或结束当前运行，再由主会话评审。');
  return state;
}

function skippedPlanReview(state) {
  const write = state.runs?.findLast(run => run.action === 'implement' && run.planVersion === state.plan.version &&
    run.delivery?.id === run.id && (state.delivery.action === 'fix' || run.id === state.delivery.id));
  if (write?.skipReview) return { runId: write.id, planVersion: write.planVersion, workspaceHash: write.beforeHash };
}

export function reviewEvidenceView(root, state, projectChecks) {
  const ticket = state.draft.ticket;
  const writerSuggestionCount = state.delivery.verificationRequests?.length ?? 0;
  return { verificationOutcomes: verificationReceipts(state, ticket.hash, projectChecks.checks, root, ticket),
    ...(writerSuggestionCount > 0 && { writerSuggestionCount, writerSuggestionsDetail: {
      section: 'review-files', part: 'verification-requests', token: ticket.token } }),
    nextStep: '现在按清单核对真实交付。文档和演示稿检查内容及渲染，代码检查文件覆盖和工程维度，网页场景用 Playwright MCP 验收。记录证据后用 save-review 提交。' +
      (writerSuggestionCount ? '可查阅写入者的命令建议，把确需在干净环境复验或可能修改项目的检查登记到 copyChecks。' : '') +
      (ticket.copyChecks?.some(check => !check.spec) ? '为尚未绑定的副本要求核实命令和预期结果，再以同一 id 补充 copyChecks。' : '') };
}

export async function openHostReview(root, id, options = {}) {
  let state = hostState(root, id);
  if (state.draft?.phase === 'review' && !options.restart && !currentReviewHost(root, state, state.draft.ticket)) {
    throw Error('此草稿属于此前的评审者，请用 restart-review 建立当前主会话的评审票据。');
  }
  if (options.ticket !== undefined && !isDeepStrictEqual(options.ticket, state.draft?.ticket)) {
    throw Error('成果评审票据已变化，请核对当前草稿。');
  }
  const resuming = state.draft?.phase === 'review' && !options.restart;
  if (resuming) {
    if ((options.browserRequired && !state.draft.ticket.browserRequired) || (options.focus && options.focus !== state.draft.focus)) {
      throw Error('当前草稿已有验收范围，要更新请用 restart-review。');
    }
  }
  if (!resuming || options.fromPlan) {
    const draft = beginReview(root, id, 'result', { draft: true, returnDraft: true, hostReview: true, refresh: options.restart === true,
      expectedTicket: state.draft?.ticket ?? null, expectedDeliveryId: state.delivery?.id,
      focus: options.focus, browserRequired: options.browserRequired, browserReview: options.browserReview,
      fromPlan: options.fromPlan, copyChecks: options.copyChecks });
    state = hostState(root, id, draft.ticket);
  } else {
    const draft = updateReviewCopyChecks(root, id, state.draft.ticket, options.copyChecks);
    state = hostState(root, id, draft.ticket);
  }
  if (stagedHostReview(root, state)) return submitHostReview(root, id, { ticket: state.draft.ticket });
  if (state.draft.ticket.copyChecks?.some(check => check.spec)) {
    await verifyDeliveryRequests(root, id, state, { signal: options.signal });
    state = hostState(root, id, state.draft.ticket);
  }
  const { commandWindow, ...draft } = state.draft;
  const projectChecks = projectChecksView(root);
  return { ...draft, taskId: id, executor: 'host', requirement: state.requirement,
    supplements: state.supplements, decisions: promptDecisions(state), plan: state.plan, delivery: state.delivery,
    previousFindings: state.resultReview?.findings ?? [], notes: state.reviewNotes?.[draft.ticket.token],
    skippedPlanReview: skippedPlanReview(state), projectChecks,
    ...reviewEvidenceView(root, state, projectChecks) };
}

export function submitHostReview(root, id, input) {
  const state = hostState(root, id), ticket = input.ticket;
  if (input.copyChecks !== undefined) throw Error('请先用 review-result 登记 copyChecks，再使用返回的票据提交评审。');
  if (ticket?.hostThreadId !== sessionId()) throw Error('请使用当前主会话的成果评审票据。');
  return saveHostReview(root, id, input, fields => {
    if (!isDeepStrictEqual(state.draft?.ticket, ticket)) throw Error('成果评审票据已变化。');
    const projectChecks = projectChecksView(root).checks ?? [];
    const observations = readHostObservations(root, state.draft.commandWindow, projectChecks) ?? [];
    const outcomes = verificationReceipts(state, ticket.hash, projectChecks, root, ticket);
    // Only the public report schema is supplied by the reviewer. Attribution,
    // native observations and isolated execution receipts come from the task.
    const report = Object.fromEntries(Object.keys(resultReviewSchema.properties)
      .filter(key => Object.hasOwn(fields, key)).map(key => [key, fields[key]]));
    const checked = resultReviewReport(report, { ...ticket, hostReview: true, reviewMaterials: true,
      skippedPlanReview: skippedPlanReview(state),
      verificationOutcomes: outcomes, projectChecks },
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
