# Codex Kit 与参考工作流的差异

本文记录六个批次的实施范围和当时的验收。六批合并后的独立复核发现，局部计划评审、获准建议的修复、问题撤回等场景仍有差距。当前结论和两端复现方法见[参考包已发布行为核对](PUBLISHED-PARITY-AUDIT.md)。

本清单以 2026-12-09 的两端主线为基线。参考库 `69f4470` 已合并 PR #23 的逐文件评审、#24 的十一项工程维度和 #25 的十三项工程维度。Codex 库 `05fee98` 已合并 PR #4 的逐文件评审和接续。下表把基线证据与六个批次各自需要补验的行为分开记录。[参考主线][ref-main] · [十三项变更][ref-13] · [Codex 基线][kit-main] · [Codex PR #4][kit-pr4]

## 入口与宿主分工

参考版的 18 个入口在 Codex 中映射为 14 个不同入口。两条路线的新建、规划、计划评审、计划修订分别合并，另加 `$kit-list` 和 `$kit-model`，共 16 个入口。尖括号表示必填，方括号表示选填。每个 `$kit-阶段` 也可写成 `$kit 阶段`。已有的 `$kit review` 是成果评审别名。[参考命令表][ref-commands] · [Codex 命令定义][commands] · [入口实测][cli-tests]

| 参考入口 | Codex 入口 | 输入示例 | 谁处理，产生什么结果 |
| --- | --- | --- | --- |
| `/chatgpt` | `$kit` | `$kit` | 主会话显示命令、绑定和下一步。 |
| `/chatgpt-new <需求>` | `$kit-new <需求>` | `$kit-new 调查重复导出原因` | 主会话创建任务、保留原文、绑定并开始规划。 |
| `/claude-new <需求>` | `$kit-new <需求>` | `$kit-new 修复重复导出` | 同上，独立需求得到单独的任务 ID。 |
| `/chatgpt-plan [补充]` | `$kit-plan [补充]` | `$kit-plan 加入离线导出` | 主会话为当前任务续写计划，保留补充与决策。 |
| `/claude-plan [补充]` | `$kit-plan [补充]` | `$kit-plan` | 主会话继续当前规划。 |
| `/claude-review-plan [关注点]` | `$kit-review-plan [关注点]` | `$kit-review-plan 重点看旧格式` | 独立 CLI 只读评审，保存意见和待决问题。 |
| `/chatgpt-review-plan [关注点]` | `$kit-review-plan [关注点]` | `$kit-review-plan` | 同上，由计划作者之外的 CLI 评审。 |
| `/chatgpt-revise-plan [修改重点]` | `$kit-revise-plan [修改重点]` | `$kit-revise-plan 保留兼容性承诺` | 主会话按评审意见及实际决定修订计划。 |
| `/claude-revise-plan [修改重点]` | `$kit-revise-plan [修改重点]` | `$kit-revise-plan` | 同上，保存新版本和意见处理结果。 |
| `/chatgpt-implement` | `$kit-implement` | `$kit-implement` | 独立 CLI 按授权执行当前计划，输出逐项交付和检查记录。 |
| `/claude-review-result [关注点或验证要求]` | `$kit-review-result [关注点或验证要求]` | `$kit-review-result 我自测发现重复导出` | 主会话核实交付、未读项和新反馈。网页交互由主会话用 Playwright MCP 验收。 |
| `/chatgpt-fix [问题编号或修改重点]` | `$kit-fix [问题编号或修改重点]` | `$kit-fix R1` | 独立 CLI 修当前报告中的已确认项。省略参数时处理全部已确认的范围内缺陷。 |
| `/chatgpt-status` | `$kit-status` | `$kit-status` | 显示绑定、阶段、实际模型、报告、待答或待恢复事项。 |
| `/chatgpt-use <任务ID>` | `$kit-use <任务ID>` | `$kit-use 29d7f865-b80c-4b06-b0e5-0188f46467dc` | 主会话选择已有任务。示例 ID 须换成 `$kit-list` 返回的完整 ID。 |
| `/chatgpt-resume` | `$kit-resume` | `$kit-resume` | 主会话接续草稿、问题或子运行，核对已开始的写入。 |
| `/chatgpt-doctor` | `$kit-doctor` | `$kit-doctor` | 报告安装、CLI、模型、MCP、快照及可选 Git 状态。 |
| `/chatgpt-unlock` | `$kit-unlock` | `$kit-unlock` | 核实原持锁者已经退出后处理遗留锁。 |
| `/claude-review` | `$kit-review-help` | `$kit-review-help` | 展示两类评审的参数、适用时机与分工。 |
| Codex 专有 | `$kit-list` | `$kit-list` | 列出完整任务 ID、当前绑定和下一步，供 `use` 选择。 |
| Codex 专有 | `$kit-model` | `$kit-model` | 查看主会话实际模型和推理强度，需要时确认候选值供独立 CLI 使用。 |

