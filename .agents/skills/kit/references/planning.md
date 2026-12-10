# 规划和修订

主会话先核对原始需求、补充和已答决定。主会话调查项目，提出影响目标、范围或验收的实质问题时读取[问答](questions.md "questions")。修订从草稿来源取得有效计划评审，或取得修改受阻且工作区未变的执行报告。核实每条意见，保留仍待处理的事项。

`save-plan` 原样传回本轮草稿的 `taskId`、`draftId`、`draftRevision`、`baseVersion`，可提交 `markdown` 或使用 `fromDraft:true` 提交当前草稿。首次保存须给出 `contract`。计划正文只写当前有效的方案、实施步骤与验收方法，对应交付项 ID。修订时将采纳项落实到相应段落。意见处理历史保存为结构化记录，归档计划末尾附累计表供追溯。写入线程使用有效正文 `plan.body`。追加需求或回答规划问题后，以返回的新草稿和答案重新形成计划。若保存被拒绝，先核对绑定，使用返回的 `latestDraft` 及当前票据，按需用 `context --compact` 读取决定和正文后合并，再提交。凭据由主会话传递。

### 接续草稿、意见和问答

- `new` 的 `draft`、`plan` 和 `revise-plan` 的顶层回执含 `draftFile` 和本轮凭据。修订时预填当前有效正文。局部修改用 `checkpoint-plan` 传当前凭据和 `edits:[{"oldText":"原段落","newText":"修订段落"}]`；每一处旧文须唯一匹配。也可传完整 `markdown`。以返回的新修订号继续。`resume` 可重新取得草稿位置和凭据。
- 处理来源报告的每个发现，在 `save-plan` 中传 `dispositions:[{"id":"R1","decision":"accepted","reason":"…"}]`。`decision` 也可为 `rejected`。从受阻执行报告修订时，以 `execution` 标记该报告。意见的来源、编号、决定、理由单独保存，按需读取累计记录。查看返回的 `reviewCarriedOver` 和 `reviewCarryReason`；沿用依据由回执给出。旧评审有阻塞发现时，新计划须取得新的有效评审。首次评审覆盖完整需求和计划。复审有 `planDelta` 时检查修改的段落、受影响的调用方和未关闭发现。接口契约改变或影响不清时重新全量核对。若连续两轮仍以相同证据质疑已明确拒绝的范围，按问题卡确认验收边界。答案会进入后续评审，仍存在的范围内缺陷继续阻塞。
- `save-plan` 回执丢失时，使用原草稿凭据重试。提交已暂存时，可省略提交内容；相同请求重放返回原计划。在其他会话改过草稿或来源变化后，按错误提示读取最新状态。

长计划先从紧凑回执取凭据。用 `context --compact --stdin` 传 `{"section":"draft-lines","start":241,"count":6}`，从 1 起取草稿原文，默认 20 行、每次最多 80 行。对照返回的 `lines` 局部 checkpoint，再用新凭据和 `fromDraft:true` 保存。正式旧稿可从任务目录中的 `artifact` 分段读取。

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

`investigate` 将报告保存在任务记录中。`modify` 交付实际修改，`investigate-and-modify` 先调查再修改；后两类都须填写允许修改的范围。项目内需要新增的文档也是修改。范围和排除项可描述业务边界，评审时结合真实文件判断。

用户要求取消本次规划或修订时，将当前 `taskId`、`draftId`、`draftRevision`、`baseVersion` 传给 `plan-cancel`。回执保留原计划和评审，草稿中的补充与问答只作历史记录。

### 工程设计和项目检查

代码任务在正式计划中保留 `## 设计要点`，按[十三项工程维度](engineering.md "code")记录取舍和可验证的依据。小改动可以每项一行，不适用时写明理由。修订时保留仍然适用的决定。纯文档任务按内容、读者和验收规划；混合任务只对代码部分使用工程维度。

返回的 `projectChecks` 有检查或配置错误时，读取[命名检查](named-checks.md "checks")，把原始检查纳入验证步骤。
