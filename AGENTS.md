# 本仓库的开发与交付

这些约定适用于维护 `codex-workflow-kit` 仓库。分发给其他项目的技能位于 `.agents/skills/`。

1. 每轮独立实现开始前，先获取最新的 `origin/main`，从该提交新建主题分支，再编辑文件。已有 PR 的评审修改和 CI 修复继续提交到该 PR 的分支。
2. 推送前运行 `node validation/manifest.mjs`、完整的 `node --test validation/*.test.mjs` 和 `git diff --check`。涉及浏览器交互的变更，用 Playwright MCP 验证实际场景，并记录结果。Node.js 20 下使用 Bash 展开测试文件通配符。
3. 验证通过后推送主题分支，向 `main` 创建中文 Pull Request。说明改动、验证结果及适用的升级注意事项。
4. 跟进最新提交的 GitHub Actions 检查。检查失败时查看日志，在同一分支修复并重新验证。六项 CI 全部通过后交付 PR 链接和结果，保持 PR 打开，交由维护者在 GitHub 手动合并。

## 分支、提交和 PR 的写法

- 分支名用小写英文单词和连字符概括主要改动，例如 `fix-interrupted-run-recovery`。
- 提交信息和 PR 标题用中文写明实际改动，例如「修复中断恢复时重复派发任务的问题」。
- PR 正文和评论按上下文说明改了什么、解决了什么问题，以及如何验证。例如「恢复时先核对子线程记录。已测试回执丢失和工作区变化两种情况。」

推送前检查分支名和提交信息，创建或更新 PR 时检查标题、正文和评论。这些名称和说明都省略 Kit 版本号。
