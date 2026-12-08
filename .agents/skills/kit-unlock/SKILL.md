---
name: kit-unlock
description: Codex 工作流 Kit 的 $kit-unlock 入口。核实锁持有者已经退出后，清理当前任务遗留的锁。
---

# $kit-unlock

核实锁持有者已经退出后，清理当前任务遗留的锁。

读取同包的 [Kit 主技能](../kit/SKILL.md) 和 [操作协议](../kit/references/protocol.md)，按其中的 `unlock` 阶段处理本次输入。保留用户参数全文。完成本阶段后给出结果与下一条可选命令。
