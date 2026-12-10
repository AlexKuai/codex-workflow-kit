import { namedCheckStatus } from './named-checks.mjs';

const text = { type: 'string' };
const list = (items) => ({ type: 'array', items });
const choice = (...values) => ({ type: 'string', enum: values });
const record = (properties) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required: Object.keys(properties),
});
const outcome = choice('completed', 'partial', 'blocked');
export const deliverySchema = record({
  outcome,
  markdown: text,
  deliverables: list(record({ id: text, status: outcome, evidence: text })),
  verification: list(
    record({ description: text, status: choice('passed', 'failed', 'blocked', 'not-applicable'), evidence: text }),
  ),
  unfinished: list(text),
});

export const deliveryWithChecks = record({
  ...deliverySchema.properties,
  namedChecks: list(record({
    name: text, command: list(text), status: choice('passed', 'failed', 'skipped', 'blocked'),
    exitCode: { type: ['integer', 'null'] }, evidence: text,
  })),
});

// Native structured output requires every listed property. Older receipts may
// omit verificationRequests, so validate them separately when they are read.
export function writerSchema(hasChecks) {
  return record({
    ...(hasChecks ? deliveryWithChecks : deliverySchema).properties,
    verificationRequests: list(record({
      name: text, commands: list(list(text)), expectedOutput: list({ type: ['string', 'null'] }),
    })),
  });
}

export function verificationSpec(input) {
  const commands = input.commands ?? [input.command];
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 200 ||
      (input.commands && input.command) || !Array.isArray(commands) || !commands.length || commands.length > 16 ||
      commands.some(argv => !Array.isArray(argv) || !argv.length || argv.length > 128 ||
        argv.some(arg => typeof arg !== 'string' || !arg || arg.includes('\0') || arg.length > 8192))) throw Error('Invalid verification name or argv.');
  const expectedOutput = input.expectedOutput ?? [];
  if (!Array.isArray(expectedOutput) || expectedOutput.length > commands.length ||
      expectedOutput.some(s => s !== null && (typeof s !== 'string' || s.length > 2048))) throw Error('Invalid expected stdout for verification steps.');
  return { name: input.name, commands, expectedOutput };
}

export function declaredVerificationRequests(requests) {
  if (!Array.isArray(requests) || requests.length > 16) throw Error('Invalid verificationRequests list.');
  const unique = new Map();
  for (const request of requests) {
    if (!request || typeof request !== 'object' || Object.keys(request).some(key =>
      !['name', 'command', 'commands', 'expectedOutput'].includes(key))) throw Error('Invalid verificationRequests entry.');
    const spec = verificationSpec(request);
    unique.set(JSON.stringify(spec), spec);
  }
  return [...unique.values()];
}

export function validateShape(value, schema, path = 'result', rejectExtras = false) {
  if (schema.type === 'array') {
    if (!Array.isArray(value)) throw Error(path + ' 必须是数组');
    value.forEach((item, index) => validateShape(item, schema.items, path + '[' + index + ']', rejectExtras));
  } else if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(path + ' 必须是对象');
    if (rejectExtras && Object.keys(value).some(key => !Object.hasOwn(schema.properties, key))) throw Error(path + ' 包含未声明的字段');
    for (const key of Object.keys(schema.properties))
      validateShape(value[key], schema.properties[key], path + '.' + key, rejectExtras);
  } else if (
    typeof value !== schema.type ||
    (schema.enum && !schema.enum.includes(value)) ||
    (typeof value === 'string' && !value.trim())
  ) {
    throw Error('无效字段 ' + path);
  }
}

export function completeReport(parsed, state) {
  validateShape(parsed, deliverySchema);
  // An interrupted execution may belong to a plan saved before structured goals.
  const expected = (state.plan.contract?.deliverables ?? state.plan.deliverables).map((x) => x.id).sort();
  const actual = parsed.deliverables.map((x) => x.id).sort();
  if (JSON.stringify(expected) !== JSON.stringify(actual)) throw Error('执行报告未逐项覆盖计划交付物');
  if (
    parsed.outcome === 'completed' &&
    (parsed.unfinished.length ||
      !parsed.verification.length ||
      parsed.deliverables.some((d) => d.status !== 'completed') ||
      parsed.verification.some((v) => ['failed', 'blocked'].includes(v.status)))
  )
    throw Error('执行报告的完成状态与验证证据矛盾');
  if (parsed.outcome !== 'completed' && !parsed.unfinished.length) throw Error('执行报告缺少未完成原因');
  const checks = state.run.projectChecks ?? [];
  const checkStatus = namedCheckStatus(checks, parsed.namedChecks);
  if (parsed.outcome === 'completed' && checkStatus !== 'passed') {
    const reason = checkStatus === 'failed' ? '项目命名检查失败。' : '项目命名检查尚未全部验证。';
    parsed.outcome = 'partial';
    parsed.unfinished.push(reason);
    parsed.markdown += '\n\n' + reason;
  }
}
