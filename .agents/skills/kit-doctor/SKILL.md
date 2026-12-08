---
name: kit-doctor
description: Codex 工作流 Kit 的 $kit-doctor 入口。检查技能完整性、CLI 路径和版本、登录类型、模型、MCP、快照规则及 Git 状态。
---

# $kit-doctor

检查技能完整性、CLI 路径和版本、登录类型、模型、MCP、快照规则及 Git 状态。

读取同包的 [Kit 主技能](../kit/SKILL.md) 和 [操作协议](../kit/references/protocol.md)，按其中的 `doctor` 阶段处理本次输入。保留用户参数全文。完成本阶段后给出结果与下一条可选命令。
