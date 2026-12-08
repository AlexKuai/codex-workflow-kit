---
name: kit-list
description: Codex 工作流 Kit 的 $kit-list 入口。按最近活动列出任务、完整 ID、当前会话绑定和下一步。
---

# $kit-list

按最近活动列出任务、完整 ID、当前会话绑定和下一步。

读取同包的 [Kit 主技能](../kit/SKILL.md) 和 [操作协议](../kit/references/protocol.md)，按其中的 `list` 阶段处理本次输入。保留用户参数全文。完成本阶段后给出结果与下一条可选命令。
