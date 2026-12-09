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
