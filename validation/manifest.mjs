import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commands } from '../.agents/skills/kit/scripts/commands.mjs';

const skills = fileURLToPath(new URL('../.agents/skills/', import.meta.url));
const readme = fileURLToPath(new URL('../README.md', import.meta.url));
const writing = process.argv.includes('--write');
const files = {};
const identityFile = 'kit/scripts/distribution-id.mjs';
const packageText = (file) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

function generated(file, content) {
  if (existsSync(file) && packageText(file) === content) return;
  if (!writing) throw Error('Generated file is stale: ' + file);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function hashFile(name) {
  files[name] = createHash('sha256')
    .update(packageText(join(skills, name)))
    .digest('hex');
}

function walk(relative) {
  for (const entry of readdirSync(join(skills, relative), { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name, 'en'),
  )) {
    const name = relative + '/' + entry.name;
    if (name === 'kit/manifest.json' || name === identityFile) continue;
    if (entry.isDirectory()) walk(name);
    else if (entry.isFile()) hashFile(name);
    else throw Error('Unexpected package entry: ' + name);
  }
}

// Each sibling is a standalone entry. Link a shared reference at the point
// where it is needed, so that opening a short command costs one short read.
const instructions = {
  new: '缺需求时询问。按原文拟中文标题、英文短名，调用 `new` 传 `{"requirement":"原始需求","title":"短标题","suggestedTask":"redesign-aki-slides","requestId":"本次请求的 UUID"}`。短名限小写字母、数字和连字符，最长 64 字符，避开设备名。用返回的 `id`，重试复用原 JSON。`creationReplay:true` 时核对进度，保留后选的 `boundTaskId`。新草稿从 `baseVersion:0` 开始，按[规划和修订](../kit/references/planning.md)保存初版。`$kit-new` 只表示创建任务，下一步取保存回执。',
  plan: '调用 `plan`，将补充原文传入 `focus`，无补充时可直接继续。返回 `requiresReviewChoice` 时读取[重新规划前的选择](../kit/references/plan-choice.md "review-choice")，保留本次 `choiceKey`。取得草稿后按[规划和修订](../kit/references/planning.md)保存本次方案。',
  'revise-plan': "调用 `revise-plan`，传可选 `focus`。主会话按[规划和修订](../kit/references/planning.md)局部更新有效方案，另存每项意见的决定和理由。",
  'review-plan': '按[独立 CLI](../kit/references/child.md)运行 `review-plan`，用 `focus` 传用户原话。按用户意图传 `reviewScope:"full"`（完整评审，可加重点）或 `"partial"`（明确只查子集）。局部报告在 `unreviewed` 列出未审范围，完整实施前重审。有 `pending` 或 `scopeQuestion` 就按[问答](../kit/references/questions.md "questions")重开原卡并保存回答。遇 `requires-fresh-review` 展示运行 ID 和原因。恢复成功时报告入库结论及重评命令。用户要求重新独立评审时，用 `--text 重新独立评审` 派发；有原回执也可沿用其 `reviewScope`、`focus`，传 `freshReview:true` 和返回的 `freshReviewRunId`。向用户逐项给出编号、失败情形和具体关闭条件，报告链接直接用 `artifactPath`。',
  implement: "按[独立 CLI](../kit/references/child.md)派发 `implement`。仅缺有效计划评审时，用[问题卡片](../kit/references/questions.md \"questions\")用 `ask`（`phase=implement`，题键 `review-choice`）保存「实施前先评审？」，选项依次为「先评审」「本次跳过」。已有 `pending` 直接重开原卡。按 UUID 保存实际回答，先评审即运行 `review-plan`，本次跳过才传 `skipReview:true`。有阻塞意见先修订。报告子线程的实际交付和待办。",
  'review-result': "主会话运行 `review-result --compact`，将用户原话传入 `focus`。按[成果评审](../kit/references/review-result.md)凭票据核对交付，亲自运行检查和适用的网页场景，保存报告并展示下一步。",
  fix: "按编号传 `ids`，已批准的范围内建议还须传当前报告的 `reviewToken`。有文字重点时用 `context --compact` 的 `result-findings` 分页核对编号，传原文 `focus` 和报告 token。范围不清时用[问题卡片](../kit/references/questions.md \"questions\")澄清。省略参数时修复已确认缺陷。按[独立 CLI](../kit/references/child.md)派发 `fix`，报告实际回执和待复测编号。",
  status: '运行 `status`，展示绑定、任务阶段、上次实际模型与强度、执行报告和下一步。说明待答题，按 `planReviewReceipt` 区分该 runId 的空回复、格式错误、正式入库及归档状态。若需解释扫描范围或升级影响，再读[快照与原文](../kit/references/snapshots.md "snapshot")。',
  list: '运行 `list`，按返回顺序展示任务标题、完整 ID（英文短名或旧 UUID）、当前绑定和下一步。由用户用 `$kit-use <任务ID>` 选择。',
  use: '用 `use` 传 `{"id":"完整英文短名或旧 UUID"}`。缺少 ID 时运行 `list` 展示现有任务，请用户明确选择。新会话和 fork 由用户决定接手哪个任务。',
  resume: '运行 `resume`，按[恢复](../kit/references/resume.md)接续返回的草稿、问答或中断记录。',
  doctor: '运行 `doctor`，报告实际的安装、CLI、模型、MCP 和可选 Git 诊断。要解释扫描范围、复制升级或自定义 CLI 路径时读[快照与原文](../kit/references/snapshots.md "snapshot")。需要解释传输选择时读[传输选择](../kit/references/transport.md "transport")。',
  unlock: '运行 `recover-lock`，由 runner 核对锁持有者所在主机和进程。报告已清理的锁，或原样说明仍在运行、无法核实的原因。',
  'review-help': '运行 `review-help` 展示两类评审的参数、适用时机、执行方及其输出。',
  model: '按[模型校准](../kit/references/model.md)运行 `model`。从宿主取得实际值，或由用户确认候选值后保存，报告当前任务与会话所用设置。',
};

function wrapper(c) {
  const usage = [c.command, c.args].filter(Boolean).join(' ');
  return [
    '---',
    'name: kit-' + c.name,
    'description: Codex 工作流 Kit 的 ' + c.command + ' 入口。' + c.description,
    '---',
    '',
    '# ' + usage,
    '',
    '按[调用协议](../kit/references/protocol.md)使用紧凑回执。',
    '',
    instructions[c.name],
    '',
  ].join('\n');
}

const stages = commands.filter((c) => c.name !== 'help');
const explicitStages = new Set(['new', 'plan', 'revise-plan', 'implement', 'fix', 'use', 'unlock']);
const main = join(skills, 'kit', 'SKILL.md');
const links = stages.map(c => `[${c.name}](../kit-${c.name}/SKILL.md "entry-${c.name}")`).join(' · ');
const entryRegion = /<!-- kit-entry-links -->[\s\S]*?<!-- end-kit-entry-links -->/;
if (!entryRegion.test(packageText(main))) throw Error('Kit skill is missing entry link markers');
generated(main, packageText(main).replace(entryRegion, '<!-- kit-entry-links -->\n' + links + '\n<!-- end-kit-entry-links -->'));
walk('kit');
for (const c of stages) {
  if (!instructions[c.name]) throw Error('Missing entry instructions: ' + c.name);
  const name = 'kit-' + c.name + '/SKILL.md';
  generated(join(skills, name), wrapper(c));
  hashFile(name);
  if (explicitStages.has(c.name)) {
    const policy = 'kit-' + c.name + '/agents/openai.yaml';
    generated(join(skills, policy), 'policy:\n  allow_implicit_invocation: false\n');
    hashFile(policy);
  }
}
const table = [
  '| 命令 | 用途 |',
  '| --- | --- |',
  ...commands.map((c) => '| `' + [c.command, c.args].filter(Boolean).join(' ') + '` | ' + c.description + ' |'),
].join('\n');
const original = packageText(readme);
const region = /<!-- kit-commands -->[\s\S]*?<!-- end-kit-commands -->/;
if (!region.test(original)) throw Error('README missing Kit command table markers');
generated(readme, original.replace(region, '<!-- kit-commands -->\n' + table + '\n<!-- end-kit-commands -->'));
// Pin the distributed file table in the verifier, excluding its generated identity.
const identity = createHash('sha256').update(JSON.stringify(files)).digest('hex');
generated(join(skills, identityFile), "export const distributionId = '" + identity + "';\n");
hashFile(identityFile);
generated(join(skills, 'kit', 'manifest.json'), JSON.stringify({ version: '3.0.0', files }, null, 2) + '\n');
console.log(commands.length + ' skill entries, ' + Object.keys(files).length + ' package files verified');
