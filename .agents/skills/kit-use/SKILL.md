---
name: kit-use
description: Codex 工作流 Kit 的 $kit-use 入口。把选定的已有任务绑定到当前主会话。
---

# $kit-use <任务ID>

把选定的已有任务绑定到当前主会话。

读取同包的 [Kit 主技能](../kit/SKILL.md) 和 [操作协议](../kit/references/protocol.md)，按其中的 `use` 阶段处理本次输入。保留用户参数全文。完成本阶段后给出结果与下一条可选命令。
