import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { gate, hostExecution, hostStageModel, readHostDeliveryReceipt, readSnapshot, reportHash, snapshot, stageHostDeliveryReceipt,
  taskDir, Unchanged, updateBoundTask } from './store.mjs';
import { observedPaths, scanScope } from './coverage.mjs';
import { completeReport, declaredVerificationRequests, deliveryWithChecks } from './delivery-report.mjs';
import { hostCommandEvidence, startCommandWindow } from './host-commands.mjs';
import { projectChecks } from './named-checks.mjs';
import { installedFiles, installationChanges } from './package-files.mjs';
import { promptDecisions } from './questions.mjs';
import { prepareTaskSnapshot } from './snapshot-backup.mjs';

function writeArtifact(root, id, name, value) {
  const content = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  writeFileSync(join(taskDir(root, id), name), content, { flag: 'wx', mode: 0o600 });
  return name;
}

function checkOwner(run, host) {
  if (run?.executor !== 'host' || host !== (run.answerHostSessionId ?? run.hostThreadId)) {
    throw Error('请核对当前主会话写入记录；切换主会话时须先接管原运行。');
  }
}

function baseline(root, id, run) {
  if (run.beforeFile !== run.id + '.before.json') throw Error('写入前快照引用无效');
  return readSnapshot(root, id, run.beforeFile, run.beforeHash);
}

function context(state, run, changedFiles, kitFilesChanged) {
  return {
    taskId: state.id, runId: run.id, action: run.action, status: run.status,
    hostExecution: hostExecution(run), requirement: state.requirement, supplements: state.supplements,
    plan: state.plan, planReview: state.planReview, decisions: promptDecisions(state), focus: run.focus,
    skipReview: run.skipReview, ids: run.ids, reviewToken: run.reviewToken,
    selectedFindings: run.action === 'fix' ? state.resultReview.findings.filter(f => run.ids.includes(f.id)) : [],
    projectChecks: run.projectChecks, changedFiles, kitFilesChanged, beforeHash: run.beforeHash, beforeFile: run.beforeFile,
  };
}

export function startHostWrite(root, id, action, options = {}) {
  return updateBoundTask(root, id, (state, host) => {
    if (state.run) throw Error('请先用 $kit-resume 接续当前运行。');
    if (action === 'fix') {
      if (options.focus?.trim() && (!options.ids?.length || !options.reviewToken)) {
        throw Error('请将修复重点对应到本次成果评审的 ID，并传入 reviewToken。');
      }
      if (options.reviewToken !== undefined && options.reviewToken !== state.resultReview?.token) {
        throw Error('成果评审已更新，请核对本次修复目标。');
      }
    }
    let prepared;
    const check = gate(root, id, action, options, state, () => (prepared ??= prepareTaskSnapshot(root, id)).workspace.hash);
    if (!check.ok) throw Error(check.reason);
    const checks = projectChecks(root);
    const before = prepared.publish();
    const runId = randomUUID();
    const startedAt = new Date().toISOString();
    for (const question of state.questions) {
      if (!question.closed && !question.runId && question.phase === action && question.answer != null) question.submittedAt ??= startedAt;
    }
    state.run = {
      id: runId, executor: 'host', action, status: 'running', startedAt, hostThreadId: host,
      stageModel: hostStageModel(state), planVersion: state.plan.version, projectChecks: checks,
      commandWindow: startCommandWindow(host),
      focus: options.focus ?? '', skipReview: check.skippedPlanReview === true, ids: check.ids ?? [],
      reviewToken: action === 'fix' ? state.resultReview.token : null,
      beforeHash: before.hash, beforeFile: writeArtifact(root, id, runId + '.before.json', before),
      kitFilesBefore: installedFiles(root, { fingerprint: true }),
    };
    return context(state, state.run, [], []);
  });
}

export function hostWriteChanges(root, id, run) {
  return { changedFiles: observedPaths(baseline(root, id, run), snapshot(root)),
    kitFilesChanged: installationChanges(root, run.kitFilesBefore) };
}

export function resumeHostWrite(root, id) {
  return updateBoundTask(root, id, (state, host) => {
    const run = state.run;
    checkOwner(run, host);
    const receipt = readHostDeliveryReceipt(root, id, run);
    if (receipt) {
      const delivery = archiveDelivery(state, run, receipt);
      return { runId: run.id, action: run.action, status: delivery.outcome, hostExecution: delivery.hostExecution, delivery };
    }
    const { changedFiles, kitFilesChanged } = hostWriteChanges(root, id, run);
    return new Unchanged(context(state, run, changedFiles, kitFilesChanged));
  });
}

function archiveDelivery(state, run, { delivery, submissionHash, finishedAt }) {
  for (const question of state.questions) {
    if (question.closed || question.runId !== run.id) continue;
    if (question.answer != null) question.submittedAt ??= finishedAt;
    else if (delivery.cancelled) Object.assign(question, { closed: true, closedReason: 'host-write-stopped' });
  }
  const { commandWindow, commandWindows, ...archived } = run;
  (state.runs ??= []).push({ ...archived, status: delivery.outcome, finishedAt, submissionHash, delivery });
  state.delivery = delivery;
  state.run = null;
  return delivery;
}

