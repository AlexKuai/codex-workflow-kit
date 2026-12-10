# 项目命名检查

规划读 `projectChecks.checks`。项目根的 `.codex/kit.json` 使用 argv，如 `{"checks":[{"name":"单元测试","command":["npm","test"]}]}`。配置及上级路径须为普通文件和目录。出现 `projectChecks.error` 时修正并重验票据。

主会话评审时对照写入线程的报告、可核实的命令记录和本轮实际复跑。按原名与 argv 填 `namedChecks`，如 `{"name":"单元测试","command":["npm","test"],"status":"passed","exitCode":0,"evidence":"18 项通过"}`。失败填实际退出码；阻塞或跳过填 null 和原因。缺观察注明未证实，冲突列双方结果，缺必要证据为 incomplete。

写入线程在报告中用 `verificationRequests` 登记多步 argv 和逐步 `expectedOutput`。评审时按本次交付的命名配置、精确命令记录或用户授权在副本运行。缺回执保留 blocked。同交付、环境、命令与断言下自动复用，失败或阻塞可用 `verify-check` 重试。成功复用返回 `reused:true`；外部依赖或要求重跑传 `force:true`。回执 `detail` 传给 `context --compact` 查看证据。
