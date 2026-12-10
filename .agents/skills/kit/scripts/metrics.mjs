import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { sameWorkspace, sessionFile } from './session-record.mjs';

const fields = ['input_tokens', 'cached_input_tokens', 'output_tokens', 'total_tokens'];
const zero = () => Object.fromEntries(fields.map(key => [key, 0]));
const valid = usage => fields.every(key => Number.isSafeInteger(usage?.[key]) && usage[key] >= 0);

async function nativeTurns(id, root) {
  const file = sessionFile(id, true);
  if (!file) throw Error('找不到唯一的原生会话记录');
  const stream = createReadStream(file, { encoding: 'utf8' });
  const closed = new Promise(resolve => stream.once('close', resolve));
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let meta, turn, last = zero();
  const turns = [];
  try {
    for await (const line of lines) {
      if (!line.includes('"session_meta"') && !line.includes('"event_msg"')) continue;
      const { type, timestamp, payload } = JSON.parse(line);
      if (type === 'session_meta') {
        if (meta || payload.id !== id || !sameWorkspace(payload.cwd, root)) throw Error('会话与项目不匹配');
        meta = payload;
      }
      if (type !== 'event_msg') continue;
      if (payload.type === 'task_started') {
        turn = { id: payload.turn_id, start: Date.parse(timestamp), end: null, before: last, after: null, measuredResponses: 0 };
        turns.push(turn);
      } else if (payload.type === 'token_count' && valid(payload.info?.total_token_usage)) {
        const next = payload.info.total_token_usage;
        if (turn && last && next.total_tokens > last.total_tokens) turn.measuredResponses++;
        last = next;
        if (turn) turn.after = last;
      } else if (turn && ['task_complete', 'turn_aborted'].includes(payload.type) && payload.turn_id === turn.id) {
        turn.end = Date.parse(timestamp);
        if (!turn.after) last = null;
        turn = null;
      }
    }
  } finally {
    lines.close();
    stream.destroy();
    await closed;
  }
  if (!meta) throw Error('原生会话缺少身份记录');
  return turns;
}

