import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { reviewTransition } from './review.mjs';

const commands = { plan: '$kn-plan', implement: '$kn-implement', fix: '$kn-fix' };
const reviewCommands = { plan: '$kn-review plan', delivery: '$kn-review delivery' };
const lastReview = (state, target, version) =>
  state.reviews.findLast(review => review.target === target && review.version === version);

function text(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw Error('请提供' + name + '。');
  return value.trim();
}

function changedPaths(before, after) {
  return [...new Set([...Object.keys(before.files), ...Object.keys(after.files)])]
    .filter(path => Object.hasOwn(before.files, path) !== Object.hasOwn(after.files, path) ||
      before.files[path] !== after.files[path]).sort();
}

function checkPin(pin, version, label) {
  if (pin !== version) throw Error(label + '版本不匹配，请核对当前版本。');
}

function activeTicket(state, ticket, kinds) {
  if (!ticket || state.active?.ticket !== ticket || !kinds.includes(state.active.kind)) {
    throw Error('票据与当前阶段不匹配，请查看 $kn。');
  }
  return state.active;
}

function noQuestion(state) {
  if (state.pendingQuestion) throw Error('请先回答当前待决问题。');
}

function route(state, snapshot) {
  const { active } = state;
  if (active) {
    const command = active.kind === 'review' ? reviewCommands[active.target] : commands[active.kind];
    return [state.pendingQuestion ? '待回答' : '进行中', command];
  }
  const plan = state.plans.at(-1);
  if (!plan) return ['待规划', commands.plan];
  const delivery = state.deliveries.at(-1);
  const target = delivery?.planVersion === plan.version ? 'delivery' : 'plan';
  const version = target === 'plan' ? plan.version : delivery.version;
  const review = lastReview(state, target, version);
  if (!review || review.snapshotHash !== snapshot().hash) {
    return [target === 'plan' ? '待计划评审' : '待成果评审', reviewCommands[target]];
  }
  if (review.verdict === 'plan-defect' || (target === 'plan' && review.verdict === 'changes')) {
    return ['待修订计划', commands.plan];
  }
  if (review.verdict === 'changes') return ['待修复', commands.fix];
  if (review.verdict !== 'pass') return ['待补充评审', reviewCommands[target]];
  return target === 'plan' ? ['待实施', commands.implement] : ['已完成', null];
}

function brief(state, snapshot) {
  const [status, nextCommand] = route(state, snapshot);
  const { active } = state;
  const view = {
    id: state.id, status, nextCommand,
    planVersion: state.plans.at(-1)?.version ?? null,
    deliveryVersion: state.deliveries.at(-1)?.version ?? null,
    activeStage: active?.kind ?? null, ticket: active?.ticket ?? null,
    pendingQuestion: state.pendingQuestion ?? null
  };
  const currentDelivery = state.deliveries.at(-1);
  const target = currentDelivery && currentDelivery.planVersion === view.planVersion ? 'delivery' : 'plan';
  const report = active?.kind === 'review' ? active : lastReview(state, target,
    target === 'delivery' ? view.deliveryVersion : view.planVersion);
  if (report) {
    const details = report.partial ?? report;
    view.review = { target: report.target, version: report.version, reviewer: report.reviewer,
      verdict: details.verdict ?? null, gaps: details.gaps ?? [],
      findings: (details.findings ?? []).map(({ id, severity, detail }) => ({ id, severity, detail })) };
  }
  if (active?.baseline) view.changedPaths = changedPaths(active.baseline, snapshot());
  if (active?.kind === 'review' && active.snapshot && active.snapshot.hash !== snapshot().hash) {
    view.needsReviewRestart = true;
    view.changedPaths = changedPaths(active.snapshot, snapshot());
    if (!state.pendingQuestion) view.status = '评审期间工作区已变化，请重新开始本轮评审';
  } else if (!active && report?.snapshotHash && report.snapshotHash !== snapshot().hash) {
    view.status = '上次评审后工作区已变化，待复审';
  }
  return view;
}

