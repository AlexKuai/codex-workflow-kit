# 运行时行为核对

基线为本包 `d9e14d7` 和参考包本地 `src` 分发树。参考清单版本为 `2026-12-02`，含 43 项，清单文件 SHA-256 为 `f0862ceca82bec888fe9cd848df0551d7b20cb20be0bce6fe999d2de6f230dc6`。以下实测使用 Windows、Node.js v22.22.0 和离线 CLI 替身。结论针对对应触发条件。

## 已复现的差异

| 触发 | 参考端观测 | 本包观测及用户影响 | 证据与结论 |
| --- | --- | --- | --- |
| 有已发布计划，查询状态时 `state.json` 在 400 ms 内分别抛出 `EPERM`、`EBUSY`、`EACCES` | 三次命令都在同一次调用中等到文件可读，返回 `planned`。一次运行中每组记录 13 次注入 | 三次均在第一次占用时退出 1。解除注入后重查均能读到原计划 v1。正在查状态的用户必须重发命令 | **确认缺口，状态读取。** 探针 `status/read`；参考 `control-store.mjs::whenFree` 和 `chatgpt-workflow.mjs` 的 `read`；本包 `store.mjs::readFile` 校验 inode 替换，在打开文件处直接抛出占用错误。[复跑探针](audit-runtime-probe.mjs) · [存储实现](../.agents/skills/kit/scripts/store.mjs) |
| 已有计划，提交相同的补充文本，替换既有 `state.json` 时注入 2600 ms 的 `EPERM` | 等待文件可替换后正常返回 `planned` | 约 2 秒后命令退出 1，原计划仍可读。这里测的是一次规划补充；写阶段最终回执的落盘后果须单测 | **确认缺口，原子替换的等待窗口。** 参考替换既有文件的首次预算约 10 秒；本包 Windows `renamePublished` 预算约 2 秒。本项与上一行使用不同系统调用。[复跑探针](audit-runtime-probe.mjs) · [存储实现](../.agents/skills/kit/scripts/store.mjs) |
| App Server 在提问尚未答完时撤回请求，此后才收到答案 | `reliability.test.mjs` 将撤回前的部分答案归档，拒绝再提交，撤回后不再展示该问题 | 服务端发出 `serverRequest/resolved` 后，再发送一条可观测的进度事件。客户端处理后，提问回调交回迟到答案，线上仍发出原请求的 `result.answers`，模拟回合完成。主机可能继续询问已撤回的问题 | **确认缺口，运行时问题撤回。** 本包实测分发的传输层，尚未实测真实 Codex 服务端对迟到包的处理。运行内等待使用整次连接的 signal；传输层没有按请求撤回的分支。[复跑探针](audit-runtime-probe.mjs) · [传输实现](../.agents/skills/kit/scripts/transport.mjs) · [问答等待](../.agents/skills/kit/scripts/runner.mjs) |
| 正在计算文件哈希时只新增一个项目文件，随后工作区立即稳定 | 同次采集自动再扫一次，返回含新文件的快照 | 同次采集抛出 `Workspace changed during snapshot`，再次采集才能包含新文件。计划审阅或启动前采集可能需要重新发起 | **确认缺口，单次并发编辑后的快照重采。** 两端都避免发布混合时点的快照。此处仅测试生成快照；发生在基线发布后、写入授权前的漂移，仍应单独核对。[复跑探针](audit-runtime-probe.mjs) · [快照实现](../.agents/skills/kit/scripts/snapshot.mjs) · [派发前变动测试](launch-snapshot.test.mjs) |
| 覆盖升级后，自有技能的 references 目录多出旧文件 | 完整性仍为 `ok:true`，`extra` 列出多余文件名 | `doctor.packageIssues` 为空，整份报告没有该文件名。机器 CLI 的单独诊断未计入完整性比较 | **确认缺口，升级诊断提示。** 两端都能根据清单找出已知文件缺失或内容不符。这一项只影响旧文件提示。[复跑探针](audit-runtime-probe.mjs) · [本包 doctor](../.agents/skills/kit/scripts/kit.mjs) · [已有完整性测试](cli.test.mjs) |

