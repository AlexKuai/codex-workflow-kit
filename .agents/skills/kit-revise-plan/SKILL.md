---
name: kit-revise-plan
description: Codex 工作流 Kit 的 $kit-revise-plan 入口。由当前会话根据已保存的计划评审和修改重点修订计划。
---

# $kit-revise-plan [修改重点]

由当前会话根据已保存的计划评审和修改重点修订计划。

读取同包的 [Kit 主技能](../kit/SKILL.md) 和 [操作协议](../kit/references/protocol.md)，按其中的 `revise-plan` 阶段处理本次输入。保留用户参数全文。完成本阶段后给出结果与下一条可选命令。
