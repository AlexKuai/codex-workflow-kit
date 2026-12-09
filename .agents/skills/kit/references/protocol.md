# 调用与回执

从项目根目录运行 `node .agents/skills/kit/scripts/kit.mjs <操作> --compact`。用 `--input <UTF-8 JSON 文件>` 或 `--stdin` 传 JSON，短关注点也可用 `--text <文本>`。用安全的文件工具把请求写入任务目录或系统临时目录，保留用户参数原文，避免改变项目指纹。省略 `--compact` 可取得完整 JSON。

主会话负责规划、修订、实现、修复和问答。独立 CLI 负责计划评审、成果评审与浏览器验收。保存状态的阶段使用默认交互模式，原生 Plan 模式可查看帮助和状态。每次完成用户指定的一阶段，保存结果后运行 `status --compact`。用用户的语言报告任务 ID、版本、产物位置和保存时的 `stageModel`，按 `nextStep` 展示结论、`nextCommand` 和适用选项。模型未知时标明未知。主会话模型变化时先用 `$kit-model` 校准。由用户发起下一阶段。

取证时先用 `context --compact` 定位任务目录和产物。按需用同一命令的 JSON 输入 `{"section":"…"}` 读取单项原文。可选 `requirement`、`contract`、`decisions`、`draft`、`planReview`、`delivery`、`resultReview`、`questions`、`reviewNotes`、`run`。传 `token` 可取旧评审批注，传 `runId` 可取指定运行记录。
