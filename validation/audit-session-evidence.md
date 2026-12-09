# 从维护会话核对已发布的工作流行为

参考包以已合并 PR #25 的 `69f4470` 为准，Codex 包以已合并 PR #10 的 `d9e14d7` 为准。参考包的 PR 编号用于定位行为首次发布或修正的时间。两边同号 PR 属于不同仓库。[参考包发布树](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/tree/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e) · [Codex 发布树](https://github.com/AlexKuai/codex-workflow-kit/tree/d9e14d7d29d130ec27eb5f7e70967181f214014f)

## 证据范围与计数

逐行解析三份 JSONL，以消息标识去掉接续会话继承的重复事件，再按 UTC 时间排列。对每段记录连接用户输入、提问卡片的回答、助手面向用户的决定、实际工具调用与回执，最后查发布树中相应的命令、代码和测试。表中的实现结论要求发布文件可复核。时间索引中的检查和发布活动属于历史记录，本报告的源码核对另列在右栏。

| 来源 | UTC 日期 | JSONL 行数 | 独立输入¹ | 助手正文块 | 工具调用 / 对应回执 |
| --- | --- | ---: | ---: | ---: | ---: |
| 第一份主会话 | 11-26 至 12-03 | 7,852 | 29 | 250 | 756 / 756 |
| 接续的主会话 | 12-03 至 12-08 | 6,941 | 32 | 136 | 513 / 513 |
| 嵌套的资料调查 | 12-08 | 45 | 1 项父任务 | 2 | 6 / 6 |
| 合计 | 2026 年 | 14,838 | 61 次主会话输入，1 项委派 | 388 | 1,275 / 1,275 |

¹ 按事件计数，同一用户重发同文仍计为一次输入。这里剔除了工具回执、自动续篇摘要、客户端控制消息和后台完成通知。两份主会话共有 286 条重复的用户或助手事件，其中包括 92 对工具调用与回执。另有 41 次提问工具调用，其中 38 次返回常规回执，3 次返回工具错误。卡片未答或工具报错均不能作为用户选择。全部工具回执中有 28 次标记错误，其中 25 次来自命令工具。嵌套任务的六次调用均为只读网页取材，没有对项目执行写入。

## 按时间追溯需求、决定与实际结果

日期取自维护记录。提交或合并日期可能落在相邻日。例如 12-08 UTC 的工程维度讨论在发布记录中列为 12-09。表内同一行的多个 PR 对应连续的修订，可从其合并差异追到原始文件。

