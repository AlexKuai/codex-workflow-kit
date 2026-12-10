# 公开入口、阶段交接和回归映射

参考版本为 `69f4470`，Codex 版本为 `d9e14d7`。入口来自参考版本实际分发的 18 份 SKILL.md，参数另与中文 README、命令契约测试交叉检查。尖括号表示必填，方括号表示选填。下表的结论只适用于该行描述的行为。[参考入口](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/tree/69f4470/.claude/skills) · [参考命令表](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470/README.zh-CN.md#5-命令速查) · [Codex 命令定义](../.agents/skills/kit/scripts/commands.mjs)

| 参考入口及参数 | Codex 入口 | 实际行为和判定 |
| --- | --- | --- |
| `/chatgpt` | `$kit` | 已对齐。空项目显示命令和下一步，已绑定则给当前任务状态。 |
| `/chatgpt-new <需求描述>`、`/claude-new <需求描述>` | `$kit-new <需求描述>` | 宿主等价。两条规划路线按本项目约定合并至当前主会话。保存原需求、任务标题和绑定；重复请求不覆盖后选任务。新任务以英文短名标识和命名目录，已有 UUID 继续有效。 |
| `/chatgpt-plan [补充需求或讨论内容]`、`/claude-plan [补充需求或讨论内容]` | `$kit-plan [补充需求或讨论内容]` | 宿主等价。原任务续写和换方案都保留已有交付、原话和问答；有待核对成果时先展示选择。参考主会话作者还能取消未发布的草稿，见 S1。 |
| `/claude-review-plan [关注点]`、`/chatgpt-review-plan [关注点]` | `$kit-review-plan [关注点]` | 宿主等价部分为独立只读评审、真实问答、报告及当前票据。明确要求只查局部时，计划侧的未查范围和完成度有缺口，见 S3。 |
| `/chatgpt-revise-plan [修改重点]`、`/claude-revise-plan [修改重点]` | `$kit-revise-plan [修改重点]` | 宿主等价。由主会话沿用旧正文和目标，按来源记录每条处置。目标改变、工作区漂移、阻塞发现均影响能否沿用评审。 |
| `/chatgpt-implement` | `$kit-implement` | 已对齐的正常路径为核对计划、有效评审或用户明确跳过、独立执行、自测及提交交付记录。失败但确认零改动后重试同版的条件不同，见 S4。 |
| `/claude-review-result [关注点或验证要求]` | `$kit-review-result [关注点或验证要求]` | 已对齐的部分包括代码逐文件、只看一部分时保留未查项、跨轮接续和 Playwright 验收。执行命令的独立交接和用户批准的小调整仍有差距。 |
| `/chatgpt-fix [问题编号或修改重点]` | `$kit-fix [问题编号或修改重点]` | 两端均可按有效成果报告修复并再评审。缺陷以外的范围内建议见 S2。 |
| `/chatgpt-status` | `$kit-status` | 已对齐的部分包括只读查询、任务阶段、当前绑定和下一步；逐阶段模型历史、短暂占用的读取另有差距。 |
| `/chatgpt-use <任务ID>` | `$kit-use <任务ID>` | 已有任务按主会话独立绑定；本包缺参时列候选，接管运行需在选定后显式恢复。 |
| `/chatgpt-resume` | `$kit-resume` | 支持接续原绑定、草稿、部分回答和中断记录，可能派发过的写入先核对。无待办时参考包可在原子线程请求只读回顾，本包返回持久化状态，见 S5。 |
| `/chatgpt-doctor` | `$kit-doctor` | 能诊断 CLI、清单内缺失或改动、快照及 Git。清单外遗留文件和运行期间 Kit 自身变更的识别另见历史与运行索引。 |
| `/chatgpt-unlock` | `$kit-unlock` | 手动核对旧锁、拒绝解活锁的目标相同；自动回收范围和并发等待行为另见运行索引。 |
| `/claude-review` | `$kit-review-help` | 已对齐。提供两类评审的可选参数及用法。安装副本的真实 Codex 调用已返回两条命令。 |

Codex 另有 `$kit-list`、`$kit-model`。完整交互示例和含参数的双写法可查[命令映射](WORKFLOW-COMPARISON.md)及[终端安装验收](RELEASE-SMOKE.md)。

## 会改变用户操作结果的阶段差异

| 编号及触发条件 | 参考包结果 | Codex 结果与证据 | 复测通过条件 |
| --- | --- | --- | --- |
| S1　已有可实施的计划，打开新规划后决定取消本轮草稿 | `plan-cancel` 核对票据，取消后恢复上一个阶段；夹具恢复为 `approved`。旧票据不能取消新草稿。 | 确认缺口。安装副本返回「未知操作 plan-cancel」，再次 `resume` 仍是同一草稿。已有更换方案或放弃成果评审草稿的路径不能完成此操作。 | 旧计划与有效评审仍可使用，未发布的问答不能渗入后续规划；重复或过期票据不能取消其他草稿。 |
| S2　成果没有功能缺陷，用户在评审里明确批准范围内的按钮文案调整，随后按 R1 修复 | 将用户要求记录为已批准建议并编号。双端探针中，参考 runner 接受带该决定的报告及 `fix R1`，离线子进程写出新文案。 | 确认缺口。本包接受 `kind:suggestion` 的 R1，随后拒绝 `fix`，原文案保留。把建议伪报为缺陷会改变历史记录。 | 明确批准、当前报告和交付范围三项都满足时可按编号修复；普通建议继续留在报告，越界变更走规划。 |
| S3　计划评审明确要求“只查接口” | 参考协议要求列出未查范围、说明检查不完整。普通关注点只增加重点。 | 确认协议缺口。成果评审已有局部范围和 `incomplete`；独立计划评审只接收关注点和 `passed/changes-requested/blocked`，没有同等的局部判定或放行约束。属于协议和状态审查，未声称每个模型都会误判。 | 普通关注点仍完整评审，明确局部时列出遗漏范围，不能作为完整通过的评审。 |
| S4　独立执行已确认失败，工作区确实未变，用户明确要求重新执行同版 | 参考测试只允许 `execution-failed` 且确证零变化的交付重新获准；变化未知、有改动或仍运行均被拒绝。 | 确认执行条件差异。`evaluateGate` 对已有同版 delivery 统一拒绝；能在派发前恢复或修订受阻计划，但归档后缺少上述明确重试路径。 | 在不确定派发、残留活动、快照漂移和模糊回执仍受保护的前提下复核参考允许的窄情形。 |
| S5　用户显式恢复一个没有待办的任务，希望回顾原会话 | 有明确的任务线程 UUID 时可在原线程发起只读回顾，说明已完成事项与下一步。 | 能读取原状态、运行及报告，但无待办时 `resume` 直接返回摘要，未请求原子线程的回顾。原生 `codex resume` 恢复主会话解决的是另一层需求。 | 使用可核查的原记录提供完整回顾，清楚区分产物摘要及调用原线程；不重复实现。多子线程任务需定义所回顾的交付。 |

S1、S2 的两端安装探针为 `node validation/audit-stage-probe.mjs <参考仓库工作树>`，仅对可信参考仓库运行。夹具模拟子模型，实际运行两个包的阶段与门控；测试的成功表示复现了审计基线上的差异。S3–S5 的判定依据为发布协议、门控源码及参考测试。[安装探针](audit-stage-probe.mjs) · [参考计划与成果指令](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/tree/69f4470/.claude/skills/chatgpt/references) · [Codex 执行器](../.agents/skills/kit/scripts/runner.mjs) · [Codex 门控](../.agents/skills/kit/scripts/store.mjs)

## 参考测试文件的去向

以下 17 个文件与[运行层的 10 个文件](audit-runtime.md)合计 27 个。对应表示核查同一用户行为；表内差异及证据边界优先于测试数量。[参考测试目录](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/tree/69f4470/validation)

| 参考测试文件（省略 .test.mjs） | 场景及本包对应验证 |
| --- | --- |
| auto-task | 自动命名、冲突、重放、绑定和创建中断。[任务存储](store.test.mjs) · [复制安装的命令入口](cli.test.mjs) |
| blocked-revise | 阻塞或部分结果、零变更、后续文件变化、从执行报告修订。[分流](routing.test.mjs) · [覆盖](coverage.test.mjs) |
| claude-planning | 主会话规划、问答、草稿过期、评审及跳过、取消草稿。[草稿](plan-drafts.test.mjs) · [决定](plan-decisions.test.mjs) · S1 |
| code-focus | 十三项工程维度、既有约定、命名检查和独立复测。[工程](engineering.test.mjs) · [项目检查](named-checks.test.mjs) |
| command-contract | 必填／选填、命令表、普通文件夹、原会话绑定。[清单生成](manifest.mjs) · [命令实测](V2-TERMINAL-SMOKE.md) |
| entrypoints | 技能发现、按需读取、宿主权限、阶段收尾语言和实际模型。[读取预算](reading-budget.test.mjs) · [现行调用协议](../.agents/skills/kit/references/protocol.md)。语言及展示要求见下文。 |
| goal-contract | 三类交付目标、兼容旧记录、实际变化、自报和验收分开。[目标契约](contracts.test.mjs) · [修订](plan-decisions.test.mjs) |
| handoff | 提问、目标、决定和报告跨阶段传递；参考实现另有独立命令证据。[执行流程](runner.test.mjs) · [独立核验](named-checks.test.mjs) · [历史差异](audit-history.md) |
| interactive | 逐题解释、原样保存、补答、重启、回答后接续。[问答](questions.test.mjs) · [宿主与子进程](run-recovery.test.mjs) |
| next-step-hints | 按结果建议修复、自测再评、换方案、完成后接续。[阶段分流](routing.test.mjs) · [公开入口](cli.test.mjs) |
| optional-review | 未评计划须明确跳过，已改动／篡改／未完成报告、评审后再次实施的区别。[门控](store.test.mjs) · [选择流程](routing.test.mjs) · S4 |
| output-view | 日常回执、原文索引、未答题和票据、长计划迭代。[回执测试](output-view.test.mjs) · [实测字节](LONG-PLAN-SMOKE.md)。Codex 技能传 `--compact`，独立调用省略它取得完整 JSON。 |
| plan-drafts | 局部编辑、票据与重试、保留原文、评审处置累计。[草稿](plan-drafts.test.mjs) · [累积决定](plan-decisions.test.mjs) · S1 |
| result-review | 当前／过期／未完成／旧版报告、未读项、后续修复和错误分类。[覆盖](coverage.test.mjs) · [产物](deliverables.test.mjs) · S2、S4 |
| review-focus | 附加重点、只查子集、自测发现与用户批准的建议。[成果协议](../.agents/skills/kit/references/review-result.md) · S2、S3 |
| session-review | 跨会话选任务、并发票据、问答导出失败、交付后工作区变化。[问答](questions.test.mjs) · [运行接管](run-control-cli.test.mjs) · [报告发布](coverage.test.mjs) |
| workflow | 新建到复测闭环、存储边界、子模型来源、同一版本和原文约束。[运行器](runner.test.mjs) · [模型与终端记录](V2-WORKFLOW-SMOKE.md) · [运行审计](audit-runtime.md) |

## 手测证据适用范围

参考人工清单 M1–M3 涵盖部分回答、流程选择、真实审批 UI。本包有问答与门控夹具；原生 TUI 已验证技能补全与会话恢复，工作区内真实写入已验证宿主审批配置。两端所有卡片按钮、权限拒绝后恢复的可见反馈仍应在相应宿主逐项核实。M4–M7 的逐文件取证、Playwright 找缺陷及修复复测、原运行接管、主会话作者路线分别有既有实测。M8 的混装诊断、M9 的模型归属、M10 的执行命令交接仍见本轮缺口。既有操作记录与本轮离线回放分列。[参考手测清单](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470/MANUAL-TEST.md) · [终端](V2-TERMINAL-SMOKE.md) · [浏览器闭环](V2-WORKFLOW-SMOKE.md) · [真实运行与接管](RUN-RECOVERY-SMOKE.md) · [安装升级](RELEASE-SMOKE.md)

参考技能还约定进度和最终反馈使用中文、逐阶段显示实际模型；本包公用协议按用户语言报告，要求用户发起下一阶段，但未要求每次展示实际模型。参考部分入口在宿主元数据层限制模型主动发起；本包目前依靠阶段指令与 runner 门控。中文使用场景已有验证，跨语言收尾和自动选择阶段的宿主行为需单独验收。这些差异均不能从查看 `status` 或通过离线测试直接推定为一致。
