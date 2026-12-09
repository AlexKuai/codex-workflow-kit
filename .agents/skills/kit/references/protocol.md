# Runner 协议

下文操作均指 `node .agents/skills/kit/scripts/kit.mjs <操作>`。无参数时直接运行。传数据用 `--input <UTF-8 JSON 文件>` 或 `--stdin`；短关注点也可用 `--text <文本>`。通过安全的文件写入工具生成 JSON，不把用户内容拼成 shell 命令。在任务目录或系统临时目录存请求文件，避免改变待审项目指纹。命令速查由 `help` 返回；`<…>` 必填，`[…]` 选填。

## 规划与选择

1. `new` 输入 `{"requirement":"完整原始需求","title":"简短的任务名","requestId":"本次请求的 UUID"}`。缺需求时先询问。为同一新建操作保留原 JSON，工具失败或回执丢失时重放。返回 `creationReplay:true` 时查看已有进度；若 `boundTaskId` 与返回的 `id` 不同，保留用户后来选的任务，仅说明差异。新创建的草稿从 `baseVersion:0` 开始。后续 `plan` 将 `{"focus":"补充需求或讨论内容"}` 追加到当前任务；也可无参数继续。`revise-plan` 传可选修改重点，逐条交代评审意见的处理方式。写正式计划时保留原始需求和历次补充。
2. 有分歧时运行 `ask`，例如 `{"questions":[{"id":"audience","question":"谁会看报告？","options":["内部团队","外部客户"]}]}`。无草稿的模型或实施决策还需传发起阶段 `phase`（model / review-plan / implement / fix）。返回的 UUID 用于 `answer {"answers":[{"id":"返回的 UUID","answer":"外部客户"}]}`。子 CLI 的问题已由 runner 保存，直接展示和回答即可。
3. `save-plan` 原样传回本轮草稿的 `taskId`、`draftId`、`draftRevision`、`baseVersion`，可提交 `markdown` 或使用 `fromDraft:true` 提交当前草稿。首次保存须给出 `contract`。正文将原始需求、补充和已答决定对应到交付项 ID 与验收方法，目标摘要由 runner 生成，修订时逐项交代评审意见。追加需求或回答规划问题后，以返回的新草稿和答案重新形成计划。若保存被拒绝，先核对绑定，使用返回的 `latestDraft`、`decisions` 或 `context` 合并内容，再提交。凭据由主会话传递。
4. `model` 无输入时返回可核实的 `hostSettings`、配置候选、任务已保存值及支持的档位。保存示例：`{"model":"<可用模型 ID>","effort":"high","source":"confirmed"}`。从宿主可靠识别时用 `session`。子 CLI 使用原样的模型和档位。宿主值不可用且本会话尚未确认时，用卡片确认配置候选；已切换模型则以新值更新。旧任务可能只保存了上一版的降档值和未绑定宿主的设置，首次使用需重新核实。

### 接续草稿、意见和问答

- `new`、`plan`、`revise-plan` 返回 `draftFile` 和本轮凭据。修订时正文已预填；生成的目标头和累计处理表由 runner 维护。局部修改用 `checkpoint-plan` 传当前凭据和 `edits:[{"oldText":"原段落","newText":"修订段落"}]`；每一处旧文须唯一匹配。也可传完整 `markdown`。以返回的新修订号继续。`resume` 可重新取得草稿位置和凭据。
- 处理来源报告的每个发现，在 `save-plan` 中传 `dispositions:[{"id":"R1","decision":"accepted","reason":"…"}]`。`decision` 也可为 `rejected`。从受阻执行报告修订时，以 `execution` 标记该报告。沿用同一来源的既有决定可查累计表。查看返回的 `reviewCarriedOver` 和 `reviewCarryReason`；沿用指向原计划及其评审，新的设计文字应明确说明。旧评审有阻塞发现时，新计划须取得新的有效评审。
- `save-plan` 回执丢失时，使用原草稿凭据重试。提交已暂存时，可省略提交内容；相同请求重放返回原计划。在其他会话改过草稿或来源变化后，按错误提示读取最新状态。
- 提问时可传稳定的 `requestId` 以便重放。当组未答完时先接续原问题。选择多项时传 `answer {"answers":[{"id":"问题 UUID","answers":["选项一","选项二"]}]}`，自由文字使用 `answer` 字段。用户仅要求解释时调用 `explain-question {"id":"问题 UUID"}`，依原问题解释选项。更正仍可修改的答案用 `correct-answer`，空白或关闭卡片保留待答状态。恢复时显示已保存项及缺答项。可读问答副本导出失败时，根据返回的提醒区分已保存的答案和待导出的文件；通过 `export-questions` 重试。

