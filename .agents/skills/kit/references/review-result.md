# 成果评审

需要分次记录取证时，用 `review-notes` 传完整 `ticket`、`notesRevision`（首次为 0）和 `markdown`。保存返回新版笔记号；`resume` 展示笔记版号，用 `context --compact` 的 `reviewNotes` 读取原文。换票后旧笔记保留在 `reviewNotes` 中，传旧 `token` 可取回，引用前应重新取证。只有正式成果评审可用于发起修复。正式报告发布中断或回执丢失时，使用原票据重试 `save-review {"ticket":…}`。状态中的 `stagedReview` 为真表示已有暂存的正式提交。

先调用 `review --compact` 并传入关注点原文，保留本轮回执顶层的 `ticket`（`status` 或 `resume` 中为 `draft.ticket`）。用 `context --compact --stdin` 传 `{"section":"draft"}` 取得完整覆盖清单，核对票据后接续取证。涉及文档、示例、配置、二进制或混合交付时，读取[交付物取证规则](deliverables.md "artifacts")核对文档事实、示例、配置、二进制内容及必要的渲染结果。代码按[工程维度](engineering.md "code")逐项引用源码、调用方、测试或发现编号，写明不适用及仍缺的证据。工程结论、网页场景和文件覆盖共同决定验收结果。逐项对照 `plan.contract` 的交付 ID、允许或排除的变化、验收和执行报告。遇到 `delivery.contractWarnings`，独立核实调查期间的变化，或修改任务零变更的原因；用 `changeAssessment` 记录实际证据和结论。检查完整草稿的 `coverage.issues`。有交付快照缺失时，即使清单内的文件已全部查完，报告仍须标为 `incomplete`。以完整草稿的 `coverage.files` 为待审清单，核对计划、交付报告、已答问题和上轮发现。关注点决定检查的优先顺序。若用户明确要求仅审部分范围，记录其原话和被排除的路径。

- 对照执行者自报的验证和原生 CLI 完成事件。回执的 `commandSummary` 列出命令数、失败数、网页搜索次数和最先五条失败命令。按需从任务目录读取 `commandLog` 核对全部命令、状态、退出码及耗时。命名检查的匹配次数仅按命令文本关联。退出码有出入时，核实失败后的重试是否覆盖同一检查。缺少对应事件时，将该项标为待核实。
- 逐个读完新增和修改的源码、脚本、配置和测试。长文件分段读，文件多时分批检查。结合调用方与测试核对行为、边界和回归风险。删除或类型变化时检查旧行为的替代路径、引用和影响；有可信旧正文时对比。清单给出 `beforeBackup` 或 `afterBackup` 且没有跳过原因时，将该对象传给 `read-backup` 获取对应版本的原文。旧快照只有指纹时，记录可核实的范围。扫描范围变化时结合 `coverage.rules`、`coverage.ruleChanges` 和当前工作区核对，见[快照与原文](snapshots.md "snapshot")。
- 为每个文件记录 `path`、`status`、`evidence`。完整审阅填 `reviewed`，证据指出实际检查的符号、行为、测试或引用。抽读填 `partial` 并注明读到哪里，待读填 `unread`，明确限定范围填 `excluded` 并说明原因。二进制和生成物可检查格式、生成源、重建结果或引用，记录实际证据；必要检查做不到时保留待审状态。
- 每批未完可保存 `incomplete`，报告列出已读数量、剩余路径和范围内缺陷。下次调用 `$kit-review-result` 从新草稿列出的待审项接续。有已核实缺陷时可以先 `$kit-fix`，再复审。当前票据下的文件清单和覆盖记录由 runner 核对，证据描述由主会话对实际阅读负责。
- 涉及网页或用户明确要求浏览器验证时另按[浏览器验收](browser.md "web")取证。浏览器场景和文件审阅分别记录。日志、截图首选任务目录，工具限定路径时记录实际位置。

`save-review` 将报告与开始本轮取证时拿到的完整 `ticket` 一起提交。恢复聊天时，只有能确认旧证据属于同一票据才可沿用。票据不同或旧草稿缺少逐文件覆盖清单时，先 `restart-review` 并重新取证。示例仅展示字段，结论须来自本次真实检查。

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

检查状态为 `passed / failed / blocked / not-applicable`。无网页验收时填 `browser:{required:false,status:"not-applicable",reason:"具体原因",scenarios:[]}`。无法实测时填 `required:true,status:"blocked"` 并写原因。结论为 `passed / changes-requested / incomplete`。发现分类为已确认范围内缺陷 `defect`、环境 `environment`、测试问题 `test`、建议 `suggestion`。用户明确批准范围内建议时，在对应 `suggestion` 上保存 `approval:{inScope:true,userRequest:"用户批准原话",deliverableId:"D1",scopeEvidence:"该变化对应的允许范围与排除项核对依据"}`。普通建议省略此字段，越界需求转入规划。最终结论以保存返回的 `status` 为准。文件缺项、抽查、范围限定或清单有缺口时整体验收为 `incomplete`。必要的运行检查未完成也应保存 `incomplete`。同一交付、同一工作区继续未完成的评审时，保留之前确认的缺陷编号。新增问题使用新编号。若复核改变了旧缺陷的结论，沿用原编号，给该条记录加 `reassesses:"R1"`（填它自己的编号），并在 `evidence` 中写明修正依据。旧报告按原文查看；新一轮取证从新草稿开始。票据因文件变化失效时，调用 `restart-review`，在新版本上重新取证后再保存。

有项目命名检查或配置错误时，读取[命名检查](named-checks.md "checks")，独立复跑并记录结果。
