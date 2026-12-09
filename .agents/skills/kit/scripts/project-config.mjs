import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const configFile = '.codex/kit.json';

export function projectTransport(root) {
  const selected = process.env.CODEX_KIT_TRANSPORT ?? readProjectConfig(root).transport ?? 'app-server';
  if (!['app-server', 'exec'].includes(selected)) throw Error('传输配置无效。CODEX_KIT_TRANSPORT 或 .codex/kit.json 的 transport 可选 app-server、exec。');
  return selected;
}

export function readProjectConfig(root) {
  let source;
  try {
    const directory = lstatSync(join(root, '.codex'), { throwIfNoEntry: false });
    if (!directory) return {};
    const path = join(root, configFile);
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (!file) return {};
    if (!directory.isDirectory()) throw Error('.codex 中的项目配置须在普通目录中，不支持链接。');
    if (!file.isFile()) throw Error('项目配置必须为项目内的普通文件，不支持链接。');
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
  return config;
}