// Attribute a host turn only when a persisted task event occurred inside it.
// A single thread may serve multiple tasks; its lifetime total is unsuitable.
export async function taskMetrics(root, state) {
  const runs = [...(state.runs ?? []), ...(state.run ? [state.run] : [])];
  const hosts = new Map(), children = new Map();
  function mark(id, action, at) {
    if (!id || !Number.isFinite(Date.parse(at))) return;
    if (!hosts.has(id)) hosts.set(id, []);
    hosts.get(id).push({ action, time: Date.parse(at) });
  }
  for (const p of state.plans ?? []) mark(p.hostThreadId, p.dispositions?.length ? 'revise-plan' : 'plan', p.createdAt);
  for (const event of state.hostReviewActivity ?? []) mark(event.hostThreadId, 'review-result', event.at);
  const hostReviews = (state.reviews ?? []).filter(review => review.kind === 'result' && review.hostThreadId);
  for (const review of hostReviews) mark(review.hostThreadId, 'review-result', review.createdAt);
  for (const run of runs) {
    const action = run.executor === 'host' ? run.action : 'dispatch-' + run.action;
    mark(run.hostThreadId, action, run.startedAt);
    if (run.finishedAt) mark(run.answerHostSessionId ?? run.hostThreadId, action, run.finishedAt);
    if (!run.threadId || run.threadId === run.hostThreadId) continue;
    if (!children.has(run.threadId)) children.set(run.threadId, []);
    children.get(run.threadId).push(run);
  }
  const stages = {}, unavailable = [], observed = zero();
  const retries = new Set(runs.filter(r => r.retryOf && r.turnId).map(r => r.threadId + '/' + r.turnId));
  const retryTokens = zero();
  let countedHostTurns = 0, countedReviewTurns = 0, countedWorkerTurns = 0;
  for (const id of new Set([...hosts.keys(), ...children.keys()])) {
    try {
      const turns = await nativeTurns(id, root);
      const threadRuns = children.get(id);
      const reviewer = threadRuns?.every(run => run.action === 'review-plan' || run.action === 'review-result');
      const markers = hosts.get(id) ?? [];
      const matched = new Set();
      if (threadRuns && !turns.length) unavailable.push({ thread: id, reason: '没有可计量轮次' });
      for (const turn of turns) {
        const inside = markers.filter(m => m.time >= turn.start && m.time <= (turn.end ?? Infinity));
        const boundRun = threadRuns?.find(run => run.turnId === turn.id);
        // A writer thread can serve several actions. Only its recorded turns belong to this task.
        const child = boundRun?.action ?? (reviewer ? threadRuns[0].action : null);
        if (!child && !inside.length) continue;
        for (const m of inside) matched.add(m);
        const actions = [...new Set(inside.map(m => m.action))];
        const stage = child ? (reviewer ? 'reviewer/' : 'worker/') + child : 'host/' + (actions.length === 1 ? actions[0] : 'mixed');
        if (turn.end == null || !turn.before || !turn.after || fields.some(k => turn.after[k] < turn.before[k])) {
          unavailable.push({ thread: id, turn: turn.id, stage, reason: '轮次未结束或缺少可靠的起止计数' });
          continue;
        }
        if (reviewer) countedReviewTurns++;
        else if (child) countedWorkerTurns++;
        else countedHostTurns++;
        const row = stages[stage] ??= { turns: 0, measuredResponses: 0, turnWallMs: 0, tokens: zero() };
        row.turns++; row.turnWallMs += turn.end - turn.start;
        row.measuredResponses += turn.measuredResponses;
        for (const k of fields) {
          const delta = turn.after[k] - turn.before[k];
          observed[k] += delta; row.tokens[k] += delta;
          if (child && retries.has(id + '/' + turn.id)) retryTokens[k] += delta;
        }
      }
      for (const run of threadRuns ?? []) {
        if (!reviewer && (!run.turnId || !turns.some(turn => turn.id === run.turnId))) {
          unavailable.push({ thread: id, run: run.id, reason: '独立写入回合缺少匹配的原生记录' });
        }
      }
      if (matched.size !== markers.length) unavailable.push({ thread: id, reason: '有任务事件未匹配到原生轮次' });
    } catch (error) { unavailable.push({ thread: id, reason: error.message }); }
  }
  const elapsed = at => Number.isFinite(Date.parse(at)) && Number.isFinite(Date.parse(state.createdAt))
    ? Math.max(0, Date.parse(at) - Date.parse(state.createdAt)) : null;
  const first = runs.find(r => r.action === 'implement' && r.delivery && (r.finishedAt || r.delivery.finishedAt));
  const latestReview = state.resultReview?.deliveryId === state.delivery?.id ? state.resultReview : null;
  return { taskId: state.id, latestTaskEventMs: elapsed(state.updatedAt), firstDeliveryMs: elapsed(first?.finishedAt ?? first?.delivery?.finishedAt),
    latestResultReviewMs: elapsed(latestReview?.createdAt), latestResultStatus: latestReview?.status ?? null,
    countedHostTurns, countedReviewTurns, countedWorkerTurns,
    reviewerThreads: [...children.values()].filter(items => items.every(run => ['review-plan', 'review-result'].includes(run.action))).length,
    workerThreads: [...children.values()].filter(items => items.some(run => ['implement', 'fix'].includes(run.action))).length,
    redispatches: runs.filter(r => r.retryOf).length,
    correctedFindingIds: (state.reviews ?? []).reduce((n, review) => n + (review.findingIdRepairs?.length ?? 0), 0),
    reviewModes: runs.filter(r => r.action === 'review-plan' || r.action === 'review-result').reduce((counts, run) => {
      const key = run.action + '/' + (run.planReviewMode ?? run.resultReviewMode ?? 'unknown');
      counts[key] = (counts[key] ?? 0) + 1;
      return counts;
    }, hostReviews.reduce((counts, review) => {
      const key = 'review-result/' + (review.coverage?.recheck?.mode ?? 'full');
      counts[key] = (counts[key] ?? 0) + 1;
      return counts;
    }, {})),
    retryTokens, retryTurnsWithoutId: runs.filter(r => r.retryOf && (!r.threadId || !r.turnId)).length,
    uncachedInputTokens: observed.input_tokens - observed.cached_input_tokens,
    observed, stages, unavailable,
    scope: '主会话按任务事件归属阶段，dispatch 包含派发与等待；同一实现线程按原生回合区分实现和修复。measuredResponses 为原生用量递增次数，含派发和报告；retryTokens 已计入总量。缓存输入包含于输入；自动审批、其他宿主轮次不计入。阶段耗时可能重叠。' };
}