export function finishHostWrite(root, id, { runId, report } = {}, { cancel = false } = {}) {
  return updateBoundTask(root, id, (state, host) => {
    if (!runId || (!cancel && (!report || typeof report !== 'object' || Array.isArray(report) ||
        Object.keys(report).some(key => key !== 'verificationRequests' && !Object.hasOwn(deliveryWithChecks.properties, key))))) {
      throw Error('请提交当前写入 runId 和完整的交付报告。');
    }
    const submissionHash = reportHash(cancel ? { cancelled: true } : report);
    const previous = state.runs?.findLast(item => item.id === runId);
    if (previous) {
      checkOwner(previous, host);
      if (previous.submissionHash !== submissionHash) throw Error('该运行已保存其他交付报告。');
      return new Unchanged(previous.delivery);
    }
    const run = state.run;
    checkOwner(run, host);
    if (run.id !== runId || run.planVersion !== state.plan?.version) throw Error('写入运行或计划已变化。');
    const staged = readHostDeliveryReceipt(root, id, run);
    if (staged) {
      if (!cancel && staged.submissionHash !== submissionHash) throw Error('该运行已暂存其他交付报告。');
      return archiveDelivery(state, run, staged);
    }
    if (!cancel && state.questions.some(q => !q.closed && q.answer == null)) throw Error('请先回答待确认的问题。');

    const before = baseline(root, id, run);
    const after = prepareTaskSnapshot(root, id).publish();
    const changedFiles = observedPaths(before, after);
    const kitFilesChanged = installationChanges(root, run.kitFilesBefore);
    const scopeChanged = !isDeepStrictEqual(scanScope(before), scanScope(after));
    const changesDetected = before.hash !== after.hash;
    const stopReason = '用户停止了本次写入，交付项仍待核对。';
    const outcome = changesDetected ? 'partial' : 'blocked';
    const parsed = cancel ? {
      outcome, markdown: stopReason, unfinished: [stopReason],
      deliverables: state.plan.contract.deliverables.map(item => ({ id: item.id, status: outcome, evidence: stopReason })),
      verification: [{ description: '交付验收', status: 'blocked', evidence: stopReason }],
    } : structuredClone(report);
    if (parsed.verificationRequests !== undefined) parsed.verificationRequests = declaredVerificationRequests(parsed.verificationRequests);
    completeReport(parsed, state);
    const observed = hostCommandEvidence(root, run, parsed.namedChecks);
    const conflicts = observed.summary.checks.filter(check => check.verification === 'conflict');
    if (conflicts.length) {
      const reason = '作者报告与本轮命令记录不一致，请独立复核：' + conflicts.map(check => check.name).join('、');
      if (parsed.outcome === 'completed') parsed.outcome = 'partial';
      parsed.unfinished.push(reason);
      parsed.markdown += '\n\n' + reason;
    }
    const investigationDrift = state.plan.contract.kind === 'investigate' && changesDetected;
    const contractWarnings = [];
    if (kitFilesChanged.length) contractWarnings.push('写入期间 Kit 安装文件发生变化，请核对 kitFilesChanged 中的文件。');
    if (scopeChanged) contractWarnings.push('写入前后扫描范围已变化，请核对快照。');
    if (investigationDrift) contractWarnings.push('只读调查期间检测到项目变化，请逐文件核对来源和影响。');
    if (!changesDetected && state.plan.contract.kind !== 'investigate') contractWarnings.push('修改任务的项目快照相同，请核对交付项和无需修改的证据。');

    const delivery = {
      ...parsed, ...(cancel && { cancelled: true }), id: runId, executor: 'host', action: run.action, planVersion: run.planVersion,
      hostExecution: hostExecution(run, parsed), stageModel: hostStageModel(state) ?? (run.hostThreadId === host ? run.stageModel : null),
      beforeHash: before.hash, afterHash: after.hash, beforeFile: run.beforeFile,
      afterFile: writeArtifact(root, id, runId + '-' + randomUUID() + '.after.json', after),
      artifact: writeArtifact(root, id, runId + '-' + randomUUID() + '.md', parsed.markdown),
      commandSummary: observed.summary,
      ...(observed.summary.total && { commandLog: writeArtifact(root, id, runId + '-' + randomUUID() + '.commands.json', observed.log) }),
      changesDetected, changedFiles, kitFilesChanged, contractWarnings,
      status: scopeChanged || investigationDrift ? 'needs-inspection' : 'needs-review',
    };
    const receipt = { delivery, submissionHash, finishedAt: new Date().toISOString() };
    stageHostDeliveryReceipt(root, id, run, receipt);
    return archiveDelivery(state, run, receipt);
  });
}
