# Playwright MCP 浏览器实测

2026-12-08，主持侧 Codex 在 Windows 上用 Playwright MCP 打开临时计数器页面 `http://127.0.0.1:12894/`。验收条件是每次单击 **Add one** 后，可见计数增加 1。本次记录覆盖结果审查中的浏览器操作和修复复测。

测试目录中的 `node serve.mjs` 启动仅监听回环地址的 HTTP 服务，每次请求均从磁盘读取 `index.html` 并返回 `Cache-Control: no-store`。使用 `Get-FileHash -Algorithm SHA256 index.html` 标识版本。页面 v1 将按钮绑定到 `dblclick`，v2 将其改为 `click`。

| 版本 | UTC 时间 | 操作 | 预期 | 实际快照中的 status | 判定 |
| --- | --- | --- | --- | --- | --- |
| v1 | 06:58:12 | 新建隔离标签页并打开页面 | 0 | `Count: 0` | 通过 |
| v1 | 06:58:21 | 单击 Add one | 1 | `Count: 0` | 失败，R1 |
| v2 | 06:58:47 | 重新导航至同一地址 | 0 | `Count: 0` | 通过 |
| v2 | 06:58:55 | 单击 Add one | 1 | `Count: 1` | R1 复测通过 |
| v2 | 06:58:58 | 再次单击 Add one | 2 | `Count: 2` | 通过 |

使用的 MCP 操作为 `browser_tabs`、`browser_navigate`、`browser_click` 和 `browser_snapshot`。每次点击执行 `page.getByRole('button', { name: 'Add one' }).click()`，随后重新读取页面的无障碍快照。R1 是临时页面的产品缺陷，两个版本均可访问。

| 页面版本 | index.html 的 SHA-256 |
| --- | --- |
| v1 | `f4ddaf4247d69f6f0764b7692b808de1c14f29cdb25842a680009613657c4595` |
| v2 | `c5d3003704493ca40c8682c55efa70a1cd74e429cb111bfd0064a0bbcb0db020` |

此记录的验证范围限于单页交互，未执行 Kit 规划、实现委派和审查持久化的完整流程。
