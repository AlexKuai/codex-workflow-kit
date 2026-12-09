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
    c.description,
    '',
    '读取同包的 [Kit 主技能](../kit/SKILL.md) 和 [操作协议](../kit/references/protocol.md)，按其中的 `' +
      c.name +
      '` 阶段处理本次输入。保留用户参数全文。完成本阶段后给出结果与下一条可选命令。',
    '',
  ].join('\n');
}

walk('kit');
for (const c of commands.filter((c) => c.name !== 'help')) {
  const name = 'kit-' + c.name + '/SKILL.md';
  generated(join(skills, name), wrapper(c));
  hashFile(name);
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
generated(join(skills, 'kit', 'manifest.json'), JSON.stringify({ version: '2.5.0', files }, null, 2) + '\n');
console.log(commands.length + ' skill entries, ' + Object.keys(files).length + ' package files verified');
