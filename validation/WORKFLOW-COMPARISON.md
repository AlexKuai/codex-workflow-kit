# Codex Kit 与参考工作流的差异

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

“基线”列记录 `05fee98` 已发布的行为。第一批验收列链接本批回归，其余五批列出已有证据和待补场景。参考库的测试和压力运行结果仅用于定位对应行为。

### 第一批 · 交付目标与阶段分流

| 核对项与参考依据 | Codex 基线及对应实现 | 批次验收 |
| --- | --- | --- |
| 三类目标。调查、修改、调查后修改都记录交付项、允许修改范围和验收。[交付约定][ref-goal] | 已保存交付项、文字范围和验收；调查时读取的资料与获准修改的路径尚未分开。[状态][store] | 本批校验三种目标及旧计划。调查可交报告，CLI 以只读沙箱执行；发现文件变化须在成果评审说明。修改范围的语义由评审者结合实际文件核对。[目标回归][contract-tests] · [评审协议][protocol] |
| 帮助和状态同时显示任务目标、范围、自报完成与待核验项。[执行规则][ref-execution] | 执行记录与验收结论分存，报告自相矛盾时拒收。[执行器][runner] · [实测][coverage-smoke] | 本批覆盖旧计划先补目标、修改任务零改动受阻时按同次报告修订、部分写入后先评成果，以及调查任务只交报告。[目标回归][contract-tests] · [阶段分流回归][routing-tests] |
| 实现前的计划评审与重新规划前的成果评审均可显式选择。仅新材料、未读完、报告失效、扫描失败各有提示。[评审选择规则][ref-choice] | 实现前已有跳过记录、阻塞发现和待答问题门禁。[状态回归][store-tests] | 本批核对两处选择。缺少决定时保留现场，重新规划时绑定本次建议与交付；列出只新增的材料，区分修改已评文件与扫描受阻。[阶段分流回归][routing-tests] · [公开入口回归][cli-tests] |
| 关注点、局部结论、额外标准。追加重点仍检查其余验收，明确局部才限定范围。[计划评审][ref-plan-review] · [成果评审][ref-result] | 可传自由文本重点，修复选择绑定当前报告。[执行器][runner] · [协议][protocol] | 本批核对追加重点保留完整文件清单，局部取证留下未验项。自选额外工具的可用性和实际使用仍需现场取证。[公开入口回归][cli-tests] · [逐文件回归][coverage-tests] · [评审协议][protocol] |
| 自测发现、范围内修改、换方案、独立需求分流。[公开操作说明][ref-guide] | 已能重开成果评审、按编号修复、继续原任务或新建，进入修复需要当前报告、证据及范围。[命令入口][cli] · [闭环回归][runner-tests] | 本批核对状态和公开入口给出的自测、修指定项、原任务换方案和独立新建指引。用户自测先评审编号，重新规划保留原话。[阶段分流回归][routing-tests] · [公开入口回归][cli-tests] |

### 第二批 · 草稿、问答与跨阶段交接

| 核对项与参考依据 | Codex 基线及对应实现 | 批次验收 |
| --- | --- | --- |
| 自动命名、创建重放、独立会话、旧 ID 与明确绑定。[创建规则][ref-planning] · [恢复规则][ref-resume] | 重放创建保留后续选择，分会话绑定，可列出旧任务。主会话恢复聊天后取原绑定。[状态回归][store-tests] · [终端实测][terminal] | 保留已有回归，覆盖同名不同请求、创建后中断、fork 未绑定、切回旧任务以及无 Git 项目。 |
| 规划和修订的草稿预填、局部更新、版本冲突、累计采纳表。[草稿规则][ref-draft] | 已有草稿版本、票据、Markdown 历史和完整正文保存。[状态][store] · [状态回归][store-tests] | 待验长计划多轮仅改已采纳段落，保留其余正文；累计记录来源、编号、决定及理由，拒绝过期草稿。 |
| 修订后评审有效性与历史证据。[命令说明][ref-commands] | 基线将票据和评审绑定计划正文与快照。参考版按交付目标判断是否沿用。[状态回归][store-tests] | 待验编辑措辞、修改验收、改设计或改范围各自的票据结论；把是否沿用以及依据写入状态。 |
| 规划、评审和运行中提问。选择卡、文本回退、更正、按题保存、只追问缺答。[问答规则][ref-planning] · [运行问答][ref-runtime] | 主会话和子 CLI 以问题 ID 保存实际答案。已有进程读取持久答案的回归。[协议][protocol] · [运行回归][runner-tests] | 待验多轮多选或自由文字、部分回答后退出、重复提交、更正、换票后旧答案的归属。恢复时显示已存项，撤回、空白和超时保持待决。 |
| 压缩后交接用户原话、补充、决定、有效报告及未完事项。[修订规则][ref-draft] · [运行输出][ref-output] | 子阶段接收需求、计划、已答决定与关注点，修复接收选中的发现。[执行器][runner] | 待验规划→评审→修订→实现→修复，跨会话恢复后仍可核实同一决定、来源及未完项；字节统计由第六批复核。 |

