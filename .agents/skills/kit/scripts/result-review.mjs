import { commandEvidence, sameCommandWorkspace, verifyCheckObservations } from './command-evidence.mjs';

export const requirementCheck = '原始需求逐项核对';

function excerpt(value) {
  return value.length > 400 ? value.slice(0, 200) + '…' + value.slice(-200) : value;
}

// Use the same bounded evidence in saved reports, compact receipts and stage recovery.
export function verificationOutcome(receipt) {
  const { name, status, receiptHash, exitCode, authorization } = receipt;
  const outcome = { name, status, receiptHash, exitCode };
  if (receipt.requirementId !== undefined) {
    outcome.requirementId = receipt.requirementId;
    outcome.requirement = receipt.requirement;
  }
  if (authorization !== undefined) outcome.authorization = authorization;
  if (receipt.reason) outcome.reason = receipt.reason;
  else if (status === 'failed' && receipt.steps?.length) {
    const step = receipt.steps.at(-1);
    const prefix = '第 ' + receipt.steps.length + ' 步 ' + excerpt(JSON.stringify(step.command)) + ' ';
    if (step.exitCode === 0 && step.expectedMatched === false) {
      outcome.reason = prefix + '输出不符，预期 ' + excerpt(JSON.stringify(receipt.expectedOutput[receipt.steps.length - 1])) +
        '，实际 ' + excerpt(JSON.stringify(step.stdout));
    } else {
      const output = step.stderr?.trim() || step.stdout?.trim();
      outcome.reason = prefix + '退出码 ' + step.exitCode + (output ? '，' + excerpt(output) : '，无输出');
    }
  }
  if (authorization === null && status === 'blocked') {
    if (receipt.source === 'verification-request' && receipt.commands?.length) {
      const spec = receipt.commands.length === 1 ? { name, command: receipt.commands[0] } : { name, commands: receipt.commands };
      outcome.authorizationLine = 'kit-verify ' + JSON.stringify(spec);
    } else if (receipt.authorizationLine) outcome.authorizationLine = receipt.authorizationLine;
  }
  return outcome;
}

const engineeringDimensions = [
  '模块与接口', '方案与取舍', '架构一致性', '数据与状态', '可维护性', '可扩展性', '兼容与迁移',
  '安全', '稳定性', '可观测性', '性能与容量', '测试计划', '发布、风险与回滚',
];

// Partition the actual checks only after cumulative file coverage has been reconciled.
export function reviewCheckSections(files, checks = []) {
  if (!files.some(file => file.fileRole === 'code')) return { general: checks, engineering: [] };
  const engineering = engineeringDimensions.map(description => {
    const rows = checks.filter(check => check.description === description);
    if (rows.length === 1) return rows[0];
    const evidence = rows.length ? '同一维度有重复结论，请核对：' +
      rows.map(row => row.status + ' ' + row.evidence).join(' / ') : '本轮尚未提交该维度的评审依据。';
    return { description, status: 'blocked', evidence };
  });
  return { general: checks.filter(check => !engineeringDimensions.includes(check.description)), engineering };
}

// Structured output uses nullable fields for optional evidence.
const text = { type: 'string' };
const canonicalId = /^R[1-9]\d*$/u;
const findingId = { type: 'string', pattern: canonicalId.source };
const choice = (...values) => ({ type: 'string', enum: values });
const list = items => ({ type: 'array', items });
const record = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const nullable = schema => ({ anyOf: [schema, { type: 'null' }] });
const state = choice('passed', 'failed', 'blocked', 'not-applicable');
const inspection = record({ status: choice('reviewed', 'partial', 'unread', 'not-applicable'),
  scope: nullable(text), tool: nullable(text), reason: nullable(text) });
export const resultReviewSchema = record({
  status: choice('passed', 'changes-requested', 'incomplete'), markdown: text,
  findings: list(record({ id: findingId, kind: choice('defect', 'test', 'environment', 'suggestion'), blocking: { type: 'boolean' },
    severity: choice('low', 'medium', 'high', 'critical'), description: text, evidence: text, paths: nullable(list(text)), reassesses: nullable(findingId), approval: nullable(record({ inScope: { type: 'boolean' },
      userRequest: text, deliverableId: text, scopeEvidence: text })) })),
  coverage: list(record({ path: text, status: choice('reviewed', 'partial', 'unread', 'excluded'), evidence: text,
    fileRole: choice('code', 'non-code', 'unknown'), relatedPaths: nullable(list(text)),
    inspection: nullable(record({ content: inspection, rendering: inspection })) })),
  checks: list(record({ description: text, status: state, evidence: text })),
  browser: record({ required: { type: 'boolean' }, status: state, reason: text, tool: nullable(text), url: nullable(text),
    scenarios: list(record({ steps: text, expected: text, actual: text, status: state, evidence: text })) }),
  namedChecks: list(record({ name: text, command: list(text), status: choice('passed', 'failed', 'skipped', 'blocked'),
    exitCode: { type: ['integer', 'null'] }, evidence: text })),
  changeAssessment: nullable(text),
});

