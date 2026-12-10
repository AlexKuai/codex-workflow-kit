// This catalog drives terminal help, the README command table and the sibling
// skills that Codex discovers. The sibling skills contain no workflow logic.
export const commands = [
  ['help', '', '显示本项目的命令、当前绑定任务和建议的下一步。'],
  ['new', '<需求描述>', '根据完整需求命名并创建任务，绑定到当前会话，开始规划与问答。'],
  ['plan', '[补充需求或讨论内容]', '在当前任务补充需求或换方案。已有交付待核对时，可先评审或明确继续规划。'],
  ['review-plan', '[关注点]', '由新的独立 Codex CLI 线程只读评审当前计划，解答待决问题后保存意见。'],
  ['revise-plan', '[修改重点]', '由当前会话根据计划评审修订计划。修改任务受阻且文件无变化时，可依据执行报告修订。'],
  ['implement', '', '由专用写入线程实施当前计划。缺少有效评审时可先评审或明确跳过本次评审。'],
  ['review-result', '[关注点或验证要求]', '由主会话逐文件评审交付并接续未读项，涉及网页时用 Playwright MCP 验证。'],
  [
    'fix',
    '[问题编号或修改重点]',
    '由写入线程修复当前成果评审中指定的问题，优先复用原实现线程。省略参数时修复全部已确认的范围内缺陷。',
  ],
  ['status', '', '查看主会话与任务绑定、阶段、实际模型、执行报告和待处理事项。'],
  ['list', '', '按最近活动列出任务、完整 ID、当前会话绑定和下一步。'],
  ['use', '<任务ID>', '把选定的已有任务绑定到当前主会话。'],
  ['resume', '', '接续当前任务的草稿、问答或中断记录，核对已经开始的写入。'],
  ['doctor', '', '检查技能完整性、CLI 路径和版本、登录类型、模型、MCP、快照规则及 Git 状态。'],
  ['unlock', '', '核实锁持有者已经退出后，清理当前任务遗留的锁。'],
  ['review-help', '', '查看计划评审和成果评审的参数、分工及使用时机。'],
  ['model', '', '查看或校准当前主会话的模型与推理强度，供独立 CLI 原样使用。'],
].map(([name, args, description]) => ({
  name,
  command: name === 'help' ? '$kit' : '$kit-' + name,
  args,
  description,
}));

export function actionName(input = 'help') {
  const name = input === '$kit' ? 'help' : input.replace(/^\$?kit-/, '');
  if (name === 'review') return 'review-result';
  if (name === 'unlock') return 'recover-lock';
  return name;
}
