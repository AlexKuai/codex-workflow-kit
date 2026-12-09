# 主会话实现和修复

按回执的计划、交付范围和选定编号修改文件并验证。代码任务核对[工程维度](engineering.md "code")。`resume` 沿用原 runId，核对起始快照与已改文件。

缺少原文时将回执的 `detail` 传给 `context --compact` 并加 `part`。用 `contract` 核对范围及验收条件，`requirement` 取需求和本轮重点。`plan-lines`、`coverage`、`checks`、`changes` 用 `start,count` 分页，起点从 1 算，每页最多 80 项。`changes` 重新扫描当前改动。`decisions`、`dispositions`、`findings` 可按 `id` 取回答、采纳记录和获准修复的原文。`plan-review` 取计划评审。

用 `finish-write` 提交 `{runId,report:{outcome,markdown,deliverables,verification,unfinished,namedChecks}}`。outcome 为 completed、partial 或 blocked。deliverables 逐项填计划交付 id、status、evidence，verification 填 description、status、evidence，unfinished 列剩余工作。命名检查填实际命令、退出码和依据。
