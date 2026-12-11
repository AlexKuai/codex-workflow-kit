import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const words = value => typeof value === 'string' && value.trim().length > 0;
const unique = rows => [...new Set(rows)];
const issues = review => (review?.findings ?? []).filter(row => row.severity === 'issue');
const hasUiFile = paths => paths.some(path => /\.(?:html?|css|scss|sass|less|jsx|tsx|vue|svelte|astro)$/i.test(path));

function changed(left, right) {
  return unique([...Object.keys(left.files), ...Object.keys(right.files)])
    .filter(path => left.files[path] !== right.files[path]).sort();
}

function reviewScope(state, target, artifact, snapshot) {
  const previous = state.reviews.findLast(row => row.target === target);
  const planDefect = state.reviews.findLast(row => row.target === 'delivery' && row.verdict === 'plan-defect');
  const findings = [...issues(previous), ...(previous?.pendingFindings ?? [])];
  if (target === 'plan' && planDefect && planDefect.planVersion === artifact.version - 1) {
    for (const finding of issues(planDefect)) {
      if (!findings.some(row => row.id === finding.id)) findings.push(finding);
    }
  }
  if (target === 'plan') return { paths: [], afterDelivery: [], findings, scenarios: [], browserRequired: false };

  const afterDelivery = changed(artifact.snapshot, snapshot);
  const recheck = previous?.planVersion === artifact.planVersion;
  const paths = unique([...(recheck ? changed(previous.snapshot, snapshot) : artifact.paths),
    ...afterDelivery, ...(previous?.pendingPaths ?? []), ...findings.flatMap(row => row.paths)]).sort();
  const failed = previous?.browser?.scenarios?.filter(row => row.outcome === 'fail') ?? [];
  const declared = artifact.browserScenarios ?? [];
  const scenarios = declared.filter(row => !recheck || !row.paths?.length ||
    row.paths.some(path => paths.includes(path)) || failed.some(item => item.id === row.id));
  for (const row of [...failed, ...(previous?.pendingScenarios ?? [])]) {
    if (!scenarios.some(item => item.id === row.id)) scenarios.push({ id: row.id, scenario: row.scenario });
  }
  const browserRequired = Boolean(scenarios.length || (hasUiFile(paths) && !artifact.browserAssessed) ||
    (artifact.browserImpact && (!recheck || !declared.length)));
  return { paths, afterDelivery, findings, scenarios, browserRequired: browserRequired || Boolean(previous?.pendingBrowser),
    copyChecks: previous?.pendingChecks ?? [] };
}

function browserReceipts(active, ctx) {
  const rows = [];
  for (const [source, cursor] of [['host', active.hostWindow], ['reviewer', active.reviewerWindow]]) {
    if (!cursor) continue;
    for (const item of ctx.browserObservations?.(cursor) ?? []) {
      if (item.type === 'playwright' && item.status === 'completed') rows.push({ source, callId: item.id, tool: item.tool });
    }
  }
  return rows;
}

function activeView(active) {
  return { ticket: active.ticket, target: active.target, version: active.version, planVersion: active.planVersion,
    snapshotHash: active.snapshot.hash, artifactHash: active.artifactHash, scope: active.scope, reviewer: active.reviewer };
}

function resultView(review) {
  return { ticket: review.ticket, target: review.target, version: review.version, snapshotHash: review.snapshotHash,
    reviewer: review.reviewer, verdict: review.verdict, findings: review.findings, gaps: review.gaps ?? [] };
}

function rememberBrowser(scope, browser) {
  if (!browser?.impact) return;
  scope.browserRequired = true;
  for (const row of browser.scenarios ?? []) {
    if (!scope.scenarios.some(scene => scene.id === row.id)) {
      scope.scenarios.push({ id: row.id, scenario: row.scenario,
        kind: row.kind === 'view' ? 'view' : 'interaction' });
    }
  }
}

