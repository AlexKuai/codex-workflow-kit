import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

import { commandObservation } from './command-evidence.mjs';
import { childGroup, watchChild } from './child-lifecycle.mjs';

const clientName = 'codex-workflow-kit';
const isWindows = process.platform === 'win32';
const asError = reason => reason instanceof Error ? reason : new Error(String(reason));

export function nativeCommand() {
  const local = process.env.CODEX_KIT_CLI;
  if (local) {
    if (!path.isAbsolute(local) || /\.(cmd|bat)$/iu.test(local)) {
      throw Error('CODEX_KIT_CLI 需要 Codex 可执行文件或 npm JS 入口的绝对路径。');
    }
    const entry = realpathSync.native(local);
    if (!statSync(entry).isFile()) throw Error('CODEX_KIT_CLI 未指向文件：' + local);
    if (/\.[cm]?js$/iu.test(entry)) return [process.execPath, entry];
    accessSync(entry, constants.X_OK);
    return [entry];
  }
  // Windows npm installations expose a .cmd shim. Run its JS entry point without cmd.exe.
  for (const directory of (process.env.PATH ?? '').split(path.delimiter)) {
    const folder = directory.replace(/^"|"$/g, '');
    if (!path.isAbsolute(folder)) continue;
    if (!isWindows) {
      const executable = path.join(folder, 'codex');
      try {
        accessSync(executable, constants.X_OK);
        if (statSync(executable).isFile()) return [executable];
      } catch { /* continue the PATH search */ }
      continue;
    }
    const native = path.join(folder, 'codex.exe');
    if (existsSync(native)) return [native];
    const npmEntry = path.join(folder, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
    if (existsSync(npmEntry)) return [process.execPath, npmEntry];
  }
  throw new Error('Codex CLI executable was not found on PATH. Set CODEX_KIT_CLI to its absolute executable or npm JS entry path.');
}

class AppServer {
  constructor({ cwd, command = nativeCommand(), onDiagnostic }) {
    this.nextId = 1;
    this.pending = new Map();
    this.questions = new Map();
    this.lifetime = new AbortController();
    this.stopped = new Promise(resolve => { this.resolveStop = resolve; });
    this.child = spawn(command[0], [...command.slice(1), 'app-server'], {
      cwd, env: { ...process.env, CODEX_KIT_CHILD: '1' }, stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true, shell: false, ...childGroup,
    });
    this.child.stderr.resume(); // Diagnostics may contain account or local configuration details.
    // A failed write to a closing server can precede its final stdout records.
    this.child.stdin.on('error', error => {
      if (!['EPIPE', 'ERR_STREAM_DESTROYED', 'ECONNRESET'].includes(error.code)) this.stop(error);
    });
    this.child.stdout.on('error', error => this.stop(error));
    this.child.stderr.on('error', error => this.stop(error));
    this.process = watchChild(this.child, { onDiagnostic });
    let closedOutput;
    this.child.stdout.once('end', () => {
      // EOF normally accompanies exit. A live server without stdout can never
      // acknowledge a request or finish a running turn.
      closedOutput = setTimeout(() => {
        if (this.child.exitCode === null && this.child.signalCode === null) {
          this.stop(new Error('Codex app-server closed its output before its process exited.'));
        }
      }, 250);
    });
    this.process.ended.then(({ code, signal, error }) => {
      clearTimeout(closedOutput);
      this.stop(error ?? new Error('Codex app-server exited (' + (signal ?? code) + ').'));
    });
    this.lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    this.lines.on('line', line => {
      if (!line.trim() || this.failure) return;
      try { this.dispatch(JSON.parse(line)); } catch (error) { this.stop(error); }
    });
  }

  send(message) {
    if (!this.child.stdin.destroyed && !this.child.stdin.writableEnded) {
      this.child.stdin.write(JSON.stringify(message) + '\n');
    }
  }

  stop(reason) {
    if (this.failure) return;
    this.failure = asError(reason);
    this.lifetime.abort(this.failure);
    for (const entry of this.pending.values()) entry.reject(this.failure);
    this.pending.clear();
    this.resolveStop(this.failure);
  }

  dispatch(message) {
    const { id, method, params = {} } = message;
    if (method && id !== undefined) {
      const question = method === 'item/tool/requestUserInput' ? new AbortController() : null;
      if (question) {
        if (this.questions.has(id)) throw Error('Duplicate active question request ID.');
        this.questions.set(id, { params, question });
      }
      const signal = question ? AbortSignal.any([this.lifetime.signal, question.signal]) : this.lifetime.signal;
      const settle = () => {
        if (signal.aborted) return false;
        if (question) this.questions.delete(id);
        return true;
      };
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        if (!this.onRequest) throw new Error('Blocked unexpected app-server request: ' + method);
        return this.onRequest(method, params, id, signal);
      }).then(result => { if (settle()) this.send({ id, result }); }, error => {
        if (!settle()) return;
        this.send({ id, error: { code: -32000, message: asError(error).message } });
        this.stop(error);
      });
    } else if (method === 'serverRequest/resolved') {
      const entry = this.questions.get(params.requestId);
      if (entry && params.threadId === entry.params.threadId &&
          (params.turnId == null || params.turnId === entry.params.turnId)) {
        this.questions.delete(params.requestId);
        entry.question.abort();
        this.onWithdraw?.(entry.params, params.requestId);
      }
    } else if (method) {
      this.onEvent?.(method, params);
    } else if (this.pending.has(id)) {
      const entry = this.pending.get(id);
      this.pending.delete(id);
      if (message.error) {
        const reason = message.error.message || 'request failed';
        const error = new Error(entry.method + ': ' + reason);
        if (entry.threadId && ['thread/read', 'thread/resume'].includes(entry.method) &&
            reason === 'no rollout found for thread id ' + entry.threadId) {
          error.code = 'THREAD_NOT_FOUND';
        }
        entry.reject(error);
      } else entry.resolve(message.result);
    }
  }

  request(method, params, timeoutMs = 60_000) {
    if (this.failure) return Promise.reject(this.failure);
    const id = this.nextId++;
    let timer;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { method, threadId: params?.threadId, resolve, reject });
      timer = setTimeout(() => this.stop(new Error('Codex timed out waiting for ' + method)), timeoutMs);
      this.send({ method, id, params });
    }).finally(() => clearTimeout(timer));
  }

  async initialize() {
    const result = await this.request('initialize', {
      clientInfo: { name: clientName, title: 'Codex Workflow Kit', version: '1.0' },
      capabilities: { experimentalApi: true, optOutNotificationMethods: [
        'item/agentMessage/delta', 'item/reasoning/textDelta', 'item/commandExecution/outputDelta',
      ] },
    });
    this.send({ method: 'initialized' });
    return result;
  }

  async close() {
    this.lifetime.abort();
    const { error } = await this.process.close(Boolean(this.failure));
    this.lines.close();
    if (error) throw error;
  }
}

