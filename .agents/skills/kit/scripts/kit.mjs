#!/usr/bin/env node
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const pkg = fileURLToPath(new URL('../', import.meta.url));
const out = (value, compact) => process.stdout.write(JSON.stringify(value, null, compact ? undefined : 2) + '\n');
const fail = (message) => {
  throw Error(message);
};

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
  report.browserCheck = '由当前会话在验收时实际调用 Playwright MCP';
  return report;
}

function resultReport(report) {
  const nonempty = (s) => typeof s === 'string' && !!s.trim();
  if (
    !['passed', 'changes-requested', 'incomplete'].includes(report.status) ||
    !nonempty(report.markdown) ||
    !Array.isArray(report.findings) ||
    !Array.isArray(report.checks) ||
    !report.checks.length
  )
    fail('成果报告缺少结论、检查记录或发现清单');
  for (const f of report.findings)
    if (
      !/^R[1-9]\d*$/.test(f.id) ||
      !['defect', 'environment', 'test', 'suggestion'].includes(f.kind) ||
      !nonempty(f.description) ||
      !nonempty(f.evidence) ||
      typeof f.blocking !== 'boolean'
    )
      fail('每个发现需要 R 编号、类型、描述、证据和阻塞标记');
  const states = ['passed', 'failed', 'blocked', 'not-applicable'];
  for (const c of report.checks)
    if (!nonempty(c.description) || !states.includes(c.status) || !nonempty(c.evidence))
      fail('每项检查必须有状态和依据');
  const b = report.browser;
  if (
    !b ||
    typeof b.required !== 'boolean' ||
    !states.includes(b.status) ||
    !nonempty(b.reason) ||
    !Array.isArray(b.scenarios)
  )
    fail('缺少浏览器适用性、状态、原因或场景');
  if ((b.required && b.status === 'not-applicable') || (!b.required && b.status !== 'not-applicable'))
    fail('浏览器适用性和结果冲突');
  if (
    b.required &&
    ['passed', 'failed'].includes(b.status) &&
    (!nonempty(b.tool) || !nonempty(b.url) || !b.scenarios.length)
  )
    fail('浏览器验收缺少实际 MCP 工具、地址或场景');
  for (const c of b.scenarios) {
    if (![c.steps, c.expected, c.actual, c.evidence].every(nonempty) || !states.includes(c.status))
      fail('场景缺少步骤、预期、实际、证据或结果');
  }
  if (b.status === 'passed' && b.scenarios.some((c) => c.status !== 'passed')) fail('仍有未通过的浏览器场景');
  if (b.status === 'failed' && !b.scenarios.some((c) => c.status === 'failed'))
    fail('失败的浏览器验收缺少失败场景');
  if (b.status === 'blocked' || b.scenarios.some(s => s.status === 'blocked') || report.checks.some(c => c.status === 'blocked')) {
    return { ...report, status: 'incomplete' };
  }
  if (
    report.status === 'passed' &&
    (b.status === 'failed' ||
      report.checks.some(c => c.status === 'failed') ||
      report.findings.some((f) => f.blocking || f.kind === 'defect'))
  )
    fail('未完成检查或已确认缺陷不能记为整体通过');
  return report;
}

