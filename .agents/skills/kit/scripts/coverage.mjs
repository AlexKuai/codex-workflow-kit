import { createHash } from 'node:crypto';
import { isSnapshotExcluded, policyOf, snapshotFingerprint } from './snapshot.mjs';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u;
const hash = value => createHash('sha256').update(value).digest('hex');
const hashPattern = /^[0-9a-f]{64}$/u;
const statuses = ['reviewed', 'partial', 'unread', 'excluded'];
const fileRoles = ['code', 'non-code', 'unknown'];
const visualFormats = /\.(?:pdf|docx?|docm|dotx?|dotm|odt|png|apng|jpe?g|gif|svgz?|webp|bmp|tiff?|ico|avif|heic|heif)$/iu;
const nonempty = text => typeof text === 'string' && Boolean(text.trim());

function checkedInspection(inspection) {
  const result = {};
  for (const name of ['content', 'rendering']) {
    const part = inspection?.[name];
    const skipped = name === 'rendering' && part?.status === 'not-applicable';
    if (!skipped && !['reviewed', 'partial', 'unread'].includes(part?.status)) {
      throw Error('Invalid coverage inspection status: ' + name);
    }
    if (['reviewed', 'partial'].includes(part.status) && (!nonempty(part.scope) || !nonempty(part.tool))) {
      throw Error('Observed coverage inspection needs the scope and tool: ' + name);
    }
    if (part.status !== 'reviewed' && !nonempty(part.reason)) throw Error('Missing coverage inspection reason: ' + name);
    result[name] = { status: part.status };
    for (const key of ['scope', 'tool', 'reason']) {
      if (nonempty(part[key])) result[name][key] = part[key];
    }
  }
  return result;
}

function evidenceFor(file, row) {
  const { fileRole = 'unknown' } = row;
  if (!fileRoles.includes(fileRole)) throw Error('Invalid coverage fileRole: ' + fileRole);
  const result = { status: row.status, evidence: row.evidence, fileRole };
  if (row.relatedPaths != null) {
    if (!Array.isArray(row.relatedPaths) || row.relatedPaths.some(path =>
      !nonempty(path) || path.includes('\0') || path.split('/').some(p => !p || p === '.' || p === '..') ||
      (process.platform === 'win32' && /[\\:]/u.test(path)))) throw Error('Invalid coverage relatedPaths');
    result.relatedPaths = [...new Set(row.relatedPaths)].sort();
  }
  if (row.inspection !== undefined) result.inspection = checkedInspection(row.inspection);
  if (row.status !== 'reviewed' || (!file.requiresInspection && !result.inspection)) return result;
  const { content, rendering } = result.inspection ?? {};
  if (content?.status !== 'reviewed' || !['reviewed', 'not-applicable'].includes(rendering?.status)) {
    const observed = [content, rendering].some(part => ['partial', 'reviewed'].includes(part?.status));
    result.status = observed ? 'partial' : 'unread';
  }
  return result;
}

function validMode(mode) {
  return mode === undefined || (Number.isInteger(mode) && mode >= 0 && mode <= 0o111 && (mode & 0o111) === mode);
}

function entryMap(saved, expectedHash) {
  if (!Array.isArray(saved.entries) || saved.hash !== expectedHash ||
      snapshotFingerprint(saved) !== expectedHash) {
    throw Error('快照指纹或排除规则不匹配');
  }
  const entries = new Map();
  for (const entry of saved.entries) {
    const name = entry?.path;
    if (typeof name !== 'string' || name.includes('\0') || name.split('/').some(p => !p || p === '.' || p === '..') ||
        (process.platform === 'win32' && /[\\:]/u.test(name)) || entries.has(name)) throw Error('快照路径无效或重复');
    if (!['directory', 'symlink', 'file'].includes(entry.type) ||
        (entry.type === 'file' && (!hashPattern.test(entry.hash) || !Number.isSafeInteger(entry.size) || entry.size < 0 ||
          !validMode(entry.executable))) ||
        (entry.type === 'symlink' && (typeof entry.target !== 'string' || hash(entry.target) !== entry.hash))) {
      throw Error('快照条目无效');
    }
    entries.set(name, entry);
  }
  for (const name of entries.keys()) {
    const slash = name.lastIndexOf('/');
    if (slash !== -1 && entries.get(name.slice(0, slash))?.type !== 'directory') throw Error('快照缺少上级目录');
  }
  return entries;
}

