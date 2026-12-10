# 项目命名检查

规划读 `projectChecks.checks`。项目根 `.codex/kit.json` 使用 argv，如 `{"checks":[{"name":"单元测试","command":["npm","test"]}]}`。配置及上级路径须为普通文件和目录。`projectChecks.error` 须修正并重验票据。

评审对照写入报告、实际命令记录和本轮复跑。`namedChecks` 按原名与 argv 填 name、command、status、实测 exitCode 和 evidence。阻塞或跳过填 null 和原因。缺观察注明未证实，冲突列双方结果，缺必要证据记 incomplete。

成果评审传 `copyChecks:[{"id":"C1","requirement":"从空缓存重放","name":"库存回放","commands":[["node","replay.mjs"]],"expectedOutput":["库存 10"]}]`。沿用计划 ID，新要求随交付保存。按需查写入建议。缺授权先核对命名配置与实际命令，再请用户按回执独占一行发送 `authorizationLine`。核对每步退出码与断言；同交付、环境、命令与断言可复用。环境恢复用 `verify-check` 重试，强制重跑传 `force:true`。
