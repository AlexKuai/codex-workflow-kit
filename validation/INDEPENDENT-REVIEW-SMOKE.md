# 主会话写入与独立浏览器评审验收

2026-12-09，在 Windows 上使用本机 Codex CLI 0.175.0、共享 App Server 和已配置的 Playwright MCP 验证。测试页面只有初始文字 `Draft` 和一个 `Confirm review` 按钮，点击后应显示 `Reviewed`。测试任务独立于用户正在使用的任务。

| 场景 | 实际观察 |
| --- | --- |
| 发布完整成果评审 | 运行 `06874230-2449-4a3f-945e-7f7c0880a38d` 使用独立评审线程，实际模型为 `gpt-6.2-astra / high`。先导航、读快照，再点击并读第二份快照。原生自动审批从等待变为批准，四次 Playwright 调用均完成。保存的回执来源为 `child-response`，网页验收通过、文件覆盖完整，下一步显示本轮可以结束。原主会话的任务绑定保持一致。 |
| 等待审批时断开运行客户端 | 在独立传输实测中，收到原生待批事件后结束客户端进程。第二个进程只读取原子线程的同一轮历史，匹配到审批针对的那次点击，读回 `Draft → Reviewed`。该过程没有重新发起评审。 |
| 评审期间项目发生变化 | 第一次端到端验收与并行编辑重叠。尽管子线程看到了页面变化，旧票据仍被拒绝发布。在工作区稳定后建立新基线，随后成功保存上述正式回执。 |
| 只读评审申请 shell 提权 | 守护进程回显的审批策略仅开放宿主允许的 MCP 请求。子线程申请提升权限执行 `Get-Location` 时被原生策略拒绝，未执行该命令。 |

本次真实宿主启用了自动审批，未触发需要人员亲自点击的批准或拒绝对话。原生人工请求的挂起、拒绝、断连及精确匹配同名工具调用，由离线协议测试覆盖。带信号的终端退出和显式取消也分别验证。实际人工审批入口仍取决于宿主策略和连接的原生客户端。

复制安装回归另行覆盖文档交付、主会话写入和按编号修复、跨会话接管、独立复审，以及缺少项目命名检查时保存未完成结论。运行 `node --test validation/*.test.mjs` 可复测这些离线路径。

## 分发包中的评审交接与按编号复测

在 Windows 的两个临时项目中复制同一份技能包，分别启动真实的 Codex 终端、App Server 与独立评审线程。宿主设置为 `gpt-6.2-astra / high`，通过标准入口保存计划、主会话交付和评审回执。网页验收只使用各项目指定的回环地址。

- **初次成果评审**（`0042b1d4-11a3-471e-83a4-8077b61c4611`）。页面有 “Verify handoff” 按钮，初始显示 “Ready”。独立线程实际单击，状态仍为 “Ready”，保存 `changes-requested` 和 R1。源文件覆盖完整。主会话用该评审的编号和票据启动修复。
- **修复后独立复审**（`f8c34cd0-e64f-4044-90ae-9ad36797c5a3`）。独立线程再次打开同一个页面，读到 “Ready”，单击后读到 “Verified”。报告从本轮任务证据目录读回两份自动快照，保存 `passed`。R1 的复测进入本轮检查记录，待修列表为空。
- **服务不可达**（`77af6425-b116-46f1-b726-7ee63eb59ad9`）。另一个项目的授权端口没有监听服务。独立线程的 Playwright 导航收到拒绝连接，正式回执为 `incomplete`，网页场景为 `blocked`，保留未完成的交互验证。

## 跳过计划评审后的代码与网页验收

2026-12-09，在 Windows 临时项目中复制分发包，用原生 Codex CLI 0.175.0 的 `--approve-for-me` 终端和共享 App Server 运行独立评审（`789d415e-4d26-466e-92bf-72c087760bd9`，`gpt-6.2-astra / high`）。用户要求计数器每次点击加一，连续点击两次应依次显示 1、2。跳过计划评审后，计划和交付报告只核对首次递增。该项目没有 Kit 命名检查。