| 记录时段 | 已落地的决定及工具或实机反馈 | Codex 发布包的对应依据 |
| --- | --- | --- |
| 11-26，参考 #1 | 审阅浏览器场景时发现取证生成的文件会使票据过期。加入对单个文件的快照排除，评审中扫描规则变化要重新取证。按阶段拆分阅读材料，只有显式进入重规划或修订才开启相应流程。检查同时触及技能、快照实现与回归。[参考 #1](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/1) | 快照记录规则指纹和范围变化，按阶段读取对应协议，网页证据默认放任务证据目录。[快照策略回归](snapshot-policy.test.mjs) · [浏览器协议](../.agents/skills/kit/references/browser.md) · [入口预算](READING-BUDGET.md) |
| 11-26 至 11-27，参考 #2 | 保留原入口并发布第二条规划路线。当前会话写计划，独立执行者只读审计划，作者按结论修订。规划草稿、问题、评审有效性和启动实施前的选择沿用共同任务状态。后续工作涉及仓库交付。[参考 #2](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/2) | Codex 采用主会话规划、独立 CLI 评审这一条路线。新建、恢复与修订通过同一套票据和目标约束接续。[命令映射](WORKFLOW-COMPARISON.md) · [草稿回归](plan-drafts.test.mjs) · [修订回归](plan-decisions.test.mjs) |
| 12-01，参考 #3–5 | 成果评审先查改动源码、调用方和测试，网页再以 Playwright 验收。新增仓库首页和换行配置分别独立发布，解决入口文档可发现性和跨平台文本差异。[参考 #3](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/3) · [#4](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/4) · [#5](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/5) | 文件覆盖与网页场景分别保存。混合交付的实测含代码、文档及网页证据。安装首页说明包的位置和覆盖方式。[成果评审](../.agents/skills/kit/references/review-result.md) · [交付物实测](DELIVERABLE-REVIEW-SMOKE.md) · [安装实测](RELEASE-SMOKE.md) |
| 12-02，参考 #6–9 | 清单可发现混装。通过别名目录启动、跨系统文件占用和偶发测试失败，促成路径修正、死进程短锁回收、按实际时间等待、调整测试夹具和压力重复。文档中统一执行后端名称，保留原命令前缀。[参考 #6](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/6) · [#7](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/7) · [#8](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/8) · [#9](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/9) | Codex 覆盖混装、解析真实目录、跨进程写入竞争和故障恢复。命令前缀随 Codex 技能模型适配。这些基础设施修正不增加产品阶段。[安装诊断](RELEASE-SMOKE.md) · [路径与末尾事件回归](transport.test.mjs) · [锁等待](lock-wait.test.mjs) · [压力场景](STRESS.md) |
| 12-02 至 12-03，参考 #10–11 | 阶段结束和状态应显示实际模型。跨平台 CI 还暴露了 UTF-8 输入分块问题。一次真实文档任务促成三项调整，包括调查时允许修改的范围可为空、只新增资料时提示继续规划、默认回执压缩并保留详情。[参考 #10](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/10) · [#11](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/11) | 只读调查、只新增资料的选择和紧凑回执有对应行为。子 CLI 校验实际模型，主会话产物的分阶段归属见下表。[目标约束](contracts.test.mjs) · [规划选择](routing.test.mjs) · [回执测试](output-view.test.mjs) · [运行测试](runner.test.mjs) |
| 12-03，参考 #12–13 | 对代码任务增加设计取舍、按源码评计划、实际运行项目具名检查，并在四类阶段之间交接相关证据。只需报告结果的回执取消重复的整份计划或历史，较长交付提供详情位置。[参考 #12](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/12) · [#13](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/13) | 具名检查将名称、命令、退出码和证据带到成果评审，配置错误会阻止写入阶段启动。完整输出和按需详情均保留。[检查回归](named-checks.test.mjs) · [阶段输出](output-view.test.mjs) |
| 12-04，参考 #14–16 | 实施被计划错误阻塞且未改文件时，可直接按执行报告修订。长计划用预填草稿局部编辑，评审处理集中在同一张累计表。恢复原会话后沿用任务绑定，只有留有草稿、问答或中断工作时才需恢复工作流。[参考 #14](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/14) · [#15](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/15) · [#16](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/16) | 实现受阻已有独立的修订来源，旧评审能否继承取决于目标、工作区和未解决的发现。长计划可读取指定行并带草稿凭据保存。新主会话接手需显式绑定。[修订回归](plan-decisions.test.mjs) · [长计划实测](LONG-PLAN-SMOKE.md) · [恢复协议](../.agents/skills/kit/references/resume.md) |
| 12-07，参考 #17–19 | 对两类评审，用户追加重点时仍执行完整清单，明确只审一部分时应说明遗漏范围；成果通过后，用户可批准目标内的小改。示例改为通用说法。一项 CI 用例原先可能把摘要字符换成相同字符，单独调整用例，确保每次确实发生篡改。[参考 #17](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/17) · [#18](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/18) · [#19](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/19) | 成果侧会保留未读文件和部分范围，修复绑定当前报告和编号。计划评审及已批准建议各有一处差距，见下表。摘要用例的修正属于参考仓库测试历史。[文件覆盖回归](coverage.test.mjs) · [实际入口回归](cli.test.mjs) |
| 12-07 至 12-08，参考 #20–22 | 用户自测发现可复现缺陷，要先补入本轮成果评审再修；想更换方案可在原任务重新规划。随后把两条路线写入实际阶段结束提示，并纠正失败无改动、已有部分写入、已通过和切换任务后的下一步。嵌套资料调查在这个时段进行。[参考 #20](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/20) · [#21](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/21) · [#22](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/22) | 规划前有带票据的选择，写入后的独立取证可区分已确认缺陷与建议。修复先核对当前目标编号，状态提示区分已通过与仍有待办。[路由回归](routing.test.mjs) · [修复回归](runner.test.mjs) |
| 12-08，参考 #23–25 | 文件多、文件长时分批读完；修复后应补前一份报告遗留的未读文件。浏览器规则拆分为按需读取。代码审查维度先扩到十一项，后增列数据与状态、可观测性等，最终为十三项；先前的五项和十一项均是历史阶段。[参考 #23](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/23) · [#24](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/24) · [#25](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/25) | Codex 跟踪逐文件阅读、保留未完成项并支持复审。代码任务五个阶段复用十三项规则，纯文档按交付目标验收。[覆盖实测](REVIEW-COVERAGE-SMOKE.md) · [工程阶段实测](ENGINEERING-SMOKE.md) · [规则读取预算](READING-BUDGET.md) |

