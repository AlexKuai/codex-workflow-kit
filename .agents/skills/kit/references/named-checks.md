# 项目配置的命名检查

规划时读取 `projectChecks.checks`。项目根目录的 `.codex/kit.json` 使用独立 argv，例如 `{"checks":[{"name":"单元测试","command":["npm","test"]}]}`。配置文件及上级目录须为普通文件和目录。修正 `projectChecks.error` 后重新核对评审票据。

成果评审逐项核对作者报告、宿主原生记录与独立复跑。需要写入的检查由主会话用 `verify-check` 在隔离副本执行，详见 Kit 仓库 README。按原名和 argv 报告 `namedChecks`，例如 `{"name":"单元测试","command":["npm","test"],"status":"passed","exitCode":0,"evidence":"18 项通过"}`。失败填实际非零退出码。阻塞或跳过填 null 和具体原因。未观察到执行时标明未证实，证据冲突时列出双方结果。遗漏或无法复核的检查使评审为 incomplete。

同一交付、命令、断言和环境均匹配时，`verify-check` 可返回已通过的回执及 `reused:true`。有外部依赖、时间敏感输入或要求实跑时传 `force:true`。紧凑回执中的 `detail` 可传给 `context --compact` 查看证据。