- 独立线程通读了变更文件 `counter.mjs`，比对前后备份并沿 `index.html:11` 核对调用。它从 README 找到 `node check-counter.mjs`，在项目根目录执行，退出码为 0。它另行断言连续调用的结果，实际得到 `[0,1,1]`，退出码为 1。原生工具记录显示两项命令在 11:10:07 UTC 返回结果，首次 Playwright 导航在 11:10:12 UTC 发起。
- 同一页面的三次快照记录了初始值 0 和两次点击后的 1、1。正式回执来源为 `child-response`，结论为 `changes-requested`。覆盖清单完整，仅列交付变更 `counter.mjs`。调用方、README 及项目检查为辅助证据。
- “原始需求逐项核对”记录了计划遗漏的第二次点击及实际交付偏差。R1 定位到 `counter.mjs:2` 的固定返回值，说明第二次起始终停在 1，并指出改为 `current + 1` 后复测两次点击。R2 单独记录现有检查只覆盖首击的缺口。

## 中文材料路径与计数器复核

2026-12-10，Windows、Node.js 22.22.0、Codex CLI 0.175.0。材料探针在含中文和空格的临时项目中使用独立读取器，目标为 `.codex-workflow/tasks/probe/材料.json`。测试文件按 UTF-8 写入，内容为 `{"binding":{},"sections":{"plan":"中文读写验收"}}`，预期 SHA-256 为 `24900fb9168648c01440e687e4b33dd92d0ba091bac8e73ac6a0bef822f146fd`。

- 用 `codex sandbox --cd <项目> --permission-profile :read-only --include-managed-config -- node <读取器> <材料> <指纹> --probe` 运行原生沙箱，再用本机 App Server 的 `command/exec` 传相同参数、项目目录与 `readOnly` 策略。两次均返回预期 SHA-256，退出码 0。
- 用 `node --test validation/review-materials.test.mjs validation/transport.test.mjs validation/exec-transport.test.mjs` 复验旧路径缺失时的单次回退、拒绝读取、错误指纹及失活宿主。回归注入的 `EPERM` / `EACCES` 不会触发搬运或重试。
- 在另一个临时项目中以原生宿主运行当前分支的 Kit CLI。任务 `9e987d63-bf8b-44a6-8b84-6cbae4a1b3b3` 通过 `new`、`save-plan`、`implement`、`finish-write` 归档单文件计数器，计划 v1、交付 `completed`。随后调用 `review-result`，指定 `browserRequired:true`、`browserReview:true` 及唯一测试地址 `http://127.0.0.1:3475/`。
- 主持侧 Playwright MCP 在隔离标签页打开同一交付。02:24:14、02:24:25、02:24:35 UTC 的可访问性快照分别显示初始值 0、首次点击 Add 后的 1、再次点击后的 2。浏览器控制台仅报告站点图标请求返回 404。
- 本机的外层 Windows 沙箱首次启动 Kit 的 App Server 子进程时返回 `spawn EPERM`。恢复同一原生宿主后，仅对指定的公开 `review-result --input <本任务请求>` 和模型校准命令使用平台的一次性审批。宿主从本轮原生记录核实并保存 `gpt-6.2-astra / high`，正式评审保持只读。
- 独立运行 `f5346f1e-e9db-48b0-b4f9-0fb1da382a39` 的实际模型与宿主一致。02:28:53、02:29:05、02:29:13 UTC 的三份快照分别记录 0、1、2。子线程完成开页、快照、点击、快照、点击、快照、关页七次 Playwright 调用。`index.html` 登记为已读，覆盖完整，发现 0 条。正式回执来源 `child-response`，成果评审和必需浏览器场景均为 `passed`。报告文件为 `review-result-a4b1cafe-5e56-4bf7-9e49-094b3781e799.md`。