## 基线中仍可观察到的差距

| 已发布行为 | Codex 基线的实际边界 | 用户可观察到的影响 |
| --- | --- | --- |
| 参考 #10 在状态中分别列出计划作者、计划评审者、最后执行和成果评审者的模型，未知值留空。[参考状态实现](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/.claude/scripts/chatgpt-workflow.mjs#L611-L615) | 状态读取任务当前的模型校准以及子运行的请求值和实际值。主会话保存计划和成果评审时，标准入口没有把当时模型作为独立阶段的来源显示出来。[状态实现](../.agents/skills/kit/scripts/kit.mjs) · [产物保存](../.agents/skills/kit/scripts/store.mjs) | 另一个主会话接手或之后切换模型时，仅凭当前校准和最近子运行，无法确认旧计划、旧成果评审各由哪个模型生成。 |
| 参考 #17 对计划、成果两类评审都要求，附加重点仍查共同清单，明确仅查子集须列出遗漏并标记检查不完整。[参考共同规则](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/.claude/skills/chatgpt/references/review.md#L22) | 成果评审已有记录排除范围和降为不完整的机制。独立计划评审传入 `focus` 和通用检查要求，计划报告只接受 `passed`、`changes-requested` 或 `blocked`，未明确规定子集评审如何记录剩余范围与阻止整体验收。[计划评审提示与格式](../.agents/skills/kit/scripts/runner.mjs) · [状态与实施门禁](../.agents/skills/kit/scripts/store.mjs) | 用户只要求核对某个接口时，计划报告可能以局部证据给出可直接实施的通过结论。实际运行是否发生取决于评审者，本项判断依据为已发布的协议。 |
| 参考 #17 允许成果通过后将目标内的小改记为用户已明确批准的建议，编号后交给修复命令。[参考用户路径](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/README.zh-CN.md#L330-L336) | Codex 成果报告区分 `suggestion` 和 `defect`，修复入口及运行门禁只接受已确认的 `defect`。普通建议可保存，用户明确批准后仍没有对应的可修复状态。[修复入口](../.agents/skills/kit-fix/SKILL.md) · [修复门禁](../.agents/skills/kit/scripts/store.mjs) | 在既有目标内调整一句文案，按建议如实记录后无法按该编号启动修复；同任务重新规划是现有路径。自测发现的真实缺陷仍可按编号修复。 |

在独立临时目录调用发布包的状态存储接口复核了这三项。预设当前任务模型后保存一份含两项交付的计划。计划评审正文明确记录只查第一项，提交 `passed` 后，实施门禁当场返回 `ok:true`。随后保存一份含用户已批准的 `suggestion` 的成果报告，按该编号调用修复门禁得到 `ok:false`。同一任务上可取到预设的任务模型，计划和成果评审对象都没有独立模型值。此处验证的是状态与门禁可接受的输入；评审文字由夹具提供。库内现有回归也断言，单独选建议编号时修复门禁关闭。[状态存储与门禁](../.agents/skills/kit/scripts/store.mjs) · [编号修复回归](store.test.mjs)

早于首份会话的已发布行为可由初始树及变更记录补证。其中包括非 Git 项目以文件快照衡量工作区、已派发写入的中断核对、部分回答归档、原线程被占用或删除后的恢复，以及子进程退出后遗留管道的处理。后续包已用任务绑定、原运行 ID、只读历史和指纹核对承接这些场景。该部分的依据是发布代码和验证记录。[参考变更记录](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e/CHANGELOG.md) · [Codex 恢复实测](RUN-RECOVERY-SMOKE.md) · [问答回归](questions.test.mjs) · [传输回归](transport.test.mjs)