### 保存交付目标

例如，调查“设置为何在重启后丢失”时，在 `save-plan` 中传入以下 `contract`。

```json
{
  "kind": "investigate",
  "deliverables": [{"id":"D1","description":"定位丢失设置的原因并提交调查报告"}],
  "allowedChanges": [],
  "excludedChanges": ["修改业务文件或本地配置"],
  "acceptanceCriteria": ["报告指出触发条件、相关代码和可复核的证据"]
}
```

`investigate` 将报告保存在任务记录中。`modify` 交付实际修改，`investigate-and-modify` 先调查再修改；后两类都须填写允许修改的范围。项目内需要新增的文档也是修改。范围和排除项可描述业务边界，评审时结合真实文件判断。旧计划缺少结构化目标时，用 `plan` 补齐后保存新版，再评审或授权写入。

### 工程设计和项目检查

代码任务在正式计划中保留 `## 设计要点`，按[十三项工程维度](engineering.md)记录取舍和可验证的依据。小改动可以每项一行，不适用时写明理由。修订时保留仍然适用的决定。纯文档任务按内容、读者和验收规划；混合任务只对代码部分使用工程维度。

项目可在根目录的 `.codex/kit.json` 中声明命名检查。例如 `{"checks":[{"name":"单元测试","command":["npm","test"]}]}`。每项命令都用独立参数表示。项目有命名检查时，配置和上级目录使用快照能跟踪内容的普通文件及目录。规划或修订时从返回的 `projectChecks.checks` 取名称和原始参数，将它们纳入测试计划。配置错误可从 `status` 或 `doctor` 的 `projectChecks.error` 定位。修正配置后重新核对评审票据。

### 重新规划前的选择

调用 `plan` 后若返回 `requiresReviewChoice`，保留原输入并展示 `advice.note` 和推荐项。这张卡使用返回的 `choiceKey`，直接展示即可。只新增资料且原有文件未变、或修改型任务受阻且工作区未变时，推荐继续规划。已有部分写入时先核对成果；纯调查的报告也可评审。正在评审时说明放弃的是哪次草稿。选先评就完成该评审，再回显原命令和需求，等用户重发。

明确选择继续规划时，重发原 `focus`，同时传 `skipResultReview:true` 和该建议的 `deliveryId`、`choiceKey`。用户已在本次命令中写明选择时直接办理；流程选择从实际需求中分出。票据或工作区发生变化时展示新建议。取消、超时或空白保留原状态；交互卡片不可用时用编号选项等待回答。

## 子 CLI 阶段

`review-plan` 接受可选 `focus`。`implement` 接受 `skipReview` 和 `approvalMode`。`fix` 接受 `ids:["R1"]`、`focus` 和 `approvalMode`。输入“优先修复键盘导航”时，先从当前成果报告定位范围内的缺陷；明确时传入这些编号及原文，存在歧义就列出候选编号及描述征求选择。没有对应缺陷则提示先成果评审补录。完全无参数才修复本轮全部已确认缺陷。写入前后记录工作区快照。

标准输出是最终 JSON，标准错误上会发出 `started`、`questions` 或错误。若工具将两者合并，识别事件后继续等待最终结果。写入报告中的 `outcome` 是执行方自报；主会话须对照实际产物和验证证据评审。子 CLI 报告受阻时，转述具体原因；需要用户补充范围时在主会话保存问题并问答。

按文字重点发起修复时，保留解析编号时那份 `state.resultReview.token`，与 `focus`、`ids` 一并作为 `reviewToken` 传给 `fix`。等待用户选择期间也沿用这张票据。若评审已更新，重新对照最新报告确认编号，再启动修复。

## 成果评审

