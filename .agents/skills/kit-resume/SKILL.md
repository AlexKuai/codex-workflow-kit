---
name: kit-resume
description: Codex 工作流 Kit 的 $kit-resume 入口。接续当前任务的草稿、问答或中断记录，核对已经开始的写入。
---

# $kit-resume

接续当前任务的草稿、问答或中断记录，核对已经开始的写入。

读取同包的 [Kit 主技能](../kit/SKILL.md) 和 [操作协议](../kit/references/protocol.md)，按其中的 `resume` 阶段处理本次输入。保留用户参数全文。完成本阶段后给出结果与下一条可选命令。
