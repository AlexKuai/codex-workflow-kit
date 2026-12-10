# 成果评审

运行 `review-result --compact`，传原话 `focus`，网页验收传 `browserRequired:true`。保留返回的完整 `ticket`。恢复正式回执后报告结果。将 `detail` 和 `start,count` 传给 `context --compact` 分页读文件清单，计划正文用 `{"section":"plan-lines","start":1,"count":20}` 分页读取。按需取需求、决定和旧发现。核对交付回执、前后快照及实物。票据过期时 `restart-review` 重新取证。

## 核对交付

- 按 `plan.contract` 逐项直接验收，文档核对实物与必要渲染。写入报告的 `verificationRequests` 仅供参考。计划、用户指定副本或必要测试会改项目时，传 `copyChecks`。用 `changeAssessment` 解释 `delivery.contractWarnings`。跳过计划评审时在 checks 的「原始需求逐项核对」中对照原始需求、补充、已答决定、计划和实际交付，记录偏差及证据。
- 代码、脚本和配置先审源码、调用方和测试。查询项目 README、脚本和 CI，选择相关测试、构建、类型检查或 lint。确认只读模式，避开自动格式化和快照更新。工作目录和参数相同的命令只运行一次，各命名项引用结果。checks 记录命令、工作目录、退出码和证据。必要检查受阻填 blocked 并标为 incomplete。写入型测试、示例或项目命名检查按[副本与命名检查](named-checks.md "checks")核对。等本批项目检查结束或确认受阻，再发起首次 Playwright 调用。
- 首轮或 `coverage.recheck.mode=full` 通读全部变动。按文件分段核对源码、调用方、测试与旧行为。`incremental` 核对指定路径、待审项与旧发现，发现新关联或影响不明时回到全量。删除或类型变化须查替代路径和引用。可用 `beforeBackup`、`afterBackup` 核对历史原文，扫描范围变化时读[快照规则](snapshots.md "snapshot")。
- coverage 只登记清单内文件。按实际用途填 `fileRole`，执行或供程序读取的源码、配置、测试填 `code`，读者使用的文档、图表填 `non-code`，待查填 `unknown`。通读填 `reviewed` 并给出具体符号、行为或引用证据。抽读填 `partial` 并写进度，未读填 `unread`。用户限定范围时保留原话，将未审路径标为 `excluded` 并说明原因。已读行 `relatedPaths` 列支持结论的相对路径，无依赖填 `[]`，未知填 `null`。发现的 `paths` 列出受影响路径，未知填 `null`。
- 代码部分按[工程维度](engineering.md "code")在 checks 填十三行，description 原样写中文维度名。passed 引实证，failed 引发现编号及依据，blocked 注明缺少的证据，not-applicable 说明理由。文档、示例、配置、二进制及混合交付按[交付物取证](deliverables.md "artifacts")核对实际内容和必要的渲染。
- 涉及网页或用户明确要求浏览器验证时，主会话按[浏览器验收](browser.md "web")调用 Playwright MCP，记录真实工具名、URL、场景操作、预期、实际观察和证据。缺少必要工具或环境时填 `required:true,status:"blocked"` 并注明影响。无需网页时填 `required:false,status:"not-applicable"` 和原因。

## 保存结论

- 用 `review-notes` 传本轮 `ticket`、`notesRevision`（首次为 0）和 `markdown` 保存进度。`resume` 恢复原票据及笔记。结论用 `save-review` 传完整 `ticket`、`status`、`markdown`、`coverage`、`checks`、`browser`、`namedChecks`、`changeAssessment`、`findings`。回执丢失且报告已暂存时，可用原票据重试。只有正式报告的发现可交给修复线程。
- 受阻、抽查、限定范围、待审文件或 `coverage.issues` 有缺口时保存 `incomplete`，列出已读数量、剩余路径和已确认缺陷。分别报告交付结果与评审结论，按名称说明缺哪项副本证据及原因。下次 `$kit-review-result` 接续。完整评审记 `passed` 或 `changes-requested`。
- 发现填 id、kind、severity、blocking、description 和 evidence。kind 为 defect、environment、test 或 suggestion，severity 为 low、medium、high 或 critical。使用唯一编号 R1、R2 等。阻塞项写原要求、失败证据和关闭条件，建议标非阻塞。代码缺陷在 evidence 写 `文件:行号`，在 description 写影响和修改建议。删除或运行时问题可用旧位置、符号或复现步骤。用户明确批准范围内建议时，加 `approval:{inScope:true,userRequest:"批准原话",deliverableId:"D1",scopeEvidence:"对应的范围依据"}`。越界需求转入规划。
- 复测沿用旧编号，已关闭的缺陷用 checks 行 `description:"复核 R1",status:"passed"` 记录实际证据。仍存在的列入 findings，新发现给新编号。改变原判断时写 `reassesses:"R1"` 和依据。向用户展示保存结果、报告位置和下一步。