function approvalReason(run, observations) {
  if (run.lastApprovalBlock) return run.lastApprovalBlock.reason || '原生审批未批准该操作。';
  const pending = run.pendingApprovals?.find(approval => !approval.itemId || !observations.some(item =>
    item.id === approval.itemId && item.status === 'completed'));
  if (pending) return '尚无本轮审批所对应操作的完成记录。';
  return null;
}

// No model report is available for a terminated review. Only publish facts from
// the child journal; the coverage ledger keeps every unverified file outstanding.
export function interruptedResultReport(run, observations, root) {
  const reason = approvalReason(run, observations) || '独立评审回合已结束，没有提交最终场景结果。';
  const checkpoints = run.reviewCheckpoints ?? [];
  const steps = checkpoints.map(entry => entry.text);
  const report = {
    status: 'incomplete', markdown: ['独立评审中断。' + reason, ...steps].join('\n\n'), findings: [], coverage: [],
    checks: [{ description: '取得独立评审结论并完成剩余验收', status: 'blocked', evidence: reason }],
    browser: { required: true, status: 'blocked', reason, scenarios: [] }, checkpoints,
  };
  return resultReviewReport(report, run, observations, root);
}

export function resultReviewReport(input, run, observations = [], root, task) {
  const report = validateReport(structuredClone(input), !!run.reviewMaterials, task);
  if (run.skippedPlanReview) {
    const checks = report.checks.filter(check => check.description === requirementCheck);
    if (checks.length !== 1 || checks[0].status === 'not-applicable') {
      const check = { description: requirementCheck, status: 'blocked', evidence: '缺少逐项对照原始需求、计划和交付的独立结论。' };
      report.checks = [...report.checks.filter(row => row.description !== requirementCheck), check];
      report.status = 'incomplete';
    }
  }
  delete report.verificationOutcomes;
  if (run.verificationOutcomes?.length) {
    report.verificationOutcomes = run.verificationOutcomes.map(verificationOutcome);
    for (const result of report.verificationOutcomes) {
      report.checks.push({ description: '副本验证 · ' + result.name, status: result.status,
        evidence: [result.reason, 'receipt ' + result.receiptHash, '退出码 ' + (result.exitCode ?? '未取得')].filter(Boolean).join('，') });
    }
    if (run.verificationOutcomes.some(row => row.status === 'blocked')) report.status = 'incomplete';
    else if (report.status === 'passed' && run.verificationOutcomes.some(row => row.status === 'failed')) report.status = 'changes-requested';
  }
  delete report.reviewerCommandChecks;
  if (run.projectChecks?.length) {
    const scoped = observations.filter(item => item.type === 'command' && sameCommandWorkspace(item.cwd, root) &&
      ['completed', 'failed'].includes(item.status));
    const { summary } = commandEvidence(scoped, run.projectChecks);
    report.reviewerCommandChecks = verifyCheckObservations(summary, report.namedChecks)
      .map((check, index) => ({ ...check, command: run.projectChecks[index].command }));
    if (report.status === 'passed' && report.reviewerCommandChecks.some(check =>
      check.lastExitCode !== null && check.lastExitCode !== 0)) report.status = 'changes-requested';
  }
  if (!Array.isArray(report.coverage)) throw Error('成果评审缺少逐文件记录。');
  for (const row of report.coverage) {
    if (row.fileRole === undefined) row.fileRole = 'unknown';
    if (row.inspection === null) delete row.inspection;
  }
  for (const item of report.findings) {
    if (item.paths === null) delete item.paths;
    if (item.approval === null) delete item.approval;
    if (item.reassesses === null) delete item.reassesses;
  }
  if (report.changeAssessment === null) delete report.changeAssessment;
  const browser = report.browser;
  const events = (observations ?? []).filter(event => event.type === 'playwright');
  const claimedTools = browser.tool?.match(/browser_[a-z0-9_]+/g) ?? [];
  const witnessed = (run.hostReview || run.browserReview) && claimedTools.length && claimedTools.every(tool =>
    !['browser_install', 'browser_close'].includes(tool) &&
    events.findLast(event => event.tool === tool)?.status === 'completed');
  let reason;
  const approval = approvalReason(run, observations);
  if (approval) reason = '本轮评审受审批阻塞：' + approval;
  else if (run.browserRequired && !browser.required) reason = '本轮要求浏览器验收，缺少评审者的场景结果。';
  else if (browser.required && ['passed', 'failed'].includes(browser.status) && !witnessed) {
    reason = (run.hostReview ? '当前主会话' : '独立评审线程') + '没有与报告相符的 Playwright MCP 工具完成记录。';
  }
  if (reason) {
    report.status = 'incomplete';
    report.browser = { ...browser, required: true, status: 'blocked', reason };
  }
  report.browser.observations = events.map(({ id, tool, status }) => ({ id, tool, status }));
  return report;
}