## 分批验收清单

“基线”列记录 `05fee98` 已发布的行为。六批验收分别链接实现、可重复的回归和实际环境记录。参考库的测试和压力运行结果用于定位对应行为。

### 第一批 · 交付目标与阶段分流

| 核对项与参考依据 | Codex 基线及对应实现 | 批次验收 |
| --- | --- | --- |
| 三类目标。调查、修改、调查后修改都记录交付项、允许修改范围和验收。[交付约定][ref-goal] | 已保存交付项、文字范围和验收；调查时读取的资料与获准修改的路径尚未分开。[状态][store] | 本批校验三种目标及旧计划。调查可交报告，CLI 以只读沙箱执行；发现文件变化须在成果评审说明。修改范围的语义由评审者结合实际文件核对。[目标回归][contract-tests] · [评审协议][protocol] |
| 帮助和状态同时显示任务目标、范围、自报完成与待核验项。[执行规则][ref-execution] | 执行记录与验收结论分存，报告自相矛盾时拒收。[执行器][runner] · [实测][coverage-smoke] | 本批覆盖旧计划先补目标、修改任务零改动受阻时按同次报告修订、部分写入后先评成果，以及调查任务只交报告。[目标回归][contract-tests] · [阶段分流回归][routing-tests] |
| 实现前的计划评审与重新规划前的成果评审均可显式选择。仅新材料、未读完、报告失效、扫描失败各有提示。[评审选择规则][ref-choice] | 实现前已有跳过记录、阻塞发现和待答问题门禁。[状态回归][store-tests] | 本批核对两处选择。缺少决定时保留现场，重新规划时绑定本次建议与交付；列出只新增的材料，区分修改已评文件与扫描受阻。[阶段分流回归][routing-tests] · [公开入口回归][cli-tests] |
| 关注点、局部结论、额外标准。追加重点仍检查其余验收，明确局部才限定范围。[计划评审][ref-plan-review] · [成果评审][ref-result] | 可传自由文本重点，修复选择绑定当前报告。[执行器][runner] · [协议][protocol] | 本批核对追加重点保留完整文件清单，局部取证留下未验项。自选额外工具的可用性和实际使用仍需现场取证。[公开入口回归][cli-tests] · [逐文件回归][coverage-tests] · [评审协议][protocol] |
| 自测发现、范围内修改、换方案、独立需求分流。[公开操作说明][ref-guide] | 已能重开成果评审、按编号修复、继续原任务或新建，进入修复需要当前报告、证据及范围。[命令入口][cli] · [闭环回归][runner-tests] | 本批核对状态和公开入口给出的自测、修指定项、原任务换方案和独立新建指引。用户自测先评审编号，重新规划保留原话。[阶段分流回归][routing-tests] · [公开入口回归][cli-tests] |

### 第二批 · 草稿、问答与跨阶段交接

