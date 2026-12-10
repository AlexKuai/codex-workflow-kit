import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { readHostDeliveryReceipt, sessionId, Unchanged, updateTask } from './store.mjs';
export { exportQuestionHistory } from './store.mjs';

const planning = phase => ['plan', 'revise-plan'].includes(phase);
const nonblank = value => typeof value === 'string' && !!value.trim();
const values = answer => Array.isArray(answer) ? answer : [answer];

function scopeFor(s, phase, runId) {
  return {
    runId, phase,
    draftId: planning(phase) ? s.draft?.draftId ?? null : null,
    baseVersion: s.draft?.baseVersion ?? s.plan?.version ?? 0,
    reviewToken: (['review', 'review-result'].includes(phase) ? s.reviewTickets?.result?.token :
      phase === 'review-plan' && runId ? s.reviewTickets?.plan?.token :
      phase === 'fix' ? s.resultReview?.token : undefined) ?? null,
    deliveryId: ['review', 'review-result', 'fix'].includes(phase) ? s.delivery?.id ?? null : null,
  };
}

function definition(q) {
  if (!nonblank(q?.id) || !nonblank(q.question ?? q.prompt)) throw Error('问题必须有 id 和文字');
  const options = q.options ?? [];
  if (!Array.isArray(options) || !options.every(o => nonblank(o) || (o && nonblank(o.label) &&
      (o.description === undefined || typeof o.description === 'string')))) throw Error('选项需要提供文字');
  const record = { key: q.id, prompt: q.question ?? q.prompt, options };
  for (const key of ['header', 'context', 'explanation', 'impact', 'isOther', 'multiSelect']) {
    if (q[key] !== undefined) record[key] = q[key];
  }
  return record;
}

export function addQuestions(s, phase, questions, runId = null, requestId = null) {
  if (!Array.isArray(questions) || !questions.length) throw Error('questions 不能为空');
  if (requestId !== null && !nonblank(requestId)) throw Error('requestId 必须是非空文字');
  const definitions = questions.map(definition);
  if (new Set(definitions.map(q => q.key)).size !== definitions.length) throw Error('问题 ID 重复');
  const scope = scopeFor(s, phase, runId);
  const matches = s.questions.filter(q => !q.closed && isDeepStrictEqual(q.scope, scope) &&
    (requestId !== null ? q.requestId === requestId : q.requestId === null && q.key === definitions[0].key));
  if (matches.length) {
    const group = s.questions.filter(q => q.groupId === matches[0].groupId);
    if (group.length === definitions.length && group.every((q, i) =>
      isDeepStrictEqual(definition({ ...q, id: q.key }), definitions[i]))) return group;
    throw Error('同一问题请求的内容已变化，请为新问题使用新的 requestId');
  }
  if (!runId && s.questions.some(q => !q.runId && !q.closed && q.answer == null && q.phase === phase &&
      (q.scope ? isDeepStrictEqual(q.scope, scope) : !q.reviewToken || q.reviewToken === scope.reviewToken))) {
    throw Error('请先完成当前问题组的待答问题');
  }
  const groupId = randomUUID(), createdAt = new Date().toISOString();
  const entries = definitions.map(q => ({
    ...q, id: randomUUID(), phase, runId, reviewToken: scope.reviewToken, scope,
    groupId, requestId, createdAt, answer: null, history: [],
  }));
  s.questions.push(...entries);
  return entries;
}

export function askHost(root, id, p) {
  return updateTask(root, id, s => {
    const run = s.run;
    if (run && (run.executor !== 'host' || p.runId !== run.id || sessionId() !== (run.answerHostSessionId ?? run.hostThreadId))) {
      throw Error('请核对当前主会话和写入运行 ID。');
    }
    if (run && readHostDeliveryReceipt(root, id, run)) throw Error('交付报告已暂存，请用 $kit-resume 恢复。');
    if (!run && (p.runId || (!s.draft && !['model', 'implement', 'review-plan', 'fix'].includes(p.phase)))) {
      throw Error('请指定待确认决策的原始阶段');
    }
    const phase = run?.action ?? s.draft?.phase ?? p.phase;
    if ((p.phase && p.phase !== phase) || (p.draftId !== undefined && p.draftId !== s.draft?.draftId) || (p.taskId !== undefined && p.taskId !== id) ||
        (p.reviewToken !== undefined && p.reviewToken !== scopeFor(s, phase, null).reviewToken)) {
      throw Error('问题来源已变更，请核对当前阶段和票据');
    }
    const count = s.questions.length;
    const questions = addQuestions(s, phase, p.questions, run?.id ?? null, p.requestId);
    return count === s.questions.length ? new Unchanged(questions) : questions;
  });
}

