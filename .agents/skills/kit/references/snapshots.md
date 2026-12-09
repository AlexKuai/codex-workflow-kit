# 配置快照与核对历史原文

## 扫描范围

在项目根目录的 `.codex/kit.json` 中配置。例如，以下配置保留默认目录规则，同时排除各层的 `dev.db` 和项目根下的 `logs/server.log`。

```json
{"snapshot":{"excludeFiles":["dev.db","logs/server.log"]}}
```

- 固定排除项目根的 `.codex-workflow` 和各层的 `.git`。扫描直接读取文件系统，包含未跟踪文件，以及只被项目 `.gitignore` 忽略的文件。
- 默认排除依赖、缓存和测试输出目录。完整名单见 `doctor.snapshot.excludeDirs`。同层有 .NET 项目文件时排除 `bin`、`obj`，有 `Cargo.toml` 或 `pom.xml` 时排除 `target`。`dist`、`build` 以及没有相应项目标记的同名目录默认参与审阅。
- 指定 `snapshot.excludeDirectories` 会替换普通默认项和条件目录规则。空数组只留下固定排除项。目录与文件分开配置。单名称匹配各层，含 `/` 的路径从项目根匹配。使用相对路径；绝对路径、通配符、反斜杠、空段和 `..` 会报错。
- `doctor.snapshot` 展示规则及其指纹；`status.snapshot.specificProjectOutputs` 在本次状态检查实际扫描过工作区时列出启用的条件目录。成果报告保存本轮 `coverage.rules` 和各次范围变化。范围收窄时核实哪些旧证据仍适用，范围扩大时补读新纳入的文件。

配置损坏时可用 `$kit-doctor` 或 `$kit-status` 定位具体字段。需要新快照的阶段在配置修好后继续。命名检查和快照配置可共用一个 JSON 对象。

## 读取变更前后的正文

实现和修复前后，Kit 为各次交付保存全量文件指纹。扫描范围内的普通 UTF-8 文本，每个文件最多 1 MiB，每份快照最多新增 32 MiB 原文。同一任务按 SHA-256 复用相同内容。`status` 查询只读。原文对象存于 `.codex-workflow/tasks/<任务 ID>/objects/`。运行目录首次创建时写入本地 `.gitignore`，已有的忽略设置保留。

需要查看旧正文时，使用成果评审返回的文件记录。取 `beforeBackup` 或 `afterBackup`，有 `reason` 时先向用户说明限制。其余情况下，将对象作为 JSON 传给以下内部操作。

```text
node .agents/skills/kit/scripts/kit.mjs read-backup --input <请求文件>
```

请求含 `snapshotFile`、`path` 和 `hash`。也可用同一任务的项目相对路径和已知 SHA-256 查找对应历史版本。返回的 `content` 保留原文换行。命令会核对任务引用、快照指纹及对象内容，只读取选定版本。超出单文件上限为 `file-size-limit`，无法作为文本保存为 `binary`，本轮新增超出预算为 `snapshot-budget`。旧快照只有指纹时，结合已有 Git 历史或独立备份检查。

## 复制升级与 CLI 发现

写阶段单独比对 Kit 安装文件，在交付记录的 `kitFilesChanged` 中列出发生变化的路径。覆盖升级后，用 doctor 的 `packageExtras` 核对 Kit 自有技能目录中的遗留文件，`packageIssues` 列出清单内的缺失或变化。

在原项目内合并复制完整的 `.agents/skills/`，保留 `.codex-workflow/`。原会话使用原绑定，新会话用 `$kit-list` 和 `$kit-use <任务 ID>` 接手。已保存的报告和工作区指纹可作历史证据；升级改变了评审对象或扫描范围时，用新的计划或成果评审取得当前票据。正在进行的成果评审根据提示重新开始，再提交当前范围的证据。

独立 CLI 默认通过系统 PATH 定位。若机器上装了多套 Codex，可在启动主持会话前设置环境变量 `CODEX_KIT_CLI`，值为本机 Codex 可执行文件或 npm 安装中 JS 入口的绝对路径。例如在 PowerShell 中运行 `$env:CODEX_KIT_CLI = 'D:\Tools\Codex\codex.exe'`。JS 入口由当前 Node.js 直接运行。`$kit-doctor` 返回实际 `cliPath`。安装在不同机器时，各自在宿主环境设置路径。
