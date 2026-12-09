# 主会话实现和修复

取得 `implement` 或 `fix` 的 runId 后，在当前会话按保存的计划、交付范围和选定问题编号修改文件，执行验收与项目命名检查。代码任务按[工程维度](engineering.md "code")落实已确认的设计要点。

同一写入在中断后用 `resume` 核对起始快照、已改文件及剩余工作，再继续。完成、部分完成或受阻时都提交实际结果，保留同一 runId。调用 `finish-write` 传 `{runId,report:{outcome,markdown,deliverables,verification,unfinished,namedChecks}}`。outcome 用 completed、partial 或 blocked。deliverables 逐项包含计划交付 id、status 和 evidence，verification 填 description、status、evidence，unfinished 列出剩余事项。命名检查包含命令、退出码和依据。报告当前会话实际做过的修改和验证。
