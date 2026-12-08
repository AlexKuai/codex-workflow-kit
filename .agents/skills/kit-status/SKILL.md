---
name: kit-status
description: Codex 工作流 Kit 的 $kit-status 入口。查看主会话与任务绑定、阶段、实际模型、执行报告和待处理事项。
---

# $kit-status

查看主会话与任务绑定、阶段、实际模型、执行报告和待处理事项。

读取同包的 [Kit 主技能](../kit/SKILL.md) 和 [操作协议](../kit/references/protocol.md)，按其中的 `status` 阶段处理本次输入。保留用户参数全文。完成本阶段后给出结果与下一条可选命令。
