import { spawn } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { nativeCommand } from './transport.mjs';
import { commandObservation } from './command-evidence.mjs';
import { childGroup, watchChild } from './child-lifecycle.mjs';

import { checkHostScope, hostRecord, journal, sameWorkspace, uuid7 } from './session-record.mjs';
const samePath = (a, b) => typeof a === 'string' && typeof b === 'string' && path.isAbsolute(a) && path.relative(a, b) === '';
const featureArgs = ['apps', 'plugins', 'browser_use', 'computer_use', 'hooks', 'skill_mcp_dependency_install',
  'multi_agent', 'multi_agent_v2'].flatMap(name => ['--disable', name]);

export function requireExecSettings(model, effort) {
  if (typeof model !== 'string' || !/^[a-z\d][\w./:-]{0,199}$/iu.test(model) ||
      typeof effort !== 'string' || !/^[a-z][a-z\d_-]{0,31}$/u.test(effort)) {
    throw Error('请核实当前主会话的模型 ID 和思考强度。');
  }
  return effort;
}

// Probes never run a model turn. MCP inventory can contain secrets. Discard
// stderr and expose only the strictly validated server names to the stage.
async function probe(command, cwd, args, signal, material = false) {
  signal?.throwIfAborted();
  const child = spawn(command[0], [...command.slice(1), ...args], {
    cwd, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', material ? 'pipe' : 'ignore'],
  });
  const processState = watchChild(child);
  const chunks = [];
  const diagnostics = [];
  let diagnosticBytes = 0;
  child.stderr?.on('data', chunk => {
    const remaining = Math.max(0, 4096 - diagnosticBytes);
    if (remaining) diagnostics.push(chunk.subarray(0, remaining));
    diagnosticBytes += chunk.length;
  });
  let size = 0;
  child.stdout.on('data', chunk => {
    size += chunk.length;
    if (size <= 4 * 1024 * 1024) chunks.push(chunk);
  });
  child.stdout.on('error', () => {});
  child.stdin.on('error', () => {});
  child.stdin.end();
  const stop = () => { void processState.close(); };
  const timer = setTimeout(stop, 15_000);
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const result = await processState.ended;
    signal?.throwIfAborted();
    if (material) return { exitCode: result.code, stdout: size <= 4096 ? Buffer.concat(chunks).toString('utf8') : '',
      stderr: result.error?.code ?? Buffer.concat(diagnostics).toString('utf8') };
    if (result.error || result.code !== 0 || size > 4 * 1024 * 1024) throw Error('Codex exec 配置或 CLI 探测失败。');
    return Buffer.concat(chunks).toString('utf8').trim();
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', stop); }
}

export async function inspectExec({ cwd, command = nativeCommand(), signal }) {
  const version = await probe(command, cwd, ['exec', '--version'], signal);
  const match = /^codex(?:-cli)?(?:-exec)?\s+([0-9][\w.+-]*)$/u.exec(version);
  if (!match) throw Error('无法确认 Codex exec 版本。');
  const host = await hostRecord();
  const hostSettings = host?.context.model && host.context.effort
    ? { model: host.context.model, effort: host.context.effort } : null;
  return { cli: version, cliVersion: match[1], cliPath: command[0] === process.execPath && command[1] ? command[1] : command[0],
    hostSettings, model: null, effort: null, models: [], catalogAvailable: false,
    requiresOpenaiAuth: null, accountType: null, playwrightConfigured: null };
}

