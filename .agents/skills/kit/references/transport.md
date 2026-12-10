# 独立 CLI 传输

`CODEX_KIT_TRANSPORT` 优先于项目 `.codex/kit.json` 的 `transport`，默认 `app-server`。App Server 按宿主授权处理原生审批，修复可恢复已核实的写入线程。需要人工决定时按状态给出的原生入口操作并轮询原运行。

`exec` 使用新线程，只支持与宿主授权兼容的非交互审批。无法满足时按回执处理阻塞。网页验收使用主会话中的 Playwright MCP。
