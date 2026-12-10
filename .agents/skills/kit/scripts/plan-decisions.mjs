// The source artifact is assigned by the store, so two reviews may both use R1.
export function mergePlanDecisions(previous, submitted, source, requiredIds) {
  const rows = [...previous];
  if (!Array.isArray(submitted)) throw Error('dispositions 需要提供评审意见处置数组。');
  const seen = new Set();
  for (const item of submitted) {
    if (!source || !requiredIds.includes(item?.id) || seen.has(item.id) ||
        !['accepted', 'rejected'].includes(item.decision) || typeof item.reason !== 'string' || !item.reason.trim()) {
      throw Error('每条 dispositions 需要本轮唯一的来源编号、accepted 或 rejected 和具体理由。');
    }
    seen.add(item.id);
    const row = { ...source, id: item.id, decision: item.decision, reason: item.reason.trim() };
    const index = rows.findIndex(old => old.sourceArtifact === source.sourceArtifact && old.id === item.id);
    if (index < 0) rows.push(row);
    else rows[index] = row;
  }
  for (const id of requiredIds) {
    if (!rows.some(row => row.sourceArtifact === source.sourceArtifact && row.id === id)) {
      throw Error('请在 dispositions 中记录 ' + id + ' 的处置和理由。');
    }
  }
  return rows;
}

const heading = '## 评审意见处理';
const cell = value => String(value).replaceAll('\\', '\\\\').replaceAll('|', '\\|').replace(/\r?\n/g, ' ');

function decisionTable(rows) {
  return ['| 来源与编号 | 处理 | 理由 |', '| --- | --- | --- |', ...rows.map(row =>
    '| ' + cell(row.sourceArtifact + ' / ' + row.id) + ' | ' +
    (row.decision === 'accepted' ? '采纳' : '不采纳') + ' | ' + cell(row.reason) + ' |')].join('\n');
}

// Scan only Markdown headings, leaving examples in fenced code untouched.
function handlingHeadings(markdown) {
  const matches = [];
  let fence = '';
  for (const match of markdown.matchAll(/^([^\r\n]*)\r?$/gm)) {
    const line = match[1];
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker && !fence) { fence = marker[1]; continue; }
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = '';
      continue;
    }
    if (/^ {0,3}##[ \t]+评审意见处理(?:[ \t]+#+)?[ \t]*$/.test(line)) {
      matches.push({ start: match.index, end: match.index + line.length });
    }
  }
  return matches;
}

// Callers may paste the previous plan instead of using the editable body.
// Remove only the exact table generated from its recorded decisions.
export function editablePlanBody(markdown, previous) {
  if (!previous.length) return markdown;
  const table = '\n\n' + decisionTable(previous);
  let body = markdown;
  for (const { start, end } of handlingHeadings(markdown).reverse()) {
    const suffix = markdown.startsWith('\r\n', end) ? table.replaceAll('\n', '\r\n') : table;
    if (markdown.startsWith(suffix, end)) body = body.slice(0, start) + body.slice(end + suffix.length);
  }
  return body === markdown ? markdown : body.trimEnd();
}

export function renderPlanDecisions(body, rows) {
  if (!rows.length) return body;
  // A legacy plan can contain hand-written handling notes. Keep the notes in
  // place and reserve the level-two heading for the structured table.
  let notes = body;
  for (const { start, end } of handlingHeadings(body).reverse()) {
    notes = notes.slice(0, start) + '**历史评审意见处理**' + notes.slice(end);
  }
  return notes.trimEnd() + '\n\n' + heading + '\n\n' + decisionTable(rows);
}