async function withRunEvents(start, readCurrentRun) {
  const controller = new AbortController();
  let monitor;
  function notify(event) {
    process.stderr.write(JSON.stringify(event) + '\n');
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
  const stop = () => controller.abort(Error('收到中断信号'));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    return await start({ signal: controller.signal, notify });
  } finally {
    clearInterval(monitor);
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

async function main(action, args, views) {
  if (process.env.CODEX_KIT_CHILD === '1') fail('工作流命令由主会话运行');
  const { commands } = await import('./commands.mjs');
  const store = await import('./store.mjs');
  const runner = await import('./runner.mjs');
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
    const created = store.createPlanningTask(root, p.requirement, { requestId: p.requestId, title: p.title });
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
      return {
        task: null,
        transport: await transportSettings(),
        snapshot: await snapshotSettings(),
        projectChecks: projectChecksView(root),
        hostSessionId: store.sessionId(),
        tasks: store.taskSummaries(root),
        ...(action === 'help' ? { commands } : {}),
        next: ['$kit-new <需求描述>', '$kit-use <任务ID>'],
      };
    }
    fail('当前主会话未绑定任务，请使用 $kit-new <需求描述> 或 $kit-use <任务ID>');
  }
  if (action === 'plan') return { ...store.continuePlan(root, id, p.focus ?? p.requirement ?? '', p), projectChecks: projectChecksView(root) };
  let state = store.readTask(root, id);
  const update = (fn) => store.updateTask(root, id, fn);
  if (action === 'recover-lock') return store.recoverStateLock(root, id);
  const unanswered = state.questions.filter((q) => !q.answer && !q.closed);
  const summary = async () => {
    const lastRun = store.runView(state.runs?.at(-1));
    const { implementation, repair, retry, skipAllowed, currentHash, advice, specificProjectOutputs } = store.statusGates(root, id, state);
    const projectChecks = projectChecksView(root);
    const snapshot = await snapshotSettings();
    const transport = await transportSettings();
    const configError = snapshot.error || projectChecks.error || transport.error;
    const previous = state.resultReview;
    const lastCoverage = previous?.coverageVersion === 1 && Array.isArray(previous.coverage?.files) ? previous.coverage : null;
    const planReview = store.verifiedPlanReviewStatus(root, state, currentHash);
    const resultReview = ['current', 'incomplete'].includes(advice.status) ? state.resultReview.status : advice.status;
    return {
      ...store.taskSummary(state, id, { planReview, resultReview, implementation, repair, retry, skipAllowed, advice, live: runner.runIsLive(state.run) }),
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
      resultReview,
      lastFileReview: lastCoverage ? {
        deliveryId: state.resultReview.deliveryId,
        total: lastCoverage.files.length,
        remaining: lastCoverage.files.filter(file => file.status !== 'reviewed').length,
        complete: lastCoverage.complete,
        issues: lastCoverage.issues,
        rules: lastCoverage.rules ?? null,
      } : null,
      latestRun: lastRun
        ? {
            id: lastRun.id,
            action: lastRun.action,
            transport: lastRun.transport ?? 'app-server',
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
            childExecution: lastRun.childExecution,
            approval: lastRun.approval,
            lastApprovalBlock: lastRun.lastApprovalBlock,
            error: lastRun.error,
          }
        : null,
      delivery: state.delivery ? store.childExecution(state.runs?.findLast(r => r.id === state.delivery.id), state.delivery).status : undefined,
      run: state.run ? { ...store.runView(state.run), live: runner.runIsLive(state.run) } : null,
      draft: state.draft ?? null,
      stagedReview: store.stagedHostReview(root, state),
      pending: state.questions.filter(q => !q.answer && !q.closed),
      lastDecision: state.questions.filter((q) => !q.closed && !q.runId).at(-1),
      implementation: configError ? { ok: false, reason: configError } : implementation,
      repair: configError ? { ok: false, reason: configError } : repair,
      ...(configError && !state.draft && !state.run ? { nextCommand: '$kit-doctor', nextStep: configError } : {}),
    };
  };
  if (action === 'help') {
    const task = await summary();
    return { commands, task, next: task.nextCommand };
  }
  if (action === 'poll') return runner.pollRun(root, id, { runId: p.runId });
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
    const view = questions.questionView(state);
    return { ...await summary(), pending: view.pending, questions: view,
      reviewNotes: state.reviewNotes?.[state.draft?.ticket?.token] ?? null };
  }
  if (action === 'status') return summary();
  if (action === 'context') {
    const taskDir = store.taskDir(root, id);
    return views ? views.contextView(state, taskDir, p) : { id, taskDir, state };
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
  if (action === 'revise-plan') return { ...store.beginRevision(root, id, p.focus ?? ''), projectChecks: projectChecksView(root) };
  if (action === 'review') {
    if (state.run || ((state.draft || unanswered.length) && !(p.fromPlan && state.draft?.phase === 'review'))) fail('请先 $kit resume');
    if (!state.plan || !state.delivery) fail('该阶段缺少计划或执行结果');
    return { ...store.beginReview(root, id, 'result', { draft: true, returnDraft: true, focus: p.focus ?? '', fromPlan: p.fromPlan }), projectChecks: projectChecksView(root) };
  }
  async function stageReceipt(report) {
    state = store.readTask(root, id);
    const { nextStep, nextCommand } = await summary();
    return { ...report, nextStep, nextCommand };
  }
  if (action === 'save-plan') return stageReceipt(store.savePlan(root, id, p, { requireDraft: true }));
  if (action === 'save-review') return stageReceipt(store.saveHostReview(root, id, p, resultReport));
  if (action === 'restart-review') {
    if (state.draft?.phase !== 'review' || state.run) fail('没有进行中的成果评审');
    return { ...store.beginReview(root, id, 'result', { draft: true, refresh: true, returnDraft: true }), projectChecks: projectChecksView(root) };
  }
  if (['implement', 'fix', 'review-plan'].includes(action)) {
    return stageReceipt(await withRunEvents(deps => runner.execute(root, id, action, p, deps), () => store.readTask(root, id).run));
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
  process.stderr.write(JSON.stringify(error) + '\n');
  process.exitCode = 1;
}
