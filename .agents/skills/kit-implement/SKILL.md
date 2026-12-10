---
name: kit-implement
description: Codex 工作流 Kit 的 $kit-implement 入口。由专用写入线程实施当前计划。缺少有效评审时可先评审或明确跳过本次评审。
---

# $kit-implement

按[调用协议](../kit/references/protocol.md)使用紧凑回执。

按[独立 CLI](../kit/references/child.md)派发 `implement`。仅缺有效计划评审时，用[问题卡片](../kit/references/questions.md "questions")选择先评审或本次跳过。用户明确跳过才传 `skipReview:true`。有阻塞意见先修订。报告子线程的实际交付和待办。
