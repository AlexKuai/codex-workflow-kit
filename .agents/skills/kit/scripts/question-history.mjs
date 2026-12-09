const answerText = value => Array.isArray(value) ? value.map(v => '  - ' + v).join('\n') : value;

export function renderQuestionHistory(state) {
  const lines = ['# 任务问答记录', '', '任务 ' + state.id];
  for (const q of state.questions) {
    lines.push('', '## ' + (q.prompt ?? q.key ?? q.id), '', '问题 ID ' + q.id,
      '阶段 ' + (q.phase ?? '未记录'), '状态 ' + (q.closed ? '已关闭' : q.submittedAt ? '已提交' :
        q.answer == null ? '待回答' : '已回答'));
    if (q.createdAt) lines.push('提问时间 ' + q.createdAt);
    if (q.runId) lines.push('运行 ID ' + q.runId);
    if (q.reviewToken) lines.push('评审票据 ' + q.reviewToken);
    if (q.groupId) lines.push('问题组 ' + q.groupId);
    if (q.context) lines.push('', '背景', '', q.context);
    if (q.explanation) lines.push('', '说明', '', q.explanation);
    if (q.options?.length) {
      lines.push('', '选项', '', ...q.options.map(o => '- ' + (typeof o === 'string' ? o :
        [o.label, o.description].filter(Boolean).join(' — '))));
    }
    if (q.answer != null) lines.push('', '当前回答', '', answerText(q.answer));
    for (const item of q.history ?? []) {
      lines.push('', item.at + (item.previous == null ? ' 首次回答' : ' 更正回答'), '', answerText(item.answer));
    }
    if (q.closedReason) lines.push('', '关闭原因 ' + q.closedReason);
  }
  return lines.join('\n') + '\n';
}