async function withServer(options, action) {
  options.signal?.throwIfAborted();
  const server = new AppServer(options);
  const aborted = () => server.stop(options.signal.reason ?? new Error('Codex run aborted.'));
  options.signal?.addEventListener('abort', aborted, { once: true });
  const deadline = options.timeoutMs == null ? null : setTimeout(() => server.stop(new Error('Codex stage deadline exceeded.')), options.timeoutMs);
  try {
    return await Promise.race([
      server.initialize().then(info => action(server, info)),
      server.stopped.then(error => { throw error; }),
    ]);
  } finally {
    clearTimeout(deadline);
    options.signal?.removeEventListener('abort', aborted);
    if (server.failure && server.turn?.turnId) server.send({ id: server.nextId++, method: 'turn/interrupt', params: server.turn });
    await server.close();
  }
}

async function collectPages(server, method, params) {
  const result = [];
  const seen = new Set();
  let cursor;
  do {
    const page = await server.request(method, { ...params, cursor });
    result.push(...page.data);
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw new Error(method + ' repeated a pagination cursor.');
    seen.add(cursor);
  } while (cursor);
  return result;
}

export async function inspectCodex(options) {
  const command = options.command ?? nativeCommand();
  return withServer({ ...options, command }, async (server, info) => {
    const { config } = await server.request('config/read', { cwd: options.cwd });
    const hostId = process.env.CODEX_THREAD_ID;
    const [catalog, account, host] = await Promise.all([
      collectPages(server, 'model/list', { modelProvider: config.model_provider ?? undefined }),
      server.request('account/read', { refreshToken: false }),
      hostId && process.env.CODEX_KIT_CHILD !== '1'
        ? server.request('thread/read', { threadId: hostId, includeTurns: false }).catch(() => null)
        : null,
    ]);
    const models = catalog.map(item => ({
      id: item.model || item.id, efforts: item.supportedReasoningEfforts.map(option => option.reasoningEffort),
      defaultEffort: item.defaultReasoningEffort,
    }));
    const defaultModel = catalog.find(item => item.isDefault);
    const model = config.model || defaultModel?.model || defaultModel?.id || null;
    // Unloaded threads expose only the last persisted settings, which can predate this turn.
    const thread = host?.thread;
    const hostSettings = thread?.id === hostId && thread?.status?.type === 'active' &&
      thread.originator !== clientName && thread.model && thread.reasoningEffort
      ? { model: thread.model, effort: thread.reasoningEffort } : null;
    const cli = info.userAgent?.split(' ')[0] ?? null;
    return { model, effort: config.model_reasoning_effort || models.find(item => item.id === model)?.defaultEffort || null,
      models, hostSettings, cli, cliPath: command[0] === process.execPath && command[1] ? command[1] : command[0],
      cliVersion: cli?.split('/')[1] ?? null, accountType: account.account?.type ?? null,
      requiresOpenaiAuth: account.requiresOpenaiAuth, playwrightConfigured: Boolean(config.mcp_servers?.playwright && config.mcp_servers.playwright.enabled !== false) };
  });
}

