# 决策与问答

只问影响目标、范围、验收或授权的分歧。权限审批交给 Codex。规划前的评审选择沿用 `plan` 的 `choiceKey`。其余主会话问题先 `ask` 保存。有选项时用原生卡片展示原题和取舍，无选项时请用户直接作答。每个真实回答立即按问题 UUID 保存。

已保存的问题遇到空答、关闭或部分回答，保留缺答项并停下。说明「〈题目〉仍待选择。回复『继续』或用 `$kit-resume` 重开，也可回复编号」，按原顺序列出选项。仅工具明确报告超时才称超时。调用阶段或恢复入口返回 `pending` 时，本轮按原 UUID、原题和选项重开卡片。卡片不可用时展示相同编号等待。勿重复建题、自动重弹或代选。实施选先审就运行 `review-plan`，选跳过才用 `implement {"skipReview":true}`。子线程答后续等原 runId。

`ask` 示例：`{"questions":[{"id":"audience","question":"谁会看报告？","options":["内部团队","外部客户"]}]}`。可传稳定 `requestId` 重放。实现或修复中传当前 runId。无草稿决策需传原 `phase`（model / review-plan / implement / fix）。子 CLI 已存题，直接展示。

编号能唯一定位原题和选项时提交 `answer {"answers":[{"id":"问题 UUID","optionNumber":2}]}`。有歧义就重开相关待答题。明确文字用 `answer` 字段，多选用 `answers` 数组。解释用 `explain-question {"id":"问题 UUID"}`，更正用 `correct-answer`。可读副本导出失败时按提醒用 `export-questions` 重试。
