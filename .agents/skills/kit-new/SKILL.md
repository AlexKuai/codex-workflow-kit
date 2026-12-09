---
name: kit-new
description: Codex 工作流 Kit 的 $kit-new 入口。根据完整需求命名并创建任务，绑定到当前会话，开始规划与问答。
---

# $kit-new <需求描述>

按[调用协议](../kit/references/protocol.md)使用紧凑回执。

缺少需求时先询问。按完整原文生成短标题，调用 `new`，传 `{"requirement":"原始需求","title":"短标题","requestId":"本次请求的 UUID"}`。重试同一请求复用原 JSON。返回 `creationReplay:true` 时核对已有进度，若 `boundTaskId` 与 `id` 不同，保留用户后来选择的绑定。新草稿从 `baseVersion:0` 开始，按[规划和修订](../kit/references/planning.md)保存初版。