function editable(s, q) {
  if (q.closed || q.submittedAt) return false;
  if (q.runId) return q.runId === s.run?.id && ['running', 'waiting'].includes(s.run.status);
  if (['review', 'review-result'].includes(q.phase)) return s.draft?.phase === 'review' &&
    (!q.reviewToken || q.reviewToken === s.reviewTickets?.result?.token);
  if (planning(q.phase)) return s.draft?.phase === q.phase &&
    (!q.scope || (q.scope.baseVersion === s.draft.baseVersion && (!q.scope.draftId || q.scope.draftId === s.draft.draftId)));
  if (q.scope) return !s.run && isDeepStrictEqual(q.scope, scopeFor(s, q.phase, null));
  return true;
}

export function questionView(s) {
  const open = s.questions.filter(q => editable(s, q));
  return {
    pending: open.filter(q => q.answer == null),
    partialAnswers: open.filter(q => q.answer != null),
    lastDecision: s.questions.filter(q => !q.closed && !q.runId).at(-1),
    questionHistory: s.questions,
  };
}

export function explainQuestion(s, id) {
  const question = s.questions.find(q => q.id === id);
  if (!question) throw Error('没有找到该问题');
  return { question, phase: question.phase, options: question.options ?? [], editable: editable(s, question),
    context: question.context ?? s.requirement, explanation: question.explanation, impact: question.impact };
}

export function answerQuestions(root, id, p, { correct = false, session } = {}) {
  if (!Array.isArray(p.answers) || !p.answers.length) throw Error('需要至少一个真实回答');
  return updateTask(root, id, s => {
    const seen = new Set();
    let changed = false, draftChanged = false;
    for (const a of p.answers) {
      const q = s.questions.find(item => item.id === a?.id);
      let answer = a?.answers ?? a?.answer;
      if (a?.optionNumber !== undefined) {
        const number = a.optionNumber;
        if (a.answers !== undefined || a.answer !== undefined || !Number.isSafeInteger(number) ||
            number < 1 || number > (q?.options?.length ?? 0)) throw Error('请核对原问题和选项编号');
        const selected = q.options[number - 1];
        answer = typeof selected === 'string' ? selected : selected.label;
      }
      if (!q || seen.has(q.id) || (a.answers !== undefined && (!Array.isArray(a.answers) || a.answer !== undefined)) ||
          !values(answer).length || !values(answer).every(nonblank)) throw Error('问题 ID 重复、答案缺失或无效');
      seen.add(q.id);
      if (q.runId && q.runId === s.run?.id) {
        const owner = s.run.answerHostSessionId ?? s.run.hostThreadId;
        if (owner && owner !== sessionId(session)) throw Error('此运行的问题已交给另一主会话。请查看当前运行归属。');
      }
      if (q.multiSelect === false && values(answer).length > 1) throw Error('此题只能选择一个回答');
      if (q.closed) throw Error('问题已关闭');
      if (q.answer != null && isDeepStrictEqual(values(q.answer), values(answer))) continue;
      if (!editable(s, q)) throw Error('问题已经提交或来源已变更');
      if (correct ? q.answer == null : q.answer != null) throw Error('更正需要已有答案，首次回答使用 answer，修改已有回答使用 correct-answer');
      (q.history ??= []).push({ at: new Date().toISOString(), previous: q.answer ?? null, answer });
      q.answer = answer;
      changed = true;
      if (planning(q.phase)) draftChanged = true;
    }
    if (draftChanged) s.draft.draftRevision = s.revision + 1;
    const { pending, partialAnswers } = questionView(s);
    const result = { pending, partialAnswers, draft: s.draft };
    return changed ? result : new Unchanged(result);
  });
}

export function submittedAnswers(s, entries) {
  const group = entries.map(entry => s.questions.find(q => q.id === entry.id));
  if (group.some(q => !q || q.closed || q.answer == null)) throw Error('尚未收到本组全部真实回答');
  const now = new Date().toISOString();
  for (const q of group) q.submittedAt ??= now;
  return Object.fromEntries(group.map(q => [q.key, { answers: values(q.answer) }]));
}

// Keep the active decision in prompts. Historical corrections and abandoned requests stay in state.json.
export function promptDecisions(s) {
  return s.questions.filter(q => {
    if (q.answer == null || q.closed) return false;
    if (q.planDisputeKeys?.length) return true;
    if (['review', 'review-result'].includes(q.phase)) return !!q.reviewToken && q.reviewToken === s.resultReview?.token;
    if (q.runId && q.phase === 'review-plan') return !!q.reviewToken && q.reviewToken === s.planReview?.token;
    if (q.phase === 'fix' && q.reviewToken && q.reviewToken !== s.resultReview?.token) return false;
    if (q.scope && !planning(q.phase) && q.scope.baseVersion !== s.plan?.version) return false;
    return true;
  }).map(q => ({
    id: q.id, phase: q.phase, prompt: q.prompt, answer: q.answer,
    scope: q.scope ?? { phase: q.phase, runId: q.runId, reviewToken: q.reviewToken },
  }));
}