需要分次记录取证时，用 `review-notes` 传完整 `ticket`、`notesRevision`（首次为 0）和 `markdown`。保存返回新版笔记号；`resume` 展示当前票据的笔记。换票后旧笔记保留在 `context` 的 `reviewNotes` 下，引用前应重新取证。只有正式成果评审可用于发起修复。正式报告发布中断或回执丢失时，使用原票据重试 `save-review {"ticket":…}`。状态中的 `stagedReview` 为真表示已有暂存的正式提交。

先调用 `review`，保留本轮 `draft.ticket`。按[交付物取证规则](deliverables.md)核对文档事实、示例、配置、二进制内容及必要的渲染结果。代码按[工程维度](engineering.md)逐项引用源码、调用方、测试或发现编号，写明不适用及仍缺的证据。工程结论、网页场景和文件覆盖共同决定验收结果。逐项对照 `plan.contract` 的交付 ID、允许或排除的变化、验收和执行报告。遇到 `delivery.contractWarnings`，独立核实调查期间的变化，或修改任务零变更的原因；用 `changeAssessment` 记录实际证据和结论。检查 `draft.coverage.issues`。有交付快照缺失时，即使清单内的文件已全部查完，报告仍须标为 `incomplete`。以 `draft.coverage.files` 为待审清单，核对计划、交付报告、已答问题和上轮发现。关注点决定检查的优先顺序。若用户明确要求仅审部分范围，记录其原话和被排除的路径。

- 逐个读完新增和修改的源码、脚本、配置和测试。长文件分段读，文件多时分批检查。结合调用方与测试核对行为、边界和回归风险。删除或类型变化时检查旧行为的替代路径、引用和影响；有可信旧正文时对比。清单给出 `beforeBackup` 或 `afterBackup` 且没有跳过原因时，将该对象传给 `read-backup` 获取对应版本的原文。旧快照只有指纹时，记录可核实的范围。扫描范围变化时结合 `coverage.rules`、`coverage.ruleChanges` 和当前工作区核对，见[快照与原文](snapshots.md)。
- 为每个文件记录 `path`、`status`、`evidence`。完整审阅填 `reviewed`，证据指出实际检查的符号、行为、测试或引用。抽读填 `partial` 并注明读到哪里，待读填 `unread`，明确限定范围填 `excluded` 并说明原因。二进制和生成物可检查格式、生成源、重建结果或引用，记录实际证据；必要检查做不到时保留待审状态。
- 每批未完可保存 `incomplete`，报告列出已读数量、剩余路径和范围内缺陷。下次调用 `$kit-review-result` 从新草稿列出的待审项接续。有已核实缺陷时可以先 `$kit-fix`，再复审。当前票据下的文件清单和覆盖记录由 runner 核对，证据描述由主会话对实际阅读负责。
- 涉及网页时另按 [浏览器验收](browser.md) 取证。浏览器场景和文件审阅分别记录。日志、截图首选任务目录，工具限定路径时记录实际位置。

`save-review` 将报告与开始本轮取证时拿到的完整 `draft.ticket` 一起提交。恢复聊天时，只有能确认旧证据属于同一票据才可沿用。票据不同或旧草稿缺少逐文件覆盖清单时，先 `restart-review` 并重新取证。示例仅展示字段，结论须来自本次真实检查。

```json
{
  "ticket":{"taskId":"任务 ID","kind":"result","version":2,"deliveryId":"交付 ID","token":"本轮 token","hash":"工作区指纹","coverageVersion":1},
  "status":"changes-requested",
  "markdown":"已核对 D1。点击添加后数量仍为 0，见 R1。",
  "coverage":[{"path":"index.html","status":"reviewed","evidence":"通读按钮挂载和计数渲染；单击处理器未更新计数，对应 R1。"}],
  "checks":[{"description":"检查按钮事件绑定","status":"passed","evidence":"index.html 的处理函数"}],
  "browser":{"required":true,"status":"failed","reason":"按钮单击未更新状态","tool":"实际 MCP 工具名","url":"实际测试地址",
    "scenarios":[{"steps":"单击添加","expected":"1","actual":"0","status":"failed","evidence":"本轮快照中的状态文字"}]},
  "findings":[{"id":"R1","kind":"defect","blocking":true,"description":"单击无效","evidence":"本轮场景观察值，注明影响和复测方法"}]
}
```

