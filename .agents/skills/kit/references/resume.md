# 恢复

在同一项目目录，`codex resume --approve-for-me --enable default_mode_request_user_input` 打开原生选择器；加 `--last` 恢复最近的交互会话，或传 Codex 主会话 ID 精确恢复。Codex 内的 `/resume` 也可选回原会话。Kit 按恢复后的 `CODEX_THREAD_ID` 读取已保存的绑定。新会话或 fork 用 `list`、`use {"id":"Kit任务ID"}` 明确接手。缺少主会话标识时显示情况，在真实终端重新建立绑定。

- 规划草稿有 `pending` 时，用户说“继续”或调用本入口即按[问答](questions.md "questions")重开原卡片。只展示未答题。已答决定按原阶段接续；用 `context --compact` 定位草稿原文。
- 用 `poll {"runId":"运行ID"}` 查看同一次运行的存活状态、最新进度、管道诊断和待答问题。新会话先 `use` 绑定，再 `resume {"runId":"运行ID"}` 接管问答。原会话可继续观察，新的回答由接管会话提交。子进程仍存活时继续等待。
- 实现或修复中断时运行 `resume`。确定未派发且文件未变时自动接续原操作；可能已派发时核对子线程和工作区。返回 `next:"inspect"` 时保留运行，检查回执、子线程及文件变化。确已核实子线程停止并决定把现状交给成果评审时，才传 `reconcile {"runId":"刚检查的运行ID","confirmedStopped":true}`。旧运行按可能已派发处理。
- 只读计划评审用 `resume` 核对原运行回执。线程正在运行、被占用或历史读取失败时，按 `inspect` 提示等待或检查。返回 `next:"rebuild-review"` 表示原线程已明确丢失；用交互卡片让用户选择继续等待或重建，只有选中重建才提交 `resume {"runId":"原运行ID","rebuildThread":true}`。
- 状态文件锁若因进程异常退出留存，核实锁持有者已经退出，再运行 `recover-lock`。分别报告进程退出、`childExecution` 和成果评审。旧记录缺少子回执来源时标为 `unverified`，文件变化不能证明执行者。

无待办时用 `recap` 只读回顾最后一次归档运行，指定其他运行可传 `runId`。说明引用的运行、原子线程回执或本地归档及下一步。用户要求取消活动运行时，用 `cancel-run` 传刚核对的 `runId`；换终端先绑定并接管，再轮询至结束后核对交付。

根据 `resume` 实际返回的阶段接续。规划或修订草稿读取[规划和修订](planning.md "resume-planning")，成果取证草稿读取[成果评审](review-result.md "resume-result")，活动子进程读取[独立 CLI](child.md "resume-child")，待校准的模型读取[模型](model.md "resume-model")。有未答决定时读取[问答](questions.md "questions")。
