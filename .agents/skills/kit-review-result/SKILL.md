---
name: kit-review-result
description: Codex 工作流 Kit 的 $kit-review-result 入口。由独立 Codex CLI 逐文件评审交付并接续未读项，涉及网页时用 Playwright MCP 验证。
---

# $kit-review-result [关注点或验证要求]

按[调用协议](../kit/references/protocol.md)使用紧凑回执。

运行 `review-result --compact` 并传关注点原文。在同一次工具调用内用 60 秒窗口等待原句柄，完成或需交互即返回。已授权的写入型检查按[副本验证](../kit/references/named-checks.md "checks")取证。网页验收传 `browserRequired:true`，需要服务时先启动并给出 URL。由独立线程读取[成果评审](../kit/references/review-result.md "reviewer")、调用浏览器并提交结论。按回执报告。