function obligations(state) {
  const delivery = state.deliveries.at(-1);
  const plan = state.plans.at(-1);
  const deliveryReview = delivery && lastReview(state, 'delivery', delivery.version);
  // A new plan or delivery is not evidence that an older issue was resolved.
  const oldFindings = deliveryReview ? deliveryReview.findings : delivery?.obligations?.findings;
  const planReview = plan && lastReview(state, 'plan', plan.version);
  const planFindings = delivery && delivery.planVersion === plan?.version
    ? [] : (planReview ? planReview.findings : plan?.obligations?.findings);
  const findings = [...(oldFindings ?? []), ...(planFindings ?? [])];
  return {
    paths: [...(delivery?.paths ?? [])],
    findings: findings.filter((f, i) => findings.findIndex(other => isDeepStrictEqual(other, f)) === i)
  };
}

function materials(state) {
  const plan = state.plans.at(-1);
  const delivery = state.deliveries.at(-1);
  return {
    requirement: state.requirement,
    supplements: [...(state.supplements ?? [])],
    decisions: [...(state.decisions ?? [])],
    plan: plan && { version: plan.version, content: plan.content },
    delivery: delivery && { version: delivery.version, planVersion: delivery.planVersion,
      summary: delivery.summary, verification: delivery.verification, paths: delivery.paths }
  };
}

function activeView(state, snapshot) {
  const active = state.active;
  return { ...brief(state, snapshot), draft: active.draft ?? '', materials: materials(state),
    obligations: active.obligations, selectedFindings: active.selectedFindings ?? [] };
}

function selection(findings, ids) {
  if (ids === undefined) return findings.filter(finding => finding.severity === 'issue');
  if (!Array.isArray(ids) || ids.length === 0 || new Set(ids).size !== ids.length) {
    throw Error('请提供要处理的评审项编号。');
  }
  return ids.map(id => {
    const match = findings.find(finding => finding.id === id);
    if (!match) throw Error('当前评审没有该编号：' + id);
    return match;
  });
}

function begin(state, kind, input, ctx) {
  let active = state.active;
  if (active && active.kind !== kind) throw Error('请先接续当前阶段：' + active.kind);
  const plan = state.plans.at(-1);
  const delivery = state.deliveries.at(-1);
  if (kind === 'implement') checkPin(input.planVersion, plan?.version ?? null, '计划');
  if (kind === 'fix') checkPin(input.deliveryVersion, delivery?.version ?? null, '交付');
  if (kind === 'plan' && input.planVersion !== undefined) checkPin(input.planVersion, plan?.version ?? null, '计划');
  if (active) {
    if (input.findings !== undefined && !isDeepStrictEqual(input.findings, active.selectedFindings.map(f => f.id))) {
      throw Error('接续阶段时请沿用已选择的评审项。');
    }
    if (input.skipReview !== undefined && input.skipReview !== active.skipReview) throw Error('接续时不能更改评审决定。');
  } else {
    active = { kind, ticket: randomUUID(), author: ctx.thread, startedAt: ctx.now,
      planVersion: plan?.version ?? null, deliveryVersion: delivery?.version ?? null,
      obligations: obligations(state), selectedFindings: [] };
    if (kind === 'plan') {
      active.draft = plan?.content ?? '';
      const review = plan && lastReview(state, 'plan', plan.version);
      const source = delivery && delivery.planVersion === plan?.version
        ? lastReview(state, 'delivery', delivery.version) : review;
      active.selectedFindings = selection(source?.findings ?? [], input.findings);
    } else {
      if (!plan) throw Error('请先保存计划。');
      active.baseline = ctx.snapshot();
      if (kind === 'implement') {
        if (delivery?.planVersion === plan.version) throw Error('当前计划已有交付，请按最新成果评审继续。');
        const review = lastReview(state, 'plan', plan.version);
        if (review) {
          if (input.skipReview === true || review.verdict !== 'pass' || review.snapshotHash !== active.baseline.hash) {
            throw Error('请先核对当前计划及工作区的评审。');
          }
        } else if (input.skipReview !== true) {
          throw Error('当前计划未经评审。请先评审，或由用户明确选择本版本跳过评审。');
        }
        active.skipReview = input.skipReview === true;
      } else {
        if (!delivery || delivery.planVersion !== plan.version) throw Error('请先实施当前计划。');
        const review = lastReview(state, 'delivery', delivery.version);
        if (!review || !['changes', 'pass'].includes(review.verdict) || review.snapshotHash !== active.baseline.hash) {
          throw Error('请先核对当前成果评审。');
        }
        active.selectedFindings = selection(review.findings, input.findings);
        if (!active.selectedFindings.length) throw Error('当前没有必修项，请指定要处理的建议编号。');
        active.skipReview = delivery.skipReview;
      }
    }
  }
  if (kind === 'plan' && input.requirement !== undefined) {
    const supplement = text(input.requirement, '补充要求');
    if (supplement !== state.requirement && !state.supplements?.includes(supplement)) {
      (state.supplements ??= []).push(supplement);
    }
  }
  state.active = active;
  return activeView(state, ctx.snapshot);
}

