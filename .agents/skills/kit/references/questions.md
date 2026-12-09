# 决策与问答

只有会改变目标、范围、验收或授权的分歧才提问。需求与范围问题先用 runner 保存。规划前的评审选择使用 `plan` 已返回的 `choiceKey` 直接提问。调用主终端的原生问题卡片，附 2–3 个有意义的选项和取舍。工具未提供或确实无法渲染时，在聊天中给出同样的编号选项并等待。收到的每个答案立即按持久化 ID 保存，支持自填与部分回答。权限请求由 Codex 权限系统处理。

有分歧时运行 `ask`，例如 `{"questions":[{"id":"audience","question":"谁会看报告？","options":["内部团队","外部客户"]}]}`。无草稿的模型或实施决策还需传发起阶段 `phase`（model / review-plan / implement / fix）。返回的 UUID 用于 `answer {"answers":[{"id":"返回的 UUID","answer":"外部客户"}]}`。子 CLI 的问题已由 runner 保存，直接展示和回答即可。

提问时可传稳定的 `requestId` 以便重放。当组未答完时先接续原问题。选择多项时传 `answer {"answers":[{"id":"问题 UUID","answers":["选项一","选项二"]}]}`，自由文字使用 `answer` 字段。用户仅要求解释时调用 `explain-question {"id":"问题 UUID"}`，依原问题解释选项。更正仍可修改的答案用 `correct-answer`，空白或关闭卡片保留待答状态。恢复时显示已保存项及缺答项。可读问答副本导出失败时，根据返回的提醒区分已保存的答案和待导出的文件；通过 `export-questions` 重试。