async function isolatedMcpArgs(command, cwd, signal) {
  const inventory = async args => {
    const output = await probe(command, cwd, [...featureArgs, ...args, 'mcp', 'list', '--json'], signal);
    let servers;
    try { servers = JSON.parse(output); } catch { throw Error('Codex 未返回有效的 MCP 配置清单。'); }
    if (!Array.isArray(servers) || servers.some(s => typeof s?.enabled !== 'boolean' ||
      typeof s.name !== 'string' || !/^[\w-]+$/u.test(s.name))) {
      throw Error('无法核实 exec 的 MCP 配置。');
    }
    return servers;
  };
  const servers = await inventory([]);
  const args = servers.filter(s => s.enabled).flatMap(s => ['-c', 'mcp_servers.' + s.name + '.enabled=false']);
  if ((await inventory(args)).some(s => s.enabled)) throw Error('exec 仍启用了 MCP 服务，已停止派发。');
  return args;
}

export async function runExec(options) {
  if (process.env.CODEX_KIT_CHILD === '1' || options.threadId) throw Error('exec 只允许新建专用子线程。');
  if (options.browserReview) throw Error('Browser review requires the native Codex app-server and Playwright MCP.');
  if (options.approvalMode === 'auto') throw Error('exec 使用 never 审批策略。需要自动审批时请使用 App Server。');
  requireExecSettings(options.model, options.effort);
  const command = options.command ?? nativeCommand();
  const cwd = await realpath(options.cwd);
  const host = await hostRecord();
  checkHostScope(host, cwd, options.writing);
  if ((host.context.model && host.context.model !== options.model) || (host.context.effort && host.context.effort !== options.effort)) {
    throw Error('当前主会话模型或思考强度已变化，请用 $kit-model 核对后重新派发。');
  }
  if (options.preflightReview && !sameWorkspace(host.context.cwd, cwd)) throw Error('评审材料预检无法核实活跃主会话的项目目录。请用 $kit-resume 恢复。');
  const signals = [options.signal, options.timeoutMs === undefined ? undefined : AbortSignal.timeout(options.timeoutMs)].filter(Boolean);
  const signal = AbortSignal.any(signals);
  const mcpArgs = await isolatedMcpArgs(command, cwd, signal);
  const prompt = options.preflightReview ? await options.preflightReview(argv => probe(command, cwd,
    ['sandbox', '--cd', cwd, '--permission-profile', ':read-only', '--include-managed-config', '--', ...argv], signal, true), cwd) : options.prompt;
  const temp = await mkdtemp(path.join(os.tmpdir(), 'codex-kit-exec-'));
  const schema = path.join(temp, 'schema.json'), receipt = path.join(temp, 'final.txt');
  try {
    await writeFile(schema, JSON.stringify(options.schema), { flag: 'wx', mode: 0o600 });
    const sandbox = options.writing ? 'workspace-write' : 'read-only';
    const args = ['exec', '--json', '--ignore-rules', '--skip-git-repo-check', '--sandbox', sandbox, '--cd', cwd,
      '--model', options.model, '-c', 'model_reasoning_effort=' + JSON.stringify(options.effort),
      '-c', 'approval_policy="never"', '-c', 'web_search="disabled"', '-c', 'sandbox_workspace_write.writable_roots=[]',
      '-c', 'sandbox_workspace_write.network_access=false', '-c', 'sandbox_workspace_write.exclude_tmpdir_env_var=true',
      '-c', 'sandbox_workspace_write.exclude_slash_tmp=true', '-c', 'shell_environment_policy.set.CODEX_KIT_CHILD="1"',
      ...featureArgs, ...mcpArgs, '--output-schema', schema, '--output-last-message', receipt, '-'];
    signal.throwIfAborted();
    const started = Date.now();
    const child = spawn(command[0], [...command.slice(1), ...args], { cwd, shell: false, windowsHide: true, ...childGroup,
      env: { ...process.env, CODEX_KIT_CHILD: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
    const life = watchChild(child, { onDiagnostic: options.onDiagnostic });
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    let threadId, streamTurnId, turnStarted = false, completed = false, failure;
    function stop(error) {
      if (failure) return;
      failure = error;
      void life.close(true);
    }
    const abort = () => stop(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    child.stdin.on('error', stop);
    child.stderr.on('error', stop);
    lines.on('error', stop);
    let events = Promise.resolve();
    lines.on('line', line => {
      if (!line.trim() || failure) return;
      events = events.then(async () => {
        if (failure) return;
        const e = JSON.parse(line);
        if (e.type === 'thread.started') {
          if (threadId || !uuid7.test(e.thread_id ?? '') || [process.env.CODEX_THREAD_ID, process.env.CODEX_SESSION_ID].includes(e.thread_id)) {
            throw Error('Codex exec 返回了无法验证的子线程。');
          }
          threadId = e.thread_id;
          await options.onThread?.(threadId, { model: null, effort: null, approvalPolicy: null, approvalsReviewer: null });
        } else if (e.thread_id != null && e.thread_id !== threadId) {
          return;
        } else if (e.type === 'turn.started') {
          if (!threadId || turnStarted) throw Error('Codex exec 回合与当前子线程不匹配。');
          turnStarted = true;
          if (e.turn_id != null && (typeof e.turn_id !== 'string' || !e.turn_id)) throw Error('Invalid exec turn ID.');
          streamTurnId = e.turn_id;
        } else if (e.turn_id != null && e.turn_id !== streamTurnId) {
          return;
        } else if (e.type === 'turn.completed') {
          if (!turnStarted || completed) throw Error('Codex exec 返回了意外的回合完成事件。');
          completed = true;
        } else if (e.type === 'turn.failed') {
          if (!turnStarted || completed || typeof e.error?.message !== 'string' || !e.error.message.trim()) {
            throw Error('Unexpected or malformed exec turn.failed event.');
          }
          options.onTurnCompleted?.({ status: 'failed', ...(streamTurnId && { turnId: streamTurnId }) });
          throw Error('Codex exec 回合失败。');
        } else if (e.type === 'item.completed' && turnStarted && !completed) {
          const item = commandObservation(e.item);
          if (item) options.onObservation?.(item);
          if (item?.type === 'command') {
            options.onProgress?.({ kind: 'command', text: 'Codex exec 已结束一项命令，退出码 ' + (item.exitCode ?? '未知') });
          }
        }
      }).catch(stop);
    });
    try {
      signal.throwIfAborted();
      options.onTurnSending?.();
      child.stdin.end(prompt, 'utf8');
      const exit = await life.ended;
      await events;
      if (failure) throw failure;
      if (exit.error) throw exit.error;
      if (exit.code !== 0 || !completed) throw Error('Codex exec 未返回成功终态，退出状态 ' + (exit.signal ?? exit.code) + '。');
      options.onTurnCompleted?.({ status: 'completed' });
      const text = await readFile(receipt, 'utf8').catch(() => '');
      if (!text.trim()) throw Error('Codex exec 已完成，但缺少最终回执。');
      const record = await journal(threadId, false).catch(() => null);
      const context = record?.context;
      const roots = record?.meta.runtime_workspace_roots;
      const verified = samePath(context?.cwd, cwd) && Date.parse(record.meta.timestamp) >= started - 2000 &&
        context.approval_policy === 'never' && context.sandbox_policy?.type === sandbox &&
        context.sandbox_policy.network_access !== true &&
        (context.sandbox_policy.writable_roots ?? []).every(root => samePath(root, cwd)) &&
        Array.isArray(roots) && roots.length === 1 && samePath(roots[0], cwd);
      if (verified) options.onTurnAcknowledged?.(context.turn_id);
      else options.onDiagnostic?.({ kind: 'exec-record-unverified',
        text: '无法从对应的 exec 子线程原生记录核实工作目录、沙箱及审批策略。实际模型和思考强度待核对。' });
      return { text, threadId, model: verified ? context.model ?? null : null, effort: verified ? context.effort ?? null : null,
        approvalPolicy: verified ? context.approval_policy : null };
    } finally {
      signal.removeEventListener('abort', abort);
      await life.close();
      lines.close();
    }
  } finally { await rm(temp, { recursive: true, force: true }); }
}
