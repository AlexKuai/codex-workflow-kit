---
name: kit-revise-plan
description: Codex 工作流 Kit 的 $kit-revise-plan 入口。由当前会话根据计划评审修订计划。修改任务受阻且文件无变化时，可依据执行报告修订。
---

# $kit-revise-plan [修改重点]

由当前会话根据计划评审修订计划。修改任务受阻且文件无变化时，可依据执行报告修订。

读取同包的 [Kit 主技能](../kit/SKILL.md) 和 [操作协议](../kit/references/protocol.md)，按其中的 `revise-plan` 阶段处理本次输入。保留用户参数全文。完成本阶段后给出结果与下一条可选命令。