export function scanScope(saved) {
  return { ...policyOf(saved), specificProjectOutputs: saved.specificProjectOutputs ?? [] };
}

function inventory(saved, expectedHash, file) {
  const entries = entryMap(saved, expectedHash);
  const backups = new Map();
  for (const row of saved.backup?.files ?? []) {
    const entry = entries.get(row.path);
    if (file && entry?.type === 'file' && entry.hash === row.hash) {
      backups.set(row.path, { snapshotFile: file, path: row.path, hash: row.hash, ...(row.reason ? { reason: row.reason } : {}) });
    }
  }
  return { saved, entries, backups, scope: scanScope(saved) };
}

function loadEntries(delivery, side, readArtifact, issues) {
  try {
    const file = delivery[side + 'File'];
    const expected = delivery[side + 'Hash'];
    const id = delivery.id;
    const suffix = '.after.json';
    if (!uuid.test(id) || typeof file !== 'string' || !hashPattern.test(expected) ||
        (side === 'before' ? file !== id + '.before.json' :
          !(file.startsWith(id + '-') && file.endsWith(suffix) && uuid.test(file.slice(id.length + 1, -suffix.length))))) {
      throw Error('缺少有效的快照引用或指纹');
    }
    return inventory(JSON.parse(readArtifact(file)), expected, file);
  } catch (error) {
    issues.push(`${delivery.id} ${side}: ${error.message}`);
    return null;
  }
}

function changeKind(before, after) {
  if (!before) return after.type === 'directory' ? null : 'added';
  if (!after) return before.type === 'directory' ? null : 'deleted';
  if (before.type !== after.type) return 'type-changed';
  if (before.type === 'symlink' && before.target !== after.target) return 'retargeted';
  if (before.type === 'file') {
    if (before.hash !== after.hash || before.size !== after.size) return 'modified';
    if (before.executable !== after.executable) return 'permissions-changed';
  }
  return null;
}

function recordChanges(files, ruleChanges, before, after, deliveryId, stage) {
  if (!before || !after) return;
  const changedScope = JSON.stringify(before.scope) !== JSON.stringify(after.scope);
  if (changedScope) ruleChanges.push({ deliveryId, stage, before: before.scope, after: after.scope });
  for (const path of new Set([...before.entries.keys(), ...after.entries.keys()])) {
    const from = before.entries.get(path), to = after.entries.get(path);
    if (!to && changedScope && isSnapshotExcluded(path, from.type, after.scope, after.saved)) continue;
    let change = changeKind(from, to);
    if (change === 'added' && changedScope && isSnapshotExcluded(path, to.type, before.scope, before.saved)) change = 'newly-included';
    if (change) files.set(path, { path, change, deliveryId, stage,
      ...(before.backups.has(path) ? { beforeBackup: before.backups.get(path) } : {}),
      ...(after.backups.has(path) ? { afterBackup: after.backups.get(path) } : {}),
      fingerprint: hash(JSON.stringify([deliveryId, stage, from, to])) });
  }
}

export function observedPaths(before, after) {
  const files = new Map();
  recordChanges(files, [], inventory(before, before.hash), inventory(after, after.hash));
  return [...files.keys()].sort();
}

function coverageResult(files, issues, rules, ruleChanges, recheck) {
  const complete = !issues.length && files.every(file =>
    file.status === 'reviewed' && (file.fileRole === 'code' || file.fileRole === 'non-code'));
  return { files, issues, rules, ruleChanges, complete, ...(recheck && { recheck }) };
}