function openReview(state, input, ctx) {
  const currentPlan = state.plans.at(-1);
  const currentDelivery = state.deliveries.at(-1);
  const target = input.target ?? (currentDelivery && currentDelivery.planVersion === currentPlan?.version ? 'delivery' : 'plan');
  if (!['plan', 'delivery'].includes(target)) throw Error('评审对象必须是 plan 或 delivery。');
  const artifact = target === 'delivery' ? currentDelivery : currentPlan;
  if (!artifact || (target === 'delivery' && artifact.planVersion !== currentPlan?.version)) {
    throw Error('当前计划或交付尚未保存。');
  }
  if ((input.version !== undefined && input.version !== artifact.version) ||
      (input.planVersion !== undefined && input.planVersion !== currentPlan.version)) throw Error('指定的评审版本已过期。');
  if (state.active) {
    if (state.active.kind !== 'review' || state.active.target !== target) throw Error('请先接续当前阶段。');
    if (state.active.host !== ctx.thread) throw Error('请先接管原主会话的任务。');
    if (input.restart !== true) return { ...activeView(state.active), receipts: browserReceipts(state.active, ctx),
      stale: state.active.snapshot.hash !== ctx.snapshot().hash };
  }
  const snapshot = ctx.snapshot();
  const scope = reviewScope(state, target, artifact, snapshot);
  scope.usedFindingIds = unique(state.reviews.flatMap(row => row.findings.map(item => item.id)));
  const interrupted = state.interruptedReview;
  for (const prior of [state.active, interrupted]) {
    if (prior?.target !== target || prior.version !== artifact.version) continue;
    for (const old of [...prior.scope.findings, ...(prior.reportedIssues ?? [])]) {
      if (!scope.findings.some(row => row.id === old.id)) scope.findings.push(old);
    }
    if (target === 'delivery') {
      scope.paths = unique([...scope.paths, ...prior.scope.paths, ...scope.findings.flatMap(row => row.paths)]).sort();
      rememberBrowser(scope, { impact: prior.scope.browserRequired, scenarios: prior.scope.scenarios });
      rememberBrowser(scope, prior.partial?.browser);
    }
  }
  if (target === 'delivery') scope.copyChecks = pendingChecks(state, { target, version: artifact.version, snapshot, scope });
  state.active = {
    kind: 'review', ticket: randomUUID(), host: ctx.thread, author: artifact.author,
    target, version: artifact.version, planVersion: currentPlan.version,
    snapshot, artifactHash: artifact.snapshot.hash,
    scope, reviewer: null,
    startedAt: ctx.now,
  };
  if (interrupted?.target === target && interrupted.version === artifact.version) delete state.interruptedReview;
  return activeView(state.active);
}

function checkTicket(state, input, ctx) {
  const active = state.active;
  if (active?.kind !== 'review' || !input.ticket || input.ticket !== active.ticket) throw Error('评审票据已失效。');
  if (active.host !== ctx.thread) throw Error('只有打开本轮评审的主会话可以绑定评审员和保存报告。');
  const plan = state.plans.at(-1);
  const artifact = active.target === 'plan' ? plan : state.deliveries.at(-1);
  if (active.version !== artifact?.version || active.planVersion !== plan?.version || active.snapshot.hash !== ctx.snapshot().hash) {
    throw Error('评审版本或工作区快照已变化。重新打开评审并绑定新评审员。');
  }
  return active;
}

function bindReviewer(state, input, active, ctx) {
  const id = input.reviewer;
  if (!words(id) || id.length > 512 || id.trim() !== id || id === active.host || id === active.author) {
    throw Error('须绑定新的原生只读评审子代理 ID。');
  }
  if (active.reviewer === id) return activeView(active);
  if (active.reviewer || state.usedReviewers?.includes(id) || state.reviews.some(row => row.reviewer === id)) {
    throw Error('该票据已有评审员或此评审员曾被绑定。新轮次须使用新的原生子代理。');
  }
  (state.usedReviewers ??= []).push(id);
  active.reviewer = id;
  active.hostWindow = ctx.startBrowserWindow?.(ctx.thread) ?? null;
  active.reviewerWindow = ctx.startBrowserWindow?.(id) ?? null;
  return activeView(active);
}

function indexed(rows, key, label) {
  if (!Array.isArray(rows)) throw Error(label + ' 必须是数组。');
  const result = new Map();
  for (const row of rows) {
    if (!row || !words(row[key]) || result.has(row[key])) throw Error(label + ' 存在缺失或重复标识。');
    result.set(row[key], row);
  }
  return result;
}

