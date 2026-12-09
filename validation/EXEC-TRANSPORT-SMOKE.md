# 原生 exec 传输验证

2026-12-09 在 Windows 和 Node.js 22.22.0 上使用本机 Codex CLI 0.174.0。两个独立临时项目分别验证了传输接口和 Kit 常规阶段入口。

| 场景 | 操作 | 观察结果 |
| --- | --- | --- |
| 安装副本读取文件 | 复制 Kit 包并创建内容为 `smoke-green` 的 `fixture.txt`。从副本读取当前宿主的活动回合，按其模型和强度启动只读 exec，并要求按 JSON Schema 返回文件内容。 | stdout 报告了新子线程、回合完成。CLI 退出码为 0，最终回执为 `{"value":"smoke-green"}`。该子线程原生日志中的工作目录与临时项目相同，沙箱为 `read-only`，审批策略为 `never`，模型和强度为 `gpt-6.2-astra / high`。 |
| 安装副本运行计划评审 | 将完整的 `.agents/skills/` 复制到另一个临时项目，设置 `.codex/kit.json` 的 `transport` 为 `exec`。准备只读调查计划，要求从 `GUIDE.md` 引用颜色说明。从副本运行 `kit.mjs review-plan` 和 `kit.mjs status`。 | 评审为 `passed`。命令进度报告的退出码为 0，状态中的实际模型、实际强度与请求值一致，执行状态为 `completed`，传输为 `exec`。结束后重新读取指南，原句仍为 `The color is green.`。 |

## 权限和证据边界

exec 从收集到的 MCP 清单逐项关闭服务，并用相同隔离参数再次查询。独立阶段关闭插件、应用、浏览器、计算机操作、hooks、多代理和网络搜索，忽略可放宽命令权限的 execpolicy 规则。写入参数将额外可写根设为空，同时关闭沙箱网络和临时目录写入。每次调用都新建线程。

派发前必须能核实当前宿主活动回合的文件权限。写入要求宿主拥有可复现的项目写入范围。遇到受限读取、自定义只读子目录或无法识别的权限记录时，使用 App Server。成功派发后，Kit 从 CLI 指定的最终消息文件取得报告。只有独立子线程的原生日志匹配线程来源、工作目录、沙箱和审批策略，才能核实实际模型、强度和回合 ID。未核实的回复由恢复流程核对。

Codex 工作区的内建保护目录包括 `.git`、`.agents`、`.codex` 和 `.aws`。[Codex 权限说明](https://developers.openai.com/codex/permissions/)

真实 CLI 验证覆盖了上述两项只读场景。写入命令参数、自定义权限拒绝、缺失日志、模型不匹配、无回执、非零退出、畸形事件和外来线程由确定性 CLI fixture 验证。测试命令为 `node --test validation/exec-transport.test.mjs`。
