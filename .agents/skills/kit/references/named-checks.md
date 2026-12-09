# 项目配置的命名检查

## 规划和修订

项目可在根目录的 `.codex/kit.json` 中声明命名检查。例如 `{"checks":[{"name":"单元测试","command":["npm","test"]}]}`。每项命令都用独立参数表示。项目有命名检查时，配置和上级目录使用快照能跟踪内容的普通文件及目录。规划或修订时从返回的 `projectChecks.checks` 取名称和原始参数，将它们纳入测试计划。配置错误可从 `status` 或 `doctor` 的 `projectChecks.error` 定位。修正配置后重新核对评审票据。

## 成果评审

项目配置了命名检查时，主会话在自己的权限内按原参数从项目根目录逐项复跑，保留原有断言。将结果随 `save-review` 的 `namedChecks` 数组提交。例如 `{"name":"单元测试","command":["npm","test"],"status":"passed","exitCode":0,"evidence":"执行了 18 项测试，全部通过"}`。失败填写 `failed` 和实际非零退出码；没有退出码时，填写 `blocked` 或 `skipped`、`exitCode:null` 和具体原因。将执行方结果与本次观察分别写明。失败须解释对交付的影响，漏项或无法复核的检查使结论为 `incomplete`。相关命令由负责该阶段的会话执行，runner 只校验配置和记录。
