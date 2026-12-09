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

export function assessReviewCarry(plan, contract, review, revisionKind) {
  if (!plan.contract) return { carry: false, reason: '旧计划缺少结构化交付目标，需要重新评审。' };
  const changed = Object.keys(contract).filter(key => JSON.stringify(plan.contract[key]) !== JSON.stringify(contract[key]));
  if (changed.length) return { carry: false, reason: '交付目标已变更（' + changed.join('、') + '），需要重新评审。' };
  if (review.status !== 'passed' || review.findings.some(finding => finding.blocking)) {
    return { carry: false, reason: '来源评审仍有阻塞或要求修改，需要重新评审核实处置结果。' };
  }
  const reason = revisionKind === 'wording'
    ? '措辞修订保留相同的交付目标，沿用来源评审。'
    : '交付目标未变，沿用来源评审。评审证据来自原计划，新版方案细节见修订正文。';
  return { carry: true, reason };
}