function stageConfig(config, options) {
  const isolated = {
    'shell_environment_policy.set.CODEX_KIT_CHILD': '1',
    'features.default_mode_request_user_input': true,
    'features.multi_agent': false, 'features.multi_agent_v2': false,
  };
  if (options.effort) isolated.model_reasoning_effort = options.effort;
  if (options.writing) {
    isolated['sandbox_workspace_write.writable_roots'] = [];
    return isolated;
  }
  // A filesystem sandbox alone does not constrain an MCP server or installed app.
  for (const feature of ['plugins', 'apps', 'browser_use', 'computer_use', 'skill_mcp_dependency_install']) {
    isolated['features.' + feature] = false;
  }
  for (const name of Object.keys(config.mcp_servers ?? {})) {
    if (!/^[\w-]+$/.test(name)) throw new Error('Blocked: cannot isolate an MCP server with a nonstandard name.');
    isolated['mcp_servers.' + name + '.enabled'] = false;
  }
  return isolated;
}

function samePath(left, right) {
  if (!left || !right) return false;
  return path.relative(path.resolve(left), path.resolve(right)) === '';
}

async function startThread(server, options) {
  const { cwd, writing, model, threadId, approvalMode = 'inherit' } = options;
  if (!['auto', 'inherit'].includes(approvalMode)) throw new Error('Unknown Codex approval mode.');
  const { config } = await server.request('config/read', { cwd });
  if (writing && config.sandbox_mode === 'read-only') throw new Error('Blocked by configured read-only sandbox.');
  if (threadId) {
    if ([process.env.CODEX_THREAD_ID, process.env.CODEX_SESSION_ID].includes(threadId)) throw new Error('Refusing to resume the host thread.');
    const { thread } = await server.request('thread/read', { threadId, includeTurns: false });
    if (thread.id !== threadId || thread.originator !== clientName || !samePath(thread.cwd, cwd)) {
      throw new Error('Resume requires a dedicated Workflow Kit child thread from this workspace.');
    }
  }
  const params = { cwd, runtimeWorkspaceRoots: [path.resolve(cwd)], sandbox: writing ? 'workspace-write' : 'read-only', model,
    config: stageConfig(config, options), developerInstructions: 'Execute only the assigned Workflow Kit stage in this workspace. Never invoke Kit commands, launch another Codex, delegate to other agents, or change Kit state. Ask genuine questions via request_user_input. Report any unavailable required permission.' };
  if (!writing) params.approvalPolicy = 'never';
  else if (approvalMode === 'auto') params.approvalsReviewer = 'auto_review';
  const started = threadId
    ? await server.request('thread/resume', { ...params, threadId, excludeTurns: true })
    : await server.request('thread/start', params);
  const expectedSandbox = writing ? 'workspaceWrite' : 'readOnly';
  if (started.sandbox?.type !== expectedSandbox || !samePath(started.cwd, cwd)) {
    throw new Error('Blocked: Codex did not apply the requested workspace and ' + expectedSandbox + ' sandbox.');
  }
  // The platform's implicit temporary directories have separate flags. These lists
  // identify explicit roots; no stage needs an additional persistent write scope.
  const roots = [...(started.runtimeWorkspaceRoots ?? []), ...(started.sandbox.writableRoots ?? [])];
  if (roots.some(root => !path.isAbsolute(root) || !samePath(root, cwd))) {
    throw new Error('Blocked: Codex returned a workspace or writable root outside the requested project scope.');
  }
  if (!writing && started.approvalPolicy !== 'never') throw new Error('Blocked: read-only review could escalate outside its sandbox.');
  if (writing && approvalMode === 'auto' && !['auto_review', 'guardian_subagent'].includes(started.approvalsReviewer)) {
    throw new Error('Blocked: native automatic approval review was unavailable.');
  }
  if (!started.thread?.id || (threadId && started.thread.id !== threadId)) throw new Error('Codex returned an unexpected thread.');
  if (model && started.model !== model) throw new Error('Codex could not select the requested model: ' + model);
  if (options.effort && started.reasoningEffort !== options.effort) {
    throw new Error('Codex selected reasoning effort ' + started.reasoningEffort + ' instead of ' + options.effort + '.');
  }
  if (!writing) {
    const servers = await collectPages(server, 'mcpServerStatus/list', { threadId: started.thread.id, detail: 'toolsAndAuthOnly' });
    const active = servers.filter(server => server.runtimeStatus !== 'disabled' || Object.keys(server.tools ?? {}).length);
    if (active.length) throw new Error('Blocked: MCP servers remain active in read-only review: ' + active.map(s => s.name).join(', '));
  }
  return started;
}