function inspectFindings(state, active, input, gaps) {
  const findings = indexed(input.findings ?? [], 'id', '评审问题');
  for (const [id, row] of findings) {
    if (!['issue', 'suggestion'].includes(row.severity) || !words(row.detail) || !words(row.requirement) ||
        !Array.isArray(row.paths) || !row.paths.every(words)) throw Error('问题缺少分类、依据、路径或具体说明：' + id);
    const historical = state.reviews.findLast(review => review.findings.some(item => item.id === id));
    if (historical && !active.scope.findings.some(item => item.id === id) &&
        !historical.findings.some(item => item.id === id && item.requirement === row.requirement && item.severity === row.severity)) {
      throw Error('历史问题编号不可分配给另一个问题：' + id);
    }
  }
  const rechecks = indexed(input.rechecks ?? [], 'id', '复查');
  const outstanding = [...active.scope.findings];
  for (const old of active.reportedIssues ?? []) {
    if (!outstanding.some(row => row.id === old.id) && findings.get(old.id)?.severity !== 'issue') outstanding.push(old);
  }
  const known = new Set(outstanding.map(row => row.id));
  for (const id of rechecks.keys()) if (!known.has(id)) throw Error('未知复查编号：' + id);
  for (const old of outstanding) {
    const row = rechecks.get(old.id);
    if (!row || !words(row.observation) || !['open', 'resolved'].includes(row.outcome)) {
      gaps.push('缺少问题复查：' + old.id);
    } else if ((row.outcome === 'open') !== (findings.get(old.id)?.severity === 'issue')) {
      throw Error('复查结果与当前待修问题不一致：' + old.id);
    }
  }
  const hasIssue = [...findings.values()].some(row => row.severity === 'issue');
  if ((input.verdict === 'pass' && hasIssue) ||
      (['changes', 'plan-defect'].includes(input.verdict) && !hasIssue)) throw Error('结论与实际问题不一致。');
  return [...findings.values()];
}

function inspectBrowser(active, browser, findings, gaps, receipts) {
  if (active.target !== 'delivery') return;
  if (typeof browser?.impact !== 'boolean' || !words(browser.reason)) {
    gaps.push('说明改动是否影响用户可见的浏览器场景及依据。');
    return;
  }
  const rows = indexed(browser.scenarios ?? [], 'id', '浏览器场景');
  if (!browser.impact && rows.size) throw Error('浏览器影响判断与已提交的场景不一致。');
  if (!rows.size && (active.scope.browserRequired || browser.impact)) gaps.push('缺少真实浏览器场景。');
  for (const row of active.scope.scenarios) if (!rows.has(row.id)) gaps.push('缺少场景：' + row.id);

  for (const row of rows.values()) {
    if (!words(row.scenario) || !words(row.expected) || !words(row.observed) ||
        !['pass', 'fail'].includes(row.outcome) || !['host', 'reviewer'].includes(row.source)) {
      gaps.push('缺少场景操作、预期、实际观察、来源或结果：' + row.id);
      continue;
    }
    if (row.outcome === 'fail' && !findings.some(item => item.id === row.findingId && item.severity === 'issue')) {
      gaps.push('失败场景须关联实际问题：' + row.id);
    }
    const tool = (typeof row.tool === 'string' ? row.tool : '').replace(/^mcp__playwright__/, '');
    const declared = active.scope.scenarios.find(scene => scene.id === row.id);
    const kind = declared?.kind ?? row.kind ?? 'interaction';
    const interaction = /^browser_(?:click|hover|type|press_key|select_option|drag|fill_form|file_upload|handle_dialog|run_code(?:_unsafe)?|resize|scroll|check|uncheck)$/.test(tool);
    const view = /^browser_(?:navigate(?:_back)?|snapshot|take_screenshot|evaluate|wait_for)$/.test(tool);
    if (!receipts.some(item => item.source === row.source && item.callId === row.callId && item.tool === tool) ||
        !['interaction', 'view'].includes(kind) || !(interaction || (kind === 'view' && view))) {
      gaps.push('无法核对本轮原生 Playwright MCP 场景回执：' + row.id);
    }
  }
}

function pendingChecks(state, active) {
  if (active.target !== 'delivery') return [];
  const required = new Map();
  const key = row => JSON.stringify([row.command, row.expectedOutput ?? null]);
  for (const row of active.scope.copyChecks ?? []) required.set(key(row), row);
  const latest = new Map();
  for (const row of state.copyChecks ?? []) {
    if (!row.required || row.deliveryVersion !== active.version) continue;
    const id = key(row);
    if (!required.has(id)) required.set(id, { command: row.command, expectedOutput: row.expectedOutput, status: 'pending' });
    if (row.workspaceHash === active.snapshot.hash) latest.set(id, row);
  }
  for (const [id, row] of latest) {
    if (row.status === 'passed') required.delete(id);
    else required.set(id, { command: row.command, expectedOutput: row.expectedOutput, status: row.status });
  }
  return [...required.values()];
}