// Omit unchanged lines from the repeat review's reading list. The complete
// current body remains addressable when an interface or impact needs tracing.
export function planLineDelta(previous, current) {
  const before = previous.split(/\r?\n/), after = current.split(/\r?\n/);
  let first = 0, endBefore = before.length, endAfter = after.length;
  while (first < endBefore && first < endAfter && before[first] === after[first]) first++;
  while (first < endBefore && first < endAfter && before[endBefore - 1] === after[endAfter - 1]) {
    endBefore--;
    endAfter--;
  }
  // Unique retained lines anchor separated edits without a quadratic diff.
  const anchors = new Map();
  for (let i = first; i < endAfter; i++) anchors.set(after[i], anchors.has(after[i]) ? -1 : i);
  const hunks = [];
  let oldStart = first, newStart = first;
  function addHunk(oldEnd, newEnd) {
    while (oldStart < oldEnd && newStart < newEnd && before[oldStart] === after[newStart]) { oldStart++; newStart++; }
    while (oldStart < oldEnd && newStart < newEnd && before[oldEnd - 1] === after[newEnd - 1]) { oldEnd--; newEnd--; }
    if (oldStart < oldEnd || newStart < newEnd) hunks.push({ oldStartLine: oldStart + 1, startLine: newStart + 1,
      removedLines: before.slice(oldStart, oldEnd), changedLines: after.slice(newStart, newEnd) });
  }
  for (let i = first; i < endBefore; i++) {
    const j = anchors.get(before[i]);
    if (j === undefined || j < newStart) continue;
    addHunk(i, j);
    oldStart = i + 1;
    newStart = j + 1;
  }
  addHunk(endBefore, endAfter);
  return { hunks };
}

export function planReportStatus(report, requirements) {
  const normalize = value => value.trim().replace(/\s+/gu, ' ').toLowerCase();
  const sources = requirements.map(normalize);
  for (const item of report.findings) {
    const basis = item.blockingBasis;
    if (!Array.isArray(basis) || basis.length !== Number(item.blocking) ||
        basis.some(row => ['requirement', 'failureScenario', 'closesWhen'].some(key =>
          typeof row?.[key] !== 'string' || !row[key].trim()))) {
      throw Error('阻塞项须提供一组原始要求、失败场景和关闭条件，非阻塞项的 blockingBasis 应为空。');
    }
    if (item.blocking && !sources.some(source => source.includes(normalize(basis[0].requirement)))) {
      throw Error('阻塞项的 requirement 必须引用原始需求、用户补充或已答决策中的原话。');
    }
    if (item.kind === 'suggestion' && item.blocking) throw Error('可选建议不得阻塞；有证据的验收缺陷应归为 defect 或 test。');
  }
  const blockers = report.findings.filter(item => item.blocking);
  if (report.status === 'passed' && blockers.length) throw Error('Passed review conflicts with its findings');
  if (blockers.some(item => item.kind !== 'environment')) return 'changes-requested';
  if (blockers.length) return 'blocked';
  if (report.status === 'changes-requested') {
    if (report.findings.length && report.findings.every(item => item.kind === 'suggestion')) return 'passed';
    throw Error('要求修改计划时须给出有验收依据的阻塞项。');
  }
  return report.status;
}

export function repeatedPlanDisputes(previous, current, dispositions) {
  const rejectedIds = new Set(dispositions.filter(row => row.sourceArtifact === previous.artifact &&
    row.decision === 'rejected').map(row => row.id));
  const normalize = value => value.trim().replace(/\s+/gu, ' ');
  return current.findings.filter(item => item.blocking && item.kind !== 'environment' &&
    previous.findings.some(old => old.blocking && rejectedIds.has(old.id) && old.blockingBasis?.[0] &&
      normalize(old.evidence) === normalize(item.evidence) &&
      normalize(old.blockingBasis[0].requirement) === normalize(item.blockingBasis[0].requirement) &&
      normalize(old.blockingBasis[0].failureScenario) === normalize(item.blockingBasis[0].failureScenario)));
}

export function assessReviewCarry(plan, contract, review, revisionKind) {
  if (!plan.contract) return { carry: false, reason: '旧计划缺少结构化交付目标，需要重新评审。' };
  const keys = new Set([...Object.keys(plan.contract), ...Object.keys(contract)]);
  const changed = [...keys].filter(key => JSON.stringify(plan.contract[key]) !== JSON.stringify(contract[key]));
  if (changed.length) return { carry: false, reason: '交付目标已变更（' + changed.join('、') + '），需要重新评审。' };
  if (review.status !== 'passed' || review.findings.some(finding => finding.blocking)) {
    return { carry: false, reason: '来源评审仍有阻塞或要求修改，需要重新评审核实处置结果。' };
  }
  const reason = revisionKind === 'wording'
    ? '措辞修订保留相同的交付目标，沿用来源评审。'
    : '交付目标未变，沿用来源评审。评审证据来自原计划，新版方案细节见修订正文。';
  return { carry: true, reason };
}
