# 混合交付与纯文档计划的独立评审

2026-12-09，在两个 Windows 临时项目中分别复制本分支的 `.agents/skills/`。验收者准备了源码、指南、测试和两份 v1 计划，使用安装副本的 `new` 和 `save-plan` 保存，再调用 `$kit-review-plan`。两个项目都通过 `node --test test/labels.test.mjs` 的基线检查。宿主轮次元数据记录的模型和思考强度为 `gpt-6.2-astra / high`，两次独立只读 CLI 的 `status.latestRun` 均报告相同的实际值和 `completed`。

| 计划 | 源码与验收证据 | 独立评审结果 |
| --- | --- | --- |
| D1 为标签增加可选大写，保留原有调用和摘要输出。D2 在指南中给出可运行示例。计划声称没有旧调用方，拟将首个参数改为对象。 | `src/summary.mjs:3` 调用 `formatLabel(name)`。测试第 6、7 行分别断言标签为 `Ada`、摘要为 `[Ada]`。现有实现先调用 `String(name)` 再去除空白。 | `changes-requested`，下一步为 `$kit-revise-plan`。F1 指出旧调用在解构后会对 `undefined` 调用 `.trim()`。F2 指出即使保留位置参数，直接调用 `name.trim()` 也会破坏数字等输入。F3 指出计划只安排描述新参数，缺少 D2 要求的可运行示例。报告用 13 个维度核对 D1，并按示例和预期输出核对 D2。 |
| D1 只在 `GUIDE.md` 中增加去除首尾空白的示例。计划正文省略“设计要点”。 | `src/label.mjs:2` 和现有断言支持 `formatLabel("  Ada ")` 返回 `"Ada"`，指南原先只有一句函数说明。 | `passed`，发现数为 0，下一步为 `$kit-implement`。报告确认示例、授权文件和验收要求一致，并明确该任务适用纯文档豁免。 |

两份输入计划均为人工构造的样例，评审结论和发现来自实际 CLI。每个项目各有两份源码、一份指南和一份测试，逐一核对这四个文件的 SHA-256，评审前后均一致。

## 命名检查从实施到成果评审

第三个临时项目沿用相同的源码、指南和测试。在 `new` 之前，先在 `.codex/kit.json` 定义检查 `existing label behavior`，参数为 `["node","test/labels.test.mjs"]`。计划只允许在指南中添加示例。真实的独立计划评审核对了检查名称和参数，基线运行 1 项通过，批准实施。

| 阶段 | 实测结果 |
| --- | --- |
| 独立 CLI 实施 | `$kit-implement` 在 `GUIDE.md` 第 6 行添加了调用示例，交付结果为 `completed`。从 app-server 原始回包和 Kit 执行报告中读到同一条 `namedChecks` 记录，名称与参数逐项匹配配置，状态为 `passed`，`exitCode` 为数值 `0`。TAP 证据为 1 项通过、0 项失败、0 项跳过。 |
| 宿主独立复核 | 在项目根目录按原参数复跑，观察到 `existing call shapes` 通过、退出码为 0。宿主另行导入 `src/label.mjs`，执行指南中的调用，得到 `"Ada"`。成果评审清单仅列出 `GUIDE.md`，读完全文后提交 `save-review`。保存结果为 `passed`，`projectCheckReview.missing` 为空，逐文件覆盖为 1/1。 |

本轮真实 CLI 覆盖成功退出的命名检查。非零退出码、跳过和漏报的用例见[命名检查自动化测试](named-checks.test.mjs)。
