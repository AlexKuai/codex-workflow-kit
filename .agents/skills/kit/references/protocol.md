# 调用与回执

在项目根目录运行 `node .agents/skills/kit/scripts/kit.mjs <操作> --compact`。JSON 用 `--stdin` 或 `--input <UTF-8 JSON 文件>`，短文本用 `--text`。请求文件存任务目录或系统临时目录，保留用户原文。

当前会话规划、修订、实现、修复、问答；独立 CLI 评审计划、成果并验收网页。写入用默认模式。阶段回执已有 `nextStep` 时直接报告任务 ID、版本、产物、`stageModel` 和 `nextCommand`。用 `openFindings` 汇报阻塞依据与关闭条件；截断或用户要明细时，用 `findingDetail` 加 `id` 取单项证据。回执丢失用 `status --compact`。用户发起下一阶段。模型变化先用 `$kit-model` 校准。

`context --compact` 返回任务目录和产物索引。用 `{"section":"…"}` 取单项原文，`token` 取旧评审批注，`runId` 取指定运行。省略 `--compact` 获取完整回执。
