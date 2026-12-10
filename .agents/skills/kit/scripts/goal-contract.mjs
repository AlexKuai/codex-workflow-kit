import { planCopyChecks } from './copy-requirements.mjs';

const kinds = new Set(['investigate', 'modify', 'investigate-and-modify']);

function textList(value, name, required = false) {
  if (!Array.isArray(value) || (required && value.length === 0) ||
      value.some(item => typeof item !== 'string' || !item.trim())) {
    throw Error('任务目标 ' + name + ' 需要' + (required ? '至少一项' : '') + '有效文本');
  }
  return [...value];
}

export function validateContract(contract) {
  if (!contract || !kinds.has(contract.kind)) throw Error('请在 $kit-plan 中保存明确的任务目标 contract 和任务类型');
  const keys = ['kind', 'deliverables', 'allowedChanges', 'excludedChanges', 'acceptanceCriteria', 'requiredCopyChecks'];
  if (Object.keys(contract).some(key => !keys.includes(key))) throw Error('交付目标包含未知字段，请核对授权范围');
  const { kind, deliverables } = contract;
  if (!Array.isArray(deliverables) || !deliverables.length) throw Error('任务目标至少需要一个交付项');
  const ids = new Set();
  const items = deliverables.map(item => {
    if (typeof item?.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/u.test(item.id) || ids.has(item.id)) {
      throw Error('交付项 ID 必须有效且唯一');
    }
    if (Object.keys(item).some(key => key !== 'id' && key !== 'description')) throw Error('交付项包含未知字段');
    if (typeof item.description !== 'string' || !item.description.trim()) throw Error('交付项缺少具体描述');
    ids.add(item.id);
    return { id: item.id, description: item.description };
  });
  const allowedChanges = textList(contract.allowedChanges, 'allowedChanges', kind !== 'investigate');
  if (kind === 'investigate' && allowedChanges.length) throw Error('调查报告任务的 allowedChanges 必须为空');
  const checks = Object.hasOwn(contract, 'requiredCopyChecks') ? planCopyChecks(contract.requiredCopyChecks) : [];
  return { kind, deliverables: items, allowedChanges,
    excludedChanges: textList(contract.excludedChanges, 'excludedChanges'),
    acceptanceCriteria: textList(contract.acceptanceCriteria, 'acceptanceCriteria', true),
    ...(checks.length && { requiredCopyChecks: checks }) };
}

export function renderPlan(contract, body) {
  const list = items => items.map(item => '- ' + item);
  return ['# 任务目标', '', '任务类型：' + contract.kind, '', '## 交付项', '',
    ...list(contract.deliverables.map(item => item.id + ' — ' + item.description)),
    '', '## 允许修改', '', ...list(contract.allowedChanges.length ? contract.allowedChanges : ['仅提交调查报告，项目文件保持只读。']),
    '', '## 排除范围', '', ...list(contract.excludedChanges.length ? contract.excludedChanges : ['无额外排除项。']),
    '', '## 验收要求', '', ...list(contract.acceptanceCriteria),
    ...(contract.requiredCopyChecks?.length ? ['', '## 必须在副本上验证', '',
      ...list(contract.requiredCopyChecks.map(item => item.id + ' · ' + item.requirement))] : []),
    '', '---', '', body].join('\n');
}
