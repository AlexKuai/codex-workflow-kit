---
name: kit-fix
description: Codex 工作流 Kit 的 $kit-fix 入口。由当前会话修复当前成果评审中指定的问题。省略参数时修复全部已确认的范围内缺陷。
---

# $kit-fix [问题编号或修改重点]

按[调用协议](../kit/references/protocol.md)使用紧凑回执。

按编号传 `ids`；已批准的范围内建议还须传当前报告的 `reviewToken`。有文字重点时从 `context --compact` 的 `result-findings` 分页核对编号，传 `focus` 原文和报告 token。范围不清时用[问题卡片](../kit/references/questions.md "questions")澄清。省略参数时修复已确认缺陷。运行 `fix` 打开写入记录，再按[主会话写入](../kit/references/host-write.md)修改，完成后提示 $kit-review-result 复核。
