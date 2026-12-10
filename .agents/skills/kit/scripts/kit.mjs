#!/usr/bin/env node
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const pkg = fileURLToPath(new URL('../', import.meta.url));
const freshReviewText = '重新独立评审';
const out = (value, compact) => process.stdout.write(JSON.stringify(value, null, compact ? undefined : 2) + '\n');
const fail = (message) => {
  throw Error(message);
};

function guidanceOf({ nextCommand, nextStep, nextActions, nextMessage }) {
  return { nextCommand, nextStep, nextActions, nextMessage };
}

function readInput(args) {
  if (!args.length) return {};
  if (args[0] === '--text' && args.length === 2) return { requirement: args[1], focus: args[1] };
  let data;
  if (args[0] === '--stdin' && args.length === 1) data = readFileSync(0, 'utf8');
  else if (args[0] === '--input' && args.length === 2) data = readFileSync(resolve(args[1]), 'utf8');
  else fail('使用 --input <UTF-8 JSON 文件>、--stdin 或 --text <文本>');
  const input = JSON.parse(data.replace(/^\uFEFF/, ''));
  if (!input || Array.isArray(input) || typeof input !== 'object') fail('请求必须是 JSON 对象');
  return input;
}

async function snapshotSettings() {
  try {
    const { snapshotPolicy, rulesDigest } = await import('./snapshot.mjs');
    const policy = snapshotPolicy(root);
    return { algorithm: 'sha256', excluded: policy.excludeDirs, ...policy, rulesHash: rulesDigest(policy) };
  } catch (error) {
    return { error: error.message };
  }
}

async function transportSettings() {
  const { projectTransport } = await import('./project-config.mjs');
  try { return { selected: projectTransport(root) }; }
  catch (error) { return { error: error.message }; }
}

async function inspectTransport(selected) {
  if (selected === 'exec') {
    const { inspectExec } = await import('./exec-transport.mjs');
    return inspectExec({ cwd: root });
  }
  const { inspectCodex } = await import('./transport.mjs');
  return inspectCodex({ cwd: root });
}

