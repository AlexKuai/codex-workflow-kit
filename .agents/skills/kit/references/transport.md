# 独立 CLI 传输

`CODEX_KIT_TRANSPORT` 优先于 `.codex/kit.json` 的 `transport`，默认 `app-server`。`doctor` 的传输诊断可用于选择 `exec`。已经派发的运行沿用启动时的传输。`exec` 采用非交互 `never` 审批，子阶段使用专属新线程，从子线程本机记录核对实际模型、推理强度、目录和沙箱。需要额外审批或工具交互时使用 App Server。若进程已退出但回执未核实，保留运行记录和已有写入供复查。
