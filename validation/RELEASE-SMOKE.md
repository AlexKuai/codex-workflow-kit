# 分发、升级与终端验收

2026-12-09 在 Windows x64、Node.js 22.22.0、Git 2.45.1.windows.1 上验收。已登录的本机 Codex App Server 在安装副本的 `doctor` 中报告 0.175.0。此次安装源包含 16 个技能入口，清单校验 49 个分发文件。

## 安装与升级

在仓库根目录运行 `node validation/release-smoke.mjs a6fd230` 可复验。参数是升级前的本地 Git 提交。脚本将旧提交中的真实 Kit 与当前工作树分别复制到带空格和中文的临时目录中，只输出环境和结果。[验收脚本](release-smoke.mjs)

| 目标项目 | 全新安装 | 从上一发行包覆盖升级 |
| --- | --- | --- |
| 普通文件夹，已有项目自有技能 | 通过 | 通过 |
| 已初始化的 Git 项目，已有项目自有技能 | 通过 | 通过 |

四组均通过原生 CLI 诊断。新装用当前包创建任务，升级用例先用旧包创建两个任务，再覆盖技能。安装后逐字节比对了项目自有技能和第一份已发布计划。恢复第二个任务后，草稿 ID 和正文匹配，已选的「中文」与尚待回答的格式问题都能取回。补答并保存后，任务列表、切换和计划版本可查。另在每个副本中损坏一个入口，`doctor` 精确指出 `kit-status/SKILL.md`，重新合并复制后诊断通过。

升级时将整个 `.agents/skills/` 合并复制到目标项目，保留项目自有技能和 `.codex-workflow/`。旧脚本可以继续读取完整 JSON。技能默认使用 `--compact`，需要原文时按详情索引读取。工作区快照覆盖技能文件，已过期的评审需要重新取证。

## 原生技能调用与浏览器

- 在中文路径的新安装副本中，使用真实只读 `codex exec` 发出 `$kit-review-help`。命令事件记录了 `node .agents/skills/kit/scripts/kit.mjs review-help --compact`，退出码为 0。最终答复准确列出 `$kit-review-plan [关注点]` 和 `$kit-review-result [关注点或验证要求]`。原生 TUI 补全、选择会话和键盘交互的证据见[此前的终端实测](V2-TERMINAL-SMOKE.md)。
- 根据成果评审的条件链接读取浏览器规则。用 Playwright MCP 在 `http://127.0.0.1:6830/` 打开临时页面「发布验收清单」。初始复选框未勾选，状态为「待核对」。点击「已核对安装包」后，快照显示已勾选且状态为「记录已保存」。同一标签页重新打开该 URL，状态仍保留。使用了 `browser_navigate`、`browser_snapshot`、`browser_click`。页面 SHA-256 为 `b132a87cfa5bc9b6d0171c77dc47c1bc8b41ec68e74e2e88466fd7b5fc179415`。首次加载时示例站点的 favicon 返回 404。

独立 CLI 实现、权限审批及真实网页缺陷修复的记录来自之前批次。[独立 CLI 实测](RUN-RECOVERY-SMOKE.md) · [浏览器缺陷修复与复测](BROWSER-SMOKE.md)

## 压力测试与读取量

本机三个离线压力场景各通过 20 次。新的手动工作流随本次 PR 进入默认分支后可在 Actions 触发。独立的常规 CI 覆盖三种操作系统及 Node.js 20、22。[压力用法与结果](STRESS.md) · [入口读取量](READING-BUDGET.md) · [长计划测量](LONG-PLAN-SMOKE.md)