### 第三批 · 工程、检查与交付物

| 核对项与参考依据 | Codex 基线及对应实现 | 批次验收 |
| --- | --- | --- |
| 代码计划和两种评审共用十三项工程维度，实现与修复按计划验证和解释偏离。[十三项工程规则][ref-engineering] | 基线已有通用验收及逐文件覆盖，尚无十三项的完整交接。[协议][protocol] · [执行器][runner] | 待验代码、纯文档和混合交付三种任务。代码逐项写取舍或不适用原因，计划评审核对真实调用方，执行记录偏离及检查，成果评审逐项核证。 |
| 项目命名检查。命令用参数数组，规划、实现、修复、成果评审读取同一配置，配置无效在写入前报告。[配置规则][ref-internals] | 执行报告已有验证项、失败原因和完成状态校验。[执行器][runner] · [流程实测][workflow] | 待验命令与退出码、部分未执行原因、失败却自报完成、配置无效时 `doctor/status` 说明原因。成果评审者独立复核，保留原有断言。 |
| 逐文件审查、修复接续、删除或类型变更和局部覆盖。[参考逐文件要求][ref-result] | PR #4 已合并。首次 37 项中 1 项只读一部分、1 项未读；仅修 1 个文件后仍保留两项，最后补读取证才通过。[覆盖回归][coverage-tests] · [三轮实测][coverage-smoke] | 保留旧报告无证据、文件再改、损坏快照、修复只动一处、分批补读的回归。后续工程和文档结论应与覆盖记录同时成立。 |
| 文档、配置、PDF、Word、图片和混合成果应使用适合的读取方式。[按交付物评审][ref-review] | 通用交付记录已有证据及受限结论。基线缺按类型核对事实、示例、来源及版面的说明。[协议][protocol] | 待验链接和来源、代码与示例不一致、二进制可渲染与不可读取两条路径。记录实际页码或范围及工具限制。 |
| 网页交互由主会话用 Playwright MCP 验收并在修复后复测。[浏览器规则][ref-browser] | 已记录工具、URL、步骤、预期、实测和证据，含原场景与邻近回归。[Codex 浏览器规则][browser] · [已验场景][browser-smoke] | 在混合交付中保留代码未读状态；用真实页面复测原缺陷，区分环境受阻与产品缺陷。快照排除规则另归第四批。 |

十三项依次为模块与接口、方案与取舍、架构一致性、数据与状态、可维护性、可扩展性、兼容与迁移、安全、稳定性、可观测性、性能与容量、测试计划、发布／风险与回滚。参考 PR #12 的五项和 #24 的十一项是历史版本。[工程规则][ref-engineering] · [变更记录][ref-changes]

### 第四批 · 快照、项目配置与升级

| 核对项与参考依据 | Codex 基线及对应实现 | 批次验收 |
| --- | --- | --- |
| Git 可选，快照记录增加、删除、类型、可执行位和工作区漂移。[文件快照][ref-snapshot] | 已按文件指纹核对交付、评审和执行前基线，包括未跟踪文件和符号链接。[快照][snapshot] · [覆盖回归][coverage-tests] · [启动前漂移][launch-tests] | 用 Git 和普通文件夹的同一夹具检查改名、增删、类型变化、执行位；保留启动前最后一次核对。 |
| 文件与目录排除、按项目类型识别生成目录、规则哈希及升级后重新评审。[配置规则][ref-internals] | Codex 使用固定排除，技能升级改变工作区指纹，可使旧评审失效。[快照][snapshot] · [安装说明][kit-guide] | 待验规则替换、无效路径、路径匹配范围、排除生成的测试数据库、规则变动旧票失效。状态和报告披露实际排除项。 |
| 受限的文本原文备份。参考版单文件 1 MiB、每快照新增 32 MiB、按哈希去重，并记录跳过原因。[参考实现][ref-snapshot] | Codex 基线只记录指纹，缺可取回的原文。[快照][snapshot] | 待验 UTF-8、二进制、预算外、重复内容及未提交的文本，记录可恢复范围。交互式回退属于单独提案。 |
| 配置发现、旧任务与升级，系统别名及本机 CLI 路径。[内部约定][ref-internals] | Codex 使用项目内 `.agents/skills` 和 `.codex-workflow`，能打开旧任务、检查混装，识别物理根路径。[命令入口][cli] · [旧任务回归][store-tests] · [路径回归][transport-tests] | 待验缺省与损坏配置、旧计划／报告、升级后仍可选择任务，以及过期票据显示的补验路径。Claude 专有的历史目录和机器路径由原宿主管理。 |

