---
name: kit-new
description: Codex 工作流 Kit 的 $kit-new 入口。根据完整需求命名并创建任务，绑定到当前会话，开始规划与问答。
---

# $kit-new <需求描述>

按[调用协议](../kit/references/protocol.md)使用紧凑回执。

缺需求时询问。按原文拟中文标题、英文短名，调用 `new` 传 `{"requirement":"原始需求","title":"短标题","suggestedTask":"redesign-aki-slides","requestId":"本次请求的 UUID"}`。短名限小写字母、数字和连字符，最长 64 字符，避开设备名。用返回的 `id`，重试复用原 JSON。`creationReplay:true` 时核对进度，保留后选的 `boundTaskId`。新草稿从 `baseVersion:0` 开始，按[规划和修订](../kit/references/planning.md)保存初版。`$kit-new` 只表示创建任务，下一步取保存回执。
