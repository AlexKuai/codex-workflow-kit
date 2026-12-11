# KN 仓库维护指南

本指南用于维护 `codex-workflow-kit`。目标项目按 README 复制技能目录，继续使用自己的仓库维护约定。

## 工作流与分发

- KN 服务于代码任务。主会话负责规划、修订计划、实现和修复。每轮正式计划评审或代码评审都派发新的 Codex 原生子 Agent，以独立上下文核查需求和证据。涉及用户可观察的网页行为时，用 Playwright MCP 实测。若由主会话代为操作，将观察结果交回评审员判断。
- 五个技能作为一套分发。将 `.agents/skills/` 下的 `kn`、`kn-plan`、`kn-review`、`kn-implement` 和 `kn-fix` 一起复制，保留相对位置。
- 根目录 `LICENSE` 是 MIT 许可证的维护源。更新时同步复制到 `.agents/skills/kn/LICENSE`。上游设计参考及固定提交记录在 `.agents/skills/kn/references/sources.md`。

## 验证与交付

1. 每轮独立实现开始前，获取仓库当前默认分支（现为 `main`）的最新远端提交，从该提交新建主题分支，再编辑文件。已有 PR 的后续修订和 CI 修复继续在该 PR 分支提交。
2. 修改分发文件后，先运行 `node validation/manifest.mjs --write` 更新清单。推送前运行 `node validation/manifest.mjs`、完整的 `node --test validation/*.test.mjs` 和 `git diff --check`。Node.js 20 下使用 Bash 展开测试文件通配符。改动涉及浏览器交互时，用 Playwright MCP 验证实际场景并记录结果。
3. 验证通过后推送主题分支，向仓库当前默认分支创建中文 Pull Request。说明改动、验证结果及适用的升级注意事项。将来更改默认分支名称时，同步调整 GitHub Actions 中显式指定的目标分支。
4. 跟进最新提交的 GitHub Actions 检查。检查失败时查看日志，在同一分支修复并重新验证。Windows、Ubuntu 和 macOS 上的 Node.js 20、22 六项 CI 全部通过后，交付 PR 链接和结果，由维护者在 GitHub 手动合并。

## 分支、提交和 PR 的写法

- 分支名用小写英文单词和连字符概括主要改动，例如 `fix-interrupted-run-recovery`。
- 提交信息和 PR 标题用中文写明实际改动，例如「修复中断恢复时重复派发任务的问题」。
- PR 正文和评论按上下文说明改了什么、解决了什么问题，以及如何验证。例如「恢复时先核对子线程记录。已测试回执丢失和工作区变化两种情况。」

推送前检查分支名和提交信息，创建或更新 PR 时检查标题、正文和评论。这些名称和说明都省略 Kit 版本号。
