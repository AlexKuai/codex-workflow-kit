---
name: kit-new
description: Codex 工作流 Kit 的 $kit-new 入口。根据完整需求命名并创建任务，绑定到当前会话，开始规划与问答。
---

# $kit-new <需求描述>

根据完整需求命名并创建任务，绑定到当前会话，开始规划与问答。

读取同包的 [Kit 主技能](../kit/SKILL.md) 和 [操作协议](../kit/references/protocol.md)，按其中的 `new` 阶段处理本次输入。保留用户参数全文。完成本阶段后给出结果与下一条可选命令。
