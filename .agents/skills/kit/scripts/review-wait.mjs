import { setTimeout as sleep } from 'node:timers/promises';

// The dispatch process owns execution. Any client may wait for the same run
// without taking ownership, submitting an answer, or starting a second review.
export async function waitForReview(read, pause = () => sleep(1000)) {
  for (;;) {
    const { taskId, runId, run, current, live, questions } = read();
    if (!run || !['review-plan', 'implement', 'fix'].includes(run.action)) throw Error('等待需要独立评审、实现或修复的运行 ID');
    const handle = { taskId, runId };
    if (!current) return { ...handle, event: 'finished', status: run.status };
    if (!live) return { ...handle, event: 'interrupted', status: run.status, error: run.error, nextCommand: '$kit-resume' };
    const pending = questions.filter(item => item.answer == null);
    if (pending.length) return { ...handle, event: 'questions', questions: pending };
    const requests = run.pendingApprovals?.filter(item => item.status === 'pending');
    if (requests?.length) return { ...handle, event: 'approval', requests, threadId: run.threadId, approvalCommand: run.approvalCommand };
    await pause();
  }
}