### 第五批 · 长运行、传输与恢复

| 核对项与参考依据 | Codex 基线及对应实现 | 批次验收 |
| --- | --- | --- |
| 长任务等待、进度和子进程退出，识别残留管道。[运行约定][ref-runtime] | 有 App Server 运行事件和中断后恢复交付。子进程退出、已交付、自测或评审通过分别留证。[传输][transport] · [恢复回归][runner-tests] | 待验轮询同一运行、运行结束仍有管道、最后输出和后续文件变化、取消前后是否已发送。保留部分写入，状态明确下一步。 |
| 丢回执、明确未发送、线程丢失、占用和跨会话接管。[恢复规则][ref-resume] | 写入前调度日志、历史读取、已保存响应和文件指纹参与判断；只有已证实未发送才可自动重试。[运行回归][runner-tests] · [传输回归][transport-tests] | 待验接管保留原 run，旧会话不能回答新问题；明确丢失与暂时占用分流，重建须明确选择。核查启动前失败、已发未确认、完成未落盘三条路径。 |
| 只读沙箱、写入审批、实际模型和可选传输。参考版默认 App Server，可配置 `codex exec` 回退，回退遇到需额外审批的操作即失败。[参考传输与权限][ref-internals] | Codex 基线要求支持 App Server 的 CLI。计划评审只读，写入受宿主审批约束，子阶段校验启动设置并记录实际模型和推理强度。[传输][transport] · [模型回归][runner-tests] | 保留启动设置不符、批准与拒绝、提问时子进程退出的回归。补验当前宿主的审批路径，记录 App Server 不可用时的诊断与实际可用的回退方式。Claude 权限钩子由 Codex 宿主审批替代。 |
| 锁和占用、并发写入及恢复所有权。[运行约定][ref-runtime] | 同一工作区只允许一个写入者，已测试并发占用、短锁持有者退出、原子保存和失败回滚。[状态回归][store-tests] | 待验短期占用重试到截止、活进程不可解锁、死进程恢复和锁内快照重验。第六批在多个平台重复最易抖动的场景。 |

### 第六批 · 压力、文档、上下文预算与发布

| 核对项与参考依据 | Codex 基线及对应实现 | 批次验收 |
| --- | --- | --- |
| 离线矩阵与可选压力工作流。参考压力可选平台、用例和次数，默认每组 20 次。[参考压力工作流][ref-stress] | 已有三平台 × Node 20/22 六项常规 CI，以及并发、丢回执、启动漂移用例。[常规 CI][ci] · [并发][store-tests] · [漂移][launch-tests] | 待验独立手动压力入口、平台与用例选择、重复计数和失败定位。分别记录本仓常规 CI 与重复运行次数。 |
| 按阶段读取、入口字节预算、小输出及长计划局部编辑。[分发完整性测试][ref-manifest-tests] · [输出测试][ref-output-tests] | 已有按需浏览器规则、命令目录与安装哈希；保存和上下文读取仍可返回完整对象。[总入口][skill] · [分发校验][manifest] | 待验逐入口实际读取链和字节上限，含浏览器／工程规则的条件加载；记录同一份长计划迭代的输入输出量、可按需查看的详情及保留的决定。 |
| 安装、升级、使用示例、中文、真实路径与实际终端复验。[参考安装与手测][ref-manual] | README、清单、UTF-8 中文入口、终端和浏览器实测可查。`doctor` 检查混装和宿主能力。[安装说明][kit-guide] · [终端实测][terminal] · [清单][manifest] | 安装到干净的 Git／非 Git 项目；复验中文路径、既有项目技能、历史任务、诊断及六项 CI。发布说明记录升级影响、实际运行环境和未验证面。 |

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
[protocol]: ../.agents/skills/kit/references/protocol.md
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
