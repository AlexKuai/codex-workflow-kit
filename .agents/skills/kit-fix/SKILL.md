---
name: kit-fix
description: Codex 工作流 Kit 的 $kit-fix 入口。由独立 CLI 修复当前成果评审中指定的问题。省略参数时修复全部已确认的范围内缺陷。
---

# $kit-fix [问题编号或修改重点]

按[调用协议](../kit/references/protocol.md)使用紧凑回执。

按[独立 CLI](../kit/references/child.md)运行 `fix`。由该子进程写入，主会话负责调度和核对回执。指定编号时传 `ids`。用户在当前报告中明确批准的范围内建议，按编号修复时还须传该报告的 `reviewToken`。有文字重点时用 `context --compact` 的 `resultReview` 取得当前报告，传 `focus` 原文、已确认的缺陷或已批准的范围内建议编号及解析时报告的 `token`（作为 `reviewToken`）。多种可能范围用[问题卡片](../kit/references/questions.md "questions")澄清，等待回答期间保留票据。票据更新后重新核对编号。无对应可修项时先补评。仅完全省略参数时修复全部已确认缺陷。修复后提示 `$kit-review-result`。