## 审批、恢复和调度

| 触发 | 参考端观测 | 本包观测 | 证据与结论 |
| --- | --- | --- | --- |
| 写阶段要求额外的命令审批 | Manual 模式下挂起，用户通过宿主原生确认后只同意本次，交付包含审批记录 | 写阶段可继承已生效的宿主审批设置，原生自动批准事件可继续。App Server 直接要求交互式 command approval 时，传输退出并报告受阻 | **宿主机制不同，手动批准后接续同一轮的体验有差异。** 两端既有 fixture 均已执行。Claude 的权限 hook、门票、模式和被信任控制目录属于 Claude 端实现。实际 Codex 主机是否为某条命令先行弹窗，需原生环境单测。[传输回归](transport.test.mjs) · [传输说明](../.agents/skills/kit/references/transport.md) |
| 运行中接管和取消 | 独立 worker 可由另一个调用等待、接管和取消。原 owner 正在运行时试图切换到别的任务会被拒绝；延迟的 start 回复不妨碍取消 | `poll` 验证 runId，`use` 只绑定，`resume` 才转移回答权；命令本身接收 SIGINT/SIGTERM。普通 `useTask` 路径会更换当前绑定，没有检查原绑定任务是否有活跃运行 | **接管和单写保证有证据，切换限制及跨终端取消有差异。** 本包已有跨会话接管用例。本次没有在本包真实主会话的活动写阶段验证误切任务的后续操作，不据此认定可启动第二个写者。[入口](../.agents/skills/kit/scripts/kit.mjs) · [绑定与锁](../.agents/skills/kit/scripts/store.mjs) · [复制安装接管测试](run-control-cli.test.mjs) |
| 写入被取消，CLI 忽略中断且还启动了其他进程 | 参考用例确认强制结束整棵测试进程树 | 本包探针观察到发送 `turn/interrupt`，随后观察 1.2 秒，测试后代没有确认取消后的标记。正常完成且后代持有管道时，本包测试有意保留后代并释放自身管道 | **Windows 此次取消未复现后代继续写入。** 源码中的强制终止对象为直属 child；上述负观测不能证明所有平台和派生方式的进程树回收。普通完成和用户取消应分别验收。[复跑探针](audit-runtime-probe.mjs) · [生命周期](../.agents/skills/kit/scripts/child-lifecycle.mjs) · [传输回归](transport.test.mjs) |
| 回合完成后 stdout 仍被后代持有，或退出前输出最后一条结果 | 已跑用例观察到规划可结束；参考对写阶段另有交付警示、取消、崩溃及尾包断言 | 已跑 App Server、exec 测试覆盖释放管道、完成回执、尾包、退出码和缺回执；输出被继承时归档运行诊断 | **收尾目标有对照证据。** 不应把“回合已结束”、子进程已退出、阶段报告有效三者合并为一次成功。[App Server 回归](transport.test.mjs) · [exec 回归](exec-transport.test.mjs) · [运行恢复回归](run-recovery.test.mjs) |
| 子阶段已派发但回执丢失，或子线程被占用、找不到 | 写阶段原对话丢失可显式重建，再按保存的批准继续；既有测试覆盖恢复。参考规划、修订、回答、修复共享会话历史 | 只读计划评审按 runId 和原 turn 查历史，可在确认原线程丢失后显式重建；已派发写阶段依靠历史、回执和工作区核实，存疑时转人工核对。主会话承担的规划和修订没有同样的子线程前提 | **按角色适配。** 本包仅在确认写请求尚未发出时才允许重新派发。[恢复说明](../.agents/skills/kit/references/resume.md) · [恢复回归](run-recovery.test.mjs) · [写阶段回归](runner.test.mjs) |
| 查询模型和推理强度，选用 App Server 或 exec | 观察实际模型及强度，由 Codex 选择；各阶段留存结果。App Server 为默认，exec 可选 | 独立 CLI 核对主会话实际设置，子线程与所选模型或强度不一致即停止。exec 对主机会话、实际设置和非交互审批有单独约束 | **角色适配，有离线证据。** 本次没有以真实账号切换模型、登录形态和审批模式。[模型说明](../.agents/skills/kit/references/model.md) · [App Server 回归](transport.test.mjs) · [exec 回归](exec-transport.test.mjs) |
| 工程没有 Git、存在生成目录，或多个进程争用锁 | 已测无 Git 实施、评审、修复、恢复，以及多进程争抢短锁。文件清单涵盖未跟踪的 UTF-8 文件及其变动 | 快照独立于 Git，规则和具名检查参与票据范围；测试覆盖 1 MiB 单文件和 32 MiB 去重备份预算。等待者在释放后继续，耗尽预算时报告持锁者 | **稳定工作区的快照和短锁等待有对应能力。** 状态文件短暂不可读、替换窗口及扫描中变化的差异见上表。[快照规则](snapshot-policy.test.mjs) · [备份](snapshot-backup.test.mjs) · [并发等待](lock-wait.test.mjs) · [存储与非 Git 安装测试](cli.test.mjs) |

