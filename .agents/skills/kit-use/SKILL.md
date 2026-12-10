---
name: kit-use
description: Codex 工作流 Kit 的 $kit-use 入口。把选定的已有任务绑定到当前主会话。
---

# $kit-use <任务ID>

按[调用协议](../kit/references/protocol.md)使用紧凑回执。

用 `use` 传 `{"id":"完整英文短名或旧 UUID"}`。缺少 ID 时运行 `list` 展示现有任务，请用户明确选择。新会话和 fork 由用户决定接手哪个任务。
