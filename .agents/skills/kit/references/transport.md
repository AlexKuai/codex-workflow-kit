# 独立评审传输

`CODEX_KIT_TRANSPORT` 优先于项目 `.codex/kit.json` 的 `transport`，默认 app-server。网页验收使用本机共享 App Server 和该评审线程的 Playwright MCP。需要人工决定时，打开状态给出的原生审批入口并继续轮询原运行。

纯文本评审也可显式选择 exec。它使用只读沙箱和 never 审批。恢复时核对原线程。
