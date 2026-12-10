export function action(kind, command, label, outcome, condition) {
  return { kind, command, label, ...(condition && { condition }), outcome };
}

export function formatNextMessage(actions) {
  return actions.map(({ command, label, condition, outcome }, index) => {
    const prefix = index === 0 ? '建议下一步' : '备选';
    const how = command ? '，输入 ' + command : '，无需命令';
    return prefix + '：' + label + how + '。' + (condition ? '适用条件：' + condition + '。' : '') + outcome + '。';
  }).join('\n');
}
