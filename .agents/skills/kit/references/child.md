# 运行独立 CLI

按入口传原始关注点或授权的参数。子进程启动前若需校准宿主模型，读取[模型校准](model.md "model")。有需要用户决定的分歧或子进程发出问题时读取[问答](questions.md "questions")。

按当前宿主授权运行。默认 `inherit` 随当前宿主轮次继承审批策略和审批人，宿主启用“替我审批”时可省略 `auto`。显式 `auto` 也须符合宿主授权。`poll` 显示待审批时，在原生 Codex 客户端打开该子线程处理并继续轮询。审批拒绝或通道不可用时报告原因，保留原运行。

派发一次 `review-plan --compact` 或 `review-result --compact`，保留 `started.runId`。工具支持编程式调用时，在同一调用内读取原 shell 句柄。首次等待和续等优先用 60 秒窗口（如 `@exec` 的 `yield_time_ms:60000` 和 `wait` 的 `yield_time_ms:60000`）；结束或收到 `questions`、待审批事件就立即返回。进度由运行器落盘。卡片答案从第二条命令提交。需跨终端等待时运行 `wait --compact --stdin`，输入 `{"runId":"原运行 ID"}`，它在完成、中断或需交互时返回。`poll` 用于主动查看进度。终端断开后用 `resume` 核对原运行。

独立线程保持只读。成果评审需要网页验收时通过 App Server 在子线程确认 Playwright 工具。等待原生审批时保留 runId、评审票据和进度，继续轮询。阻塞、拒绝或缺少证据时如实报告已核实的范围与未完成项。主会话展示独立结论。

仅在配置或诊断独立 CLI 传输时读取[传输选择](transport.md "transport")。
