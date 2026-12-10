import { validateShape } from './delivery-report.mjs';

const text = { type: 'string' };
const list = (items) => ({ type: 'array', items });
const choice = (...values) => ({ type: 'string', enum: values });
const record = (properties) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required: Object.keys(properties),
});
const finding = record({
  id: text,
  kind: choice('defect', 'suggestion', 'environment', 'test'),
  blocking: { type: 'boolean' },
  description: text,
  evidence: text,
});
export function planReviewSchema(ticket, run) {
  const item = run.reviewMaterials ? record({ ...finding.properties, severity: choice('low', 'medium', 'high', 'critical'),
    ...(run.planReviewProtocol === 2 && { blockingBasis: list(record({ requirement: text, failureScenario: text, closesWhen: text })) }) }) : finding;
  const reviewSchema = record({
    status: choice('passed', 'changes-requested', 'blocked'),
    markdown: text,
    findings: list(item),
  });
  return ticket?.reviewScope === 'partial' ? record({ ...reviewSchema.properties,
    status: choice('passed', 'changes-requested', 'blocked', 'incomplete'), unreviewed: list(text) }) : reviewSchema;
}

export function validatePlanReceipt(report, ticket, run) {
  try { validateShape(report, planReviewSchema(ticket, run), 'planReview', true); }
  catch (error) { throw Object.assign(error, { code: 'KIT_INVALID_PLAN_SHAPE' }); }
}

export function planReceiptErrorCode(run) {
  if (run?.action !== 'review-plan') return null;
  const code = run.receiptErrorCode ?? run.recovery?.receiptErrorCode;
  if (code) return code === 'KIT_INVALID_PLAN_SHAPE' ? 'KIT_INVALID_PLAN_RECEIPT' : code;
  const message = [run.error, run.recovery?.receiptError].filter(Boolean).join(' ');
  if (/without a final answer|缺少最终回执|回执为空/i.test(message)) return 'KIT_EMPTY_PLAN_RECEIPT';
  if (/not valid JSON|in JSON at position|Unexpected end of JSON input|无法唯一还原 JSON/i.test(message)) {
    return 'KIT_INVALID_PLAN_RECEIPT';
  }
  return null;
}
