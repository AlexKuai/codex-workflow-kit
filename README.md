# Codex 工作流 Kit

[![离线回归](https://github.com/AlexKuai/codex-workflow-kit/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/AlexKuai/codex-workflow-kit/actions/workflows/test.yml)

在同一个 Codex 终端手动推进规划、计划评审、计划修订、实现、成果评审和修复。主会话负责规划、修订和成果评审，涉及网页时亲自用 Playwright MCP 验收。每轮计划评审新开独立只读线程。实现和修复由专用写入线程执行，使用主会话的模型、推理强度和获准权限。修复优先续用原实现线程。

## 安装

需要 Node.js 20+ 和已登录的 Codex CLI。默认用 App Server 启动独立子线程。普通文件夹和 Git 项目都可使用。网页验收需要主会话能调用 Playwright MCP。

1. 将本包的 **`.agents/skills/` 合并复制** 到目标项目的同名目录，包括 `kit/` 以及全部 `kit-*/` 目录。本包面向新项目。已有任务的项目保留原包及运行记录。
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
| `$kit-review-plan [关注点]` | 由新的独立 Codex CLI 线程只读评审当前计划，解答待决问题后保存意见。 |
| `$kit-revise-plan [修改重点]` | 由当前会话根据计划评审修订计划。修改任务受阻且文件无变化时，可依据执行报告修订。 |
| `$kit-implement` | 由专用写入线程实施当前计划。缺少有效评审时可先评审或明确跳过本次评审。 |
| `$kit-review-result [关注点或验证要求]` | 由主会话逐文件评审交付并接续未读项，涉及网页时用 Playwright MCP 验证。 |
| `$kit-fix [问题编号或修改重点]` | 由写入线程修复当前成果评审中指定的问题，优先复用原实现线程。省略参数时修复全部已确认的范围内缺陷。 |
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

用 `$kit-new` 可在同一会话创建第二个任务。Kit 会同时生成标题和英文短名。例如「重新设计 AKI 汇报 PPT」的任务目录可以是 `.codex-workflow/tasks/redesign-aki-slides/`，用 `$kit-use redesign-aki-slides` 即可切回。独立新建的同名任务依次加 `-2`、`-3`，同一次创建重试会沿用原 ID。补充需求后 ID 固定。用 `$kit-list` 可以查看新旧任务的标题和完整 ID。已有任务继续用原 UUID、目录和会话绑定。用 `$kit-plan` 继续当前任务。

## 选择交付目标和下一步

计划保存后，按当前任务的回执继续。材料齐全且计划待评审时，先输入 `$kit-review-plan`。若你决定跳过这次评审，输入 `$kit-implement`，在出现的选项中选择「本次跳过」。有效评审已通过时，可直接输入 `$kit-implement`。

若计划仍需材料，回执会写明缺什么、以什么形式提供。例如，选择「稍后提供原稿」后，可以直接在当前对话粘贴原文或发来可读取的文件路径。主会话核对你发来的内容，更新计划并提示下一步。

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

成果评审还有未读文件时，回执会提示剩余数量，并优先推荐 `$kit-review-result` 补读。若已确认范围内缺陷，也可以指定编号先修。独立进程仍在等待或中断待核对时，用 `$kit-resume` 接续。写入线程中断时，恢复后先核对原线程回执与工作区，再按提示处理已落盘的文件和剩余工作。

## 中断后接着修订

输入 `$kit-revise-plan [修改重点]` 时，Kit 会用当前计划正文预填草稿。修订只改动需要更新的段落。写入线程读取当前有效的计划正文。每项评审意见的来源、编号、决定和理由另存为结构化记录，归档计划附累计表供追溯。已通过的评审在符合条件的同目标修订中可以沿用；`$kit-status` 会显示依据与原始来源。更改目标、范围或验收，以及根据执行受阻报告修订时，需要重新确定评审状态。

中途关闭终端，用 `$kit-resume` 找回原草稿、当前成果评审笔记和未答问题。已保存的部分回答可查，仍可更正的答案可以直接更正。正式保存的回执丢失时，使用原票据重试，Kit 会核对内容并返回对应版本。

规划卡片消失时，原问题仍然待答。在原会话回复“继续”，或在绑定同一任务的会话输入 `$kit-resume`，即可重开尚未回答的题目。也可以按提示回复选项编号。Codex CLI 0.175.0 的 Default 模式会在卡片闲置约两分钟后结束等待；卡片显示时按一下方向键，可以取消本张卡的倒计时，稍后再确认选择。

## 计划评审回执恢复

`$kit-review-plan` 会优先核对同一计划、范围和关注点的最近一次失败回执。整份 JSON 的代码围栏以及报告正文中可唯一识别的 XML 属性引号可以在本地恢复。Kit 保留原文、哈希和运行 ID，并按原票据核对评审者、计划材料及工作区。发现空回复、歧义或证据变化时，状态会给出原因。需要新的独立意见时，输入 `$kit-review-plan 重新独立评审`。

遇到已有待答选择时，`$kit-review-plan` 和 `$kit-implement` 会重开原题。选择「先评审」会尝试取得正式回执。选择「本次跳过」会在实施记录中保留这次决定。

**升级前恢复旧归档。** 如果待恢复的工作区快照包含 `.agents/skills/`，覆盖安装会改变指纹。可以将新版 Kit 放在项目以外，在原项目已绑定任务的 Codex 会话中处理待答题。选择「先评审」时，请它先保存答案，再从项目根目录运行下面的命令。把脚本路径和两个 ID 换成实际值：

```sh
node "/path/to/new-kit/.agents/skills/kit/scripts/recover-plan-receipt.mjs" "<任务 ID>" "<最近归档的计划评审运行 ID>"
```

此命令仅核对指定归档，成功后返回报告路径。在原环境用 `$kit-status` 查看门禁，完成需要该快照的实施后再更新项目里的技能包。若业务文件或扫描规则已变化，请按当前工作区重新评审。

## 成果评审如何接续

首次完整计划评审核对整份计划和相关源码。修订计划后，若原始需求、契约、范围、工作区和来源证据仍匹配，新的只读线程可从计划改动及未关闭问题开始。阻塞项须给出原要求、失败场景和关闭条件。同一范围分歧连续两轮被提出且没有新证据时，主会话用一张卡片确认，并保存决定。

修复后的成果复审会追踪已登记的关联路径。例如修改公共函数后，仍需复核依赖它的调用方和测试。关系未知、验证条件变化或原始证据无法核对时，Kit 扩大到完整复审。旧缺陷需有新复测证据才能关闭。

计划评审时，`$kit-review-plan 重点检查接口` 仍会评审整份计划；`$kit-review-plan 只审接口` 会列出未审范围，需补完整评审才能凭评审通过实施。草稿尚未发布时，可以在当前会话要求取消本轮草稿，回到原计划。

如果选择跳过计划评审直接实施，成果评审会把原始需求、补充要求和已确认的决定逐项对照计划与实际交付。遗漏和对应证据会写入报告。修复后复审同一交付时也会核对这些要求。

`$kit-review-result [关注点或验证要求]` 列出本轮交付的改动文件，并带上同一计划下仍待审的文件。可以先查用户关心的模块，再逐个审阅源码、配置和测试。假如 37 个文件中只完整读了 5 个，报告会记为 `incomplete`，并列出其余 32 个。下次用同一命令接续；已经核实的缺陷可以先用 `$kit-fix` 修复。涉及网页的代码改动先审源码、调用方和测试，再用 Playwright MCP 验证交互。代码缺陷给出位置、影响、证据和修改建议；删除或运行时问题可按旧位置、符号或操作步骤定位。

`$kit-status` 显示最近一次文件审阅的数量和待审数。旧报告保留原文，复审时会生成逐文件清单。非 Git 项目也可比较快照；删除文件的旧正文需要从已有历史或备份取得。

成果通过后，如果你明确批准范围内的小调整，评审会保留你的原话、对应交付项和编号。输入 `$kit-fix R1` 只执行该编号；不带参数时仍只修已确认缺陷。交付记录保留写入前后快照、写入线程提供的验证结果和实际交付项，供主会话复核。

代码计划在“设计要点”中记录十三项工程维度，独立计划评审核对源码和实际调用方。重要设计缺项或过度设计至少记为中等严重度，同时说明是否阻塞。实现或修复改变行为时，可行就先写测试，在原实现上确认它因目标问题失败，改完后复跑。交付报告写明前后命令、结果和设计偏差。无法按这个顺序验证时，说明原因和实际验证方法。

成果评审按十三项工程维度给出结论，并从逐文件记录计算“代码文件已读 N / 共 M 个”。混合交付同时显示全文件覆盖情况。文件按实际用途归类，尚待分类时会列出路径。纯文档任务按文档目标验收。PDF、Word 和图片分别记录已读范围和实际查看的页、图或帧。[工程维度](.agents/skills/kit/references/engineering.md) · [交付物取证示例](.agents/skills/kit/references/deliverables.md)

主会话评审成果时查阅项目说明、脚本和 CI，运行与本次代码改动有关的只读检查。相同工作目录和参数的命令只运行一次。必要检查受阻时保留原因，整体结论为 `incomplete`。项目也可以在 `.codex/kit.json` 声明每次必须复跑的命名检查。例如：

```json
{"checks":[{"name":"单元测试","command":["npm","test"]}]}
```

规划时会列入这些命令，实现和修复时由写入线程运行，成果评审时由主会话复跑。主会话对照作者报告、本轮能核实的命令记录及复跑结果。缺少可信记录时，作者的执行情况标为未证实。评审方漏跑一项时，整体验收为 `incomplete`。配置有误时可用 `$kit-doctor` 或 `$kit-status` 查看原因。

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

计划评审、实现或修复启动后，主会话保留原运行 ID。跨终端等待时，在已绑定同一任务的会话运行 `node .agents/skills/kit/scripts/kit.mjs wait --compact --stdin`，输入 `{"runId":"原运行 ID"}`。运行结束、需交互或中断时返回。用 `poll` 查看进度，用 `$kit-resume` 接续原运行。

默认使用 `app-server`。写入线程沿用宿主授权的审批策略和审批人。待批时，按状态给出的原生入口处理，再轮询原运行。修复前核对原作者线程、项目目录、模型、推理强度和权限，满足条件时续用该线程。原线程不能安全复用时，运行器在派发前新开写入线程。已派发的写入若中断，先核对执行回执和文件，再决定如何恢复。主会话负责协调、复核和报告，项目写入由获派线程执行。

可在项目根的 `.codex/kit.json` 设置 `{"transport":"exec"}`，或对一次启动设置 `CODEX_KIT_TRANSPORT`。此传输使用新线程，要求宿主授权与非交互审批兼容。网页操作由主会话执行。

## 模型和执行记录

运行子阶段前优先核实主会话当前生效的模型与推理强度。例如主会话是 `high`，独立 CLI 也使用 `high`。取不到实际会话设置时，Kit 提供配置候选供你确认一次；`/model` 临时切换后可通过 `$kit-model` 校准。新会话接手时重新核实可用基准。子 CLI 无法应用该组合时会说明原因。

项目的 `.codex-workflow/` 保存需求、问答、版本化计划、评审、执行报告及文件内容指纹。快照涵盖未提交、未跟踪和非 Git 文件。用 `.codex/kit.json` 中的 `snapshot.excludeDirectories`、`snapshot.excludeFiles` 配置范围；`$kit-status` 和 `$kit-doctor` 可查看生效的规则。实现和修复前后会为合格的小型文本保留可校验的原文，供评审删除和改写时使用。运行目录用本地 `.gitignore` 排除默认 Git 收集。

扫描范围发生变化时，重新评审以建立当前证据。[快照和本机配置](.agents/skills/kit/references/snapshots.md)

在项目目录运行 `node .agents/skills/kit/scripts/kit.mjs metrics`，可分别查看主会话的派发与成果评审、独立计划评审和写入线程的原生 Token 计数、缓存输入及分阶段耗时。`reviewModes` 按阶段统计完整、增量和局部派发，缺少记录时显示 `unknown`。`measuredResponses` 统计该阶段原生用量递增的次数。`retryTokens` 是总用量中可归属到重派轮次的部分。报告列出缺失计数。主会话等待与子线程执行可能重叠，比较总耗时请使用墙钟时间。

## 在副本运行会生成文件的检查

成果评审默认由主会话直接验收。PPT 可以打开文件、检查包结构、逐页渲染并记录证据。写入线程的 `verificationRequests` 只是复查建议，即使提供了命令也不会自动启动副本或要求授权。必要证据缺失时，评审仍记为未完成。代码交付继续核对源码、测试和项目命名检查，网页交互继续用 Playwright MCP 验证。

计划明确要求干净环境复现时，在契约中登记 `requiredCopyChecks:[{"id":"C1","requirement":"在干净副本中重放库存示例"}]`。用户也可在 `$kit-review-result` 后说明要复现什么。评审者为计划项绑定命令，或为会改动项目的必要测试增加检查。例如评审入口可传 `copyChecks:[{"id":"C1","name":"库存回放","commands":[["node","examples/replay.mjs"]],"expectedOutput":["库存 10"]}]`。同一次交付重开评审会保留这些要求。已选的副本检查缺少授权、执行失败或断言不符时，回执会列出具体原因。

需要单独执行已选检查时，主会话从项目根调用 `node .agents/skills/kit/scripts/kit.mjs verify-check --stdin`。例如运行项目现有的示例脚本，可提交 `{"deliveryId":"当前交付 ID","name":"库存回放","command":["node","examples/replay.mjs"],"expectedOutput":["库存 10"]}`。多个命令使用 `commands` 二维数组，按顺序在同一个新副本中执行，前一步生成的文件对下一步可见。`expectedOutput` 按步骤排列，`null` 表示只检查退出码。字符串与该步完整标准输出匹配，允许 CRLF 与 LF 的差异及一个末尾换行。任一步失败即停止。选择已明确授权的准备、导入、重放、断言或测试命令。评审者应核对断言覆盖的具体要求。

Kit 先核对交付开始时已捕获且仍匹配的命名检查，以及本次交付可验证的实际命令记录。若交付已完成但评审仍缺副本证据，回执列出检查名称和原因。只有缺少匹配授权时才需要用户把回执中的 `authorizationLine` 独占一行发在当前主会话的用户消息中，同一条消息的其他行可写补充说明。例如：

```text
kit-verify {"name":"库存回放","command":["node","examples/replay.mjs"]}
```

多步命令用 `commands`。命令已运行时，回执记录退出码和输出。若命令失败或输出断言不符，评审说明具体步骤和实际错误，可从完整副本回执核对每步的输出摘录和指纹。

已有任务可在更新 Kit 后输入 `$kit-review-result` 继续。旧评审报告保留；新评审按当前必需项判定，仅因写入建议缺回执而未完成的任务可直接复审。实际执行失败仍须核对。若交付日志只留下 PowerShell 命令文本，Kit 会从原写入线程的同一轮次核对命令及参数，再在隔离副本中执行检查。原轮次日志缺失或无法唯一定位时，回执会说明缺少的证据。

验证要求交付和计划仍有效，主会话具有可核实的项目与临时目录写权限。工作区指纹变化时，Kit 仅对可由交付快照和新旧清单核实的 Kit 安装更新继续副本验证，项目文件和扫描规则须与交付时一致。Kit 从空的临时目录启动专用 Codex app-server，先用原生沙箱验证副本可写及原项目普通文件不可写，再复制快照内的普通文件。副本最多 64 MiB 或两万项，跳过依赖、控制目录和常见凭据文件，遇到其余符号链接时记录阻塞。命令使用限定副本写根及 `networkAccess:false` 的原生策略。网络策略对本地服务的作用取决于平台。需依赖外部服务、未复制依赖或不同运行环境的检查应重新运行并核对前置条件。

相同交付、输入、命令、断言和环境下，重复调用可直接返回已通过的回执，标记为 `reused:true`。需要重新实跑时，在请求中加 `"force":true`。失败和受阻的检查可以在恢复环境后重试。

## 验证与来源

库存 CLI 任务的三对实测记录了普通 Codex 与 Kit 的交付质量、耗时、Token 用量和未完成复核的原因。[库存任务对照实测](validation/STOCK-RETEST.md)

日常命令使用紧凑回执。主会话按需读取原始决定、评审意见和文件清单，评审成果时按交付类型加载代码、网页和文档的取证规则。修订长计划时，可读出指定行、局部替换并用原草稿凭据保存；需要核对时仍可取得完整计划、评审和决定原文。[入口读取预算](validation/READING-BUDGET.md) · [同一份长计划的两轮修订](validation/LONG-PLAN-SMOKE.md)

每个 PR 在 Windows、Ubuntu、macOS 上分别运行 Node.js 20 和 22 的离线回归。需要反复检查锁等待、并发写入或派发前漂移时，在仓库根目录运行 `node validation/stress.mjs`，默认每例 20 次，也可从 GitHub Actions 选择平台、用例和次数。[压力测试用法](validation/STRESS.md) · [新装、升级和终端验收](validation/RELEASE-SMOKE.md)

[跨会话接管与写入实测](validation/RUN-RECOVERY-SMOKE.md) · [可选 exec 传输实测](validation/EXEC-TRANSPORT-SMOKE.md) · [参考工作流的差距与优先级](validation/WORKFLOW-COMPARISON.md) · [逐文件评审实测](validation/REVIEW-COVERAGE-SMOKE.md) · [纯调查交付实测](validation/TASK-CONTRACT-SMOKE.md) · [计划修订与恢复实测](validation/PLAN-REVISION-SMOKE.md) · [工程计划评审实测](validation/ENGINEERING-SMOKE.md) · [混合交付实测](validation/DELIVERABLE-REVIEW-SMOKE.md) · [快照原文与升级实测](validation/SNAPSHOT-LIVE-SMOKE.md)

在本仓库运行 `node --test validation/*.test.mjs` 和 `node validation/manifest.mjs`。后者检查技能入口、README 命令表和文件完整性清单；维护者修改命令定义后可执行 `node validation/manifest.mjs --write` 重新生成。现场验收记录见 [validation](validation)。

历史版本的终端与完整流程测试记录供对照。[终端实测](validation/V2-TERMINAL-SMOKE.md) · [完整流程实测](validation/V2-WORKFLOW-SMOKE.md)

参考包审计列出的 12 项差距已有对应修复和回归。复测记录注明了已在真实浏览器核对的操作、离线替身覆盖的场景，以及仍依赖宿主的权限交互。[修复与复测记录](validation/PARITY-RETEST.md) · [修复前审计](validation/PUBLISHED-PARITY-AUDIT.md)

设计参考 [chatgpt-claude-workflow-kit](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/tree/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e)。交付包附 [MIT 许可证](.agents/skills/kit/LICENSE)。[Codex 技能说明](https://developers.openai.com/codex/skills) · [Codex CLI 参考](https://developers.openai.com/codex/cli/reference)