async function doctor() {
  const issues = [];
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(pkg, 'manifest.json'), 'utf8'));
  } catch {
    return {
      ok: false,
      root,
      packageIssues: ['kit/manifest.json'],
      remedy: '从发布包重新合并复制 .agents/skills/ 下的 Kit 文件',
    };
  }
  for (const [name, digest] of Object.entries(manifest.files)) {
    if (
      !existsSync(join(pkg, '..', name)) ||
      createHash('sha256')
        .update(readFileSync(join(pkg, '..', name), 'utf8').replace(/\r\n/g, '\n'))
        .digest('hex') !== digest
    )
      issues.push(name);
  }
  const report = { node: process.version, packageVersion: manifest.version, packageIssues: issues, root };
  if (Object.hasOwn(manifest.files, 'kit/scripts/package-files.mjs') &&
      !issues.includes('kit/scripts/package-files.mjs') && !issues.includes('kit/scripts/commands.mjs')) {
    const { installedFiles } = await import('./package-files.mjs');
    report.packageExtras = Object.keys(installedFiles(root))
      .filter(name => name !== 'kit/manifest.json' && !Object.hasOwn(manifest.files, name)).sort();
  }
  const git = spawnSync('git', ['-C', root, 'rev-parse', '--is-inside-work-tree'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  report.git = { available: git.error == null, workTree: git.status === 0 && git.stdout.trim() === 'true' };
  if (!issues.length) {
    report.snapshot = await snapshotSettings();
    const { projectChecksView } = await import('./named-checks.mjs');
    report.projectChecks = projectChecksView(root);
  }
  if (Number(process.versions.node.split('.')[0]) < 20) issues.push('需要 Node.js 20+');
  if (!issues.length) {
    try {
      report.transport = await transportSettings();
      if (report.transport.error) throw Error(report.transport.error);
      const info = await inspectTransport(report.transport.selected);
      Object.assign(report, {
        cli: info.cli,
        cliPath: info.cliPath,
        cliVersion: info.cliVersion,
        accountType: info.accountType,
        configModel: info.model,
        configEffort: info.effort,
        availableModels: info.catalogAvailable === false ? null : info.models.length,
        playwrightConfigured: info.playwrightConfigured,
      });
      if (info.requiresOpenaiAuth && !info.accountType)
        report.cliError = 'Codex CLI 需要登录，请先运行 codex login status';
    } catch (e) {
      report.cliError = e.message;
      if (report.transport?.selected === 'app-server') {
        try {
          await inspectTransport('exec');
          report.execAlternative = '本机提供 exec。可显式选择该传输后重新运行 doctor，再核对模型和宿主权限。';
        } catch (error) { report.execProbeError = error.message; }
      }
    }
  }
  report.ok = !issues.length && !report.cliError && !report.projectChecks?.error && !report.snapshot?.error;
  report.browserCheck = '网页验收由当前主会话使用可用的 Playwright MCP 工具，子进程传输配置仅用于独立阶段。';
  return report;
}

async function withRunEvents(start, readCurrentRun) {
  const controller = new AbortController();
  let monitor;
  function notify(event) {
    // Full output remains available to interactive inspectors. The compact
    // dispatch exposes only a run handle and events requiring host action.
    if (!compact || event.event === 'questions' || event.event === 'started' ||
        (event.event === 'approval' && ['pending', 'unsupported', 'denied', 'withdrawn'].includes(event.status))) {
      const message = compact && event.event === 'started' ? { event: 'started', runId: event.runId } : event;
      process.stderr.write(JSON.stringify(message) + '\n');
    }
    if (event.event !== 'started') return;
    clearInterval(monitor);
    monitor = setInterval(() => {
      try {
        const run = readCurrentRun();
        if (run?.id === event.runId && run.cancelRequestedAt) controller.abort(Error('用户取消了本次运行'));
      } catch (error) {
        controller.abort(error);
      }
    }, 500).unref();
  }
  // Closing the host detaches from a shared native stage. Only cancel-run
  // explicitly requests interruption of the remote turn.
  const detach = () => controller.abort(Object.assign(Error('主终端已断开，请用 $kit-resume 接续原运行。'), { code: 'KIT_HOST_DETACHED' }));
  const outputError = error => error.code === 'EPIPE' ? detach() : controller.abort(error);
  const signals = ['SIGHUP', 'SIGINT', 'SIGTERM'];
  for (const signal of signals) process.once(signal, detach);
  process.stderr.on('error', outputError);
  try {
    return await start({ signal: controller.signal, notify });
  } finally {
    clearInterval(monitor);
    for (const signal of signals) process.removeListener(signal, detach);
    process.stderr.removeListener('error', outputError);
  }
}

async function planReviewReceipt(state) {
  if (!state.plan) return;
  const matches = run => run?.action === 'review-plan' && run.planVersion === state.plan.version;
  const run = matches(state.run) ? state.run : state.runs?.findLast(matches);
  if (!run) return;
  const archived = run.id !== state.run?.id;
  const details = { runId: run.id, planVersion: run.planVersion, archived };
  const report = state.reviews.findLast(review => review.kind === 'plan' && review.version === run.planVersion &&
    review.token === run.planReviewToken && review.runId === run.id);
  if (report) return { ...details, receiptStatus: 'recorded', message: '计划评审报告已正式入库。', artifact: report.artifact };
  const { planReceiptErrorCode } = await import('./plan-review-schema.mjs');
  const code = planReceiptErrorCode(run);
  const suffix = archived ? '运行已归档。' : '运行尚未归档。';
  if (code === 'KIT_EMPTY_PLAN_RECEIPT') return { ...details, receiptStatus: 'no-final-reply', message: '未收到最终回复。' + suffix };
  if (code === 'KIT_INVALID_PLAN_RECEIPT') return { ...details, receiptStatus: 'invalid-reply', message: '最终回复格式错误。' + suffix };
}

async function main(action, args, views) {
  if (process.env.CODEX_KIT_CHILD === '1') fail('工作流命令由主会话运行');
  const { commands } = await import('./commands.mjs');
  const { action: nextAction, formatNextMessage } = await import('./next-actions.mjs');
  const guidanceFor = nextActions => ({ nextActions, nextMessage: formatNextMessage(nextActions) });
  const store = await import('./store.mjs');
  const runner = await import('./runner.mjs');
  const hostReview = await import('./host-review.mjs');
  const questions = await import('./questions.mjs');
  const { projectChecksView } = await import('./named-checks.mjs');
  const p = readInput(args);
  if (action === 'review-help')
    return { commands: commands.filter((c) => ['review-plan', 'review-result'].includes(c.name)) };
  if (action === 'list') return store.taskSummaries(root, store.activeTask(root));
  if (action === 'use') {
    const selected = p.id ?? p.focus?.trim();
    if (!selected) fail('用法：$kit-use <任务ID>。用 $kit-list 查看已有任务。');
    store.useTask(root, selected);
    return { taskId: selected, id: selected, hostSessionId: store.sessionId() };
  }
  if (action === 'new') {
    if (!p.requirement?.trim()) fail('用法：$kit-new <需求描述>');
    const created = store.createPlanningTask(root, p.requirement, { requestId: p.requestId, title: p.title, suggestedTask: p.suggestedTask });
    const task = store.readTask(root, created.id);
    return {
      ...created,
      projectChecks: projectChecksView(root),
      taskId: task.id,
      hostSessionId: store.sessionId(),
      title: task.title,
      taskDir: store.taskDir(root, task.id),
      draft: task.draft,
    };
  }
  const id = store.activeTask(root);
  if (!id) {
    if (['help', 'status', 'resume'].includes(action)) {
      const tasks = store.taskSummaries(root);
      const nextActions = [nextAction('new', '$kit-new <需求描述>', '开始新任务', '创建任务并进入规划')];
      if (tasks.length) nextActions.push(nextAction('use', '$kit-use <任务ID>', '接续已有任务', '将该任务绑定到当前会话，再用 $kit-status 查看可选操作'));
      return {
        task: null,
        transport: await transportSettings(),
        snapshot: await snapshotSettings(),
        projectChecks: projectChecksView(root),
        hostSessionId: store.sessionId(),
        tasks,
        ...(action === 'help' ? { commands } : {}),
        next: ['$kit-new <需求描述>', '$kit-use <任务ID>'],
        ...guidanceFor(nextActions),
      };
    }
    fail('当前主会话未绑定任务，请使用 $kit-new <需求描述> 或 $kit-use <任务ID>');
  }
  if (action === 'plan') return { ...store.continuePlan(root, id, p.focus ?? p.requirement ?? '', p), projectChecks: projectChecksView(root) };
  let state = store.readTask(root, id);
  if (action === 'verify-check') {
    const { verifyCheck } = await import('./isolated-verification.mjs');
    return withRunEvents(({ signal }) => verifyCheck(root, id, p, { signal }), () => null);
  }
  if (action === 'metrics') return (await import('./metrics.mjs')).taskMetrics(root, state);
  const update = (fn) => store.updateTask(root, id, fn);
  if (action === 'recover-lock') return store.recoverStateLock(root, id);
  const unanswered = state.questions.filter((q) => !q.answer && !q.closed);
  const summary = async () => {
    const lastRun = store.runView(state.runs?.at(-1));
    const live = state.run?.executor === 'host' ? null : runner.runIsLive(state.run);
    const { implementation, repair, approvedRepair, retry, skipAllowed, currentHash, advice, specificProjectOutputs } = store.statusGates(root, id, state);
    const projectChecks = projectChecksView(root);
    const snapshot = await snapshotSettings();
    const transport = await transportSettings();
    const configError = snapshot.error || projectChecks.error;
    const previous = state.resultReview;
    const lastCoverage = previous?.coverageVersion === 1 && Array.isArray(previous.coverage?.files) ? previous.coverage : null;
    const planReview = store.verifiedPlanReviewStatus(root, state, currentHash);
    const pending = questions.questionView(state).pending;
    const resultReview = ['current', 'incomplete'].includes(advice.status) ? state.resultReview.status : advice.status;
    const task = store.taskSummary(state, id, { planReview, resultReview, implementation, repair, approvedRepair, retry, skipAllowed, advice, live });
    const needsTransport = item => ['review-plan', 'implement', 'fix'].includes(item.kind);
    const nextError = configError || (task.nextActions.some(needsTransport) && transport.error);
    if (nextError && !pending.length && !state.draft && !state.run) {
      const diagnostic = nextAction('doctor', '$kit-doctor', '检查项目配置', '查看诊断结果，修正后再用 $kit-status 核对可选操作', nextError);
      const available = configError ? [] : task.nextActions.filter(item => !needsTransport(item));
      if (configError || needsTransport(task.nextActions[0])) {
        Object.assign(task, { nextCommand: diagnostic.command, nextStep: nextError, ...guidanceFor([diagnostic, ...available]) });
      } else {
        Object.assign(task, guidanceFor([...available, diagnostic]));
        task.nextStep = task.nextMessage;
        if (!available.some(item => item.command?.split(/\s/u)[0] === task.nextCommand)) task.nextCommand = diagnostic.command;
      }
    }
    return {
      ...task,
      projectChecks,
      transport,
      snapshot: { ...snapshot, specificProjectOutputs },
      taskId: id,
      hostSessionId: store.sessionId(),
      childThreadId: state.run ? (state.run.threadId ?? null) : (lastRun?.threadId ?? null),
      requirement: state.requirement,
      revision: state.revision,
      taskDir: store.taskDir(root, id),
      planVersion: state.plan?.version ?? null,
      planArtifact: state.plan?.artifact,
      stageModels: { plan: state.plan?.stageModel ?? null, planReview: state.planReview?.stageModel ?? null,
        delivery: state.delivery?.stageModel ?? null, resultReview: state.resultReview?.stageModel ?? null },
      contract: state.plan?.contract ?? null,
      reviewCarry: state.plan ? { carried: state.plan.reviewCarriedOver === true, reason: state.plan.reviewCarryReason ?? null,
        source: state.plan.reviewSource ?? null } : null,
      planningAdvice: advice,
      contractWarnings: state.delivery?.contractWarnings ?? [],
      model: state.model
        ? {
            model: state.model.model,
            effort: state.model.effort,
            source: state.model.source,
            hostThreadId: state.model.hostThreadId ?? null,
          }
        : null,
      planReview,
      planReviewReceipt: await planReviewReceipt(state),
      resultReview,
      ...(['current', 'incomplete'].includes(advice.status) && previous?.verificationOutcomes?.length && {
        lastVerificationOutcomes: previous.verificationOutcomes,
      }),
      lastFileReview: lastCoverage ? {
        deliveryId: state.resultReview.deliveryId,
        total: lastCoverage.files.length,
        remaining: lastCoverage.files.filter(file => file.status !== 'reviewed' || file.fileRole === 'unknown').length,
        complete: lastCoverage.complete,
        issues: lastCoverage.issues,
        rules: lastCoverage.rules ?? null,
      } : null,
      latestRun: lastRun
        ? {
            id: lastRun.id,
            action: lastRun.action,
            executor: lastRun.executor,
            stageModel: lastRun.stageModel,
            transport: lastRun.executor === 'host' ? null : lastRun.transport ?? 'app-server',
            progress: lastRun.progress ?? null,
            diagnostics: lastRun.diagnostics ?? [],
            dispatch: lastRun.dispatch ?? null,
            approvalPolicy: lastRun.approvalPolicy ?? null,
            approvalHost: lastRun.approvalHost ?? null,
            approvalsReviewer: lastRun.approvalsReviewer ?? null,
            model: lastRun.model,
            effort: lastRun.effort,
            actualModel: lastRun.actualModel ?? null,
            actualEffort: lastRun.actualEffort ?? null,
            status: lastRun.status,
            threadId: lastRun.threadId,
            hostExecution: lastRun.hostExecution,
            childExecution: lastRun.childExecution,
            approval: lastRun.approval,
            lastApprovalBlock: lastRun.lastApprovalBlock,
            error: lastRun.error,
          }
        : null,
      delivery: state.delivery ? (state.delivery.hostExecution?.status ?? store.childExecution(state.runs?.findLast(r => r.id === state.delivery.id), state.delivery)?.status) : undefined,
      run: state.run ? { ...store.runView(state.run), live } : null,
      draft: state.draft?.phase === 'review' && state.draft.ticket && state.delivery ?
        { ...state.draft, ...hostReview.reviewEvidenceView(root, state, projectChecks) } : state.draft ?? null,
      reviewCheckpoints: state.run?.reviewCheckpoints ?? [],
      pending,
      ...(pending.length && { decisionStatus: 'waiting-for-answer' }),
      lastDecision: state.questions.filter((q) => !q.closed && !q.runId).at(-1),
      implementation: configError ? { ok: false, reason: configError } : implementation,
      repair: configError ? { ok: false, reason: configError } : repair,
    };
  };
  if (action === 'help') {
    const task = await summary();
    return { commands, task, next: task.nextCommand, ...guidanceOf(task) };
  }
  if (action === 'wait') {
    if (typeof p.runId !== 'string' || !p.runId) fail('请提供派发回执中的 runId');
    const { waitForReview } = await import('./review-wait.mjs');
    const stopped = await waitForReview(() => runner.pollRun(root, id, { runId: p.runId }));
    state = store.readTask(root, id);
    if (stopped.event !== 'finished') return { ...stopped, ...guidanceOf(await summary()) };
    const run = state.runs.find(item => item.id === p.runId);
    const report = run?.delivery ?? (run?.planReviewToken && state.reviews.find(review => review.token === run.planReviewToken));
    if (report) {
      const receipt = await stageReceipt(report);
      return { ...stopped, report: views ? views.compactOutput(run.action, receipt) : receipt, ...guidanceOf(receipt) };
    }
    return { ...stopped, ...guidanceOf(await summary()) };
  }
  if (action === 'poll') {
    const polled = runner.pollRun(root, id, { runId: p.runId });
    if (polled.run?.executor === 'host') polled.live = null;
    return polled;
  }
  if (action === 'cancel-run') return update(s => {
    const run = s.run;
    if (!p.runId || run?.id !== p.runId || !runner.runIsLive(run)) fail('需要当前活动的运行 ID。');
    if (!store.sessionId() || (run.answerHostSessionId ?? run.hostThreadId) !== store.sessionId()) fail('请先用 resume 接管本次运行。');
    run.cancelRequestedAt ??= new Date().toISOString();
    return { runId: run.id, cancelRequestedAt: run.cancelRequestedAt };
  });
  if (action === 'recap') return runner.recapRun(root, id, p);
  if (action === 'resume' && p.rebuildThread && (!p.runId || state.run?.action !== 'review-plan')) {
    fail('重建评审线程需要当前中断的评审运行 ID');
  }
  if (action === 'resume' && state.run) {
    const runId = p.runId ?? state.run.id;
    const run = store.claimRunSession(root, id, runId);
    if (!runner.runIsLive(run)) {
      const recovery = await withRunEvents(deps => run.action === 'review-plan'
        ? runner.recoverReview(root, id, { ...deps, runId, rebuildThread: p.rebuildThread === true })
        : runner.resumeWrite(root, id, { ...deps, runId }), () => store.readTask(root, id).run);
      state = store.readTask(root, id);
      return { ...await summary(), recovery };
    }
    state = store.readTask(root, id);
  }
  if (action === 'resume') {
    if (['plan', 'revise-plan'].includes(state.draft?.phase) && (!state.draft.draftId || state.draft.pendingEdit)) {
      store.openPlanDraft(root, id);
      state = store.readTask(root, id);
    }
    if (state.draft?.phase === 'review' && !state.run && !unanswered.length) {
      const result = await hostReview.openHostReview(root, id, p);
      state = store.readTask(root, id);
      return { ...await summary(), recovery: { review: result.artifact ? await stageReceipt(result) : result } };
    }
    const view = questions.questionView(state);
    return { ...await summary(), pending: view.pending, questions: view,
      reviewNotes: state.reviewNotes?.[state.draft?.ticket?.token] ?? null };
  }
  if (action === 'status') return summary();
  if (action === 'context') {
    const taskDir = store.taskDir(root, id);
    const reader = views ?? (['plan-findings', 'result-findings', 'review-files'].includes(p.section) ? await import('./output-view.mjs') : null);
    return reader ? reader.contextView(state, taskDir, p) : { id, taskDir, state };
  }
  if (action === 'read-backup') {
    const { readSnapshotBackup } = await import('./snapshot-backup.mjs');
    return readSnapshotBackup(root, id, p);
  }
  if (action === 'reconcile') {
    if (p.confirmedStopped === true && !p.runId) fail('核对停止状态时需要传入刚检查的 runId');
    return stageReceipt(await runner.reconcile(root, id, { runId: p.runId, confirmedStopped: p.confirmedStopped === true }));
  }
  if (action === 'ask') return questions.askHost(root, id, p);
  if (action === 'answer' || action === 'correct-answer') return questions.answerQuestions(root, id, p, { correct: action === 'correct-answer' });
  if (action === 'explain-question') return questions.explainQuestion(state, p.id);
  if (action === 'export-questions') return questions.exportQuestionHistory(root, id);
  if (action === 'model') {
    const lockedModel = run => run && (run.dispatch !== 'unsent' || runner.runIsLive(run));
    if (lockedModel(state.run)) fail('当前运行结束后才能更换模型');
    const { selected, error } = await transportSettings();
    if (error) fail(error);
    const info = await inspectTransport(selected);
    if (!p.model && !p.effort)
      return {
        saved: state.model
          ? {
              model: state.model.model,
              effort: state.model.effort,
              source: state.model.source,
              hostThreadId: state.model.hostThreadId ?? null,
            }
          : null,
        hostSettings: info.hostSettings,
        candidate: info.model ? { model: info.model, effort: info.effort } : null,
        transport: selected,
        catalogAvailable: info.catalogAvailable !== false,
        models: info.models,
      };
    if (!['session', 'confirmed'].includes(p.source)) fail('需要已核实的主会话设置或用户确认');
    if (selected === 'exec') {
      const { requireExecSettings } = await import('./exec-transport.mjs');
      requireExecSettings(p.model, p.effort);
    } else {
      const supported = info.models.find((m) => m.id === p.model)?.efforts ?? [];
      runner.requireSupportedEffort(p.effort, supported);
    }
    return update((s) => {
      if (lockedModel(s.run)) fail('当前运行结束后才能更换模型');
      for (const q of s.questions) {
        if (q.phase === 'model' && !q.runId && q.answer && !q.closed) q.submittedAt ??= new Date().toISOString();
      }
      return (s.model = { model: p.model, effort: p.effort, hostThreadId: store.sessionId(), source: p.source });
    });
  }
  if (action === 'plan-cancel') return store.cancelPlanDraft(root, id, p);
  if (action === 'checkpoint-plan') return store.checkpointPlan(root, id, p);
  if (action === 'review-notes') return store.checkpointReviewNotes(root, id, p);
  if (action === 'save-review') return stageReceipt(await hostReview.submitHostReview(root, id, p));
  if (action === 'revise-plan') return { ...store.beginRevision(root, id, p.focus ?? ''), projectChecks: projectChecksView(root) };

  async function stageReceipt(report) {
    state = store.readTask(root, id);
    const task = await summary();
    const { pending } = task;
    const guidance = guidanceOf(task);
    if (report.freshReviewRunId && !pending.length && !state.run && !state.draft && !task.transport.error && task.nextCommand !== '$kit-doctor') {
      const fresh = nextAction('review-plan', '$kit-review-plan ' + freshReviewText, '重新独立评审', '按原范围启动一次新的独立评审', '需要新的独立意见时');
      const required = report.receiptStatus === 'requires-fresh-review';
      Object.assign(guidance, guidanceFor(required ? [fresh] : [...task.nextActions, fresh]));
      if (required) guidance.nextCommand = report.nextCommand;
      guidance.nextStep = (required ? report.nextStep : task.nextStep) + ' 需要新的独立意见时输入 ' + fresh.command + '。';
    }
    const scopeQuestion = report.scopeQuestionId && pending.find(q => q.id === report.scopeQuestionId);
    return { ...report, taskId: id, ...guidance,
      ...(report.kind === 'plan' && report.artifact && report.runId && { receiptStatus: 'recorded' }),
      ...(report.artifact && { artifactPath: join(store.taskDir(root, id), report.artifact) }),
      ...(scopeQuestion && { scopeQuestion }) };
  }
  if (action === 'save-plan') return stageReceipt(store.savePlan(root, id, p, { requireDraft: true }));
  if (action === 'review-result' || action === 'restart-review') {
    const opened = await hostReview.openHostReview(root, id, { ...p, restart: action === 'restart-review' });
    return opened.artifact ? stageReceipt(opened) : opened;
  }
  if (action === 'implement' || action === 'review-plan') {
    const { pending } = questions.questionView(state);
    if (pending.length) {
      const run = state.run;
      return { taskId: id, action, runId: run?.id ?? null, receiptStatus: 'waiting-for-answer', newRunStarted: false,
        ...guidanceOf(await summary()),
        pending, ...(run && { answerHostSessionId: run.answerHostSessionId ?? run.hostThreadId }),
        nextStep: run ? '原运行等待作答。由负责问答的会话按原题 UUID 保存回答，然后继续等待该运行。' :
          '等待用户作答。按原题 UUID 展示题目和选项，保存真实回答后按选择继续。' };
    }
  }
  if (['implement', 'fix', 'review-plan'].includes(action)) {
    let options = p;
    if (action === 'review-plan' && args[0] === '--text' && p.focus.trim() === freshReviewText) {
      const previous = state.runs?.at(-1);
      options = previous?.action === 'review-plan' && previous.planVersion === state.plan?.version
        ? { focus: previous.focus, reviewScope: previous.reviewScope, freshReview: true, freshReviewRunId: previous.id }
        : {};
    }
    const result = await withRunEvents(deps => runner.execute(root, id, action, options, deps), () => store.readTask(root, id).run);
    return stageReceipt(result);
  }
  fail('未知操作 ' + action);
}

const argv = process.argv.slice(2);
if (argv[0] === '$kit' && argv.length > 1 && !argv[1].startsWith('--')) argv.shift();
const [requested, ...args] = argv;
const compact = args[0] === '--compact';
if (compact) args.shift();
let views;
try {
  // Doctor must still diagnose a missing distribution module.
  if (['doctor', 'kit-doctor', '$kit-doctor'].includes(requested)) {
    const result = await doctor();
    if (!result.ok) process.exitCode = 1;
    out(result, compact);
  } else {
    const { actionName } = await import('./commands.mjs');
    const action = actionName(requested);
    if (compact) views = await import('./output-view.mjs');
    const result = await main(action, args, views);
    out(views ? views.compactOutput(action, result) : result, compact);
  }
} catch (e) {
  const error = views ? views.compactError(e) : { error: e.message, latestDraft: e.latestDraft, decisions: e.decisions };
  if (e.receiptStatus) Object.assign(error, { code: e.code, runId: e.runId, receiptStatus: e.receiptStatus, archived: e.archived });
  process.stderr.write(JSON.stringify(error) + '\n');
  process.exitCode = 1;
}
