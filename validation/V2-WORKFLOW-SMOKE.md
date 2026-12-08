# V2 实测：站台详情的鼠标与键盘验收

2026-12-08，Windows 上的真实 Codex CLI 0.174.0 完成了两次计划评审、一次实施和一次定向修复。四个独立子线程均实际使用 `gpt-6.2-astra / high`。宿主通过 Playwright MCP 复现了缺陷，再独立验收修复后的页面。最终交付状态为 `completed`，成果审查状态为 `passed`。

## 环境与任务

测试在新建的临时项目里复制了整套 `.agents/skills/`。通过 `node .agents/skills/kit/scripts/kit.mjs kit-<操作>` 手动触发各阶段。为了复核分阶段授权，夹具最初把站台详情按钮绑定在 `dblclick`。首轮实施只授权增加 HTML 帮助文案，宿主在浏览器中复现缺陷后才授权修复 JS。项目文件和状态目录全程独立于 Kit 开发仓库。

通过只读 `thread/read` 获取宿主元数据时，此独立 app-server 返回 `status=notLoaded`。测试按当前宿主线程确认 `gpt-6.2-astra / high`，随后在临时模型记录中加入旧版的 `childEffort=medium` 字段模拟迁移。四次独立运行均记录了请求值和子线程实际返回值 `high`。首次运行后，当前模型记录已去除旧字段。写入子线程实际返回原生 `approvalsReviewer=auto_review`。

## 手动阶段

| 操作 | 已观察到的结果 |
| --- | --- |
| `$kit-new`、`$kit-plan`、`$kit-model` | 创建 Station guide disclosure 任务。追加对原文、可见性及 `aria-expanded` 的验收要求，并将模型确认绑定到本次宿主会话。 |
| `$kit-review-plan` | 07:56:08 UTC 启动。聚焦键盘、单击及文件范围。子线程给出阻塞项 P1：原计划只规定鼠标场景，无法验证键盘用户能否操作。 |
| `$kit-revise-plan`、`$kit-review-plan` | 按 P1 增加独立的 Enter、空格验收。每组均从新页面开始，观察初始状态和连续两次激活后的状态。07:57:37 启动的新子线程判定 v2 通过。 |
| `$kit-implement` | 07:58:33 启动。子线程在 `main` 内新增独立帮助段落 `Select Route details to view the platform.`，完成标记验证并返回一致的交付报告。快照仅有 `index.html` 改动。 |
| `$kit-review-result` | 宿主按指定重点完成真实浏览器检查。鼠标、Enter 和空格均无法在首次激活后显示 `Take platform three.`，记录阻塞缺陷 R1。 |
| `$kit-fix` | 08:00:48 启动。提供自然语言重点、已解析的 `ids=["R1"]` 和对应成果审查 token。独立子线程将 `details.js` 的监听事件改为 `click`。快照仅有该 JS 文件改动。 |
| `$kit-review-result`、`$kit-status` | 针对修复后的快照重新开立审查并重跑三组浏览器操作。08:02:55 保存通过结论。计划为 v2，旧计划审查因源码已经变更显示 `stale`。成果审查显示 `passed`，无进行中的运行、草稿或待答问题。 |

## 浏览器观测

测试页位于 `http://127.0.0.1:1407/`。宿主通过 Playwright MCP 的 `browser_run_code_unsafe` 重新导航到同一地址三次，分别按页面上的按钮、Tab 后按 Enter、Tab 后按空格。每组在初始和两次操作后读取按钮的 `aria-expanded`、详情实际可见性及帮助句；键盘场景还读取了当前焦点。

| 激活方式 | 初次成果审查（08:00:14.798–08:00:15.098 UTC） | 修复后复审（08:02:28.913–08:02:29.149 UTC） |
| --- | --- | --- |
| 鼠标单击两次 | 收起 → 收起 → 收起 | 收起 → 展开 → 收起 |
| 聚焦后按 Enter 两次 | 收起 → 收起 → 收起 | 收起 → 展开 → 收起 |
| 聚焦后按空格两次 | 收起 → 收起 → 收起 | 收起 → 展开 → 收起 |

“收起”对应属性 `false` 且详情隐藏，“展开”对应属性 `true` 且详情可见。两轮共 18 次观测，帮助句始终可见，键盘场景的焦点始终在按钮上。首次验收未曾展开，因此无法单独证明当时的收起行为。修复后实际观测到三个完整往返。

## 复核依据

| 对象 | 标识 |
| --- | --- |
| 基线 / 实施后 / 修复后快照 SHA-256 | `144284b6fd600a60b4dfdc808eebd8aa5020d4ab9e4bbad0b327b309c5ca6a39` / `851e332f93f47664f16cbe63df21cbd56088b937d8bfd7bd020bbdb35e632227` / `d2a04840f589fa124fd7ad706f9d44ca2b40e8c15e7a359884eca9e94930402c` |

本次端到端运行固定使用启动时复制的脚本。开发期间增加的过期 token、同编号发现被替换、启动前任务版本变化等保护，另由 `validation/runner.test.mjs` 的回归用例验证。测试页与 HTTP 服务均已关闭。