// Write stages always start a dedicated, fresh thread. Read its journal without
// resuming it or issuing another turn, even if the first acknowledgement was lost.
export async function readChildTurn(options) {
  options = { ...options, cwd: realpathSync.native(options.cwd) };
  const { threadId, turnId, cwd } = options;
  if (!threadId || [process.env.CODEX_THREAD_ID, process.env.CODEX_SESSION_ID].includes(threadId)) {
    throw new Error('Recovery requires a dedicated child thread.');
  }
  return withServer(options, async server => {
    const { thread } = await server.request('thread/read', { threadId, includeTurns: true });
    if (thread?.id !== threadId || thread.originator !== clientName || !samePath(thread.cwd, cwd) ||
        !Array.isArray(thread.turns)) throw new Error('Cannot verify child thread history for this workspace.');
    if (!thread.turns.length) return { status: 'empty' };
    let turn;
    if (options.review) {
      const active = thread.turns.find(item => item.status === 'inProgress');
      if (active) return { turnId: active.id, status: active.status };
      turn = turnId ? thread.turns.find(item => item.id === turnId) : thread.turns.at(-1);
    } else if (thread.turns.length === 1) {
      [turn] = thread.turns;
    }
    if (!turn?.id || (turnId && turn.id !== turnId)) {
      throw new Error('Child thread history does not match the interrupted run.');
    }
    const text = turn.items?.filter(item => item.type === 'agentMessage' && item.phase !== 'commentary').at(-1)?.text;
    const observations = (turn.items ?? []).map(commandObservation).filter(item => item?.id &&
      (item.type === 'search' ? turn.status === 'completed' :
        item.exitCode !== null || ['completed', 'failed', 'declined'].includes(item.status)));
    return { turnId: turn.id, status: turn.status, text, ...(observations.length ? { observations } : {}) };
  });
}