## 测试文件归属与复跑

在本包根目录执行下列命令。第一参数指向含 `.claude` 和 `validation` 的参考源码目录。故障探针按路径同时覆盖参考包的按路径读取、本包的打开描述符读取。每次占用都写命中计数，并在去除注入后重查已发布计划。临时目录由探针回收。

```sh
node validation/audit-runtime-probe.mjs ../chatgpt-claude-workflow-kit/src .
```

参考树以下命令从其 `src` 目录执行，第一组 12 项、第二组 4 项、第三组 1 项通过。每个文件只计入实际选中的断言。这里的数量不代表参考回归套件全量结果。

```sh
node --test --test-concurrency=2 --test-name-pattern="implementation uses workspace-write|Manual: a command request|saving a review survives|ordinary folders capture|the committed manifest|full workflow without Git installed|both entry scripts run|short locks survive contention|planning finishes although|implement: a deleted conversation|every stage reports the model|terminal notification ends a cancelled turn" validation/app-server.test.mjs validation/approval-bridge.test.mjs validation/busy-files.test.mjs validation/file-snapshot.test.mjs validation/kit-manifest.test.mjs validation/non-git-workflow.test.mjs validation/permission-gate.test.mjs validation/reliability.test.mjs validation/run-finish.test.mjs validation/thread-recovery.test.mjs
node --test --test-name-pattern="withdrawn runtime questions retain partial answers|a question Codex has withdrawn|own active run prevents switching tasks|cancel with a delayed turn/start reply" validation/reliability.test.mjs
node --test --test-name-pattern="cancel kills the whole process tree" validation/app-server.test.mjs
```

本包以下七个文件的完整测试退出 0。其他链接作为源码和断言索引。所有替身运行均未调用付费模型。

```sh
node --test --test-concurrency=2 validation/transport.test.mjs validation/exec-transport.test.mjs validation/run-recovery.test.mjs validation/run-control-cli.test.mjs validation/lock-wait.test.mjs validation/snapshot-policy.test.mjs validation/snapshot-backup.test.mjs
```

参考 `permission-gate.test.mjs` 选中的用例确认两个脚本可从链接路径启动。本包的物理根路径和子线程核对由 App Server 回归覆盖。权限 hook 对审批内容展示、拒绝及上下文的其他断言，只作 Claude 宿主的能力索引。参考 `busy-files.test.mjs` 还覆盖真实 Windows 独占文件、写阶段最终回执持续不可写和取消期间保存失败；本次的确定性注入没有覆盖这些结束条件。
