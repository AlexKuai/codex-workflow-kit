// Standalone recovery for a project whose snapshot includes its installed Kit.
// Run this copy outside the project, with the original project as cwd.
import { join } from 'node:path';
import { activeTask, readTask, taskDir, tryRecoverArchivedPlanReview } from './store.mjs';

try {
  if (process.env.CODEX_KIT_CHILD === '1') throw Error('请在原项目的主会话中恢复归档。');
  const [taskId, runId, ...extra] = process.argv.slice(2);
  if (!taskId || !runId || extra.length) throw Error('用法：recover-plan-receipt.mjs <任务 ID> <归档运行 ID>');
  const root = process.cwd();
  if (activeTask(root) !== taskId) throw Error('请在原项目已绑定该任务的 Codex 会话中运行。');
  const state = readTask(root, taskId);
  const run = state.runs?.at(-1);
  if (run?.id !== runId || run.action !== 'review-plan') throw Error('运行 ID 与最近归档的计划评审不符。');
  const restored = tryRecoverArchivedPlanReview(root, taskId, {
    expectedRunId: runId, focus: run.focus, reviewScope: run.reviewScope,
  });
  if (!restored?.report) throw Error(restored?.reason ?? '没有可恢复的评审，请在原会话查看 $kit-status。');
  const report = restored.report;
  console.log(JSON.stringify({ taskId, runId, planVersion: report.version, status: report.status,
    receiptEvidence: report.receiptEvidence, artifactPath: join(taskDir(root, taskId), report.artifact) }));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
