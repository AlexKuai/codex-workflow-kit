# KN · Codex 代码工作流

[![离线回归](https://github.com/AlexKuai/codex-workflow-kit/actions/workflows/test.yml/badge.svg)](https://github.com/AlexKuai/codex-workflow-kit/actions/workflows/test.yml)

KN 把需求到代码交付分成两个由你手动推进的循环。主会话负责编写；每次正式评审由新的 Codex 原生子 Agent 独立完成。适用于新项目，可在普通目录或 Git 工作区使用。

## 开始使用

1. 将本仓库 `.agents/skills/` 中的 `kn`、`kn-plan`、`kn-review`、`kn-implement` 和 `kn-fix` 五个目录一并复制到目标项目的 `.agents/skills/`。保留各目录的相对位置。MIT 许可证随 [kn/LICENSE](.agents/skills/kn/LICENSE) 一起复制。
2. 在目标项目根目录，以可写的 Codex Default 模式开启会话。使用 Node.js 20 或更高版本；Codex 需要能派发原生子 Agent。涉及用户可观察的网页行为时，在 Codex 中配置 Playwright MCP。
3. 输入 `$kn-plan 为订单列表增加状态筛选，刷新后保留当前筛选条件`。KN 创建任务并生成计划。每次停止会给出结论、依据和下一步。

需要减少审批打断时，使用宿主支持的 **Approve for me** 权限模式；支持相应参数的 Codex CLI 可用 `codex --approve-for-me --enable default_mode_request_user_input` 开启默认模式问答卡。权限能力以当前客户端和组织策略为准。卡片不可用时，主会话展示编号选项并等候你的答复。

## 命令

| 输入 | 行为 |
| --- | --- |
| `$kn` | 查看当前任务、进行中的阶段和下一步。可用自然语言选择、恢复或另开任务。 |
| `$kn-plan <需求>` 或 `$kn-plan [修订重点]` | 主会话创建计划或修订已有计划；已存评审意见可以直接引用。 |
| `$kn-review [关注点]` | 自动选择当前计划或代码交付，先显示评审对象；也可显式指定 `plan` 或 `delivery`。独立评审者核查证据。 |
| `$kn-implement` | 主会话实现当前计划，记录代码变化、测试和网页影响。有效计划尚未评审时可明确选择跳过。 |
| `$kn-fix [问题编号或重点]` | 主会话修复已报告的问题；下次评审按编号核对关闭条件和受影响范围。 |

**例如**，计划初稿遗漏刷新场景时，使用 `$kn-review` 得到发现，再用 `$kn-plan` 修订并重新评审。实现后再用 `$kn-review`。如果浏览器已复现错误，使用 `$kn-fix`；若只缺刷新后的观察，接续现有评审补测即可。全部必需项通过后，当前循环结束。

## 评审与恢复

- 计划评审依据原始需求、用户决定、实际项目及验收条件。代码评审首次通读变更文件并追查调用方，复审核对修复及关联影响。建议与已证实缺陷分开记录。
- 每次正式评审使用无历史继承的原生子 Agent，沿用主会话的模型与推理强度。评审票据绑定任务、版本和工作区指纹。角色靠宿主派发，身份由主会话登记；角色指令本身不创建只读沙箱。
- 页面、交互或后端变动影响用户路径时，由评审者实际操作 Playwright MCP。工具只在主会话可用时，主会话按评审者设计的场景代取证，再交回评审者判断。支持的本地 Codex 日志用于核对工具调用归属；不能核实的证据记为缺口。
- 一般测试直接在项目中核验。对明确需要干净副本的命令，提供原生 `codex sandbox` 隔离检查。它在临时目录运行确定性命令，不调用模型。环境或权限不足时记录原因。
- 任务记录保存在项目根目录的 `.kn/`，需要文件系统支持硬链接，建议将其加入目标项目的 `.gitignore`。打开同一会话可接续待答问题、写入或评审。新的会话先用 `$kn` 明确选择任务；跨会话接管前核对旧写入是否停止及已变化的文件。需要独立评审而宿主未提供这项能力时，KN 会保留待审状态。
- Git 目录核对已跟踪及未忽略的未跟踪文件；普通目录核对一般文件和符号链接。两种模式均排除 `.kn`、`.git`、Playwright 生成的 `.playwright-mcp`、`node_modules`、`.venv`、`__pycache__`。已忽略的构建产物不应作为唯一交付证据。

## 分发与来源

KN 独立分发，运行时无需安装 Compound Engineering、Superpowers、GSD 或 gstack。上游设计参考及具体提交见[来源说明](.agents/skills/kn/references/sources.md)。本次重设计只支持新任务；已有旧版项目继续使用原有技能目录和状态。

开发时运行 `node validation/manifest.mjs`、`node --test validation/*.test.mjs` 和 `git diff --check`。Node.js 20 请用 Bash 展开测试文件通配符。修改分发文件后用 `node validation/manifest.mjs --write` 更新清单。

[MIT 许可证](LICENSE)
