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
  'review-plan': '按[独立 CLI](../kit/references/child.md)运行 `review-plan`，用 `focus` 传用户原话。按用户意图传 `reviewScope:"full"`（完整评审，可加重点）或 `"partial"`（明确只查子集）。局部报告在 `unreviewed` 列出未审范围，完整实施前重审。回执有 `scopeQuestion` 时，在本轮按[问答](../kit/references/questions.md "questions")用一张卡片提问并保存回答。向用户逐项给出编号、失败情形和具体关闭条件，报告链接直接用 `artifactPath`。',
  implement: "运行 `implement` 建立写入前快照。仅缺有效计划评审时，用[问题卡片](../kit/references/questions.md \"questions\")选择先评审或本次跳过；用户明确跳过才传 `skipReview:true`。取得回执后，按[主会话写入](../kit/references/host-write.md)实施和归档。有阻塞意见先修订。",
  'review-result': "运行 `review-result --compact` 并传关注点原文。在同一次工具调用内用 60 秒窗口等待原句柄，完成或需交互即返回。已授权的写入型检查按[副本验证](../kit/references/named-checks.md \"checks\")取证。网页验收传 `browserRequired:true`，需要服务时先启动并给出 URL。由独立线程读取[成果评审](../kit/references/review-result.md \"reviewer\")、调用浏览器并提交结论。按回执报告。",
  fix: "按编号传 `ids`；已批准的范围内建议还须传当前报告的 `reviewToken`。有文字重点时从 `context --compact` 的 `result-findings` 分页核对编号，传 `focus` 原文和报告 token。范围不清时用[问题卡片](../kit/references/questions.md \"questions\")澄清。省略参数时修复已确认缺陷。运行 `fix` 打开写入记录，再按[主会话写入](../kit/references/host-write.md)修改，完成后提示 $kit-review-result 复核。",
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
generated(join(skills, 'kit', 'manifest.json'), JSON.stringify({ version: '3.0.0', files }, null, 2) + '\n');
console.log(commands.length + ' skill entries, ' + Object.keys(files).length + ' package files verified');
