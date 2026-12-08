---
name: kit-implement
description: Codex 工作流 Kit 的 $kit-implement 入口。授权独立 CLI 执行当前计划。缺少有效评审时可先评审或明确跳过本次评审。
---

# $kit-implement

授权独立 CLI 执行当前计划。缺少有效评审时可先评审或明确跳过本次评审。

读取同包的 [Kit 主技能](../kit/SKILL.md) 和 [操作协议](../kit/references/protocol.md)，按其中的 `implement` 阶段处理本次输入。保留用户参数全文。完成本阶段后给出结果与下一条可选命令。
