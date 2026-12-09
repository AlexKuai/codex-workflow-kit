---
name: kit-review-result
description: Codex 工作流 Kit 的 $kit-review-result 入口。由独立 Codex CLI 逐文件评审交付并接续未读项，涉及网页时用 Playwright MCP 验证。
---

# $kit-review-result [关注点或验证要求]

按[调用协议](../kit/references/protocol.md)使用紧凑回执。

由独立线程按[成果评审](../kit/references/review-result.md)取证。主会话将关注点原文传给 `review-result`；涉及网页或明确要求浏览器时，传 `browserRequired:true`。需要启动项目服务时先启动并提供实际 URL。等待原生审批时继续轮询原运行，使用 resume 恢复评审，再展示回执。
