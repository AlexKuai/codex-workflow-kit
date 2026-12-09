# Codex 工作流 Kit

[![离线回归](https://github.com/AlexKuai/codex-workflow-kit/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/AlexKuai/codex-workflow-kit/actions/workflows/test.yml)

在同一个 Codex 终端手动推进规划、计划评审、计划修订、实现、成果评审和修复。当前主会话负责规划、修订和成果评审，网页由主会话通过 Playwright MCP 验收。计划评审、实现和修复交给独立的 Codex CLI，两端使用相同的模型与推理强度。

## 安装

需要 Node.js 20+ 和已登录的 Codex CLI。默认用 App Server 启动独立子线程。Windows 实测 CLI 0.174.0。普通文件夹和 Git 项目都可使用。网页验收还需要主会话能调用 Playwright MCP。

1. 将本包的 **`.agents/skills/` 合并复制** 到目标项目的同名目录，包括 `kit/` 以及全部 `kit-*/` 目录。升级时保留项目自己的其他技能和 `.codex-workflow/` 任务数据。
2. 在目标项目根目录运行诊断并启动默认交互模式：

   ```powershell
   node .agents/skills/kit/scripts/kit.mjs doctor
   codex --approve-for-me --enable default_mode_request_user_input
   ```

3. 在 Codex 对话中输入 `$kit-` 筛选各阶段技能，或用 `/skills` 查看。输入 `$kit` 查看完整帮助、当前任务和建议的下一步。自动审批受宿主环境和组织策略约束；产品决策优先用原生问题卡片，卡片不可用时提供编号文本选项。

## 命令速查

`<…>` 必填，`[…]` 选填。表中每个连字符入口也可写成 `$kit` 加空格与阶段名，例如 `$kit review-plan 重点检查数据库迁移`。旧写法 `$kit review` 等同于 `$kit-review-result`。

<!-- kit-commands -->
| 命令 | 用途 |
| --- | --- |
| `$kit` | 显示本项目的命令、当前绑定任务和建议的下一步。 |
| `$kit-new <需求描述>` | 根据完整需求命名并创建任务，绑定到当前会话，开始规划与问答。 |
| `$kit-plan [补充需求或讨论内容]` | 在当前任务补充需求或换方案。已有交付待核对时，可先评审或明确继续规划。 |
| `$kit-review-plan [关注点]` | 由独立 Codex CLI 只读评审当前计划，解答待决问题后保存意见。 |
| `$kit-revise-plan [修改重点]` | 由当前会话根据计划评审修订计划。修改任务受阻且文件无变化时，可依据执行报告修订。 |
| `$kit-implement` | 授权独立 CLI 执行当前计划。缺少有效评审时可先评审或明确跳过本次评审。 |
| `$kit-review-result [关注点或验证要求]` | 由当前会话逐文件评审交付并接续未读项，涉及网页时用 Playwright MCP 验证。 |
| `$kit-fix [问题编号或修改重点]` | 由独立 CLI 修复当前成果评审中指定的问题。省略参数时修复全部已确认的范围内缺陷。 |
| `$kit-status` | 查看主会话与任务绑定、阶段、实际模型、执行报告和待处理事项。 |
| `$kit-list` | 按最近活动列出任务、完整 ID、当前会话绑定和下一步。 |
| `$kit-use <任务ID>` | 把选定的已有任务绑定到当前主会话。 |
| `$kit-resume` | 接续当前任务的草稿、问答或中断记录，核对已经开始的写入。 |
| `$kit-doctor` | 检查技能完整性、CLI 路径和版本、登录类型、模型、MCP、快照规则及 Git 状态。 |
| `$kit-unlock` | 核实锁持有者已经退出后，清理当前任务遗留的锁。 |
| `$kit-review-help` | 查看计划评审和成果评审的参数、分工及使用时机。 |
| `$kit-model` | 查看或校准当前主会话的模型与推理强度，供独立 CLI 原样使用。 |
<!-- end-kit-commands -->

例如，在同一会话里依次使用以下命令。每行是一次独立的对话输入。

```text
$kit-new 为计数器增加键盘操作
$kit-plan 保留已有鼠标操作
$kit-review-plan 重点检查焦点和按键重复触发
$kit-revise-plan 采纳评审中关于长按的意见
$kit-implement
$kit-review-result 用浏览器验证回车、单击和长按
$kit-fix 优先修复键盘导航
$kit-review-result 复测上一轮的键盘导航问题
```

用 `$kit-new` 可在同一会话创建第二个任务。用 `$kit-list` 查找名称和 ID，再用 `$kit-use <任务ID>` 切回。**从第一版升级时**，原先用于创建任务的 `$kit plan <需求>` 改写为 `$kit-new <需求>`。新版 `$kit plan` 和 `$kit-plan` 都在当前绑定任务上继续规划。已有任务和历史报告保留。

升级后，已有规划草稿可直接接续。正在评审的旧草稿需重新取证；已保存的历史报告仍可查看。对于中断的实现或修复，`$kit-resume` 会自动接续确定尚未派发且文件未变的操作；派发状态不明时会核对子线程和文件证据。升级会更新参与快照的技能文件。若 `$kit-status` 显示旧评审已过期，请在同一任务上重新评审当前版本。先前靠缺省标识建立绑定的任务仍可在 `$kit-list` 中找到，用 `$kit-use` 将其关联到实际主会话。

## 选择交付目标和下一步

| 任务 | 计划中声明的目标 | 执行完成后 |
| --- | --- | --- |
| 纯调查，例如定位启动变慢的原因 | `investigate`，允许修改范围为空，列出报告和需要的证据 | 在任务记录里评审报告；若工作区同时发生变化，还要核实该变化。 |
| 修改，例如补充项目文档 | `modify`，声明允许修改和明确排除的范围 | 核对实际改动和验收条件。受阻且文件未变时可用 `$kit-revise-plan` 根据执行报告修订。 |
| 调查后修改，例如定位并修复启动回归 | `investigate-and-modify`，同时列出诊断与修改的交付项 | 有部分写入时先用 `$kit-review-result` 核对已经交付的内容。 |

成果评审通过且没有待改项时，本轮可以结束。回执会提示下一步，按你的实际需求选择。

| 接下来想做什么 | 命令示例 |
| --- | --- |
| 在同一任务中补充需求或调整交付方案 | `$kit-plan 增加一页随访流程图` |
| 调整交付范围内的小细节 | `$kit-review-result 请把第 7 页的图例改为中文`。评审记录已批准的建议编号后，可用 `$kit-fix R1` 处理对应项。 |
| 自测发现问题 | `$kit-review-result 第 7 页的图例遮住了数据标签`。确认缺陷后按报告编号修复。 |
| 开始一件独立的事 | `$kit-new 制作会议邀请函` |

同一任务换方案时，如果上一轮有待核对的成果，Kit 会列出评审状态和本次可选操作。只新增资料且原有文件未变时，可直接选择继续规划。选择先评审时，回执会回显完整的原规划命令。有可修项时，可以先修复、复核，再重发原命令；也可以重发命令继续规划，把遗留问题纳入新计划。

成果评审还有未读文件时，回执会提示剩余数量，并优先推荐 `$kit-review-result` 补读。若已确认范围内缺陷，也可以指定编号先修。独立进程仍在等待或中断待核对时，用 `$kit-resume` 接续。已确认执行失败且没有写入时，用 `$kit-status` 查看原因；满足同版重试条件时，回执会提示如何重试实现。

升级前的任务和历史报告仍可查看。旧计划没有结构化交付目标时，在原任务中用 `$kit-plan` 补齐类型、交付项、范围及验收，再执行实现或修复。

## 中断后接着修订

输入 `$kit-revise-plan [修改重点]` 时，Kit 会用当前计划正文预填草稿。后续修改保留其余段落，并把每项评审意见的来源、编号、决定和理由汇入同一张表。已通过的评审在符合条件的同目标修订中可以沿用；`$kit-status` 会显示依据与原始来源。更改目标、范围或验收，以及根据执行受阻报告修订时，需要重新确定评审状态。

中途关闭终端，用 `$kit-resume` 找回原草稿、当前成果评审笔记和未答问题。已保存的部分回答可查，仍可更正的答案可以直接更正。正式保存的回执丢失时，使用原票据重试，Kit 会核对内容并返回对应版本。

规划卡片消失时，原问题仍然待答。在原会话回复“继续”，或在绑定同一任务的会话输入 `$kit-resume`，即可重开尚未回答的题目。也可以按提示回复选项编号。Codex CLI 0.175.0 的 Default 模式会在卡片闲置约两分钟后结束等待；卡片显示时按一下方向键，可以取消本张卡的倒计时，稍后再确认选择。

## 成果评审如何接续

计划评审时，`$kit-review-plan 重点检查接口` 仍会评审整份计划；`$kit-review-plan 只审接口` 会列出未审范围，需补完整评审才能凭评审通过实施。草稿尚未发布时，可以在当前会话要求取消本轮草稿，回到原计划。

`$kit-review-result [关注点或验证要求]` 列出本轮交付的改动文件，并带上同一计划下仍待审的文件。可以先查用户关心的模块，再逐个审阅源码、配置和测试。假如 37 个文件中只完整读了 5 个，报告会记为 `incomplete`，并列出其余 32 个。下次用同一命令接续；已经核实的缺陷可以先用 `$kit-fix` 修复。网页交互另用 Playwright MCP 验证。

`$kit-status` 显示最近一次文件审阅的数量和待审数。旧报告保留原文，复审时会生成逐文件清单。非 Git 项目也可比较快照；删除文件的旧正文需要从已有历史或备份取得。

成果通过后，如果你明确批准范围内的小调整，评审会保留你的原话、对应交付项和编号。输入 `$kit-fix R1` 只执行该编号；不带参数时仍只修已确认缺陷。交付记录同时保留子 CLI 实际执行的命令、退出码及搜索次数，供主会话复核。

代码计划在“设计要点”中记录十三项工程维度。计划评审核对真实调用方，实现和修复说明实际偏差，成果评审再用代码和测试核实。纯文档任务按文档目标验收。混合交付还需核对说明、示例、配置和页面行为是否一致。PDF、Word 和图片分别记录已读范围和实际查看的页、图或帧。[工程维度](.agents/skills/kit/references/engineering.md) · [交付物取证示例](.agents/skills/kit/references/deliverables.md)

项目可以在 `.codex/kit.json` 声明命名检查。例如：

```json
{"checks":[{"name":"单元测试","command":["npm","test"]}]}
```

规划时会列入这些命令，实现和修复后由独立 CLI 运行，成果评审时由主会话独立复跑。评审记录保留命令参数、退出码、输出或未执行的原因；即使实现方报告通过，主会话漏跑一项仍会得到 `incomplete`。配置有误时可用 `$kit-doctor` 或 `$kit-status` 查看原因。

## 关闭终端后继续

在原项目根目录任选一条。以下第三条的占位符替换为主会话实际 ID。

```powershell
# 打开 Codex 原生会话选择器
codex resume --approve-for-me --enable default_mode_request_user_input
# 恢复当前目录最近一次交互会话
codex resume --last --approve-for-me --enable default_mode_request_user_input
# 精确恢复原主会话
codex resume <Codex主会话ID> --approve-for-me --enable default_mode_request_user_input
```

已经在 Codex 内时输入 `/resume` 并选回原会话。恢复聊天后，输入 `$kit-status` 即可读取该主会话**最后绑定的任务**；`$kit-resume` 继续该任务的未答问题、草稿或中断记录。新开或 fork 的会话先用 `$kit-list`、`$kit-use <任务ID>` 选任务。要接管正在运行的子线程及其问答，再输入 `$kit-resume`。接管沿用原运行 ID，原会话仍能查看进度。状态中分别列出主会话 ID、任务 ID 和子线程 ID。聊天历史、工作流阶段和当前项目文件各自保存。

## 独立 CLI 的传输与恢复

默认使用 `app-server`。执行 `$kit-implement` 或 `$kit-fix` 时，Kit 从当前主会话核实本轮生效的审批策略和审批者，再核对子线程实际采用的设置。以 `--approve-for-me` 启动的主会话可以由同一自动审批机制审查子线程请求。缺少本轮权限记录、宿主只读或子线程设置不匹配时，Kit 会在派发写入前说明原因。

遇到人工审批时，用 `$kit-status` 查看正在等待的独立运行。如果已经连接本机共享 App Server，可在第二个终端执行状态中给出的 `codex resume --remote unix:// <子线程ID>`，核对具体命令或文件范围，选择仅批准本次或拒绝。原运行接收决定。普通问答卡片只用于需求和方案选择。私有连接无法展示原生审批，或原进程已退出时，用 `$kit-resume` 核对原运行和文件。

实现和修复由独立 CLI 写入交付物。中断后，即使文件已经变化，主会话也只核查现状。已有文件可用 `$kit-review-result` 验收；一个可读的 PPT 或一项通过的测试只能证明当前文件的结果。确认还有缺陷时，在成果评审中记录问题编号，再用 `$kit-fix` 交给独立 CLI。

需要改用非交互的 `codex exec` 时，在项目根目录的 `.codex/kit.json` 加入 `"transport": "exec"`。单次运行可用环境变量 `CODEX_KIT_TRANSPORT` 覆盖项目设置。`$kit-doctor` 显示所选传输和探测结果。运行开始后固定传输，修改配置对后续新运行生效。

`exec` 采用 `never` 审批。需要额外权限或自动审批时使用默认传输。Kit 会核对主会话边界与子线程实际使用的模型、推理强度，证据不足的交付需核查。长任务可用 `$kit-status` 查看进度；发现退出后管道仍开、回执缺失或文件继续变化时，用 `$kit-resume` 核对原运行，再评审实际文件。只有确认原只读评审线程已丢失时，Kit 才提供重建选项。

## 模型和执行记录

运行子阶段前优先核实主会话当前生效的模型与推理强度。例如主会话是 `high`，独立 CLI 也使用 `high`。取不到实际会话设置时，Kit 提供配置候选供你确认一次；`/model` 临时切换后可通过 `$kit-model` 校准。新会话接手时重新核实可用基准。子 CLI 无法应用该组合时会说明原因。第一版的降档记录仅用于查看历史。

项目的 `.codex-workflow/` 保存需求、问答、版本化计划、评审、执行报告及文件内容指纹。快照涵盖未提交、未跟踪和非 Git 文件。用 `.codex/kit.json` 中的 `snapshot.excludeDirectories`、`snapshot.excludeFiles` 配置范围；`$kit-status` 和 `$kit-doctor` 可查看生效的规则。实现和修复前后会为合格的小型文本保留可校验的原文，供评审删除和改写时使用。运行目录用本地 `.gitignore` 排除默认 Git 收集。

已有项目升级后可接续原任务。若扫描范围变化，重新评审即可在新范围内建立证据。查看配置示例、原文字节限制和自定义 CLI 路径：[快照、升级与本机配置](.agents/skills/kit/references/snapshots.md)。

## 验证与来源

日常技能调用按阶段读取说明并使用紧凑回执。修订长计划时，可读出指定行、局部替换并用原草稿凭据保存；需要核对时仍可取得完整计划、评审和决定原文。[入口读取预算](validation/READING-BUDGET.md) · [同一份长计划的两轮修订](validation/LONG-PLAN-SMOKE.md)

每个 PR 在 Windows、Ubuntu、macOS 上分别运行 Node.js 20 和 22 的离线回归。需要反复检查锁等待、并发写入或派发前漂移时，在仓库根目录运行 `node validation/stress.mjs`，默认每例 20 次，也可从 GitHub Actions 选择平台、用例和次数。[压力测试用法](validation/STRESS.md) · [新装、升级和终端验收](validation/RELEASE-SMOKE.md)

[跨会话接管与写入实测](validation/RUN-RECOVERY-SMOKE.md) · [可选 exec 传输实测](validation/EXEC-TRANSPORT-SMOKE.md) · [参考工作流的差距与优先级](validation/WORKFLOW-COMPARISON.md) · [逐文件评审实测](validation/REVIEW-COVERAGE-SMOKE.md) · [纯调查交付实测](validation/TASK-CONTRACT-SMOKE.md) · [计划修订与恢复实测](validation/PLAN-REVISION-SMOKE.md) · [工程计划评审实测](validation/ENGINEERING-SMOKE.md) · [混合交付实测](validation/DELIVERABLE-REVIEW-SMOKE.md) · [快照原文与升级实测](validation/SNAPSHOT-LIVE-SMOKE.md)

在本仓库运行 `node --test validation/*.test.mjs` 和 `node validation/manifest.mjs`。后者检查技能入口、README 命令表和文件完整性清单；维护者修改命令定义后可执行 `node validation/manifest.mjs --write` 重新生成。现场验收记录见 [validation](validation)。

新版实测覆盖原生会话恢复、命令补全、独立 CLI 同强度执行和网页修复复测。[终端实测](validation/V2-TERMINAL-SMOKE.md) · [完整流程实测](validation/V2-WORKFLOW-SMOKE.md)

参考包审计列出的 12 项差距已有对应修复和回归。复测记录注明了已在真实浏览器核对的操作、离线替身覆盖的场景，以及仍依赖宿主的权限交互。[修复与复测记录](validation/PARITY-RETEST.md) · [修复前审计](validation/PUBLISHED-PARITY-AUDIT.md)

设计参考 [chatgpt-claude-workflow-kit](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/tree/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e)。交付包附 [MIT 许可证](.agents/skills/kit/LICENSE)。[Codex 技能说明](https://developers.openai.com/codex/skills) · [Codex CLI 参考](https://developers.openai.com/codex/cli/reference)