| 参考行为 | Codex Kit 对应实现 | 验收证据 |
| --- | --- | --- |
| 任务命名、同一新建请求重放、主会话或 fork 明确绑定。[参考规划][ref-planning] · [参考恢复][ref-resume] | 同一请求复用任务与草稿；切回已绑定任务可续原草稿。 | [新建与绑定回归][store-tests] · [Git 与非 Git 安装副本][cli-tests] |
| 预填草稿、局部更新、保存重试与累计意见表。[参考草稿][ref-draft] | 正文与生成的目标头、处理表分开；按草稿修订号局部替换。正式保存可用原票据重试，重复编号按原报告区分。 | [草稿冲突与中断](plan-drafts.test.mjs) · [累计意见](plan-decisions.test.mjs) |
| 同目标修订可沿用有效评审。[命令说明][ref-commands] | 状态记录沿用原因、原始计划及评审。修改目标或验收、依据执行受阻报告修订、来源失效时重新核实。 | [措辞、设计、范围、验收与原始证据](plan-decisions.test.mjs) |
| 逐题问答、部分回答和恢复。[参考规划][ref-planning] · [运行问答][ref-runtime] | 按题保留原文、多选、补答和更正；换票后旧回答留在历史。可读副本导出失败时，权威状态和导出结果分别报告。 | [问题生命周期](questions.test.mjs) · [运行问答][runner-tests] |
| 阶段交接与未完成评审笔记。[修订规则][ref-draft] · [交接][ref-output] | 子阶段收到需求、补充、有效决定和相应计划；定向修复带已选缺陷及上一交付。成果评审笔记按票据恢复，最终提交可在发布失败后重试。第六批测量了长计划两轮局部修订的输入与回执。 | [评审、修订、实现到修复][runner-tests] · [正式报告发布中断](coverage.test.mjs) · [票据换代与跨会话续写][cli-tests] |

### 第三批 · 工程、检查与交付物

| 核对项与参考依据 | Codex Kit 对应实现 | 验收证据 |
| --- | --- | --- |
| 代码计划和两种评审共用十三项工程维度，实现与修复按计划验证和解释偏离。[十三项工程规则][ref-engineering] | 代码规划、独立计划评审、实现／修复和成果评审共用[同一份工程维度](../.agents/skills/kit/references/engineering.md)，纯文档任务按自身目标验收。 | [阶段交接回归](engineering.test.mjs) · [混合任务与纯文档计划独立评审实测](ENGINEERING-SMOKE.md) |
| 项目命名检查。命令用参数数组，规划、实现、修复、成果评审读取同一配置，配置无效在写入前报告。[配置规则][ref-internals] | 项目在 `.codex/kit.json` 配置检查，按名称、原参数、退出码与证据核对。配置无效时阻止写入子阶段；成果评审独立提交复跑结果。 | [配置、执行与中断恢复](named-checks.test.mjs) · [实际命令、复核与配置诊断][cli-tests] |
| 逐文件审查、修复接续、删除或类型变更和局部覆盖。[参考逐文件要求][ref-result] | PR #4 已合并。首次 37 项中 1 项只读一部分、1 项未读；仅修 1 个文件后仍保留两项，最后补读取证才通过。[覆盖回归][coverage-tests] · [三轮实测][coverage-smoke] | [文件改动、快照和历史证据回归][coverage-tests] · [浏览器通过但源码仍待审的实测](DELIVERABLE-REVIEW-SMOKE.md) |
| 文档、配置、PDF、Word、图片和混合成果应使用适合的读取方式。[按交付物评审][ref-review] | 按[交付物取证规则](../.agents/skills/kit/references/deliverables.md)复现示例和核对引用。按文件记录内容、渲染、工具和范围。 | [链接、示例、图像和 Word 检查受限](deliverables.test.mjs) · [两页 PDF 实测](DELIVERABLE-REVIEW-SMOKE.md) |
| 网页交互由主会话用 Playwright MCP 验收并在修复后复测。[浏览器规则][ref-browser] | 已记录工具、URL、步骤、预期、实测和证据，含原场景与邻近回归。[Codex 浏览器规则][browser] · [已验场景][browser-smoke] | [混合成果的原场景复测与补读](DELIVERABLE-REVIEW-SMOKE.md) · [浏览器受阻与文件审阅回归][cli-tests] |