function question(state, action, input, ctx) {
  const active = activeTicket(state, input.ticket, ['plan', 'implement', 'fix', 'review']);
  if (action === 'ask') {
    const prompt = text(input.question, '问题');
    const options = input.options ?? [];
    if (!Array.isArray(options) || options.some(option => typeof option !== 'string' || !option.trim())) {
      throw Error('选项必须是文字数组。');
    }
    const pending = state.pendingQuestion;
    if (pending && (pending.question !== prompt || !isDeepStrictEqual(options, pending.options))) {
      throw Error('请先回答已登记的问题。');
    }
    state.pendingQuestion ??= { id: randomUUID(), question: prompt, options, ticket: active.ticket, stage: active.kind };
    return { ...brief(state, ctx.snapshot), questionId: state.pendingQuestion.id };
  }
  const answer = text(input.answer, '用户答复');
  const pending = state.pendingQuestion;
  const questionId = text(input.questionId, '原问题编号');
  const recorded = state.decisions?.find(decision => decision.id === questionId && decision.ticket === input.ticket);
  if (recorded && recorded.answer === answer) return { ...brief(state, ctx.snapshot), questionId };
  if (!pending || pending.id !== questionId) throw Error('问题已变更，请核对问题编号和答复。');
  (state.decisions ??= []).push({ ...pending, answer, answeredAt: ctx.now });
  state.pendingQuestion = null;
  return { ...brief(state, ctx.snapshot), questionId };
}

function browserFields(input, inherited, preserve) {
  const browserImpact = input.browserImpact ?? inherited?.browserImpact ?? false;
  const browserScenarios = input.browserScenarios ?? inherited?.browserScenarios ?? [];
  if (typeof browserImpact !== 'boolean' || !Array.isArray(browserScenarios) || browserScenarios.some(
    scene => !scene || typeof scene.id !== 'string' || !scene.id.trim() || typeof scene.scenario !== 'string' ||
      !scene.scenario.trim() || !Array.isArray(scene.paths) || scene.paths.some(path => typeof path !== 'string' || !path.trim())
  )) throw Error('请核对浏览器影响及场景的编号、步骤和路径。');
  if (new Set(browserScenarios.map(scene => scene.id)).size !== browserScenarios.length) throw Error('浏览器场景编号重复。');
  const browserAssessed = Object.hasOwn(input, 'browserImpact');
  if (!preserve) return { browserImpact, browserScenarios, browserAssessed };
  const required = inherited?.browserScenarios ?? [];
  for (const row of required) {
    const replacement = browserScenarios.find(scene => scene.id === row.id);
    if (replacement && !isDeepStrictEqual(row, replacement)) throw Error('交付须保留已登记的浏览器场景：' + row.id);
  }
  return { browserAssessed, browserImpact: browserImpact || Boolean(inherited?.browserImpact),
    browserScenarios: [...required, ...browserScenarios.filter(scene => !required.some(row => row.id === scene.id))] };
}