// Follow recorded callers, tests and other dependencies in both directions.
function fixScope(state, prior, files, workspace, baseline) {
  const full = reason => ({ mode: 'full', reason });
  if (!baseline) return full('前次评审的计划、环境、范围或原始证据无法核对。');
  if (baseline.hash !== state.delivery.beforeHash || state.delivery.afterHash !== workspace.hash) {
    return full('修复前后存在本次交付之外的变化。');
  }
  const entries = new Map(baseline.entries.map(entry => [entry.path, entry.type]));
  const graph = new Map();
  function neighbors(path) {
    if (!graph.has(path)) graph.set(path, new Set());
    return graph.get(path);
  }
  for (const row of prior.values()) {
    if (row.status !== 'reviewed') continue;
    if (!Array.isArray(row.relatedPaths) || !['code', 'non-code'].includes(row.fileRole)) {
      return full('前次已读文件缺少可核对的关联范围。');
    }
    const related = neighbors(row.path);
    if (entries.get(row.path) === 'symlink') return full('链接目标需要重新核实：' + row.path);
    for (const path of row.relatedPaths) {
      if (entries.get(path) !== 'file' && !(prior.has(path) && !entries.has(path))) {
        return full('关联路径缺少可核对的文件快照：' + path);
      }
      related.add(path);
      neighbors(path).add(row.path);
    }
  }
  const affected = new Set(observedPaths(baseline, workspace));
  for (const file of files.values()) {
    if (prior.has(file.path) && prior.get(file.path).fingerprint !== file.fingerprint) affected.add(file.path);
  }
  for (const finding of state.resultReview.findings) {
    if (finding.kind === 'suggestion' && !finding.approval && !finding.blocking) continue;
    if (finding.kind === 'environment' || !Array.isArray(finding.paths) || !finding.paths.length) {
      return full('前次发现的影响范围需要重新核实。');
    }
    for (const path of finding.paths) affected.add(path);
  }
  for (const path of affected) {
    if (!graph.has(path)) return full('前次评审未确定关联范围：' + path);
  }
  for (const file of files.values()) {
    if (prior.get(file.path)?.status !== 'reviewed' && graph.has(file.path)) affected.add(file.path);
  }
  // Set iteration visits the newly added neighbors, including transitive ones.
  for (const path of affected) {
    for (const neighbor of graph.get(path)) affected.add(neighbor);
  }
  for (const file of files.values()) {
    if (prior.get(file.path)?.status !== 'reviewed') affected.add(file.path);
  }
  return { mode: 'incremental', sourceToken: state.resultReview.token, paths: [...affected].sort() };
}