十三项依次为模块与接口、方案与取舍、架构一致性、数据与状态、可维护性、可扩展性、兼容与迁移、安全、稳定性、可观测性、性能与容量、测试计划、发布／风险与回滚。参考 PR #12 的五项和 #24 的十一项是历史版本。[工程规则][ref-engineering] · [变更记录][ref-changes]

### 第四批 · 快照、项目配置与升级

| 核对项与参考依据 | Codex Kit 对应实现 | 验收证据 |
| --- | --- | --- |
| Git 可选，快照记录增加、删除、类型、可执行位和工作区漂移。[文件快照][ref-snapshot] | 已按文件指纹核对交付、评审和执行前基线，包括未跟踪文件和符号链接。[快照][snapshot] · [覆盖回归][coverage-tests] · [启动前漂移][launch-tests] | [两类复制安装的同一组增删、改名、类型变化和原文取证](snapshot-install.test.mjs) · [执行位与启动前漂移][launch-tests] |
| 文件与目录排除、按项目类型识别生成目录、规则哈希及升级后重新评审。[配置规则][ref-internals] | 支持配置普通排除项，按相邻项目标记识别生成目录。新范围进入指纹，状态和报告披露生效规则，扩大范围后补读。 | [规则回归](snapshot-policy.test.mjs) · [跨规则、跨版本重新评审](snapshot-upgrade.test.mjs) |
| 受限的文本原文备份。参考版单文件 1 MiB、每快照新增 32 MiB、按哈希去重，并记录跳过原因。[参考实现][ref-snapshot] | 实现、修复前后按任务保存限额 UTF-8 原文。按任务、文件和版本核对读取，记录未保存的原因。 | [原文、去重、预算、损坏和中断恢复](snapshot-backup.test.mjs) · [安装实测](SNAPSHOT-LIVE-SMOKE.md) |
| 配置发现、旧任务与升级，系统别名及本机 CLI 路径。[内部约定][ref-internals] | 原地覆盖技能后沿用 Codex 任务目录和会话绑定；失效评审在当前范围重新取证。本机可用 `CODEX_KIT_CLI` 指定独立 CLI 的绝对路径。 | [真实旧安装升级](SNAPSHOT-LIVE-SMOKE.md) · [配置诊断](snapshot-install.test.mjs) · [物理路径和 CLI 定位][transport-tests] |

### 第五批 · 长运行、传输与恢复

