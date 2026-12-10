---
name: kit-review-plan
description: Codex 工作流 Kit 的 $kit-review-plan 入口。由新的独立 Codex CLI 线程只读评审当前计划，解答待决问题后保存意见。
---

# $kit-review-plan [关注点]

按[调用协议](../kit/references/protocol.md)使用紧凑回执。

按[独立 CLI](../kit/references/child.md)运行 `review-plan`，用 `focus` 传用户原话。按用户意图传 `reviewScope:"full"`（完整评审，可加重点）或 `"partial"`（明确只查子集）。局部报告在 `unreviewed` 列出未审范围，完整实施前重审。有 `pending` 或 `scopeQuestion` 就按[问答](../kit/references/questions.md "questions")重开原卡并保存回答。遇 `requires-fresh-review` 展示运行 ID 和原因。恢复成功时报告入库结论及重评命令。用户要求重新独立评审时，用 `--text 重新独立评审` 派发；有原回执也可沿用其 `reviewScope`、`focus`，传 `freshReview:true` 和返回的 `freshReviewRunId`。向用户逐项给出编号、失败情形和具体关闭条件，报告链接直接用 `artifactPath`。