function saveReview(state, input, active, ctx) {
  if (!active.reviewer || active.reviewer !== input.reviewer) throw Error('报告与已绑定原生评审员不符。');
  if (!['pass', 'changes', 'plan-defect', 'incomplete'].includes(input.verdict) || !words(input.content)) {
    throw Error('提交 Markdown 报告正文及独立的结构化结论。');
  }
  if (input.verdict === 'plan-defect' && active.target !== 'delivery') throw Error('计划本身需要修订时使用 changes。');
  const gaps = [];
  const findings = inspectFindings(state, active, input, gaps);
  const coverage = indexed(input.coverage ?? [], 'path', '逐文件评审');
  const pendingPaths = active.scope.paths.filter(path => !words(coverage.get(path)?.observation));
  for (const path of pendingPaths) gaps.push('缺少文件观察：' + path);
  const browserGaps = [];
  const receipts = input.browser?.scenarios?.length ? browserReceipts(active, ctx) : [];
  inspectBrowser(active, input.browser, findings, browserGaps, receipts);
  gaps.push(...browserGaps);
  const checks = pendingChecks(state, active);
  for (const row of checks) gaps.push('隔离副本验证尚未通过：' + JSON.stringify(row.command));
  const obligations = [...active.scope.findings];
  for (const old of active.reportedIssues ?? []) if (!obligations.some(row => row.id === old.id)) obligations.push(old);
  const pendingFindings = obligations.filter(old => !findings.some(row => row.id === old.id && row.severity === 'issue') &&
    !(input.rechecks ?? []).some(row => row.id === old.id && row.outcome === 'resolved' && words(row.observation)));
  // A verified defect can be fixed while independent evidence gaps remain open.
  const hasUnsupportedFailure = (input.browser?.scenarios ?? []).some(row => row.outcome === 'fail' &&
    browserGaps.some(gap => gap.endsWith('：' + row.id)));
  const grounded = ['changes', 'plan-defect'].includes(input.verdict) && !hasUnsupportedFailure &&
    findings.filter(row => row.severity === 'issue').every(row => active.target === 'plan' ||
      row.paths.some(path => words(coverage.get(path)?.observation)) ||
      (input.browser?.scenarios ?? []).some(scene => scene.outcome === 'fail' && scene.findingId === row.id));
  const scenes = new Map(active.scope.scenarios.map(row => [row.id, row]));
  for (const row of input.browser?.scenarios ?? []) if (!scenes.has(row.id)) scenes.set(row.id, { id: row.id, scenario: row.scenario, kind: row.kind });
  const pendingScenarios = [...scenes.values()].filter(row => browserGaps.some(gap => gap.endsWith('：' + row.id)) ||
    !(input.browser?.scenarios ?? []).some(scene => scene.id === row.id));
  if (input.verdict === 'incomplete' && !gaps.length) gaps.push('评审员标记证据待补，请按报告补证。');
  const result = { ticket: active.ticket, target: active.target, version: active.version, planVersion: active.planVersion,
    reviewer: active.reviewer, host: active.host, snapshotHash: active.snapshot.hash, snapshot: active.snapshot,
    artifactHash: active.artifactHash, scope: active.scope, content: input.content, verdict: gaps.length && !grounded ? 'incomplete' : input.verdict,
    gaps, pendingPaths, pendingFindings, pendingScenarios,
    pendingBrowser: Boolean(browserGaps.length && (active.scope.browserRequired || input.browser?.impact)), pendingChecks: checks,
    findings, coverage: [...coverage.values()], rechecks: input.rechecks ?? [], browser: input.browser ?? null, savedAt: ctx.now };
  if (result.verdict === 'incomplete') {
    if (active.target === 'delivery') rememberBrowser(active.scope, input.browser);
    active.reportedIssues = [...issues(result), ...pendingFindings];
    active.partial = { ...resultView(result), content: result.content, coverage: result.coverage,
      browser: result.browser, rechecks: result.rechecks };
    return resultView(result);
  }
  state.reviews.push(result);
  state.active = null;
  return resultView(result);
}

export function reviewTransition(state, action, input, ctx) {
  if (action === 'review') return openReview(state, input, ctx);
  if (action === 'save-review') {
    const saved = state.reviews.find(row => row.ticket === input.ticket);
    if (saved) {
      if (saved.host !== ctx.thread || saved.reviewer !== input.reviewer || saved.content !== input.content ||
          saved.verdict !== input.verdict || !isDeepStrictEqual(saved.findings, input.findings ?? []) ||
          !isDeepStrictEqual(saved.coverage, input.coverage ?? []) || !isDeepStrictEqual(saved.rechecks, input.rechecks ?? []) ||
          !isDeepStrictEqual(saved.browser, input.browser ?? null)) throw Error('已归档的评审票据不可覆盖。');
      return resultView(saved);
    }
  }
  const active = checkTicket(state, input, ctx);
  if (action === 'bind-reviewer') return bindReviewer(state, input, active, ctx);
  if (action === 'save-review') return saveReview(state, input, active, ctx);
  throw Error('未知评审操作：' + action);
}