function save(state, action, input, ctx) {
  const isPlan = action === 'save-plan';
  const records = isPlan ? state.plans : state.deliveries;
  const saved = records.find(item => item.ticket === input.ticket);
  const plan = state.plans.at(-1);
  const delivery = state.deliveries.at(-1);
  // Compare submitted fields only. Computed snapshots and inherited fields can
  // change by the time the caller retries a save whose response was lost.
  const content = text(input.content ?? (isPlan ? undefined : input.summary), isPlan ? '计划正文' : '交付说明');
  const payload = isPlan ? { content } : {
    content, summary: text(input.summary ?? content.split(/\r?\n/, 1)[0], '交付说明'), verification: input.verification
  };
  if (!isPlan && !Array.isArray(payload.verification)) throw Error('请列出实际验证记录，未验证可填空数组。');
  for (const name of ['browserImpact', 'browserScenarios']) {
    if (Object.hasOwn(input, name)) payload[name] = input[name];
  }
  if (saved) {
    if (!isDeepStrictEqual(saved.submission, payload)) throw Error('该票据已经保存了不同内容。');
    return { ...brief(state, ctx.snapshot), version: saved.version, savedTicket: saved.ticket };
  }
  const active = activeTicket(state, input.ticket, isPlan ? ['plan'] : ['implement', 'fix']);
  noQuestion(state);
  checkPin(active.planVersion, plan?.version ?? null, '计划');
  checkPin(active.deliveryVersion, delivery?.version ?? null, '交付');
  const browser = browserFields(input, isPlan ? plan : (active.kind === 'fix' ? delivery : plan), !isPlan);
  const common = { ...browser, version: (records.at(-1)?.version ?? 0) + 1, ticket: active.ticket,
    author: active.author, savedAt: ctx.now, snapshot: ctx.snapshot(), submission: payload,
    obligations: active.obligations, selectedFindings: active.selectedFindings };
  let record;
  if (isPlan) {
    record = { ...common, content: payload.content, requirement: state.requirement,
      supplements: [...(state.supplements ?? [])], decisions: [...(state.decisions ?? [])] };
  } else {
    const changes = changedPaths(active.baseline, common.snapshot);
    const sincePrevious = delivery ? changedPaths(delivery.snapshot, common.snapshot) : [];
    record = { ...common, content: payload.content, summary: payload.summary, verification: payload.verification,
      planVersion: active.planVersion, previousDeliveryVersion: active.deliveryVersion,
      kind: active.kind, baseline: active.baseline, skipReview: active.skipReview,
      changedPaths: changes, paths: [...new Set([...active.obligations.paths, ...changes, ...sincePrevious])].sort() };
  }
  records.push(record);
  state.active = null;
  return { ...brief(state, ctx.snapshot), version: common.version, savedTicket: common.ticket };
}

export function transition(state, action, input, ctx) {
  if (action === 'status') return brief(state, ctx.snapshot);
  if (Object.hasOwn(commands, action)) return begin(state, action, input, ctx);
  if (action === 'ask' || action === 'answer') return question(state, action, input, ctx);
  if (action === 'save-draft') {
    const active = activeTicket(state, input.ticket, ['plan', 'implement', 'fix']);
    active.draft = text(input.content, '草稿');
    return brief(state, ctx.snapshot);
  }
  if (action === 'save-plan' || action === 'save-delivery') return save(state, action, input, ctx);
  if (['review', 'bind-reviewer', 'save-review'].includes(action)) {
    if (action === 'save-review' || input.restart === true) noQuestion(state);
    const result = reviewTransition(state, action, input, ctx);
    return { ...brief(state, ctx.snapshot), ...result };
  }
  throw Error('未知 KN 操作：' + action);
}
