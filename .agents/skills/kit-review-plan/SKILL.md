---
name: kit-review-plan
description: Codex 工作流 Kit 的 $kit-review-plan 入口。由独立 Codex CLI 只读评审当前计划，解答待决问题后保存意见。
---

# $kit-review-plan [关注点]

由独立 Codex CLI 只读评审当前计划，解答待决问题后保存意见。

读取同包的 [Kit 主技能](../kit/SKILL.md) 和 [操作协议](../kit/references/protocol.md)，按其中的 `review-plan` 阶段处理本次输入。保留用户参数全文。完成本阶段后给出结果与下一条可选命令。
