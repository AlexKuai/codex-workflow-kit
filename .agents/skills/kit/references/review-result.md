# 成果评审

主会话等待独立评审回执。中断后用 $kit-resume 接续原线程和票据。

按本轮材料索引分页读取计划、交付、关注点和逐文件清单。`plan.markdown` 含完整发布文本及评审处置，`plan.body` 为方案正文。涉及文档、示例、配置、二进制或混合交付时，读取[交付物取证规则](deliverables.md "artifacts")核对文档事实、示例、配置、二进制内容及必要的渲染结果。代码按[工程维度](engineering.md "code")逐项引用源码、调用方、测试或发现编号，写明不适用及仍缺的证据。逐项对照 `plan.contract` 的交付 ID、允许或排除的变化、验收和执行报告。遇到 `delivery.contractWarnings`，独立核实调查期间的变化，或修改任务零变更的原因；用 `changeAssessment` 记录实际证据和结论。按 `coverage.files` 核对全量清单、已答问题和上轮发现。`coverage.issues` 有快照缺口时保留 `incomplete`。关注点决定检查的优先顺序。若用户明确要求仅审部分范围，记录其原话和被排除的路径。

- 本轮材料含 skippedPlanReview 时，在 checks 的「原始需求逐项核对」中把原始需求、补充和已答决定逐项与计划、实际交付对照，记录偏差及证据。
- 代码、脚本或配置变更先审源码、调用方和测试。等待本批项目检查结束或确认受阻，记下结果后再发起首次 Playwright 调用。按批保存已读和未读项；页面通过时仍按完整文件覆盖判定。
- 查项目 README、脚本和 CI，按改动选择已有的测试、构建、类型检查或 lint，即使未配置 Kit 命名检查也要查。先核实命令行为，使用只读检查模式，避开自动格式化、快照更新等会改写受跟踪文件的命令。工作目录和参数相同的检查只运行一次；命名项逐项引用该结果。普通命令在 checks 中写实际命令、工作目录、退出码及证据。必要检查无法执行填 blocked 和原因，保存 incomplete。纯文档按交付目标验收。
- 每个代码缺陷用 evidence 写 `文件:行号` 和观察依据，description 写影响和修改建议。删除、跨文件或纯运行时问题可用旧位置、相关符号或复现步骤定位。保留 R 编号、严重度和阻塞判断。
- 逐个读完新增和修改的源码、脚本、配置和测试。长文件分段读，文件多时分批检查。结合调用方与测试核对行为、边界和回归风险。删除或类型变化时检查旧行为的替代路径、引用和影响；有可信旧正文时对比。清单给出 `beforeBackup` 或 `afterBackup` 且没有跳过原因时，从本轮可读备份核对对应版本的原文。旧快照只有指纹时，记录可核实的范围。扫描范围变化时结合 `coverage.rules`、`coverage.ruleChanges` 和当前工作区核对，见[快照与原文](snapshots.md "snapshot")。
- coverage 只填 coverage.files 清单内的路径，记录 `path`、`status`、`evidence`。清单外的调用方、README 和测试脚本写入 checks 或关联文件的 evidence。完整审阅填 `reviewed`，证据指出实际检查的符号、行为、测试或引用。抽读填 `partial` 并注明读到哪里，待读填 `unread`，明确限定范围填 `excluded` 并说明原因。二进制和生成物可检查格式、生成源、重建结果或引用，记录实际证据；必要检查做不到时保留待审状态。
- 每批未完可保存 `incomplete`，报告列出已读数量、剩余路径和范围内缺陷。下次调用 `$kit-review-result` 从新草稿列出的待审项接续。有已核实缺陷时可以先 `$kit-fix`，再复审。
- 涉及网页或用户明确要求浏览器验证时另按[浏览器验收](browser.md "web")取证。浏览器场景和文件审阅分别记录。日志、截图首选任务目录，工具限定路径时记录实际位置。

返回实际取证结果。主会话按回执展示 nextStep 和 nextCommand。

```json
{
  "status":"changes-requested",
  "markdown":"已核对 D1。点击添加后数量仍为 0，见 R1。",
  "coverage":[{"path":"index.html","status":"reviewed","inspection":null,"evidence":"通读按钮挂载和计数渲染；单击处理器未更新计数，对应 R1。"}],
  "checks":[{"description":"检查按钮事件绑定","status":"passed","evidence":"index.html 的处理函数"}],
  "browser":{"required":true,"status":"failed","reason":"按钮单击未更新状态","tool":"实际 MCP 工具名","url":"实际测试地址",
    "scenarios":[{"steps":"单击添加","expected":"1","actual":"0","status":"failed","evidence":"本轮快照中的状态文字"}]},
  "namedChecks":[], "changeAssessment":null,
  "findings":[{"id":"R1","approval":null,"reassesses":null,"kind":"defect","severity":"medium","blocking":true,"description":"用户无法增加计数。将按钮绑定到计数处理器。","evidence":"index.html:12 的按钮无监听器；单击后仍为 0。"}]
}
```

无网页验收时填 `browser:{required:false,status:"not-applicable",reason:"具体原因",scenarios:[]}`。无法实测时填 `required:true,status:"blocked"` 并写原因。发现分类为已确认范围内缺陷 `defect`、环境 `environment`、测试问题 `test`、建议 `suggestion`。用户明确批准范围内建议时，在对应 `suggestion` 上保存 `approval:{inScope:true,userRequest:"用户批准原话",deliverableId:"D1",scopeEvidence:"该变化对应的允许范围与排除项核对依据"}`。普通建议省略此字段，越界需求转入规划。按保存的 status 报告最终结论。缺项、抽查或限定范围时整体验收为 `incomplete`。同一交付、同一工作区继续未完成的评审时，保留之前确认的缺陷编号。修复产生新交付后，将已修复编号和复测证据写入 checks 或正文。findings 中的 defect 只列本次交付仍存在的缺陷。新增问题使用新编号。若复核改变了旧缺陷的结论，沿用原编号，给该条记录加 `reassesses:"R1"`（填它自己的编号），并在 `evidence` 中写明修正依据。旧报告按原文查看；新一轮取证从新草稿开始。票据因文件变化失效时，调用 `restart-review`，在新版本上重新取证后再保存。

有项目命名检查或配置错误时，读取[命名检查](named-checks.md "checks")，独立复跑并记录结果。
