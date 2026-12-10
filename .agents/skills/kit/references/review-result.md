# 成果评审

主会话在派发前用 `verify-check` 为需写文件的已授权测试和 README 示例取得副本实跑回执；按[命名检查](named-checks.md "checks")核对用法。然后等待独立评审回执。中断后用 $kit-resume 接续原线程和票据。

按材料索引分页读完计划、交付、关注点、已答问题、上轮发现和逐文件清单。`plan.markdown` 含发布文本及评审处置，`plan.body` 为方案正文。逐项对照 `plan.contract` 的交付 ID、允许或排除的变化、验收条件和执行报告。遇到 `delivery.contractWarnings`，核实调查中为何发生变更或修改任务为何零变更，在 `changeAssessment` 记录证据和结论。`coverage.issues` 有快照缺口时保留 `incomplete`。关注点决定优先顺序。用户明确限定范围时记录原话和排除的路径。

- 材料含 skippedPlanReview 时，在 checks 的「原始需求逐项核对」逐项比较原始需求、补充、已答决定、计划和实际交付，记录偏差及证据。
- 代码、脚本或配置变更先审源码、调用方和测试。等本批项目检查结束或确认受阻，记下结果后再发起首次 Playwright 调用。
- 查项目 README、脚本和 CI，按改动选择已有的测试、构建、类型检查或 lint，包括未配置为 Kit 命名检查的命令。先核实命令行为，使用只读模式，避开自动格式化、快照更新等会改写受跟踪文件的命令。工作目录和参数相同的检查只运行一次，各命名项引用该结果。普通命令在 checks 中写实际命令、工作目录、退出码及证据。必要检查无法执行填 blocked 和原因，保存 incomplete。
- 逐个读完变更的源码、脚本、配置和测试。长文件分段读，多文件分批读。结合调用方与测试核对行为、边界和回归风险。删除或类型变化时核对旧行为、替代路径和引用。有 `beforeBackup` 或 `afterBackup` 且无跳过原因时，从备份核对相应原文。旧快照只有指纹时记录可核实的范围。扫描范围变化时对照 `coverage.rules`、`coverage.ruleChanges` 和当前工作区，见[快照与原文](snapshots.md "snapshot")。
- coverage 只登记 coverage.files 内的路径。每行按文件在项目中的实际用途填 `fileRole`。程序运行、构建或测试会执行其中的代码或读取其配置时填 `code`，如参与构建的 Markdown 组件或执行的 notebook。供读者参考的指南、图表填 `non-code`，即使评审者照着指南运行了示例命令。无法确认用途填 `unknown`，说明待查范围。通读填 `reviewed`，evidence 引用符号、行为、测试或引用关系；抽读填 `partial` 并注明进度，待读填 `unread`，限定范围填 `excluded` 并说明原因。清单外的调用方等写在 checks 或关联文件的 evidence。
- 有代码时读取[工程维度](engineering.md "code")，在普通 `checks` 为表中十三项各写一行。`description` 原样填写中文维度名，省略序号和英文。通过填 `passed` 并引用源码、调用方或实测结果；发现问题填 `failed`，在 evidence 关联发现编号及依据；不适用填 `not-applicable` 并说明与本次变更的关系；缺证据填 `blocked` 并列出待查项，保存 `incomplete`。混合交付只对代码部分填这十三行。纯文档按交付目标验收，免填工程维度。
- 代码缺陷在 evidence 写 `文件:行号` 和观察依据，在 description 写影响和修改建议。删除、跨文件或运行时问题可用旧位置、相关符号或复现步骤定位。保留 R 编号、严重度和阻塞判断。
- 文档、示例、配置、二进制或混合交付按[交付物取证规则](deliverables.md "artifacts")核对事实、示例、来源和必要的渲染。涉及网页或用户明确要求浏览器验证时按[浏览器验收](browser.md "web")实测。场景和文件分别记录。日志、截图首选任务目录，工具限定路径时记录实际位置。
- 分批未完、抽查或限定范围时保存 `incomplete`，列出已读数量、剩余路径和范围内缺陷。下次 `$kit-review-result` 从新草稿的待审项接续，已核实缺陷可先 `$kit-fix` 再复审。主会话按回执展示 nextStep 和 nextCommand。

纯文档报告示例：

```json
{
  "status":"passed","markdown":"D1 要求纠正帮助文档中的参数名，已核对 CLI 入口。",
  "coverage":[{"path":"guide.md","fileRole":"non-code","status":"reviewed","inspection":null,"evidence":"通读参数表并对照 cli.mjs，唯一改动将超时参数更正为 --timeout。"}],
  "checks":[{"description":"核对帮助文档参数","status":"passed","evidence":"项目根目录运行 node cli.mjs --help，退出码 0，输出 --timeout 与 guide.md 一致。"}],
  "browser":{"required":false,"status":"not-applicable","reason":"交付为 CLI 参数文档。","tool":null,"url":null,"scenarios":[]},
  "namedChecks":[],"changeAssessment":null,"findings":[]
}
```

代码评审中的单项示例：`{"description":"数据与状态","status":"failed","evidence":"counter.mjs:8 每次将计数设为 1，连续点击两次仍为 1，见 R1。" }`。网页应实测却受阻时填 `required:true,status:"blocked"` 并说明原因。

范围内缺陷 `defect`、环境 `environment`、测试问题 `test`、建议 `suggestion` 共用唯一编号 `R1`、`R2` 等。用户明确批准范围内建议时填 `approval:{inScope:true,userRequest:"批准原话",deliverableId:"D1",scopeEvidence:"对应的允许范围与排除项"}`。普通建议省略此字段，越界需求转入规划。

按保存的 status 报告结论。同一交付和工作区继续评审时保留原缺陷编号。修复后在 checks 或正文记录已修复编号和复测证据，findings 的 defect 只列本次仍存在的缺陷。新问题用新编号；改变旧缺陷结论时沿用原编号，填 `reassesses:"R1"`（本项编号）并在 evidence 说明依据。旧报告按原文查看。新一轮从新草稿取证；票据因文件变化失效时调用 `restart-review`，在新版本重新取证后保存。

有项目命名检查或配置错误时，读取[命名检查](named-checks.md "checks")，独立复跑并记录结果。
