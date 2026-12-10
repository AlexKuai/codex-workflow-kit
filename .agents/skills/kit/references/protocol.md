# 调用与回执

在项目根目录运行 `node .agents/skills/kit/scripts/kit.mjs <操作> --compact`。用 `--stdin` 或 `--input <UTF-8 JSON 文件>` 传 JSON，`--text` 传短文本。请求文件存任务或临时目录，保留用户原文。

主会话规划、修订、问答、评审成果并验收网页。独立只读线程审计划，专用写入线程实施、修复。报告任务 ID、版本、产物和 `stageModel`。面向用户完整原样展示回执的 `nextMessage`，保留 `nextActions` 的顺序、命令及条件。普通回复补充后也按最新回执展示。回执丢失取 `status --compact`，下一阶段由用户发起。按 `openFindings` 报阻塞依据和关闭条件，需明细用 `findingDetail` 加 `id`。模型变化用 `$kit-model` 校准。

`context --compact` 返回任务目录和产物索引。用 `{"section":"…"}` 取单项原文，`token` 取旧评审批注，`runId` 取指定运行。省略 `--compact` 获取完整回执。
