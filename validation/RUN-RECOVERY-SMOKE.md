# 默认传输的写入与跨会话接管实测

Windows、Node.js 22、Codex CLI 0.174.0。将项目的 `.agents/skills` 复制到临时普通文件夹，从副本调用 `kit.mjs`。使用本机已登录的 Codex App Server 和真实子线程。

| 操作 | 观察结果 |
| --- | --- |
| `new`、`save-plan`、`model` | 建立修改任务，仅允许写入 `note.txt`。使用当前主会话的 `gpt-6.2-astra` 和 `high`。 |
| `implement`，指定 `skipReview:true` 和 `approvalMode:"auto"` | 收到启动事件。原会话用其 `runId` 调用 `poll`，返回 `live:true`。 |
| 第二个主会话标识执行 `use`、`resume`、`poll` | 同一运行仍存活，问答接管者已变成第二个会话标识。两个标识由 CLI 实测驱动传入。 |
| 等待独立 CLI 完成，按原 ID 读取结果 | 子线程实际使用 `gpt-6.2-astra/high`，审批设置为 `on-request / auto_review`。进程退出码 0，运行已完成，成果状态为 `needs-review`。`note.txt` 恰含一行 `smoke-green`。这次写入在工作区权限内；需要批准或拒绝的交互另由传输夹具验证。 |
| 交付后另写入 `after-delivery.txt`，从原会话调用 `review-result` | 覆盖清单在同一交付 ID 下列出 `note.txt`（`delivery`）和 `after-delivery.txt`（`workspace`），两项都待主会话检查。 |

可重复的离线用例覆盖旧会话回答被拒、活锁等待、尾部回执、进程退出后的残留管道、取消及丢失线程。[双会话命令测试](run-control-cli.test.mjs) · [锁竞争测试](lock-wait.test.mjs) · [进程传输测试](transport.test.mjs) · [中断恢复测试](run-recovery.test.mjs)

## Windows 上的审批继承和人工等待

2026-12-09，Windows、Node.js 22.22.0、已登录的 Codex CLI 0.175.0。

| 验证 | 实际观察 |
| --- | --- |
| Kit 从正在运行的主会话启动独立写线程，在派发前读取服务端回包 | 主会话使用自动审批。子线程 ID 与主会话不同，回包为 `on-request / auto_review`，模型和强度为 `gpt-6.2-astra / high`。探针在 `turn/start` 前退出。 |
| 用 Kit 的写入传输派发一项只打印文本的真实命令 | 子线程继承上述设置，自动审批通过，`Write-Output 'KIT-INHERIT-OK'` 返回退出码 0。同一回合收到命令完成事件和子线程最终回执。 |
| 写入连接退出后，由新连接读取原守护进程的历史 | 守护进程返回自己的 `originator`。Kit 创建线程时写入并核验独立的 `threadSource`；新连接在原线程读回 `completed`，回合 ID 和最终文本均与现场回执一致。 |
| 在临时项目使用真实本机守护进程，显式选用人工审批 | 启动独立回合，仅申请运行 `Write-Output 'Kit approval check'`。服务端产生了带命令、线程、回合及条目 ID 的 `item/commandExecution/requestApproval`。 |
| 第二个独立客户端接入等待中的线程 | `thread/resume` 返回活动线程，并重放同一回合、同一条目的审批请求。原连接持续等待。两个客户端都没有代答。 |
| 等待期满后撤回原测试回合 | 原连接收到命令条目 `declined`，随后收到回合 `interrupted`。本次覆盖真实等待、重连和撤回。人工点击批准后的成功执行仍需操作者在原生终端验证。 |
| 用新包读取一条旧修复记录 | 旧记录含已派发、修复中断以及文件变化；新包将独立执行显示为 `blocked`，回执来源为空。检查过程中只读取了任务记录。 |

人工复测时，在临时项目中发起一项确实需要审批的无副作用操作，在第二个终端用状态给出的 `codex resume --remote unix:// <子线程ID>` 进入原线程。核对请求后选择仅批准一次或拒绝，回到主会话查看同一运行的进度、子线程回执与交付状态。[Codex App Server 审批协议](https://developers.openai.com/codex/app-server/#approvals)
