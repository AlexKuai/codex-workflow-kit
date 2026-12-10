import { verificationSpec } from './delivery-report.mjs';

function validateRows(rows, keys) {
  if (!Array.isArray(rows) || rows.length > 16) throw Error('副本验收要求应为至多 16 项的列表。');
  const ids = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row) ||
        Object.keys(row).some(key => !keys.includes(key)) ||
        typeof row.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/u.test(row.id) || ids.has(row.id)) {
      throw Error('副本验收要求的字段和唯一 ID 必须有效。');
    }
    ids.add(row.id);
  }
}

function requirementText(text) {
  if (typeof text !== 'string' || !text.trim()) throw Error('副本验收要求缺少具体说明。');
  return text;
}

export function planCopyChecks(rows) {
  validateRows(rows, ['id', 'requirement']);
  return rows.map(({ id, requirement }) => ({ id, requirement: requirementText(requirement) }));
}

// Inputs add requirements or bind an explicit ID. Omitting a row preserves it.
export function mergeCopyChecks(current, changes) {
  if (changes === undefined) return current;
  validateRows(changes, ['id', 'requirement', 'name', 'commands', 'expectedOutput']);
  const byId = new Map(current.map(row => [row.id, row]));
  for (const row of changes) {
    const prior = byId.get(row.id);
    const requirement = Object.hasOwn(row, 'requirement') ? requirementText(row.requirement) : requirementText(prior?.requirement);
    if (prior && requirement !== prior.requirement) throw Error('已有副本验收 ID 的要求已变化，请核对 ID 和说明。');
    let spec = prior?.spec;
    if (Object.hasOwn(row, 'commands')) {
      if (!Array.isArray(row.commands) || (Object.hasOwn(row, 'expectedOutput') && !Array.isArray(row.expectedOutput))) {
        throw Error('副本验收命令和预期输出应为数组。');
      }
      spec = verificationSpec({ name: Object.hasOwn(row, 'name') ? row.name : row.id,
        commands: row.commands, expectedOutput: row.expectedOutput });
    } else if (Object.hasOwn(row, 'name') || Object.hasOwn(row, 'expectedOutput')) {
      throw Error('绑定副本验收命令时必须提供 commands。');
    }
    byId.set(row.id, { id: row.id, requirement, ...(spec && { spec }) });
  }
  if (byId.size > 16) throw Error('每次交付最多支持 16 项副本验收要求。');
  return [...byId.values()];
}
