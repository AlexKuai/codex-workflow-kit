---
name: kit-list
description: Codex 工作流 Kit 的 $kit-list 入口。列出本项目已有任务的名称、ID 和阶段。
---

# $kit-list

列出本项目已有任务的名称、ID 和阶段。

读取同包的 [Kit 主技能](../kit/SKILL.md) 和 [操作协议](../kit/references/protocol.md)，按其中的 `list` 阶段处理本次输入。保留用户参数全文。完成本阶段后给出结果与下一条可选命令。
