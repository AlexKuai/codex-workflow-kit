# 混合成果与逐页取证实测

## 网页、脚本和使用说明

2026-12-09，Windows 上的临时项目包含 `index.html`、`list.js` 和 `guide.md`。操作说明要求每单击一次 **Add book**，计数就增加 1。主会话通过 Playwright MCP 的隔离标签页打开本地 HTTP 服务，在每次单击后用 `browser_snapshot` 读取页面的 `status`。

| 场景 | 预期和实际 | 安装副本的成果评审结果 |
| --- | --- | --- |
| 首轮，从 0 单击一次 | 预期 1，实际 `Books: 0`。脚本监听了双击。 | 保存 R1，浏览器为 `failed`。已查页面和说明，脚本待审，整体为 `incomplete`。 |
| 将监听事件改成单击，重载后连续单击两次 | 依次看到 `Books: 0`、`Books: 1`、`Books: 2`。 | 浏览器为 `passed`，待审列表仍有 `list.js`，整体为 `incomplete`。 |
| 补读脚本，重新保存评审 | 核对 `#add` 的 click 处理函数、计数自增及状态文本更新。 | 三个文件全部完成，整体为 `passed`。 |

实测页面位于 `http://127.0.0.1:10005/`；修复后的脚本 SHA-256 为 `33bd5698a7cefda908a9484b48b9730f393252bbc8f1fcb7ca2c108c0cafa473`。每轮都在临时安装副本中通过公开的成果评审入口提交实际浏览器观察，并独立运行 `node --check list.js`，退出码均为 0。实现与修复的交付快照由测试夹具构造。

## 两页 PDF

用 ReportLab 生成两页 PDF，用 PyMuPDF 提取两页文字，再用 Poppler 的 `pdftoppm` 以 120 DPI 渲染并打开两张图。第一页是端口 4173，第二页是 30 秒超时。两页的标题、框内文字和页码都可读。

首轮读完两页文字，只查看第一页渲染，保存的文件状态为 `partial`，成果结论为 `incomplete`。重新打开同一交付，保留内容证据，补看第二页后，文件状态变为 `reviewed`，成果结论为 `passed`。任务记录和 Markdown 均保存了工具及两页的实际范围。Word 的版式豁免和工具不可用路径由[离线回归](deliverables.test.mjs)覆盖。