| 核对项与参考依据 | Codex 基线及对应实现 | 批次验收 |
| --- | --- | --- |
| 长任务等待、进度和子进程退出，识别残留管道。[运行约定][ref-runtime] | 有 App Server 运行事件和中断后恢复交付。子进程退出、已交付、自测或评审通过分别留证。[传输][transport] · [恢复回归][runner-tests] | 同一运行可持续轮询。子进程退出后读取尾部回执，超时仍有管道时记录诊断。取消后保留已写文件；交付后变化纳入成果评审。[进程与取消][transport-tests] · [交付后变动](coverage.test.mjs) · [运行接管实测](RUN-RECOVERY-SMOKE.md) |
| 丢回执、明确未发送、线程丢失、占用和跨会话接管。[恢复规则][ref-resume] | 写入前调度日志、历史读取、已保存响应和文件指纹参与判断；只有已证实未发送才可自动重试。[运行回归][runner-tests] · [传输回归][transport-tests] | `use` 选择任务，`resume` 接管原运行及提问。已完成先找回执；正在运行或证据不足时核查，明确丢失的只读线程经选择后重建。[双会话命令测试](run-control-cli.test.mjs) · [恢复回归](run-recovery.test.mjs) |
| 只读沙箱、写入审批、实际模型和可选传输。参考版默认 App Server，可配置 `codex exec` 回退，回退遇到需额外审批的操作即失败。[参考传输与权限][ref-internals] | Codex 基线要求支持 App Server 的 CLI。计划评审只读，写入受宿主审批约束，子阶段校验启动设置并记录实际模型和推理强度。[传输][transport] · [模型回归][runner-tests] | 默认 App Server 使用宿主审批。显式选择的 `exec` 采用 `never` 审批，单独核对子线程模型与推理强度。[自动审批设置实测](RUN-RECOVERY-SMOKE.md) · [exec 调用实测](EXEC-TRANSPORT-SMOKE.md) · [审批与拒绝][transport-tests] |
| 锁和占用、并发写入及恢复所有权。[运行约定][ref-runtime] | 同一工作区只允许一个写入者，已测试并发占用、短锁持有者退出、原子保存和失败回滚。[状态回归][store-tests] | 两个真实进程覆盖等待释放、等待到期及后继写入。Kit 拒绝清理存活进程的锁，派发前在锁内复核快照。[锁竞争](lock-wait.test.mjs) · [锁恢复][store-tests] · [锁内快照](launch-snapshot.test.mjs) |

### 第六批 · 压力、文档、上下文预算与发布

| 核对项与参考依据 | Codex 基线及对应实现 | 批次验收 |
| --- | --- | --- |
| 离线矩阵与可选压力工作流。参考压力可选平台、用例和次数，默认每组 20 次。[参考压力工作流][ref-stress] | 已有三平台 × Node 20/22 六项常规 CI，以及并发、丢回执、启动漂移用例。[常规 CI][ci] · [并发][store-tests] · [漂移][launch-tests] | 独立手动工作流可选平台、用例和次数，按用例报告失败轮次。本机三个用例各通过 20 次。[用法和结果](STRESS.md) · [压力工作流](../.github/workflows/stress.yml) |
| 按阶段读取、入口字节预算、小输出及长计划局部编辑。[分发完整性测试][ref-manifest-tests] · [输出测试][ref-output-tests] | 已有按需浏览器规则、命令目录与安装哈希；保存和上下文读取仍可返回完整对象。[总入口][skill] · [分发校验][manifest] | 16 个入口按实际链接检查必读及条件读取字节。紧凑回执支持按需取原文。同一份 720 行中文计划完成两轮局部修订并保留原决定。[入口预算](READING-BUDGET.md) · [长计划测量](LONG-PLAN-SMOKE.md) |
| 安装、升级、使用示例、中文、真实路径与实际终端复验。[参考安装与手测][ref-manual] | README、清单、UTF-8 中文入口、终端和浏览器实测可查。`doctor` 检查混装和宿主能力。[安装说明][kit-guide] · [终端实测][terminal] · [清单][manifest] | 中文路径下分别核对 Git／非 Git 项目的新装、覆盖升级、项目自有技能、历史计划、草稿问答与混装诊断。[发布验收与升级说明](RELEASE-SMOKE.md) · [复验脚本](release-smoke.mjs) |

## 已确认的宿主差异与历史提案

- **角色、模型和身份。** Codex 主会话负责规划、修订、成果评审及产品问答，独立 CLI 负责计划评审、实现和修复。模型、推理强度和审批方按当前 Codex 会话及运行实况记录。保留阶段分工，同时使用 Codex 自身的技能发现、任务根目录、原生审批和会话恢复方式。[命令与模型][kit-guide] · [传输实现][transport]
- **回退。** 参考讨论涉及撤销最近写入或整轮实现、冲突提示与人工确认。两端发布入口均没有交互式回退。第四批处理快照及可取回原文的范围；同一任务改方案时需在计划里说明旧改动的处置方式。[参考主线命令][ref-commands] · [历史对照][previous]
- **历史范围。** 自动生成 Release 安装包、单模型与交叉模型效果对比、自动归因或清理外部插件进程、要求所有设计正文移出计划，均只出现在此前讨论或建议中。公开历史保留原先的 PR 线索、五项到十一项的演进，以及逐文件回归的起点。[历史对照][previous] · [参考变更记录][ref-changes]