export function expectedCoverage(state, workspace, readArtifact, reuseEvidence, baseline) {
  const issues = [];
  const ruleChanges = [];
  const files = new Map();
  // Fixes replace state.delivery. Include the original delivery, every fix and
  // edits made between their snapshots, even when a later fix reverted a file.
  const deliveries = new Map();
  for (const { delivery } of state.runs ?? []) {
    if (delivery?.planVersion === state.plan.version && delivery.id !== state.delivery.id) deliveries.set(delivery.id, delivery);
  }
  deliveries.set(state.delivery.id, state.delivery);
  if (deliveries.values().next().value.action === 'fix') issues.push('缺少当前计划首次实现的交付快照，无法核对完整变更范围');
  let previous;
  for (const delivery of deliveries.values()) {
    const before = loadEntries(delivery, 'before', readArtifact, issues);
    const after = loadEntries(delivery, 'after', readArtifact, issues);
    if (previous) recordChanges(files, ruleChanges, previous.after, before, previous.id, 'workspace');
    recordChanges(files, ruleChanges, before, after, delivery.id, 'delivery');
    previous = { id: delivery.id, after };
  }
  const current = inventory(workspace, workspace.hash);
  recordChanges(files, ruleChanges, previous.after, current, previous.id, 'workspace');

  // Only the latest ledger may contribute evidence. An older reviewed version
  // cannot replace a later partial/unread row, even if the bytes match again.
  const review = state.resultReview;
  const prior = new Map();
  if (review?.version === state.plan.version && review.coverageVersion === 1 && Array.isArray(review.coverage?.files)) {
    for (const file of review.coverage.files) {
      if (typeof file?.path !== 'string' || !hashPattern.test(file.fingerprint) ||
          !statuses.includes(file.status) || typeof file.evidence !== 'string' ||
          (file.status === 'reviewed' && !file.evidence.trim())) continue;
      prior.set(file.path, file);
      if (!files.has(file.path)) {
        // An edit observed by a previous review can disappear from the net diff
        // when the file is restored. Its restoration still needs inspection.
        const entry = current.entries.get(file.path);
        if (!entry && isSnapshotExcluded(file.path, 'file', current.scope, workspace)) continue;
        const change = entry ? 'modified' : 'deleted';
        files.set(file.path, { path: file.path, change, deliveryId: previous.id, stage: 'previous-review',
          fingerprint: hash(JSON.stringify(['previous-review', entry])) });
      }
    }
  }
  const fix = state.delivery.action === 'fix' && review && review.deliveryId !== state.delivery.id;
  const recheck = fix ? fixScope(state, prior, files, workspace, !issues.length && reuseEvidence && baseline) :
    reuseEvidence && review?.status === 'incomplete' ? review.coverage.recheck : undefined;
  const reread = new Set(fix ? recheck?.paths : []);
  const fullRestart = fix && recheck?.mode === 'full';
  const rows = [...files.keys()].sort().map(path => {
    const file = files.get(path);
    if (current.entries.get(path)?.type === 'file' && visualFormats.test(path)) file.requiresInspection = true;
    const old = prior.get(path);
    const same = reuseEvidence && !fullRestart && old && (!reread.has(path) || old.status !== 'reviewed') && old.fingerprint === file.fingerprint;
    const evidence = same ? evidenceFor(file, old) : { status: 'unread', evidence: '', fileRole: 'unknown' };
    return { ...file, ...evidence };
  });
  return coverageResult(rows, issues, current.scope, ruleChanges, recheck);
}

export function saveCoverage(expected, submitted = []) {
  if (!Array.isArray(submitted)) throw Error('coverage must be an array of file evidence');
  const paths = new Map(expected.files.map(file => [file.path, file]));
  const evidence = new Map();
  for (const row of submitted) {
    if (!paths.has(row?.path) || evidence.has(row.path)) throw Error('Unknown or duplicate coverage path: ' + row?.path);
    if (!statuses.includes(row.status) || typeof row.evidence !== 'string' || !row.evidence.trim()) {
      throw Error('Each coverage path needs a valid status and evidence or a reason');
    }
    evidence.set(row.path, evidenceFor(paths.get(row.path), row));
  }
  let recheck = expected.recheck;
  let expanded = false;
  if (recheck?.mode === 'incremental') {
    const scope = new Set(recheck.paths);
    expanded = [...evidence].some(([path, row]) => row.status === 'reviewed' &&
      (!scope.has(path) || !row.relatedPaths || row.relatedPaths.some(related => !scope.has(related))));
    if (expanded) recheck = { mode: 'full', reason: '本轮发现新增或不确定的关联，需要重新核对全部文件。' };
  }
  return coverageResult(expected.files.map(file => {
    if (!evidence.has(file.path)) {
      if (!expanded) return file;
      const { inspection, relatedPaths, ...prior } = file;
      return { ...prior, status: 'unread', evidence: '', fileRole: 'unknown' };
    }
    const { inspection, fileRole, relatedPaths, ...prior } = file;
    return { ...prior, ...evidence.get(file.path) };
  }), expected.issues, expected.rules, expected.ruleChanges, recheck);
}

