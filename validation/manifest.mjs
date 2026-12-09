import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { commands } from '../.agents/skills/kit/scripts/commands.mjs';

const skills = fileURLToPath(new URL('../.agents/skills/', import.meta.url));
const readme = fileURLToPath(new URL('../README.md', import.meta.url));
const writing = process.argv.includes('--write');
const files = {};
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
    if (name === 'kit/manifest.json') continue;
    if (entry.isDirectory()) walk(name);
    else if (entry.isFile()) hashFile(name);
    else throw Error('Unexpected package entry: ' + name);
  }
}

// Each sibling is a standalone entry. Link a shared reference at the point
// where it is needed, so that opening a short command costs one short read.
const instructions = {
  new: '缺少需求时先询问。按完整原文生成短标题，调用 `new`，传 `{"requirement":"原始需求","title":"短标题","requestId":"本次请求的 UUID"}`。重试同一请求复用原 JSON。返回 `creationReplay:true` 时核对已有进度，若 `boundTaskId` 与 `id` 不同，保留用户后来选择的绑定。新草稿从 `baseVersion:0` 开始，按[规划和修订](../kit/references/planning.md)保存初版。',
  plan: '调用 `plan`，将补充原文传入 `focus`，无补充时可直接继续。返回 `requiresReviewChoice` 时读取[重新规划前的选择](../kit/references/plan-choice.md "review-choice")，保留本次 `choiceKey`。取得草稿后按[规划和修订](../kit/references/planning.md)保存本次方案。',
  'revise-plan': '调用 `revise-plan`，将可选修改重点传入 `focus`。按[规划和修订](../kit/references/planning.md)局部更新预填草稿，记录每项采纳或拒绝的理由，并报告是否沿用评审及其依据。',
  'review-plan': '按[独立 CLI](../kit/references/child.md)运行 `review-plan`，用 `focus` 传用户原话。按用户意图传 `reviewScope:"full"`（完整评审，可加重点）或 `"partial"`（明确只查子集）。局部报告在 `unreviewed` 列出未审范围，完整实施前重审。报告只读评审的结论、阻塞项和待处理问题。',
  implement: '本条命令授权独立 CLI 实施，主会话负责调度和核对回执。按[独立 CLI](../kit/references/child.md)运行 `implement`。仅缺当前有效评审时，用[问题卡片](../kit/references/questions.md "questions")让用户选择先评审或本次跳过。先评审则运行 `review-plan` 并停下，明确跳过才传 `skipReview:true`。有未解决的阻塞意见时先修订，即使计划重写也应跟踪原意见。用户明确要求重试同版失败交付时，从当前 delivery 读取 `id`，传 `retryDeliveryId`。仅已归档、确认失败且前后和当前快照一致、尚未经成果评审的实现可重试。新增范围回到规划。',
  'review-result': '按[成果评审](../kit/references/review-result.md)运行 `review`，将可选关注点或验证要求全文存入草稿。核对完整清单并接续未读项，报告逐项证据、已读和待审数量、结论与编号发现。',
  fix: '按[独立 CLI](../kit/references/child.md)运行 `fix`。由该子进程写入，主会话负责调度和核对回执。指定编号时传 `ids`。用户在当前报告中明确批准的范围内建议，按编号修复时还须传该报告的 `reviewToken`。有文字重点时用 `context --compact` 的 `resultReview` 取得当前报告，传 `focus` 原文、已确认的缺陷或已批准的范围内建议编号及解析时报告的 `token`（作为 `reviewToken`）。多种可能范围用[问题卡片](../kit/references/questions.md "questions")澄清，等待回答期间保留票据。票据更新后重新核对编号。无对应可修项时先补评。仅完全省略参数时修复全部已确认缺陷。修复后提示 `$kit-review-result`。',
  status: '运行 `status`，展示绑定、任务阶段、上次实际模型与强度、执行报告和下一步。若需解释扫描范围或升级影响，再读[快照与原文](../kit/references/snapshots.md "snapshot")。',
  list: '运行 `list`，按返回顺序展示完整任务 ID、当前绑定和下一步。由用户用 `$kit-use <任务ID>` 选择。',
  use: '用 `use` 传 `{"id":"Kit 任务 ID"}`。缺少 ID 时运行 `list` 展示现有任务，请用户明确选择。新会话和 fork 由用户决定接手哪个任务。',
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
generated(join(skills, 'kit', 'manifest.json'), JSON.stringify({ version: '2.10.0', files }, null, 2) + '\n');
console.log(commands.length + ' skill entries, ' + Object.keys(files).length + ' package files verified');
