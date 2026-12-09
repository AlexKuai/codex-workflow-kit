# 文本备份、升级与浏览器验证

## 无 Git 项目的写前与写后文本备份

2026-12-09，在 Windows 临时目录安装本分支的 `.agents/skills/`。该目录及其父目录均无 `.git`。使用 Node.js 22.22.0，通过 `CODEX_KIT_CLI` 指定本机 `codex.exe`，由 Codex CLI 0.174.0 的 app-server 启动独立子线程。宿主轮次记录和子线程实际运行记录均为 `gpt-6.2-astra / high`。

安装后创建 `note.txt` 和 `local.db`，在 `.codex/kit.json` 设置 `snapshot.excludeFiles: ["local.db"]`。用安装副本的 `new` 和 `save-plan` 保存只允许修改 `note.txt` 的计划，再通过 `implement` 显式传入 `skipReview: true`。子线程从磁盘读回修改后的 24 个字节，逐字节核对通过，运行和交付均为 `completed`。对比前后快照，仅 `note.txt` 发生变化。

分别向 `read-backup --stdin` 传入文件路径及快照文件名，再用同一路径及内容哈希读取，两种方式返回的原文一致。

| 版本 | 返回的完整 UTF-8 原文（无末尾换行） | SHA-256 |
| --- | --- | --- |
| 写入前 | `local draft before edit` | `0e4829161bb1e9125ff698a0922cc2899dc4110950ef13d51df8c23b354015d7` |
| 写入后 | `verified text after edit` | `8d60ebe319f4c8b22cad3006710bef73db3da20dcf25be4260e9ad23a6c78d28` |

写后快照新增 24 字节。两份文件清单和备份清单都排除了 `local.db`。该文件仍含测试原文 `excluded sentinel fixture`，任务的对象目录中找不到其内容哈希。用写前快照文件名读取 `local.db` 时，命令以非零状态退出并报告该版本没有文本备份。

## 从已合并的安装升级

从提交 `a9eb799` 解出旧版技能，在临时项目中保存计划和通过的成果评审。使用实际运行器，受控的子阶段把 `notes.txt` 改为 `revised text`。随后在原目录覆盖新版技能，保留原来的任务文件。

- 原主会话直接读回绑定，新会话通过 `list` 和 `use` 能接手同一任务。原计划、计划评审和成果报告三个文件的 SHA-256 在升级前后一致。
- 旧计划评审和成果评审均显示 `stale`，旧指纹查原文给出 `fingerprint-only`。状态查询和重新评审均未为旧快照创建原文对象。
- 新的成果评审列出扫描范围变化。补读 `notes.txt` 后按 `incomplete` 保存，更新技能时变动的文件仍在待审清单。

## 浏览器测试数据与评审票据

在同一临时项目的 `snapshot.excludeFiles` 中加入 `local-test.db`，开始一次新的成果评审。Playwright MCP 打开回环 HTTP 服务，单击 **Save test record**，页面快照由 `Rows: 0` 变为 `Rows: 1`。核对磁盘后确认测试数据库已写入 `1`，原票据仍成功保存第一份评审笔记。随后修改范围内的 `notes.txt` 再提交，原票据被拒绝。
