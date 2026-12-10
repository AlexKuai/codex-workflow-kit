# 重新规划前的选择

调用 `plan` 后若返回 `requiresReviewChoice`，保留原输入并展示 `advice.note` 和推荐项。这张卡使用返回的 `choiceKey`，直接展示即可。只新增资料且原有文件未变、或修改型任务受阻且工作区未变时，推荐继续规划。已有部分写入时先核对成果；纯调查的报告也可评审。正在评审时说明放弃的是哪次草稿。选先评就读取[成果评审](review-result.md "prior-review")，在主会话调用 `review-result`，网页验收传 `browserRequired:true` 并实际操作，同时保留 `fromPlan:{choiceKey,command}`，command 保留完整原命令和需求。完成评审后按回执展示先修复或直接重发的后果，回显原命令，等用户选择。

明确选择继续规划时，重发原 `focus`，同时传 `skipResultReview:true` 和该建议的 `deliveryId`、`choiceKey`。用户已在本次命令中写明选择时直接办理；流程选择从实际需求中分出。票据或工作区发生变化时展示新建议。取消、超时或空白保留原状态；交互卡片不可用时用编号选项等待回答。