检查状态为 `passed / failed / blocked / not-applicable`。无网页验收时填 `browser:{required:false,status:"not-applicable",reason:"具体原因",scenarios:[]}`。无法实测时填 `required:true,status:"blocked"` 并写原因。结论为 `passed / changes-requested / incomplete`。发现分类为已确认范围内缺陷 `defect`、环境 `environment`、测试问题 `test`、建议 `suggestion`。最终结论以保存返回的 `status` 为准。文件缺项、抽查、范围限定或清单有缺口时整体验收为 `incomplete`。必要的运行检查未完成也应保存 `incomplete`。同一交付、同一工作区继续未完成的评审时，保留之前确认的缺陷编号。新增问题使用新编号。若复核改变了旧缺陷的结论，沿用原编号，给该条记录加 `reassesses:"R1"`（填它自己的编号），并在 `evidence` 中写明修正依据。旧报告按原文查看；新一轮取证从新草稿开始。票据因文件变化失效时，调用 `restart-review`，在新版本上重新取证后再保存。

项目配置了命名检查时，主会话在自己的权限内按原参数从项目根目录逐项复跑，保留原有断言。将结果随 `save-review` 的 `namedChecks` 数组提交。例如 `{"name":"单元测试","command":["npm","test"],"status":"passed","exitCode":0,"evidence":"执行了 18 项测试，全部通过"}`。失败填写 `failed` 和实际非零退出码；没有退出码时，填写 `blocked` 或 `skipped`、`exitCode:null` 和具体原因。将执行方结果与本次观察分别写明。失败须解释对交付的影响，漏项或无法复核的检查使结论为 `incomplete`。相关命令由负责该阶段的会话执行，runner 只校验配置和记录。

## 独立 CLI 传输

`CODEX_KIT_TRANSPORT` 优先于 `.codex/kit.json` 的 `transport`，默认 `app-server`。`doctor` 的传输诊断可用于选择 `exec`。已经派发的运行沿用启动时的传输。`exec` 采用非交互 `never` 审批，子阶段使用专属新线程，从子线程本机记录核对实际模型、推理强度、目录和沙箱。需要额外审批或工具交互时使用 App Server。若进程已退出但回执未核实，保留运行记录和已有写入供复查。

## 恢复

在同一项目目录，`codex resume --approve-for-me --enable default_mode_request_user_input` 打开原生选择器；加 `--last` 恢复最近的交互会话，或传 Codex 主会话 ID 精确恢复。Codex 内的 `/resume` 也可选回原会话。Kit 按恢复后的 `CODEX_THREAD_ID` 读取已保存的绑定。新会话或 fork 用 `list`、`use {"id":"Kit任务ID"}` 明确接手。缺少主会话标识时显示情况，在真实终端重新建立绑定。

- 已有主会话草稿时，`resume` 显示原阶段、版本、关注点和未答问题。读 `context`，接续该草稿。若尚未完成的是模型或评审选择，按原阶段继续处理已答选择。
- 用 `poll {"runId":"运行ID"}` 查看同一次运行的存活状态、最新进度、管道诊断和待答问题。新会话先 `use` 绑定，再 `resume {"runId":"运行ID"}` 接管问答。原会话可继续观察，新的回答由接管会话提交。子进程仍存活时继续等待。
- 实现或修复中断时运行 `resume`。确定未派发且文件未变时自动接续原操作；可能已派发时核对子线程和工作区。返回 `next:"inspect"` 时保留运行，检查回执、子线程及文件变化。确已核实子线程停止并决定把现状交给成果评审时，才传 `reconcile {"runId":"刚检查的运行ID","confirmedStopped":true}`。旧运行按可能已派发处理。
- 只读计划评审用 `resume` 核对原运行回执。线程正在运行、被占用或历史读取失败时，按 `inspect` 提示等待或检查。返回 `next:"rebuild-review"` 表示原线程已明确丢失；用交互卡片让用户选择继续等待或重建，只有选中重建才提交 `resume {"runId":"原运行ID","rebuildThread":true}`。
- 状态文件锁若因进程异常退出留存，核实锁持有者已经退出，再运行 `recover-lock`。跟踪终端进程的退出、阶段报告的有效性、主会话的最终验收三个结果。
