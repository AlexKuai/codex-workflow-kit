---
name: kit-implement
description: Codex 工作流 Kit 的 $kit-implement 入口。授权独立 CLI 执行当前计划。缺少有效评审时可先评审或明确跳过本次评审。
---

# $kit-implement

按[调用协议](../kit/references/protocol.md)使用紧凑回执。

本条命令授权独立 CLI 实施，主会话负责调度和核对回执。按[独立 CLI](../kit/references/child.md)运行 `implement`。仅缺当前有效评审时，用[问题卡片](../kit/references/questions.md "questions")让用户选择先评审或本次跳过。先评审则运行 `review-plan` 并停下，明确跳过才传 `skipReview:true`。有未解决的阻塞意见时先修订，即使计划重写也应跟踪原意见。用户明确要求重试同版失败交付时，从当前 delivery 读取 `id`，传 `retryDeliveryId`。仅已归档、确认失败且前后和当前快照一致、尚未经成果评审的实现可重试。新增范围回到规划。