export function coverageMarkdown(markdown, status, coverage, findings, checks = [], engineeringChecks = []) {
  const code = coverage.files.filter(file => file.fileRole === 'code');
  const reviewedCode = code.filter(file => file.status === 'reviewed').length;
  const unclassified = coverage.files.filter(file => !file.fileRole || file.fileRole === 'unknown').length;
  const scopePending = unclassified > 0 || coverage.issues.length > 0;
  const count = key => coverage.files.filter(file => file.status === key).length;
  const lines = ['# 成果评审', '', '最终结论：' + status, '',
    `逐文件覆盖：共 ${coverage.files.length} 项，已评 ${count('reviewed')}，部分评审 ${count('partial')}，未读 ${count('unread')}，排除 ${count('excluded')}。`];
  if (scopePending) {
    lines.push('', `代码文件总数待确认。已确认的代码文件 ${code.length} 个，实际完成评审 ${reviewedCode} 个。待分类文件 ${unclassified} 个。`);
  } else if (code.length) {
    lines.push('', `代码文件已读 ${reviewedCode} / 共 ${code.length} 个。`);
  }
  const pendingCode = code.filter(file => file.status !== 'reviewed');
  if (pendingCode.length) {
    lines.push('', '尚待完成评审的代码文件', '');
    for (const file of pendingCode) lines.push('    ' + JSON.stringify(file.path));
  }
  if (coverage.recheck) lines.push('', '本次复核范围：' + JSON.stringify(coverage.recheck));
  for (const issue of coverage.issues) lines.push('', '快照无法核验：' + JSON.stringify(issue));
  if (coverage.rules) lines.push('', '本次快照扫描规则：' + JSON.stringify(coverage.rules));
  for (const transition of coverage.ruleChanges ?? []) {
    lines.push('', '扫描范围变化：' + JSON.stringify(transition));
  }
  for (const [heading, entries] of [['检查结果', checks], ['工程维度逐项结论', engineeringChecks]]) {
    if (!entries.length) continue;
    lines.push('', '## ' + heading, '');
    for (const check of entries) {
      lines.push('    ' + [check.status, JSON.stringify(check.description), JSON.stringify(check.evidence)].join('  '));
    }
  }
  const defects = findings.filter(finding => finding.kind === 'defect');
  if (defects.length) {
    lines.push('', '## 已确认缺陷', '');
    for (const defect of defects) {
      lines.push('    ' + [defect.id, JSON.stringify(defect.description), JSON.stringify(defect.evidence)].join('  '));
    }
  }
  const approved = findings.filter(f => f.kind === 'suggestion' && f.approval);
  if (approved.length) {
    lines.push('', '## 用户批准的范围内建议', '');
    for (const { id, approval } of approved) {
      lines.push('    ' + [id, approval.deliverableId, JSON.stringify(approval.userRequest), JSON.stringify(approval.scopeEvidence)].join('  '));
    }
  }
  if (coverage.files.length) {
    lines.push('', '## 逐文件评审记录', '');
    for (const file of coverage.files) {
      lines.push('    ' + [file.status, file.change, file.fileRole ?? 'unknown', JSON.stringify(file.path), JSON.stringify(file.evidence)].join('  '));
      if (file.relatedPaths) lines.push('      已核对的关联路径  ' + JSON.stringify(file.relatedPaths));
      for (const [label, lookup] of [['变更前原文', file.beforeBackup], ['变更后原文', file.afterBackup]]) {
        if (lookup) lines.push('      ' + label + '  ' + JSON.stringify(lookup));
      }
      if (file.inspection) {
        for (const [label, part] of [['内容', file.inspection.content], ['渲染', file.inspection.rendering]]) {
          lines.push('      ' + [label, part.status, part.scope, part.tool, part.reason].filter(Boolean).map(value => JSON.stringify(value)).join('  '));
        }
      } else if (file.requiresInspection) lines.push('      待记录实际内容和渲染检查范围。');
    }
  }
  lines.push('', '## 评审者说明', '', markdown);
  return lines.join('\n');
}
