# 参考仓库已发布行为的历史索引

审计基线为参考仓库 `69f4470cb0ee1d2e10f23dd9a133187524ab1c7e`、Codex 仓库 `d9e14d7d29d130ec27eb5f7e70967181f214014f`。以参考基线可达的 Git 对象为全集，共 66 个提交，含 1 个根提交、40 个普通改动和 25 个双亲合并。公开 PR #1–#25 均已合并，合并 SHA 与本地记录一致。按每个改动相对父提交的 diff、合并结果树、末版源码及公开变更记录核对。早于根提交的日期来自根提交中保留的发布说明，不能据此另算 Git 提交。[参考源码](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/tree/69f4470cb0ee1d2e10f23dd9a133187524ab1c7e) · [发布记录](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470/CHANGELOG.md) · [Codex 基线](https://github.com/AlexKuai/codex-workflow-kit/tree/d9e14d7)

下表的 **PR** 链接可查看完整补丁和原作者验证记录。普通提交列保留同一 PR 中可以单独定位的行为。表中“回归”指 Codex 仓库可运行的测试文件，历史测试次数属于相应仓库当时的记录。

| PR / 合并 SHA | 普通提交 | 实际发布的变化，以及后来如何演变 | Codex 对应行为或差异 |
|---|---|---|---|
| 初始发布 | `9228fc0` | 14 个入口。Codex 子会话规划、实现和修复，Claude 评审。目标契约区分调查和修改；Git 可选，快照、报告、评审与批准绑定版本。主会话可查看状态、选择任务、恢复、解锁，支持运行时提问、部分回答和取消。详见下方根提交中的历史。 | 16 个 Kit 入口的分工及两处评审选择见[命令与阶段对照](WORKFLOW-COMPARISON.md)。[目标契约](contracts.test.mjs)、[运行接管](run-recovery.test.mjs)、[运行问答](questions.test.mjs)分开核对。 |
| [#1](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/1) · `7e98006` | `1f825e9` | 将共用规则拆成按动作加载的文件，规划和修订只允许用户触发；增加逐文件排除、调查写入警告；成功后消费指定 inbox 请求（首次 new 和失败保留）；只认可精确匹配的本包批准权限变更。公开变更说明移至 CHANGELOG。 | 有[读取预算](reading-budget.test.mjs)、[排除规则](snapshot-policy.test.mjs)及[调查异动验收](contracts.test.mjs)。Codex 使用原生权限和标准输入或输入文件，参考版 inbox/Claude 设置特例属于其宿主接口。 |
| [#2](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/2) · `205389c` | `7445068` | 增加 Claude 新建、规划、修订及 Codex 只读计划评审，共 18 个入口。两条路线并存；新路线通过票据保存计划/问题/答案，首个子线程携带原需求，合约变化决定评审沿用。 | 主会话规划、CLI 评计划、主会话修订保留这条路线；早期子会话规划路线未设独立入口。[阶段路由](routing.test.mjs) · [计划决定](plan-decisions.test.mjs) |
| [#3](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/3) · `f98111a` | `50af7e6` | 成果报告先列变更和代码审查，再做网页操作，记录已读数量和实际检查；#23 补足前轮未读范围。 | [成果评审规则](../.agents/skills/kit/references/review-result.md)与[覆盖回归](coverage.test.mjs)分别处理文件覆盖及浏览器验证。 |
| [#4](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/4) · `5a2b74b` | `a92b363` | 增设仓库首页和命令速查，参数一致性测试覆盖该表，完整手册保留于独立中文文档。 | [中文首页](../README.md)与[分发生成校验](manifest.mjs)提供入口。 |
| [#5](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/5) · `08dd612` | `b71368a` | 固定 LF 检出并断言属性文件。#4、#5 同源并行，此合并相对第二父提交多出 #4 的 README 及配套改动。 | [属性文件](../.gitattributes)及清单 LF 归一化可独立核实。 |
| [#6](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/6) · `c8df942` | `d9d38f2` · `2dbbbcc` · `095fb72` · `d0749f2` | 首页和评审交接按作者选修订入口；增加 MIT 授权、三系统 × Node 20/22 离线 CI；将成果检查从共用评审文件移出。 | 有[授权文件](../LICENSE)、[六项 CI](../.github/workflows/test.yml)、[入口读取预算](reading-budget.test.mjs)。修订由主会话统一负责。 |
| #6 续 | `967dc67` · `43fe083` | 扩充运行期间的本包指纹至新规划入口；doctor 独立核对 LF 归一化清单，报告缺失、变化、包目录额外文件及旧版本无清单。动态加载允许部分安装仍返回诊断。 | doctor 有缺失和变化诊断。运行期独立包指纹以及清单外旧文件提示有差异，详见复核记录。 |
| #6 续 | `90522b4` · `455795a` | 整理仍需实机确认的事项及 M1–M8 清单；runner/hook 用真实路径判断是否直接启动，补目录连接场景，修正跨平台占用/可读性测试。 | [复制安装实测](RELEASE-SMOKE.md)、[终端记录](TERMINAL-SMOKE.md)及[可执行文件发现](../.agents/skills/kit/scripts/transport.mjs)可查。Codex 的 kit.mjs 直接分派 argv，无同型直接启动判定或 Claude 权限 hook。 |
| [#7](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/7) · `f7863eb` | `7da4f7b` · `3f4e65f` | 短锁等待时自动回收已退出 PID，以回收守卫及二次 pid/inode 核实避免争抢；文件占用重试由次数改为截止时间，保存状态约 10 秒、常规约 1 秒。 | Codex 绑定锁自动回收，常规任务锁与工作区写锁需显式解锁。Windows 原子重命名最多等约 2 秒，状态锁竞争另等约 15 秒。[状态实现](../.agents/skills/kit/scripts/store.mjs) · [进程竞争测试](lock-wait.test.mjs) |
| #7 续 | `3847917` · `43816e6` | 轮询 fake app-server 的 JSONL 时忽略未换行尾部；延长 Windows 持锁测试夹具延迟，后被 #8 的显式文件握手取代。 | 均属于测试夹具。Codex 有独立[传输夹具](fixtures/transport-server.mjs)及双进程锁测试。 |
| [#8](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/8) · `5bb1638` | `730c24d` · `abef598` · `41ca1df` | 持锁进程取得文件后发信号，fake 回合等到标志才继续；新增 stress 工作流并记录重复实验。常规 push 限 main，PR 不再重复触发。 | 常规矩阵一致。参考 stress 支持 `stress/**` 推送、手动指定测试文件与模式；Codex 手动选择固定的等待锁、并发写入和启动漂移三组。[压力工作流](../.github/workflows/stress.yml) · [执行记录](STRESS.md) |
| [#9](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/9) · `f724503` | `86f932c` | 文档、显示标题、会话错误提示统一称 Codex，保留既有命令、环境变量和任务目录。 | Codex 使用自己的 `$kit-*` 入口和 `.codex-workflow/`，角色名称见[首页](../README.md)。 |
| [#10](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/10) · `202aa45` | `fe30349` · `bfd6e82` | 计划、计划评审、运行、成果评审分别记录当时模型，未知留空；子运行显示推理强度。runner 和 hook 用流式 UTF-8 解码处理跨块中文。 | 子 CLI 核对实际模型/强度，入口用 `readFileSync(0,'utf8')` 一次解码。主会话阶段历史模型的可追溯性有差异，见复核记录。[入口](../.agents/skills/kit/scripts/kit.mjs) · [传输检查](transport.test.mjs) |
| [#11](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/11) · `b2fb58e` | `01f9155` | 规划提示限定可写范围；评审后仅新增资料时推荐继续规划；导航/状态减少嵌套详情；要求工具调用间用中文说明进展。 | [选择卡片规则](../.agents/skills/kit/references/plan-choice.md)、[紧凑输出](output-view.test.mjs)、[目标契约](contracts.test.mjs)覆盖同一使用场景。参考默认紧凑，Codex 按协议传 `--compact`。 |
| [#12](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/12) · `5c8d7c3` | `3270f3e` | 代码计划增加五项设计要点，评审须对照源码，执行须保留现有断言；配置命名检查，配置出错则写入前阻断。五项在 #24 扩为十一项。 | 有[命名检查](named-checks.test.mjs)、[工程维度](engineering.test.mjs)；当前为十三项。 |
| [#13](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/13) · `446d05f` | `badcf9a` | 减少批准和保存的回执字段；实现/修复实际命令和网页搜索事件形成完整日志与交接摘要；修订保留已接受决定，跨会话传递用户原话。 | [输出](output-view.test.mjs)、[决定](plan-decisions.test.mjs)、[命名检查](named-checks.test.mjs)可查。真实命令事件证据有差异，见复核记录。 |
| [#14](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/14) · `76c7f72` | `bae2fcf` | 同版修改任务受阻或部分完成且无写入，可以执行报告作修订依据；部分写入先评成果；另标出执行结束后的迟到变动。 | [分流](routing.test.mjs)、[修订记录](PLAN-REVISION-SMOKE.md)、[交付后漂移](coverage.test.mjs)核对以上条件。 |
| [#15](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/15) · `e19b93b` | `5b890d7` | 可局部编辑的票据草稿预填旧计划，`fromDraft` 保存，原来内联计划仍可使用；沿用目标、紧凑回执、累计评审处理表。 | [草稿机制](plan-drafts.test.mjs)、[累计决定](plan-decisions.test.mjs)、[长计划实测](LONG-PLAN-SMOKE.md)。 |
| [#16](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/16) · `58b8833` | `7d8e61c` | 说明恢复相同 Claude 会话会继续原绑定；已结束直接下一步，状态不明用 status，确有未完成工作才 resume。 | Codex 以主线程标识绑定；跨会话选已有任务再接管。[运行恢复](run-control-cli.test.mjs) · [接续规则](../.agents/skills/kit/references/resume.md) |
| [#17](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/17) · `e7b23fa` | `e2d5eec` | 额外关注点仍需完成原清单，明确局部要求则披露未验范围；通过后的小改动可再评审并批准编号，改变交付则重新规划。 | [成果评审](../.agents/skills/kit/references/review-result.md)、[覆盖](coverage.test.mjs)、[状态路由](routing.test.mjs)。 |
| [#18](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/18) · `68d9fee` | `dbc2a54` | README、CHANGELOG 将一个特定技能名换为通用示例。仅措辞变动，沿用 #17 的评审行为。 | 同 #17；没有新增运行时步骤。 |
| [#19](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/19) · `8a40323` | `8b27497` | 修改审批签名测试的最后一位时，根据原值选不同字符，消除测试自身偶发误判。 | 仅参考宿主批准 hook 的夹具修复；Codex 使用宿主原生权限。[传输权限回归](transport.test.mjs) |
| [#20](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/20) · `61f2b98` | `db543b9` | README 明确自测问题先补评审编号再修；换方案在同任务重规划，需说明旧改动如何处置，普通目录可自行留备份。 | [重新规划](../.agents/skills/kit/references/plan-choice.md)与[状态路由](routing.test.mjs)。参考此处未增加自动撤销命令。 |
| [#21](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/21) · `9c9def9` | `1eeaba0` | 把 #20 的两条路线写进执行和成果评审的结束提示，把仅适用计划评审的规则移至独立文件。 | [状态路由](routing.test.mjs)、[各入口读取预算](reading-budget.test.mjs)。 |
| [#22](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/22) · `8cbd986` | `c080fcc` | 实现失败后先检查错误和实际文件，零改动受阻可修订；旧评审有效时直接实施；通过后明确完成；规划前先评的修复路径和 use 后接续按状态提示。 | [阶段分流](routing.test.mjs)及[公开命令](cli.test.mjs)区分文件状态、结果和待办。 |
| [#23](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/23) · `cb58216` | `feffb05` | 阅读所有变更代码，大文件分段，补上前轮未读的文件，写明确实无法读取的原因；补足 #3 首轮清单。 | [覆盖实现](../.agents/skills/kit/scripts/coverage.mjs)按版本和指纹保留状态；有[三轮补读记录](REVIEW-COVERAGE-SMOKE.md)。 |
| [#24](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/24) · `f63c2b5` | `c747577` · `1e5b851` | 浏览器规则拆至按需读取的 review-browser.md；把五项设计要点扩至十一项，各阶段共用，纯文档免套用。#25 取代其中的维度数量。 | [浏览器规则](../.agents/skills/kit/references/browser.md)、[读取预算](reading-budget.test.mjs)、[阶段工程检查](engineering.test.mjs)。 |
| [#25](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/pull/25) · `69f4470` | `f7599a9` · `fb31d80` | 增加数据与状态、可观测性，完善容量、发布与配置等维度，允许合写不适用理由；更新记录单列十三项，保留已发布的十一项。 | [十三项工程维度](../.agents/skills/kit/references/engineering.md)及[混合 / 纯文档实测](ENGINEERING-SMOKE.md)。 |

## 根提交中保留的早期发布行为

| 发布记录 | 可从根提交查证的行为 | Codex 核对点 |
|---|---|---|
| 11 月 18–20 日 | 目标、交付、允许修改、只读调查与执行授权分开。自动命名、规范化和创建令牌去重。非 Git 目录采用文件快照。初次规划失败先核对进程、线程、已有问题和回执，保留原任务。 | [契约](contracts.test.mjs)、[任务创建与绑定](store.test.mjs)、[快照](snapshot-policy.test.mjs)、[恢复](run-recovery.test.mjs)。Codex 的初次规划直接在主会话完成。 |
| 11 月 23 日 · 权限与可靠性 | 早期“全 Manual”后来扩至 Manual 与 Auto；写入批准按签名、身份和范围验证，状态只读；取消期间区分未派发、已派发及已完成，保留产生的文件；换会话接管使旧问答凭据失效，部分回答、撤回和归档失败留痕。 | 宿主原生审批和独立进程传输见[权限与传输](transport.test.mjs)。[接管](run-control-cli.test.mjs)、[历史回答](questions.test.mjs)及[实际写入恢复](RUN-RECOVERY-SMOKE.md)有各自的证据。 |
| 11 月 23 日 · 首次真实任务反馈 | runner 精简状态输出，完整报告单存；批准期间精确的权限设置变更、运行期程序文件改动分别判断；状态检查失败显式报告；Windows 占用及已撤回问题处理；成果报告要求注明覆盖边界。 | [输出](output-view.test.mjs)、[逐文件覆盖](coverage.test.mjs)、[锁等待](lock-wait.test.mjs)。包文件变动专门提示见下方。 |
| 11 月 24 日 | 子进程退出后有界等待残留管道，提示后续文件可能变化；线程丢失可选择重建，线程被占用时等待释放。历史审批/交付仍归原任务，恢复不得盲重跑写入。 | [子进程收尾](../.agents/skills/kit/scripts/child-lifecycle.mjs)、[中断恢复](run-recovery.test.mjs)、[交付后变动](coverage.test.mjs)。Codex 显式重建仅对丢失的只读评审线程开放。 |

## 会改变用户判断的复核记录

1. **命令执行的独立凭据。** 参考 `commandRecorder` 从两种传输的完成事件取得命令、退出码、状态及可用的时长，统计搜索次数和最多五条失败命令。命名检查匹配使用命令字符串包含关系，不能据此证明每项断言正确。Codex App Server 收到命令开始时记录通用进度，exec 收到完成事件时报告退出码。执行/评审报告的 `namedChecks` 校验名称、参数、状态和退出码格式，主会话另行复跑。由两种传输的事件生成的命令清单和统一交接摘要尚缺；尤其当执行方自报成功或另有未配置的失败命令时，两类证据不能互换。[参考记录器](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470/.claude/scripts/codex-bridge.mjs) · [App Server](../.agents/skills/kit/scripts/transport.mjs) · [exec](../.agents/skills/kit/scripts/exec-transport.mjs) · [复跑规则](../.agents/skills/kit/references/named-checks.md)
2. **写入期间的本包变动。** 参考在 App Server 与 exec 写入前后比较 `kitFingerprint`，生成专门警告。Codex 通用快照默认会扫描项目内的 Kit，允许项目排除 `.agents`。在临时安装副本写入配置 `{"snapshot":{"excludeDirectories":[".agents"]}}`，记录快照，改写该副本的 `kit-new/SKILL.md` 后再次扫描，两次指纹均为 `1962920f485c3b37aabc664853f227ed4b3565530bfc8054a180798b8d63a7a4`。单独运行 doctor 能核对清单中的该文件；正常交付缺少独立包变动提示。[参考运行检查](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470/.claude/scripts/chatgpt-workflow.mjs) · [参考指纹范围](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470/.claude/scripts/control-store.mjs) · [Codex 快照](../.agents/skills/kit/scripts/snapshot.mjs)
3. **升级遗留文件。** 在临时安装副本的 `.agents/skills/kit/references/` 增加未列入清单的 `obsolete-fixture.md` 后运行 doctor，输出 `packageIssues: []`，整份输出未出现该文件名。实验指定不存在的测试 CLI 以避免连接真实会话，只核对已先完成的包检查。参考 `checkKit` 对已登记包目录列出 `extra`；多余文件本身不会使 `ok` 失败。[参考清单](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470/.claude/scripts/kit-manifest.mjs) · [Codex doctor](../.agents/skills/kit/scripts/kit.mjs)
4. **任务锁持有者退出。** 参考 `shortLock` 在等待期间回收已确认退出的持有者。Codex `locked` 的 `recoverDead` 默认关闭，只有会话绑定路径显式打开；普通 `updateTask` 和工作区写锁使用默认值，等到上限后由 `recoverStateLock` 显式处理。两者均核实持有者。该差异影响中断后的下一步和等待时间；项目已有的锁竞争测试验证活锁等待与人工解锁边界。[参考控制存储](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470/.claude/scripts/control-store.mjs) · [Codex 锁](../.agents/skills/kit/scripts/store.mjs) · [现有测试](lock-wait.test.mjs)
5. **历史阶段的模型。** 参考 `modelsUsed` 分列计划、计划评审、上次运行及成果评审当时的模型。Codex status 返回当前会话校准值与最近子运行的请求值及实际值。子运行历史能辨别 CLI 设置；主会话保存计划、保存成果评审时没有各自冻结的模型记录，切换模型后难以从这两份产物还原其作者模型。[参考阶段视图](https://github.com/AlexKuai/chatgpt-claude-workflow-kit/blob/69f4470/.claude/scripts/chatgpt-workflow.mjs) · [Codex 状态](../.agents/skills/kit/scripts/kit.mjs) · [保存计划及验收](../.agents/skills/kit/scripts/store.mjs)

## 复核索引完整性

在参考仓库运行以下只读命令。对普通提交使用 `git show <SHA>`；对合并提交使用 `git diff <merge>^1 <merge>` 检查最终进入主线的内容，用 `git diff <merge>^2 <merge>` 查找相对主题分支的额外变化。25 次合并中仅并行的 #5 与其第二父树不同。根提交已有的历史用 `git show 9228fc0:README.zh-CN.md` 及末版 CHANGELOG 的 11 月记录复核。

```sh
git rev-list --count 69f4470
git rev-list --count --merges 69f4470
git log --reverse --format="%h %p %s" 69f4470
gh pr list --repo AlexKuai/chatgpt-claude-workflow-kit --state all --limit 100 --json number,state,mergeCommit,url
```

自动发布安装包、自动回退、长期反复追问和撤销整轮写入等讨论没有相应主线提交及末版命令。它们不计入这份发布索引。参考曾多次变更推荐路径、评审规则和工程维度；对应的最新行为以上表列出的后续提交为准。
