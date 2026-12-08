---
name: kit-fix
description: Codex 工作流 Kit 的 $kit-fix 入口。由独立 CLI 修复当前成果评审中指定的问题。省略参数时修复全部已确认的范围内缺陷。
---

# $kit-fix [问题编号或修改重点]

由独立 CLI 修复当前成果评审中指定的问题。省略参数时修复全部已确认的范围内缺陷。

读取同包的 [Kit 主技能](../kit/SKILL.md) 和 [操作协议](../kit/references/protocol.md)，按其中的 `fix` 阶段处理本次输入。保留用户参数全文。完成本阶段后给出结果与下一条可选命令。
