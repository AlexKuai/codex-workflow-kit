---
name: kit-plan
description: Codex 工作流 Kit 的 $kit-plan 入口。在当前任务补充需求或换方案。已有交付待核对时，可先评审或明确继续规划。
---

# $kit-plan [补充需求或讨论内容]

按[调用协议](../kit/references/protocol.md)使用紧凑回执。

调用 `plan`，将补充原文传入 `focus`，无补充时可直接继续。返回 `requiresReviewChoice` 时读取[重新规划前的选择](../kit/references/plan-choice.md "review-choice")，保留本次 `choiceKey`。取得草稿后按[规划和修订](../kit/references/planning.md)保存本次方案。
