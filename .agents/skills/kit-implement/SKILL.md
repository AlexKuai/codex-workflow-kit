---
name: kit-implement
description: Codex 工作流 Kit 的 $kit-implement 入口。由当前会话执行当前计划。缺少有效评审时可先评审或明确跳过本次评审。
---

# $kit-implement

按[调用协议](../kit/references/protocol.md)使用紧凑回执。

运行 `implement` 建立写入前快照。仅缺有效计划评审时，用[问题卡片](../kit/references/questions.md "questions")选择先评审或本次跳过；用户明确跳过才传 `skipReview:true`。取得回执后，按[主会话写入](../kit/references/host-write.md)实施和归档。有阻塞意见先修订。