function normalizeFindingIds(report, task) {
  delete report.findingIdRepairs;
  const submitted = new Set(report.findings.map(f => f.id));
  if (submitted.size !== report.findings.length) throw Error('成果评审发现编号重复，无法区分对应问题。');
  // A fix target can outlive the latest review when a later receipt omits a resolved defect.
  const fix = task?.delivery?.action === 'fix' && task.runs?.findLast(run => run.id === task.delivery.id);
  const reserved = new Set([...submitted, ...(task?.resultReview?.findings ?? []).map(f => f.id), ...(fix?.ids ?? [])]);
  let next = 1;
  const aliases = [];
  for (const finding of report.findings) {
    if (typeof finding.id !== 'string') throw Error('发现编号必须为 R 加正整数。');
    if (finding.reassesses != null && (finding.reassesses !== finding.id || !canonicalId.test(finding.id))) {
      throw Error('重新认定问题时，id 和 reassesses 必须保留同一个 R 编号。');
    }
    if (canonicalId.test(finding.id)) continue;
    const match = /^[A-Za-z]([1-9]\d*)$/u.exec(finding.id);
    if (!match) throw Error('发现编号必须为 R 加正整数。');
    let replacement = 'R' + match[1];
    if (reserved.has(replacement)) {
      while (reserved.has('R' + next)) next++;
      replacement = 'R' + next++;
    }
    reserved.add(replacement);
    aliases.push({ from: finding.id, to: replacement });
    finding.id = replacement;
  }
  if (aliases.length) {
    report.findingIdRepairs = aliases;
    report.markdown += '\n\n发现编号对照：' + aliases.map(({ from, to }) => from + ' → ' + to).join('，') + '。';
  }
}

function validateReport(report, requireSeverity, task) {
  const nonempty = (s) => typeof s === 'string' && !!s.trim();
  if (
    !['passed', 'changes-requested', 'incomplete'].includes(report.status) ||
    !nonempty(report.markdown) ||
    !Array.isArray(report.findings) ||
    !Array.isArray(report.checks) ||
    !report.checks.length
  )
    throw Error('成果报告缺少结论、检查记录或发现清单');
  normalizeFindingIds(report, task);
  for (const f of report.findings)
    if (
      !['defect', 'environment', 'test', 'suggestion'].includes(f.kind) ||
      ((requireSeverity || f.severity !== undefined) && !['low', 'medium', 'high', 'critical'].includes(f.severity)) ||
      !nonempty(f.description) ||
      !nonempty(f.evidence) ||
      typeof f.blocking !== 'boolean'
    )
      throw Error('每个发现需要 R 编号、类型、严重度、描述、证据和阻塞标记');
  const states = ['passed', 'failed', 'blocked', 'not-applicable'];
  for (const c of report.checks)
    if (!nonempty(c.description) || !states.includes(c.status) || !nonempty(c.evidence))
      throw Error('每项检查必须有状态和依据');
  const b = report.browser;
  if (
    !b ||
    typeof b.required !== 'boolean' ||
    !states.includes(b.status) ||
    !nonempty(b.reason) ||
    !Array.isArray(b.scenarios)
  )
    throw Error('缺少浏览器适用性、状态、原因或场景');
  if ((b.required && b.status === 'not-applicable') || (!b.required && b.status !== 'not-applicable'))
    throw Error('浏览器适用性和结果冲突');
  if (
    b.required &&
    ['passed', 'failed'].includes(b.status) &&
    (!nonempty(b.tool) || !nonempty(b.url) || !b.scenarios.length)
  )
    throw Error('浏览器验收缺少实际 MCP 工具、地址或场景');
  for (const c of b.scenarios) {
    if (![c.steps, c.expected, c.actual, c.evidence].every(nonempty) || !states.includes(c.status))
      throw Error('场景缺少步骤、预期、实际、证据或结果');
  }
  if (b.status === 'passed' && b.scenarios.some((c) => c.status !== 'passed')) throw Error('仍有未通过的浏览器场景');
  if (b.status === 'failed' && !b.scenarios.some((c) => c.status === 'failed'))
    throw Error('失败的浏览器验收缺少失败场景');
  if (b.status === 'blocked' || b.scenarios.some(s => s.status === 'blocked') || report.checks.some(c => c.status === 'blocked')) {
    return { ...report, status: 'incomplete' };
  }
  if (
    report.status === 'passed' &&
    (b.status === 'failed' ||
      report.checks.some(c => c.status === 'failed') ||
      report.findings.some((f) => f.blocking || f.kind === 'defect'))
  )
    throw Error('未完成检查或已确认缺陷不能记为整体通过');
  return report;
}
