# Runner 协议

下文操作均指 `node .agents/skills/kit/scripts/kit.mjs <操作>`。无参数时直接运行。传数据用 `--input <UTF-8 JSON 文件>` 或 `--stdin`；短关注点也可用 `--text <文本>`。通过安全的文件写入工具生成 JSON，不把用户内容拼成 shell 命令。在任务目录或系统临时目录存请求文件，避免改变待审项目指纹。命令速查由 `help` 返回；`<…>` 必填，`[…]` 选填。

## 规划与选择

1. `new` 输入 `{"requirement":"完整原始需求","title":"简短的任务名","requestId":"本次请求的 UUID"}`。缺需求时先询问。为同一新建操作保留原 JSON，工具失败或回执丢失时重放。返回 `creationReplay:true` 时查看已有进度；若 `boundTaskId` 与返回的 `id` 不同，保留用户后来选的任务，仅说明差异。新创建的草稿从 `baseVersion:0` 开始。后续 `plan` 将 `{"focus":"补充需求或讨论内容"}` 追加到当前任务；也可无参数继续。`revise-plan` 传可选修改重点，逐条交代评审意见的处理方式。写正式计划时保留原始需求和历次补充。
2. 有分歧时运行 `ask`，例如 `{"questions":[{"id":"audience","question":"谁会看报告？","options":["内部团队","外部客户"]}]}`。无草稿的模型或实施决策还需传发起阶段 `phase`（model / review-plan / implement / fix）。返回的 UUID 用于 `answer {"answers":[{"id":"返回的 UUID","answer":"外部客户"}]}`。子 CLI 的问题已由 runner 保存，直接展示和回答即可。
3. `save-plan` 原样传回本轮草稿的 `taskId`、`draftRevision`、`baseVersion`，并提供 `markdown`、`deliverables:[{id,description}]`、`scope:[字符串]`、`acceptance:[字符串]`。Markdown 写明目标、交付项 ID、范围与验收的一一对应，修订时逐项交代评审意见。追加需求或回答规划问题后，以返回的新草稿和答案重新形成计划。若保存被拒绝，先核对绑定，使用返回的 `latestDraft`、`decisions` 或 `context` 合并内容，再提交。凭据由主会话传递。
4. `model` 无输入时返回可核实的 `hostSettings`、配置候选、任务已保存值及支持的档位。保存示例：`{"model":"<可用模型 ID>","effort":"high","source":"confirmed"}`。从宿主可靠识别时用 `session`。子 CLI 使用原样的模型和档位。宿主值不可用且本会话尚未确认时，用卡片确认配置候选；已切换模型则以新值更新。旧任务可能只保存了上一版的降档值和未绑定宿主的设置，首次使用需重新核实。

## 子 CLI 阶段

`review-plan` 接受可选 `focus`。`implement` 接受 `skipReview` 和 `approvalMode`。`fix` 接受 `ids:["R1"]`、`focus` 和 `approvalMode`。输入“优先修复键盘导航”时，先从当前成果报告定位范围内的缺陷；明确时传入这些编号及原文，存在歧义就列出候选编号及描述征求选择。没有对应缺陷则提示先成果评审补录。完全无参数才修复本轮全部已确认缺陷。写入前后记录工作区快照。

标准输出是最终 JSON，标准错误上会发出 `started`、`questions` 或错误。若工具将两者合并，识别事件后继续等待最终结果。写入报告中的 `outcome` 是执行方自报；主会话须对照实际产物和验证证据评审。子 CLI 报告受阻时，转述具体原因；需要用户补充范围时在主会话保存问题并问答。

按文字重点发起修复时，保留解析编号时那份 `state.resultReview.token`，与 `focus`、`ids` 一并作为 `reviewToken` 传给 `fix`。等待用户选择期间也沿用这张票据。若评审已更新，重新对照最新报告确认编号，再启动修复。

## 成果评审

先调用 `review` 取得含源码指纹的草稿票据。读取 `context` 中的计划、最新 delivery、执行报告、前后快照、已有发现和回答。将两份快照按 path、hash、类型比较，读取实际改动和相关源码；核对请求与每个交付项，记录已读、已运行及未覆盖内容。网页行为另读 [浏览器验收](browser.md)。短暂文件、截图和日志首选任务目录；工具限定路径时记录实际位置。

`save-review` 将报告与开始本轮取证时拿到的完整 `draft.ticket` 一起提交。恢复聊天时，只有能确认旧证据属于同一票据才可沿用。票据不同或旧草稿缺少 `evidenceVersion` 时，先 `restart-review` 并重新取证。示例仅展示字段，结论须来自本次真实检查。

```json
{
  "ticket":{"taskId":"任务 ID","kind":"result","version":2,"deliveryId":"交付 ID","token":"本轮 token","hash":"工作区指纹"},
  "status":"changes-requested",
  "markdown":"已核对 D1。点击添加后数量仍为 0，见 R1。",
  "checks":[{"description":"检查按钮事件绑定","status":"passed","evidence":"index.html 的处理函数"}],
  "browser":{"required":true,"status":"failed","reason":"按钮单击未更新状态","tool":"实际 MCP 工具名","url":"实际测试地址",
    "scenarios":[{"steps":"单击添加","expected":"1","actual":"0","status":"failed","evidence":"本轮快照中的状态文字"}]},
  "findings":[{"id":"R1","kind":"defect","blocking":true,"description":"单击无效","evidence":"本轮场景观察值，注明影响和复测方法"}]
}
```

检查状态为 `passed / failed / blocked / not-applicable`。无网页验收时填 `browser:{required:false,status:"not-applicable",reason:"具体原因",scenarios:[]}`。无法实测时填 `required:true,status:"blocked"` 并写原因。结论为 `passed / changes-requested / incomplete`。发现分类为已确认范围内缺陷 `defect`、环境 `environment`、测试问题 `test`、建议 `suggestion`。必要检查未完成用 `incomplete`，同时保留可独立修复的缺陷。票据因文件变化失效时，调用 `restart-review`，在新版本上重新取证后再保存。

## 恢复

在同一项目目录，`codex resume --approve-for-me --enable default_mode_request_user_input` 打开原生选择器；加 `--last` 恢复最近的交互会话，或传 Codex 主会话 ID 精确恢复。Codex 内的 `/resume` 也可选回原会话。Kit 按恢复后的 `CODEX_THREAD_ID` 读取已保存的绑定。新会话或 fork 用 `list`、`use {"id":"Kit任务ID"}` 明确接手。缺少主会话标识时显示情况，在真实终端重新建立绑定。

- 已有主会话草稿时，`resume` 显示原阶段、版本、关注点和未答问题。读 `context`，接续该草稿。若尚未完成的是模型或评审选择，按原阶段继续处理已答选择。
- 子进程仍存活时，沿用当前运行；新终端先绑定同一任务，回答 pending 中的问题，再轮询 `status`。多个终端不会各自执行一遍写入。
- 实现或修复中断时运行 `resume`。确定未派发且文件未变时自动接续原操作；可能已派发时核对子线程和工作区。返回 `next:"inspect"` 时保留运行，检查回执、子线程及文件变化。确已核实子线程停止并决定把现状交给成果评审时，才传 `reconcile {"confirmedStopped":true}`。旧运行按可能已派发处理。只读评审可用返回的 `resumeReviewRunId` 再调用 `review-plan` 续用专属线程。旧线程已删除时，新建只读评审，沿用任务内已存资料。
- 状态文件锁若因进程异常退出留存，核实锁持有者已经退出，再运行 `recover-lock`。跟踪终端进程的退出、阶段报告的有效性、主会话的最终验收三个结果。
