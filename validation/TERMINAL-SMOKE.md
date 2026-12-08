# Codex 终端原生选项卡实测

2026-12-08 在 Windows 的临时项目目录启动本机 `codex-cli 0.174.0`。通过 PTY 读取真实终端画面、发送方向键和回车，在默认协作模式完成一次提问和答复。

```powershell
codex --no-daemon --no-alt-screen --approve-for-me --enable default_mode_request_user_input 'Use the native request_user_input tool exactly once. Ask which neutral label to use: Copper or Willow. Do not predict my answer. After receiving a choice, reply with exactly CHOSEN= followed by my chosen label. Do not read or modify files or call other tools.'
```

| 步骤 | 实际终端输出 |
| --- | --- |
| 等待模型提问 | `Question 1/1 (1 unanswered)`，问题为 `Which neutral label should I use?`，列出 `1. Copper`、`2. Willow`、`3. None of the above` |
| 按一次向下键 | 高亮从第一项移至 `› 2. Willow` |
| 按回车 | `Questions 1/1 answered`，随后显示 `answer: Willow` |
| 等待模型继续 | `CHOSEN=Willow` |

成功条件包括终端呈现可选择的控件，以及模型在提交后读到第二项。两项均已观察到。测试结束后使用 `/quit` 退出，进程返回 0。首次尝试受外层文件沙箱阻拦，错误为 `os error 5`；本次成功记录来自获得单次授权后启动的终端会话，功能参数仅对该进程生效。

## 复制后发现项目技能

使用同版本的 `codex app-server --stdio` 完成 `initialize` 和 `initialized` 握手，随后发送 `skills/list`，参数为 `{"cwds":["<目标项目绝对路径>"],"forceReload":true}`。分别查询 Kit 工作区，以及仅复制其 `.agents/skills` 的新临时项目。已检查临时项目没有 `.git`，其 `SKILL.md` SHA-256 与源文件一致。

| 目标 | 原生响应中的 Kit 条目 | 解析错误 |
| --- | --- | --- |
| Kit 工作区 | `name=kit`，`scope=repo`，`enabled=true`，路径位于该项目的 `.agents/skills/kit/SKILL.md` | `[]` |
| 非 Git 临时项目 | `name=kit`，`scope=repo`，`enabled=true`，路径位于临时项目的 `.agents/skills/kit/SKILL.md` | `[]` |

## 规划时用普通文本回答

另建一个空目录并复制 Kit。在默认模式启动同版本的终端，使用 `--approve-for-me --disable default_mode_request_user_input`。调用 `$kit plan` 规划一句欢迎语，要求先向用户确认交付语言（英语或法语），保存计划后停止。

1. 主持会话创建任务并持久化 `language` 问题。此时答案为空。关闭上述开关后，本机仍出现另一种终端交互，显示 `Queued follow-up inputs` 和 `shift+← to answer`。
2. 在普通聊天中明确要求此次使用纯文本编号选项，终端正文显示 `1. English` 和 `2. French`。在聊天输入框发送 `2`。主持会话识别为 French 并完成规划。
3. 直接读取临时项目的任务状态。原问题的 `answer` 为 `French`，`plan.version` 为 `1`，`plan-v1.md` 的交付物和验收标准均指定法语。任务目录仅有 `state.json` 与 `plan-v1.md`，`run`、`delivery`、`planReview` 为空。终端正常退出。

实测覆盖用户指定文本交互时的提问、作答和计划保存。当前终端同时支持其他提问界面，仅关闭该开关时自动切换到文本的行为仍取决于宿主实际提供的工具。
