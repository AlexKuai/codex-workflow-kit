# 调用与恢复

主会话在用户项目根目录用 Node.js 启动随技能分发的脚本。调用形式为 `node .agents/skills/kn/scripts/kn.mjs <action> --stdin`，标准输入为一个 UTF-8 JSON 对象，标准输出为 JSON 回执。没有参数的动作可省略 `--stdin`。文中 `plan {requirement,slug?}` 等记法表示动作及字段，真正传给脚本时使用合法 JSON。脚本从宿主环境读取 `CODEX_THREAD_ID`。保持当前主会话身份。身份缺失时恢复可提供此身份的宿主，切勿编造 ID。

例如在 PowerShell 中查询当前任务的最新计划：

```powershell
'{"section":"plan"}' | node .agents/skills/kn/scripts/kn.mjs show --stdin
```

含中文或换行的输入使用 UTF-8 管道、JSON 序列化或 UTF-8 输入文件。不要拼接未经转义的 shell 字符串。长篇计划、草稿和评审在项目的 `.kn/input/` 中新建独立的 UTF-8 Markdown 文件（名称含任务与轮次），再提交项目相对路径。它们的内容随回执进入版本记录。转交评审者时只给本轮资料，勿让其浏览整个状态目录、作者对话或其他任务。主会话可在阶段回复附上已写入的 Markdown 文件链接。

| 场景 | 读取或保存 |
| --- | --- |
| 找任务 | `status` 看当前绑定、活动阶段及 `nextCommand`。`list` 列出全部任务。`use {"id":"任务ID"}` 切换。用户只问状态时，止于查询。 |
| 读材料 | `show {"section":"requirement"}`、`decisions`、`plan`、`delivery`、`review`。版本用数字，默认最新。读评审时用 `show {section:"review",target:"plan"|"delivery",version?}`，同一目标及版本取最近一轮。 |
| 取得票据 | `plan`、`implement`、`fix`、`review` 返回本次活动或待处理内容。用真实返回的 `ticket` 提交。工作版控以 `planVersion` / `deliveryVersion` 指定，任务切换敏感的请求可附 `taskId`。 |
| 保存 Markdown | `save-draft`、`save-plan`、`save-review` 接受 `markdownFile`。例如 `{"ticket":"实际票据","markdownFile":".kn/input/checkout-plan-1.md"}`。评审还需附结构化回执。 |
| 决定及交付 | 产品决定用 `ask` 与 `answer`。代码交付用 `save-delivery`。从助手返回的实际版本和下一条命令向用户汇报。 |

**恢复。** 每次重新进入先查状态。同一会话、同一进行中阶段沿用已有票据和原基线。计划读草稿，问答读未答卡，代码对照基线、已写文件和验证记录，评审找已绑定子代理。`needsReviewRestart:true` 表示旧票据的工作区已变化，按评审协议打开新一轮。发生保存竞争或回执丢失，先重读状态，确认是否已写入。同一票据重试时沿用原始内容。改需求、修复发现项或评审更新后的成果各自生成新版本。禁止通过手改 `.kn`、伪造旧票据或改写线程标识来接续任务。

**换主会话。** 另一会话绑定有活动阶段的任务时，`use {id}` 先返回 `requiresTakeover`、原属主、原票据、当前快照及变更文件。向用户展示任务、阶段和已写范围，确认原写入者已停止并明确同意接管后，原样回传 `use {id,takeover:true,expectedOwner,expectedTicket,expectedHash}`。若这些值已变化，重读实际状态。原写入仍活跃时继续原线程。接管后核对中断写入，已中断的独立评审使用新一轮审查和新评审者。

项目已有 Git 时按仓库约定处理用户改动。无 Git 时仍在相同根目录使用状态助手，用实际文件、差异和运行行为说明改动。对删除的文件，使用可用基线、Git 原文或删除前材料及尚存调用方确认其影响。证据不足时列明缺口。
