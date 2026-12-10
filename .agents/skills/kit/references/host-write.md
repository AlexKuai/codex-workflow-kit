# 主会话实现和修复

按回执的计划、范围和选定编号修改并验证。代码任务核对[工程维度](engineering.md "code")。`resume` 沿用 runId 核对快照和改动。

将 `detail` 传给 `context --compact`，加 `part` 读取：`contract` 范围和验收，`requirement` 需求与重点，`plan-review` 评审。`plan-lines`、`coverage`、`checks`、`changes` 按 `start,count` 从 1 分页，每页最多 80 项，`changes` 重新扫描。`decisions`、`dispositions`、`findings` 可按 id 取原文。

`finish-write` 提交 `{runId,report:{outcome,markdown,deliverables,verification,unfinished,namedChecks}}`。outcome 为 completed、partial 或 blocked。deliverables 填 id、status、evidence，verification 填 description、status、evidence，unfinished 列余项。记录命名检查的 argv、退出码和依据。

需写文件的测试或 README 示例在报告中登记 `verificationRequests`，如 `[{"name":"重放","commands":[["node","example.mjs","write"],["node","example.mjs","read"]],"expectedOutput":[null,"10"]}]`。使用本次在项目根实际执行的精确 argv、命名配置或用户授权的命令，供评审前在副本逐步验证。