[ref-main]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/tree/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e
[ref-13]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/25
[ref-commands]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/.claude/skills/chatgpt/references/commands.md
[ref-goal]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/.claude/scripts/goal-contract.mjs
[ref-execution]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/.claude/skills/chatgpt/references/execution.md
[ref-choice]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/.claude/skills/chatgpt/references/review-choice.md
[ref-plan-review]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/.claude/skills/chatgpt/references/review-plan.md
[ref-result]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/.claude/skills/chatgpt/references/review-result.md
[ref-guide]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/README.zh-CN.md
[ref-planning]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/.claude/skills/chatgpt/references/planning.md
[ref-resume]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/.claude/skills/chatgpt/references/resume.md
[ref-draft]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/.claude/skills/chatgpt/references/claude-planning.md
[ref-runtime]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/.claude/skills/chatgpt/references/codex-run.md
[ref-output]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/.claude/scripts/output-view.mjs
[ref-engineering]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/.claude/skills/chatgpt/references/engineering.md
[ref-internals]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/.claude/skills/chatgpt/references/internals.md
[ref-review]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/.claude/skills/chatgpt/references/review.md
[ref-browser]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/.claude/skills/chatgpt/references/review-browser.md
[ref-changes]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/CHANGELOG.md
[ref-snapshot]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/.claude/scripts/file-snapshot.mjs
[ref-stress]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/.github/workflows/stress.yml
[ref-manifest-tests]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/validation/kit-manifest.test.mjs
[ref-output-tests]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/validation/output-view.test.mjs
[ref-manual]: https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/MANUAL-TEST.md
[kit-main]: https://github.com/AlexKuai/codex-workflow-kit/tree/05fee98b18c8c878bc8ab5d218671c03eefd35a9
[kit-pr4]: https://github.com/AlexKuai/codex-workflow-kit/pull/4
[previous]: https://github.com/AlexKuai/codex-workflow-kit/blob/05fee98b18c8c878bc8ab5d218671c03eefd35a9/validation/WORKFLOW-COMPARISON.md
[commands]: ../.agents/skills/kit/scripts/commands.mjs
[cli-tests]: cli.test.mjs
[contract-tests]: contracts.test.mjs
[routing-tests]: routing.test.mjs
[store]: ../.agents/skills/kit/scripts/store.mjs
[runner]: ../.agents/skills/kit/scripts/runner.mjs
[coverage-smoke]: REVIEW-COVERAGE-SMOKE.md
[store-tests]: store.test.mjs
[protocol]: ../.agents/skills/kit/references/review-result.md
[cli]: ../.agents/skills/kit/scripts/kit.mjs
[runner-tests]: runner.test.mjs
[terminal]: V2-TERMINAL-SMOKE.md
[workflow]: V2-WORKFLOW-SMOKE.md
[coverage-tests]: coverage.test.mjs
[browser]: ../.agents/skills/kit/references/browser.md
[browser-smoke]: BROWSER-SMOKE.md
[snapshot]: ../.agents/skills/kit/scripts/snapshot.mjs
[launch-tests]: launch-snapshot.test.mjs
[kit-guide]: ../README.md
[transport-tests]: transport.test.mjs
[transport]: ../.agents/skills/kit/scripts/transport.mjs
[ci]: ../.github/workflows/test.yml
[skill]: ../.agents/skills/kit/SKILL.md
[manifest]: manifest.mjs