export async function runCodex(options) {
  if (process.env.CODEX_KIT_CHILD === '1') throw new Error('Recursive Kit invocation from a child stage is blocked.');
  // Use the same physical project path for spawn, workspace roots and reply checks.
  options = { ...options, cwd: realpathSync.native(options.cwd) };
  return withServer(options, async server => {
    const started = await startThread(server, options);
    const threadId = started.thread.id;
    const details = { model: started.model, effort: started.reasoningEffort ?? options.effort,
      approvalPolicy: started.approvalPolicy, approvalsReviewer: started.approvalsReviewer };
    await options.onThread?.(threadId, details);
    let text;
    let complete;
    const finished = new Promise(resolve => { complete = resolve; });
    const early = [];
    let acknowledge;
    const acknowledged = new Promise(resolve => { acknowledge = resolve; });
    const progress = (kind, text) => options.onProgress?.({ kind, text });
    function event(method, p) {
      if (p.threadId !== threadId) return;
      const id = p.turnId ?? p.turn?.id;
      if (!server.turn) {
        if (['item/started', 'item/completed', 'item/autoApprovalReview/started', 'item/autoApprovalReview/completed', 'error', 'turn/completed'].includes(method)) early.push([method, p]);
        return;
      }
      if (id !== server.turn.turnId) return;
      if (method === 'item/completed' && options.onObservation) {
        const item = commandObservation(p.item);
        if (item) options.onObservation(item);
      }
      if (method === 'item/completed' && p.item?.type === 'agentMessage' && p.item.phase !== 'commentary') text = p.item.text;
      if (method === 'item/started') {
        if (p.item?.type === 'commandExecution') progress('command', 'Codex 正在执行命令。');
        if (p.item?.type === 'fileChange') progress('file-change', 'Codex 正在修改工作区文件。');
      }
      if (method === 'error' && p.willRetry) progress('retrying', 'Codex 正在重试连接。');
      if (method === 'item/autoApprovalReview/started') progress('approval', 'Codex 正在等待自动审批。');
      if (method === 'item/autoApprovalReview/completed') {
        if (p.review?.status === 'approved') progress('approved', '自动审批已通过。');
        else {
          progress('approval-blocked', '自动审批未通过。');
          server.stop(new Error('Blocked by automatic approval review: ' + (p.review?.rationale || p.review?.status || 'denied')));
        }
      }
      if (method === 'turn/completed') {
        options.onTurnCompleted?.({ turnId: id, status: p.turn.status });
        progress('turn-ended', 'Codex 回合已结束，正在收尾。');
        complete(p.turn);
      }
    }
    server.onEvent = event;
    const interactionId = (p, requestId) => JSON.stringify([p.turnId, p.itemId ?? null, requestId]);
    server.onWithdraw = (p, requestId) => {
      if (p.threadId === threadId && server.turn && p.turnId === server.turn.turnId) {
        options.onQuestionsWithdrawn?.(interactionId(p, requestId));
      }
    };
    server.onRequest = async (method, p, requestId, signal) => {
      if (method === 'item/tool/requestUserInput' && p.threadId === threadId && options.onQuestions) {
        if (!server.turn) await Promise.race([acknowledged, server.stopped]);
        signal.throwIfAborted();
        if (server.turn.turnId !== p.turnId) throw Error('Question belongs to another turn');
        progress('question', '正在等待用户回答 Codex 的问题。');
        const answers = await options.onQuestions(p.questions, signal, interactionId(p, requestId));
        signal.throwIfAborted();
        for (const q of p.questions) {
          if (!Array.isArray(answers?.[q.id]?.answers) || !answers[q.id].answers.length || !answers[q.id].answers.every(v => typeof v === 'string' && v.trim())) {
            throw new Error('Blocked: missing user answer for ' + q.id);
          }
        }
        return { answers };
      }
      progress('interaction-blocked', 'Codex 请求了当前连接无法处理的授权或交互。');
      throw new Error('Blocked: Codex requires host approval or interaction for ' + method + '.');
    };
    const params = { threadId, effort: options.effort,
      input: [{ type: 'text', text: options.prompt, text_elements: [] }], outputSchema: options.schema };
    server.lifetime.signal.throwIfAborted();
    // Synchronous durable journal hook. A crash after this point may have sent
    // the request even if no acknowledgement ever reaches the caller.
    options.onTurnSending?.();
    const { turn } = await server.request('turn/start', params);
    if (!turn?.id) throw new Error('Codex returned no active turn ID.');
    server.turn = { threadId, turnId: turn.id };
    options.onTurnAcknowledged?.(turn.id);
    acknowledge();
    for (const [method, params] of early) {
      server.lifetime.signal.throwIfAborted();
      event(method, params);
    }
    const final = await finished;
    if (final.status !== 'completed') throw new Error('Codex turn ' + final.status + ': ' + (final.error?.message || 'no result'));
    if (typeof text !== 'string' || !text.trim()) throw new Error('Codex completed the turn without a final answer.');
    return { text, threadId, model: details.model, effort: details.effort };
  });
}
