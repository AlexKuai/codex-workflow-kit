# 成果评审

主会话在派发前用 `verify-check` 为需写文件的已授权测试和 README 示例取得副本实跑回执；按[命名检查](named-checks.md "checks")核对用法。然后等待独立评审回执。中断后用 $kit-resume 接续原线程和票据。

从 `@brief` 读取计划、交付、关注点、决策、发现和覆盖清单。按 `plan.contract` 对照交付 ID、变更边界、验收条件与执行报告。`delivery.contractWarnings` 须在 `changeAssessment` 解释实际变化。`coverage.issues` 有缺口时保存 `incomplete`。优先审关注点，用户限缩范围时记录原话及排除路径。

- 材料含 skippedPlanReview 时，在 checks 的「原始需求逐项核对」逐项比较原始需求、补充、已答决定、计划和实际交付，记录偏差及证据。
- 代码、脚本或配置变更先审源码、调用方和测试。等本批项目检查结束或确认受阻，记下结果后再发起首次 Playwright 调用。
- 查项目 README、脚本和 CI，按改动选择已有的测试、构建、类型检查或 lint，包括未配置为 Kit 命名检查的命令。先核实命令行为，使用只读模式，避开自动格式化、快照更新等会改写受跟踪文件的命令。工作目录和参数相同的检查只运行一次，各命名项引用该结果。普通命令在 checks 中写实际命令、工作目录、退出码及证据。必要检查无法执行填 blocked 和原因，保存 incomplete。
- 逐个读完变更的源码、脚本、配置和测试。长文件分段读，多文件分批读。结合调用方与测试核对行为、边界和回归风险。删除或类型变化时核对旧行为、替代路径和引用。有 `beforeBackup` 或 `afterBackup` 且无跳过原因时，从备份核对相应原文。旧快照只有指纹时记录可核实的范围。扫描范围变化时对照 `coverage.rules`、`coverage.ruleChanges` 和当前工作区，见[快照与原文](snapshots.md "snapshot")。
- 已读行在 `relatedPaths` 列出支撑结论的仓库相对路径（调用方、依赖、配置、测试、资料）。核实独立填 `[]`，动态依赖、外部环境或未知填 `null`。发现的 `paths` 列出受影响路径，未知填 `null`。
- 首轮及 `coverage.recheck.mode=full` 通读全量。`incremental` 复审 `paths`、待审项及旧发现，出现新增关联或影响不明时转全量，补交全部已读证据。其余文件保留原证据。每轮均核对契约、检查与适用的浏览器场景。
- coverage 只登记 coverage.files 内的路径。每行按文件在项目中的实际用途填 `fileRole`。程序运行、构建或测试会执行其中的代码或读取其配置时填 `code`，如参与构建的 Markdown 组件或执行的 notebook。供读者参考的指南、图表填 `non-code`，即使评审者照着指南运行了示例命令。无法确认用途填 `unknown`，说明待查范围。通读填 `reviewed`，evidence 引用符号、行为、测试或引用关系；抽读填 `partial` 并注明进度，待读填 `unread`，限定范围填 `excluded` 并说明原因。清单外的调用方等写在 checks 或关联文件的 evidence。
- 有代码时读取[工程维度](engineering.md "code")，在普通 `checks` 为表中十三项各写一行。`description` 原样填写中文维度名，省略序号和英文。通过填 `passed` 并引用源码、调用方或实测结果；发现问题填 `failed`，在 evidence 关联发现编号及依据；不适用填 `not-applicable` 并说明与本次变更的关系；缺证据填 `blocked` 并列出待查项，保存 `incomplete`。混合交付只对代码部分填这十三行。纯文档按交付目标验收，免填工程维度。
- 阻塞项引用原需求、失败证据及关闭条件。可选优化记非阻塞建议。代码缺陷在 evidence 写 `文件:行号` 和观察依据，在 description 写影响和修改建议。删除、跨文件或运行时问题可用旧位置、相关符号或复现步骤定位。保留 R 编号、严重度和阻塞判断。
- 文档、示例、配置、二进制或混合交付按[交付物取证规则](deliverables.md "artifacts")核对事实、示例、来源和必要的渲染。涉及网页或用户明确要求浏览器验证时按[浏览器验收](browser.md "web")实测。场景和文件分别记录。日志、截图首选任务目录，工具限定路径时记录实际位置。
- 分批未完、抽查或限定范围时保存 `incomplete`，列出已读数量、剩余路径和范围内缺陷。下次 `$kit-review-result` 从新草稿的待审项接续，已核实缺陷可先 `$kit-fix` 再复审。主会话按回执展示 nextStep 和 nextCommand。

纯文档报告示例：

```json
{
  "status":"passed","markdown":"D1 要求纠正帮助文档中的参数名，已核对 CLI 入口。",
  "coverage":[{"path":"guide.md","fileRole":"non-code","status":"reviewed","inspection":null,"relatedPaths":["cli.mjs"],"evidence":"通读参数表并对照 cli.mjs，唯一改动将超时参数更正为 --timeout。"}],
  "checks":[{"description":"核对帮助文档参数","status":"passed","evidence":"项目根目录运行 node cli.mjs --help，退出码 0，输出 --timeout 与 guide.md 一致。"}],
  "browser":{"required":false,"status":"not-applicable","reason":"交付为 CLI 参数文档。","tool":null,"url":null,"scenarios":[]},
  "namedChecks":[],"changeAssessment":null,"findings":[]
}
```

代码评审中的单项示例：`{"description":"数据与状态","status":"failed","evidence":"counter.mjs:8 每次将计数设为 1，连续点击两次仍为 1，见 R1。" }`。网页应实测却受阻时填 `required:true,status:"blocked"` 并说明原因。

范围内缺陷 `defect`、环境 `environment`、测试问题 `test`、建议 `suggestion` 共用唯一编号 `R1`、`R2` 等。用户明确批准范围内建议时填 `approval:{inScope:true,userRequest:"批准原话",deliverableId:"D1",scopeEvidence:"对应的允许范围与排除项"}`。普通建议省略此字段，越界需求转入规划。

按保存的 status 报告结论。旧缺陷保留编号。修复后用 checks 行 `description:"复核 R1"`、`status:"passed"` 及复测依据关闭，仍存在的列入 findings。新发现用新编号，改变旧判断须填 `reassesses:"R1"` 并说明证据。文件变化使票据失效时，用 `restart-review` 重新取证。旧报告保留原文。

有项目命名检查或配置错误时，读取[命名检查](named-checks.md "checks")，独立复跑并记录结果。
