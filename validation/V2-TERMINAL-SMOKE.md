# 终端补全、会话恢复与任务绑定实测

2026-12-08 在 Windows 的临时非 Git 项目中复制完整的 `.agents/skills`，使用 `codex-cli 0.174.0` 的交互终端。此记录覆盖原生 Codex 会话、Kit 的会话绑定，以及模型实际执行的两个技能。

## 原生恢复、切换与分叉

在同一个项目里创建 Orchid（A）和 Maple（B）。原会话先创建 A，再创建 B，最后明确选回 A。用 TUI 的 `!` shell 运行 Kit CLI 的 `new`、`use`、`status` 和 `resume`，读取命令执行时的 `CODEX_THREAD_ID` 和返回的任务 ID。测试用的临时脚本负责传入 JSON 和打印响应，绑定由 Kit 创建。

| 原生终端操作 | 重新执行 Kit 命令后的观察 |
| --- | --- |
| 原会话按 A、B、选回 A 的顺序操作，再退出 | `status` 显示 Orchid。终端输出了可用于恢复的完整会话 ID。 |
| 在同一目录执行 `codex resume <原主会话ID>` | `resume` 返回与退出前相同的主会话 ID 和 Orchid 的任务 ID。 |
| 在终端输入 `/new` | 新会话的 `status` 返回 `task: null`，同时列出 Orchid 和 Maple。明确选择 Maple 后才绑定 B。 |
| 从已选 B 的新会话输入 `/resume` | 原生选择器显示 `Resume a previous session`。按原测试会话名查找并回车，随后 `status` 返回原会话 ID 和 Orchid。 |
| 在恢复的原会话输入 `/fork` | 终端提示 `Fork created. You can continue here.`。新分叉的 `status` 返回 `task: null`，同时列出 A、B。 |

Codex 恢复重显历史后，每次判断均使用新发出的 Kit 查询。

## 补全与参数

- **补全展示。** 输入 `$kit-` 后终端列出带 `[Skill]` 标识的候选项，首屏可见 `kit-doctor`、`kit-fix`、`kit-new`、`kit-plan` 等。继续输入 `$kit-review-res` 可缩小至 `kit-review-result`，按回车插入 `$kit-review-result`。在后面追加可选验证要求后清空输入框，此步只验证编辑和补全。
- **必选任务 ID。** 在尚未绑定的分叉里，从补全选择并发送 `$kit-use`，模型读取技能并询问选哪个任务，给出 Orchid 和 Maple。随后在普通聊天里发送 Maple 的完整 ID，模型通过 Kit 绑定 B。下一个规划操作也确实写在 B 下。
- **可选规划补充。** 从补全选择 `$kit-plan`，追加 `Add a short English title and a two-sentence body for a general museum audience. Plan only, save it and stop.` 后提交。模型保存 B 的 `plan-v1.md`。文件包含上述补充要求，状态中 `plan.version = 1`、`run = null`、`delivery = null`。工作区仍是两项任务，A 保留规划草稿。

终端通过 `/quit` 正常退出。以上测试使用原生 TUI、复制到项目的技能，以及测试项目的真实磁盘状态。

## 规划选择卡片按需重开

2026-12-09，Windows、Codex CLI 0.175.0、Default 模式。在临时普通项目中保存一个有两个选项的海报布局问题。新会话用 `$kit-use` 绑定任务，再用 `$kit-resume` 接续。

| 终端操作 | 观察结果 |
| --- | --- |
| 启用 `default_mode_request_user_input`，让原生选择卡片闲置约两分钟 | 终端回到对话并给出原选项编号及重开提示。磁盘中问题数为 1，答案为空，回答历史为 0。 |
| 在同一会话输入“继续” | 重开原生卡片，题目相同，选项仍依次为 Timeline 和 Journal plate。用方向键选中第二项并提交。任务、草稿、问题 ID 均与首次提问一致，记录的答案为 Journal plate，历史恰有 1 条。 |
| 在另一份待答副本中禁用同步问题卡片并恢复任务 | 终端展示编号选项。输入 `2` 后，原问题记录 Journal plate，历史恰有 1 条，待答项清零。 |
