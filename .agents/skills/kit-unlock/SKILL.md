---
name: kit-unlock
description: Codex 工作流 Kit 的 $kit-unlock 入口。核实锁持有者已经退出后，清理当前任务遗留的锁。
---

# $kit-unlock

按[调用协议](../kit/references/protocol.md)使用紧凑回执。

运行 `recover-lock`，由 runner 核对锁持有者所在主机和进程。报告已清理的锁，或原样说明仍在运行、无法核实的原因。
