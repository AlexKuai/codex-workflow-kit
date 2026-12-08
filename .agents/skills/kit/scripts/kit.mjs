#!/usr/bin/env node
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const pkg = fileURLToPath(new URL('../', import.meta.url));
const out = (value) => process.stdout.write(JSON.stringify(value, null, 2) + '\n');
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
  const git = spawnSync('git', ['-C', root, 'rev-parse', '--is-inside-work-tree'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  report.git = { available: git.error == null, workTree: git.status === 0 && git.stdout.trim() === 'true' };
  if (!issues.length) {
    const { snapshotRules } = await import('./snapshot.mjs');
    report.snapshot = { algorithm: 'sha256', excluded: snapshotRules() };
  }
  if (Number(process.versions.node.split('.')[0]) < 20) issues.push('需要 Node.js 20+');
  if (!issues.length) {
    try {
      const { inspectCodex } = await import('./transport.mjs');
      const info = await inspectCodex({ cwd: root });
      Object.assign(report, {
        cli: info.cli,
        cliPath: info.cliPath,
        cliVersion: info.cliVersion,
        accountType: info.accountType,
        configModel: info.model,
        configEffort: info.effort,
        availableModels: info.models.length,
        playwrightConfigured: info.playwrightConfigured,
      });
      if (info.requiresOpenaiAuth && !info.accountType)
        report.cliError = 'Codex CLI 需要登录，请先运行 codex login status';
    } catch (e) {
      report.cliError = e.message;
    }
  }
  report.ok = !issues.length && !report.cliError;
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

async function withRunEvents(start) {
  const controller = new AbortController();
  const stop = () => controller.abort(Error('收到中断信号'));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    return await start({ signal: controller.signal, notify: event => process.stderr.write(JSON.stringify(event) + '\n') });
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === '$kit' && argv.length > 1 && !argv[1].startsWith('--')) argv.shift();
  const [requested, ...args] = argv;
  if (['doctor', 'kit-doctor', '$kit-doctor'].includes(requested)) {
    const r = await doctor();
    if (!r.ok) process.exitCode = 1;
    return r;
  }
  if (process.env.CODEX_KIT_CHILD === '1') fail('工作流命令由主会话运行');
  const { commands, actionName } = await import('./commands.mjs');
  const action = actionName(requested);
  const store = await import('./store.mjs');
  const runner = await import('./runner.mjs');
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
        hostSessionId: store.sessionId(),
        tasks: store.taskSummaries(root),
        ...(action === 'help' ? { commands } : {}),
        next: ['$kit-new <需求描述>', '$kit-use <任务ID>'],
      };
    }
    fail('当前主会话未绑定任务，请使用 $kit-new <需求描述> 或 $kit-use <任务ID>');
  }
  if (action === 'plan') return store.continuePlan(root, id, p.focus ?? p.requirement ?? '');
  let state = store.readTask(root, id);
  const update = (fn) => store.updateTask(root, id, fn);
  if (action === 'recover-lock') return store.recoverStateLock(root, id);
  const unanswered = state.questions.filter((q) => !q.answer && !q.closed);
  const summary = () => {
    const lastRun = state.runs?.at(-1);
    const { implementation, repair, currentHash } = store.statusGates(root, id, state);
    const previous = state.resultReview;
    const lastCoverage = previous?.coverageVersion === 1 && Array.isArray(previous.coverage?.files) ? previous.coverage : null;
    const verdict = (review) => {
      if (!review) return 'none';
      if (
        review.version !== state.plan?.version ||
        (review.kind === 'result' && review.deliveryId !== state.delivery?.id)
      )
        return 'stale';
      if (!currentHash) return 'unverified';
      if (currentHash !== review.hash) return 'stale';
      if (review.kind === 'result' && !lastCoverage) return 'unverified';
      return review.status;
    };
    const planReview = verdict(state.planReview);
    const resultReview = verdict(state.resultReview);
    return {
      ...store.taskSummary(state, id, { planReview, resultReview, implementation, repair, live: runner.runIsLive(state.run) }),
      taskId: id,
      hostSessionId: store.sessionId(),
      childThreadId: state.run ? (state.run.threadId ?? null) : (lastRun?.threadId ?? null),
      requirement: state.requirement,
      revision: state.revision,
      taskDir: store.taskDir(root, id),
      planVersion: state.plan?.version ?? null,
      planArtifact: state.plan?.artifact,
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
      } : null,
      latestRun: lastRun
        ? {
            action: lastRun.action,
            model: lastRun.model,
            effort: lastRun.effort,
            actualModel: lastRun.actualModel ?? null,
            actualEffort: lastRun.actualEffort ?? null,
            status: lastRun.status,
          }
        : null,
      delivery: state.delivery?.outcome,
      run: state.run ? { ...state.run, live: runner.runIsLive(state.run) } : null,
      draft: state.draft ?? null,
      pending: state.questions.filter(q => !q.answer && !q.closed),
      lastDecision: state.questions.filter((q) => !q.closed && !q.runId).at(-1),
      implementation,
      repair,
    };
  };
  if (action === 'help') {
    const task = summary();
    let next;
    if (task.draft || task.run || task.pending.length) next = '$kit-resume';
    else if (!state.plan) next = '$kit-plan';
    else if (state.delivery?.planVersion === state.plan.version) {
      if (task.repair.ok) next = '$kit-fix';
      else if (task.resultReview === 'passed') next = '验收已通过，可用 $kit-new 开始另一项任务';
      else next = '$kit-review-result';
    } else if (task.implementation.ok) next = '$kit-implement';
    else
      next = ['blocked', 'changes-requested'].includes(task.planReview) ? '$kit-revise-plan' : '$kit-review-plan';
    return { commands, task, next };
  }
  if (action === 'resume' && ['implement', 'fix'].includes(state.run?.action) && !runner.runIsLive(state.run)) {
    const recovery = await withRunEvents(deps => runner.resumeWrite(root, id, deps));
    state = store.readTask(root, id);
    return { ...summary(), recovery };
  }
  if (action === 'status' || action === 'resume') return summary();
  if (action === 'context') return { id, taskDir: store.taskDir(root, id), state };
  if (action === 'reconcile') return runner.reconcile(root, id, { confirmedStopped: p.confirmedStopped === true });
  if (action === 'answer') {
    if (!Array.isArray(p.answers) || !p.answers.length) fail('需要答案');
    return update((s) => {
      let changed = false;
      for (const a of p.answers) {
        const q = s.questions.find((item) => item.id === a.id && !item.closed);
        if (!q || typeof a.answer !== 'string' || !a.answer.trim() || (q.answer && q.answer !== a.answer))
          fail('答案缺失、冲突或问题已关闭');
        if (q.answer !== a.answer.trim()) changed = true;
        q.answer = a.answer.trim();
      }
      if (changed && ['plan', 'revise-plan'].includes(s.draft?.phase)) s.draft.draftRevision = s.revision + 1;
      return { pending: s.questions.filter((q) => !q.answer && !q.closed), draft: s.draft };
    });
  }
  if (action === 'ask')
    return update((s) => {
      if (s.run || (!s.draft && !['model', 'implement', 'review-plan', 'fix'].includes(p.phase)))
        fail('请指明待确认决策的原始阶段');
      return runner.addQuestions(s, s.draft?.phase ?? p.phase, p.questions);
    });
  if (action === 'model') {
    const lockedModel = run => run && (run.dispatch !== 'unsent' || runner.runIsLive(run));
    if (lockedModel(state.run)) fail('当前运行结束后才能更换模型');
    const { inspectCodex } = await import('./transport.mjs');
    const info = await inspectCodex({ cwd: root });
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
        candidate: { model: info.model, effort: info.effort },
        models: info.models,
      };
    if (!['session', 'confirmed'].includes(p.source)) fail('需要已核实的主会话设置或用户确认');
    const supported = info.models.find((m) => m.id === p.model)?.efforts ?? [];
    runner.requireSupportedEffort(p.effort, supported);
    return update((s) => {
      if (lockedModel(s.run)) fail('当前运行结束后才能更换模型');
      return (s.model = { model: p.model, effort: p.effort, hostThreadId: store.sessionId(), source: p.source });
    });
  }
  if (action === 'revise-plan' || action === 'review') {
    if (state.run || state.draft || unanswered.length) fail('请先 $kit resume');
    if (!state.plan || (action === 'review' && !state.delivery)) fail('该阶段缺少计划或执行结果');
    if (action === 'review') {
      return store.beginReview(root, id, 'result', { draft: true, returnDraft: true, focus: p.focus ?? '' });
    }
    return update((s) => {
      if (s.run || s.draft || s.plan.version !== state.plan.version) fail('任务已变化');
      return (s.draft = { phase: action, taskId: id, draftRevision: s.revision + 1, baseVersion: s.plan.version, focus: p.focus ?? '' });
    });
  }
  if (action === 'save-plan' || action === 'save-review') {
    const draft = state.draft;
    if (!draft || state.run || unanswered.length) fail('需要与当前阶段匹配的草稿和已回答的决策');
    let saved;
    if (action === 'save-plan' && ['plan', 'revise-plan'].includes(draft.phase)) {
      saved = store.savePlan(root, id, p, { requireDraft: true });
    } else if (action === 'save-review' && draft.phase === 'review') {
      const { ticket, ...report } = p;
      saved = store.saveReview(root, id, 'result', ticket, resultReport(report));
    } else fail('当前草稿属于另一阶段');
    return saved;
  }
  if (action === 'restart-review') {
    if (state.draft?.phase !== 'review' || state.run) fail('没有进行中的成果评审');
    return store.beginReview(root, id, 'result', { draft: true, refresh: true, returnDraft: true });
  }
  if (['implement', 'fix', 'review-plan'].includes(action)) {
    return withRunEvents(deps => runner.execute(root, id, action, p, deps));
  }
  fail('未知操作 ' + action);
}

try {
  out(await main());
} catch (e) {
  process.stderr.write(JSON.stringify({ error: e.message, latestDraft: e.latestDraft, decisions: e.decisions }) + '\n');
  process.exitCode = 1;
}
