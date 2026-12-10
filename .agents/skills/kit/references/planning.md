# 规划和修订

核对原始需求、补充和已答决定，调查项目。有影响目标、范围或验收的问题时读取[问答](questions.md "questions")。修订依据草稿来源的有效计划评审或受阻且工作区未变的执行报告，逐条核实并保留待办。

`save-plan` 原样传本轮 `taskId`、`draftId`、`draftRevision`、`baseVersion`，用 `markdown` 或 `fromDraft:true` 提交。首次须传 `contract`。按交付项 ID 写有效方案、实施步骤和验收方法，将采纳项落实到正文 `plan.body` 供写入线程使用。归档末尾保留累计意见。用户补充或回答后，按新草稿与答案更新计划。保存被拒时核对绑定、`latestDraft` 和当前票据，按需用 `context --compact` 读取决定和正文，合并后提交。

计划需等用户提供材料时，`save-plan` 传 `awaitingInput:{request,howToProvide,alternative?}`，写清缺什么、可直接在对话中以何种形式提供，以及可行的替代办法。选择「稍后提供」仍须等到材料。收到普通回复补充材料时，核实内容，用 `plan` 的 `focus` 传原话，更新计划并展示保存回执。新版只列仍缺的材料，全部到齐即省略该字段。

### 接续草稿、意见和问答

- `new` 的 `draft`、`plan` 和 `revise-plan` 的顶层含 `draftFile` 和凭据。修订预填有效正文。用 `checkpoint-plan` 传当前凭据和 `edits:[{"oldText":"原段落","newText":"修订段落"}]`，旧文须唯一匹配，也可传完整 `markdown`。用新修订号继续。`resume` 可取回草稿位置和凭据。
- `save-plan` 按来源报告逐项传 `dispositions:[{"id":"R1","decision":"accepted","reason":"…"}]`，也可选 `rejected`。修订受阻执行报告时以 `execution` 标记来源。按需读取累计决定。回执的 `reviewCarriedOver`、`reviewCarryReason` 说明是否沿用评审及依据。旧评审有阻塞发现时，新计划须取得新的有效评审。首次评审覆盖完整需求和计划。复审有 `planDelta` 时检查修改的段落、受影响的调用方和未关闭发现。接口契约改变或影响不清时重新全量核对。若连续两轮仍以相同证据质疑已明确拒绝的范围，按问题卡确认验收边界。答案会进入后续评审，仍存在的范围内缺陷继续阻塞。
- `save-plan` 回执丢失时，使用原草稿凭据重试。提交已暂存时，可省略提交内容；相同请求重放返回原计划。在其他会话改过草稿或来源变化后，按错误提示读取最新状态。

长计划先从紧凑回执取凭据。用 `context --compact --stdin` 传 `{"section":"draft-lines","start":241,"count":6}`，从 1 起取草稿原文，默认 20 行、每次最多 80 行。对照返回的 `lines` 局部 checkpoint，再用新凭据和 `fromDraft:true` 保存。正式旧稿可从任务目录中的 `artifact` 分段读取。

### 保存交付目标

调查任务的 `contract` 示例：

```json
{
  "kind": "investigate",
  "deliverables": [{"id":"D1","description":"定位丢失设置的原因并提交调查报告"}],
  "allowedChanges": [],
  "excludedChanges": ["修改业务文件或本地配置"],
  "acceptanceCriteria": ["报告指出触发条件、相关代码和可复核的证据"]
}
```

`investigate` 把报告存入任务记录。`modify`、`investigate-and-modify` 须填修改范围，含新增文档；后者先调查再修改。范围和排除项可描述业务边界，评审时核对实际文件。要求在干净副本复现时登记 `requiredCopyChecks:[{"id":"C1","requirement":"从空缓存重放"}]`，评审时绑定命令。

用户要求取消本次规划或修订时，将当前 `taskId`、`draftId`、`draftRevision`、`baseVersion` 传给 `plan-cancel`。回执保留原计划和评审，草稿中的补充与问答只作历史记录。

### 工程设计和项目检查

代码任务在正式计划中保留 `## 设计要点`，按[十三项工程维度](engineering.md "code")记录取舍和可验证的依据。小改动可以每项一行，不适用时写明理由。修订时保留仍然适用的决定。纯文档任务按内容、读者和验收规划；混合任务只对代码部分使用工程维度。

返回的 `projectChecks` 有检查或配置错误时，读取[命名检查](named-checks.md "checks")，把原始检查纳入验证步骤。
