# 项目命名检查

规划读 `projectChecks.checks`。项目根 `.codex/kit.json` 使用 argv，如 `{"checks":[{"name":"单元测试","command":["npm","test"]}]}`。配置及上级路径须为普通文件和目录。`projectChecks.error` 须修正并重验票据。

评审对照写入报告、实际命令记录和本轮复跑。`namedChecks` 按原名与 argv 填 name、command、status、实测 exitCode 和 evidence。阻塞或跳过填 null 和原因。缺观察注明未证实，冲突列双方结果，缺必要证据记 incomplete。

写入报告用 `verificationRequests` 登记 argv 和逐步 `expectedOutput`。评审先核对本次命名配置、实际命令记录与已有授权。仅缺授权时请用户在本会话消息中独占一行发送完整 `authorizationLine`（`kit-verify` 加 JSON），其他行可补充说明。已运行则报告步骤、实际错误或输出差异。环境恢复后用 `verify-check` 重试。同交付、环境、命令及断言下可复用，强制重跑传 `force:true`。回执 `detail` 交给 `context --compact` 看证据。
