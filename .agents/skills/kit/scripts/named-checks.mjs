import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const configFile = '.codex/kit.json';
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

// The host and independent CLI run checks under their own permissions. This module only reads configuration and evidence.
export function projectChecks(root) {
  let source;
  try {
    const directory = lstatSync(join(root, '.codex'), { throwIfNoEntry: false });
    if (!directory) return [];
    const path = join(root, configFile);
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (!file) return [];
    if (!directory.isDirectory()) throw Error('.codex 中的检查配置须在普通目录中，不支持链接。');
    if (!file.isFile()) throw Error('检查配置必须为项目内的普通文件，不支持链接。');
    source = readFileSync(path, 'utf8');
  } catch (error) {
    throw Error(configFile + ' 无法读取：' + error.message, { cause: error });
  }
  let config;
  try {
    config = JSON.parse(source.replace(/^\uFEFF/, ''));
  } catch (error) {
    throw Error(configFile + ' JSON 无效：' + error.message, { cause: error });
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw Error(configFile + ' 须为 JSON 对象。');
  if (config.checks === undefined) return [];
  if (!Array.isArray(config.checks)) throw Error(configFile + ' 的 checks 须为数组。');
  const names = new Set();
  for (const [index, check] of config.checks.entries()) {
    if (!check || !nonempty(check.name) || !Array.isArray(check.command) || !nonempty(check.command[0]) ||
        !check.command.every(arg => typeof arg === 'string' && arg.length > 0 && !arg.includes('\0')) ||
        Object.keys(check).some(key => key !== 'name' && key !== 'command')) {
      throw Error(configFile + ' 的 checks[' + index + '] 需要名称 name 和命令参数数组 command，如 ["npm","test"]。');
    }
    if (names.has(check.name.trim())) throw Error(configFile + ' 中检查名称重复：' + check.name);
    names.add(check.name.trim());
  }
  return config.checks;
}

export function projectChecksView(root) {
  try { return { checks: projectChecks(root) }; }
  catch (error) { return { error: error.message }; }
}

export function namedCheckStatus(checks, rows = []) {
  if (!Array.isArray(rows)) throw Error('namedChecks 需要逐项检查记录。');
  const pending = new Map(checks.map(check => [check.name, check.command]));
  let incomplete = false;
  let failed = false;
  for (const row of rows) {
    if (!row || !pending.has(row.name) || JSON.stringify(row.command) !== JSON.stringify(pending.get(row.name))) {
      throw Error('namedChecks 中存在重复、未知名称或与配置不匹配的命令。');
    }
    pending.delete(row.name);
    if (!nonempty(row.evidence)) throw Error(row.name + ' 缺少实际输出、证据或跳过原因。');
    if (row.status === 'passed' && row.exitCode === 0) continue;
    if (row.status === 'failed' && Number.isSafeInteger(row.exitCode) && row.exitCode !== 0) {
      failed = true;
    } else if (['skipped', 'blocked'].includes(row.status) && row.exitCode === null) {
      incomplete = true;
    } else {
      throw Error(row.name + ' 的检查状态与退出码不一致。');
    }
  }
  if (incomplete || pending.size) return 'incomplete';
  return failed ? 'failed' : 'passed';
}
