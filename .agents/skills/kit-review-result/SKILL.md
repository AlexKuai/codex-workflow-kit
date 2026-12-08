---
name: kit-review-result
description: Codex 工作流 Kit 的 $kit-review-result 入口。由当前会话逐文件评审交付并接续未读项，涉及网页时用 Playwright MCP 验证。
---

# $kit-review-result [关注点或验证要求]

由当前会话逐文件评审交付并接续未读项，涉及网页时用 Playwright MCP 验证。

读取同包的 [Kit 主技能](../kit/SKILL.md) 和 [操作协议](../kit/references/protocol.md)，按其中的 `review-result` 阶段处理本次输入。保留用户参数全文。完成本阶段后给出结果与下一条可选命令。
