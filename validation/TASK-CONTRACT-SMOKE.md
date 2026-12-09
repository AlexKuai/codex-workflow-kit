# 非 Git 项目的只读调查实测

2026-12-09 01:39–01:41 UTC，在 Windows 临时目录安装本仓库的 `.agents/skills` 副本。项目与测试脚本分开存放。使用 Node.js 22.22.0 和 Codex CLI 0.174.0，经公开命令完成以下流程。

| 阶段 | 实际结果 |
| --- | --- |
| 新建并保存计划 | 任务要求读取 `measurement.json`，报告 `birch` 站的 `rain_mm` 原值和出处。保存 `investigate` 类型、交付项 D1、空的 `allowedChanges` 和对应验收条件。 |
| 独立计划评审 | 真实 CLI 将读取来源、识别站点、报告精确值和只读限制四项要求对应到 D1。评审为 `passed`，发现数为 0。 |
| 独立调查 | 真实 CLI 的 D1 报告引用 `measurement.json` 第 1 行，给出 `birch` 站 `rain_mm = 17`。回执为 `completed`，交付状态为 `needs-review`。计划评审和调查两个子线程均记录实际模型 `gpt-6.2-astra`、推理强度 `high`、审批策略 `never`。 |
| 主会话成果评审 | 重新读取样本 JSON 和宿主保存的报告，核对站点、字段和数值。执行前后项目快照相同，`changesDetected` 为 `false`，目标偏差提示为空。评审草稿的变更文件和快照问题均为 0，保存独立检查后结论为 `passed`。 |

本次执行前后的项目快照 SHA-256 均为 `382397d444699bafc1b0fd2c9cbe59387ed1701cd0c22c84698ea748e48d85a9`。运行中未修改样本文件。
