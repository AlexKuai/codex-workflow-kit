---
name: kit-model
description: Codex 工作流 Kit 的 $kit-model 入口。查看或校准当前主会话的模型与推理强度，供独立 CLI 原样使用。
---

# $kit-model

查看或校准当前主会话的模型与推理强度，供独立 CLI 原样使用。

读取同包的 [Kit 主技能](../kit/SKILL.md) 和 [操作协议](../kit/references/protocol.md)，按其中的 `model` 阶段处理本次输入。保留用户参数全文。完成本阶段后给出结果与下一条可选命令。
