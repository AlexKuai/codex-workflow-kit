import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { checkHostScope, hostRecord, sameWorkspace, uuid7 } from './session-record.mjs';
import { createInterface } from 'node:readline';

import { commandObservation } from './command-evidence.mjs';
import { childGroup, watchChild } from './child-lifecycle.mjs';
import { approvalKind, daemonChannel, describeApproval, privateApprovalReason } from './native-approval.mjs';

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
  constructor({ cwd, command = nativeCommand(), onDiagnostic }, shared = false) {
    this.nextId = 1;
    this.pending = new Map();
    this.questions = new Map();
    this.lifetime = new AbortController();
    this.stopped = new Promise(resolve => { this.resolveStop = resolve; });
    this.child = spawn(command[0], [...command.slice(1), 'app-server', ...(shared ? ['proxy'] : [])], {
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
      if (shared && !this.failure) this.disconnected = true;
      this.stop(error ?? new Error('Codex app-server exited (' + (signal ?? code) + ').'));
    });
    const receive = line => {
      if (!line.trim()) return;
      try {
        const message = JSON.parse(line);
        if (!this.failure || (!message.method && this.pending.get(message.id)?.method === 'turn/interrupt')) this.dispatch(message);
      } catch (error) { this.stop(error); }
    };
    if (shared) this.channel = daemonChannel(this.child, receive, error => {
      if (!this.failure) this.disconnected = true;
      this.stop(error);
    });
    else {
      this.lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
      this.lines.on('line', receive);
    }
  }

  send(message) {
    if (this.channel) return this.channel.send(message);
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
      // A shared daemon may also serve a native client. Leave unrelated
      // requests untouched, including requests from before our thread starts.
      if (this.channel && (!this.threadId || params.threadId !== this.threadId)) return;
      const question = method === 'item/tool/requestUserInput' || approvalKind(method, params) ? new AbortController() : null;
      if (question) {
        const prior = this.questions.get(id);
        if (prior && approvalKind(method, params) && prior.method === method && JSON.stringify(prior.params) === JSON.stringify(params)) return;
        if (prior) throw Error('Conflicting active Codex request ID.');
        this.questions.set(id, { params, question, method });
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
        this.onWithdraw?.(entry.params, params.requestId, entry.method);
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
    const interrupting = method === 'turn/interrupt';
    if (this.failure && !interrupting) return Promise.reject(this.failure);
    const id = this.nextId++;
    let timer;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { method, threadId: params?.threadId, resolve, reject });
      if (timeoutMs !== null) timer = setTimeout(() => {
        const error = new Error('Codex timed out waiting for ' + method);
        if (interrupting) {
          this.pending.delete(id);
          reject(error);
        } else this.stop(error);
      }, timeoutMs);
      this.send({ method, id, params });
    }).finally(() => clearTimeout(timer));
  }

  async initialize() {
    if (this.channel) await this.channel.ready;
    const result = await this.request('initialize', {
      clientInfo: { name: clientName, title: 'Codex Workflow Kit', version: '1.0' },
      capabilities: { experimentalApi: true, ...(this.channel ? { requiredHumanApproval: true } : {}), optOutNotificationMethods: [
        'item/agentMessage/delta', 'item/reasoning/textDelta', 'item/commandExecution/outputDelta',
      ] },
    }, this.channel ? 5000 : 60_000);
    this.send({ method: 'initialized' });
    return result;
  }

  async close() {
    this.lifetime.abort();
    this.channel?.close();
    const { error } = await this.process.close(Boolean(this.failure));
    this.lines?.close();
    if (error) throw error;
  }
}

function detachedNativeTurn(server, options) {
  if (!server.channel || !server.threadId || !(options.writing || options.browserReview)) return false;
  if (options.signal?.aborted) return options.signal.reason?.code === 'KIT_HOST_DETACHED';
  return server.disconnected === true;
}

async function withServer(options, action) {
  options.signal?.throwIfAborted();
  if (options.browserReview && (options.writing || (options.approvalHost && options.approvalHost !== 'native-daemon'))) {
    throw approvalBlocked('Browser review requires a read-only child on its original native Codex daemon.');
  }
  const requireDaemon = options.browserReview || options.approvalHost === 'native-daemon';
  let server = new AppServer(options, requireDaemon || (options.approvalHost == null && Boolean(options.writing)));
  const aborted = () => server.stop(options.signal.reason ?? new Error('Codex run aborted.'));
  options.signal?.addEventListener('abort', aborted, { once: true });
  let expired = false;
  const deadline = options.timeoutMs == null ? null : setTimeout(() => {
    expired = true;
    server.stop(new Error('Codex stage deadline exceeded.'));
  }, options.timeoutMs);
  try {
    const guarded = promise => Promise.race([promise, server.stopped.then(error => { throw error; })]);
    let info;
    try {
      info = await guarded(server.initialize());
    } catch (error) {
      if (!server.channel || options.signal?.aborted || expired) throw error;
      if (requireDaemon) throw approvalBlocked('Cannot reach the original native Codex daemon to verify this child.');
      // Initialization has sent no thread or turn request. Never switch
      // transports after work has started or approval has been requested.
      await server.close();
      options.signal?.throwIfAborted();
      if (expired) throw new Error('Codex stage deadline exceeded.');
      server = new AppServer(options);
      info = await guarded(server.initialize());
    }
    return await guarded(action(server, info));
  } catch (error) {
    // A journal or observer callback can fail after turn/start. The shared
    // daemon outlives this client, so use the same interrupt path as for I/O.
    server.stop(error);
    throw error;
  } finally {
    clearTimeout(deadline);
    options.signal?.removeEventListener('abort', aborted);
    if (server.failure && server.turn?.turnId && !server.turnEnded && !detachedNativeTurn(server, options)) {
      if (server.channel) {
        try { await server.request('turn/interrupt', server.turn, 2000); }
        catch {
          options.onDiagnostic?.({ kind: 'interrupt-unconfirmed', text: '原生 Codex 未确认中断，请核对该子线程的运行记录。' });
        }
      } else server.send({ id: server.nextId++, method: 'turn/interrupt', params: server.turn });
    }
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
    let hostSettings = thread?.id === hostId && thread?.status?.type === 'active' &&
      thread.originator !== clientName && thread.threadSource !== clientName && thread.model && thread.reasoningEffort
      ? { model: thread.model, effort: thread.reasoningEffort } : null;
    if (!hostSettings && thread?.id === hostId && thread.originator !== clientName && thread.threadSource !== clientName &&
        sameWorkspace(thread.cwd, options.cwd)) {
      const record = await hostRecord(thread.path);
      if (record?.context.model && record.context.effort && record.meta.originator !== clientName &&
          sameWorkspace(record.context.cwd, options.cwd) &&
          (!process.env.CODEX_SESSION_ID || !record.meta.session_id || record.meta.session_id === process.env.CODEX_SESSION_ID)) {
        hostSettings = { model: record.context.model, effort: record.context.effort };
      }
    }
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
    if (!options.browserReview || name !== 'playwright') isolated['mcp_servers.' + name + '.enabled'] = false;
  }
  if (options.browserReview && (!config.mcp_servers?.playwright || config.mcp_servers.playwright.enabled === false)) {
    throw approvalBlocked('The configured Playwright MCP server is unavailable or disabled.');
  }
  if (options.browserReview) {
    const { command, args = [] } = config.mcp_servers.playwright;
    // The official bare npx launcher shares its default persistent Chrome profile.
    // Give this child a temporary profile; preserve custom endpoints and launcher settings.
    if (typeof command === 'string' && /^npx(?:\.cmd)?$/iu.test(path.basename(command)) &&
        Array.isArray(args) && args.length > 0 && args.slice(0, -1).every(a => ['-y', '--yes'].includes(a)) &&
        /^@playwright\/mcp(?:@[\w.-]+)?$/u.test(args.at(-1))) {
      const overrides = [...args, '--isolated'];
      const launcher = config.mcp_servers.playwright;
      if (options.browserOutputDir && !launcher.env?.PLAYWRIGHT_MCP_OUTPUT_DIR &&
          !launcher.env_vars?.includes('PLAYWRIGHT_MCP_OUTPUT_DIR') && !process.env.PLAYWRIGHT_MCP_OUTPUT_DIR) {
        overrides.push('--output-dir', options.browserOutputDir);
      }
      isolated['mcp_servers.playwright.args'] = overrides;
    }
  }
  return isolated;
}

function samePath(left, right) {
  if (!left || !right) return false;
  return path.relative(path.resolve(left), path.resolve(right)) === '';
}

function approvalBlocked(message) {
  return Object.assign(new Error(message), { code: 'KIT_APPROVAL_BLOCKED' });
}

function reviewer(value) {
  if (value === 'guardian_subagent') return 'auto_review';
  return ['auto_review', 'user'].includes(value) ? value : null;
}

function approvalPolicy(value) {
  if (['never', 'on-request', 'untrusted'].includes(value)) return value;
  const rule = value?.granular;
  if (!rule || Object.keys(value).length !== 1) return null;
  const required = ['mcp_elicitations', 'rules', 'sandbox_approval'];
  const optional = ['request_permissions', 'skill_approval'];
  if (!required.every(key => typeof rule[key] === 'boolean') ||
      !Object.entries(rule).every(([key, flag]) => [...required, ...optional].includes(key) && typeof flag === 'boolean')) return null;
  return { granular: { ...rule, request_permissions: rule.request_permissions ?? false, skill_approval: rule.skill_approval ?? false } };
}

async function activeHostContext(server, cwd, writing, requireReadScope) {
  const id = process.env.CODEX_THREAD_ID;
  if (!uuid7.test(id ?? '')) throw approvalBlocked('Cannot verify the active host thread for approval inheritance.');
  const host = await server.request('thread/read', { threadId: id, includeTurns: false }).catch(() => {
    throw approvalBlocked('Unable to read the active host thread for approval inheritance.');
  });
  const thread = host?.thread;
  if (thread?.id !== id || thread.originator === clientName || thread.threadSource === clientName || !sameWorkspace(thread.cwd, cwd)) {
    throw approvalBlocked('The host thread identity or workspace does not match the requested child stage.');
  }
  const record = await hostRecord(thread?.path);
  const context = record?.context;
  if (!context || record.meta.originator === clientName || !sameWorkspace(context.cwd, cwd) ||
      (process.env.CODEX_SESSION_ID && record.meta.session_id && record.meta.session_id !== process.env.CODEX_SESSION_ID)) {
    throw approvalBlocked('Cannot verify the active host turn and workspace for approval inheritance.');
  }
  if (!(writing ? ['danger-full-access', 'workspace-write'] : ['danger-full-access', 'workspace-write', 'read-only']).includes(context.sandbox_policy?.type)) {
    throw approvalBlocked('Blocked by the active host sandbox: insufficient access for the requested stage.');
  }
  if (requireReadScope || context.file_system_sandbox_policy != null) {
    try { checkHostScope(record, cwd, writing); }
    catch { throw approvalBlocked('The active host filesystem policy does not grant reproducible workspace access.'); }
  }
  return context;
}

function matchHostSettings(context, options) {
  if ((context.model && context.model !== options.model) || (context.effort && context.effort !== options.effort)) {
    throw Error('当前主会话的模型或思考强度已变化，请用 $kit-model 核对后重新派发。');
  }
}

async function hostApprovals(server, options, mode) {
  const { cwd, writing, preflightReview } = options;
  const context = await activeHostContext(server, cwd, writing, !!preflightReview);
  matchHostSettings(context, options);
  const policy = approvalPolicy(context.approval_policy);
  const route = reviewer(context.approvals_reviewer);
  if (!policy || !route || (mode === 'auto' && route !== 'auto_review')) {
    throw approvalBlocked('The active host turn does not confirm the requested approval policy and reviewer.');
  }
  // A browser can need native confirmation. Shell and filesystem escalations must
  // remain unavailable throughout a read-only review, including automatic reviews.
  const effective = writing || policy === 'never' ? policy : { granular: {
    mcp_elicitations: policy.granular?.mcp_elicitations ?? true, rules: false, sandbox_approval: false,
    request_permissions: false, skill_approval: false,
  } };
  return { approvalPolicy: effective, approvalsReviewer: route };
}

// A standalone RPC has no parent turn or approval flow. Verify the active
// host separately, then narrow its filesystem rights for every invocation.
export async function withVerificationSandbox(root, cwd, sourceProbe, copyProbe, work, { timeoutMs, signal } = {}) {
  return withServer({ cwd, timeoutMs, signal }, async (server, info) => {
    const context = await activeHostContext(server, root, true, true);
    const { config } = await server.request('config/read', { cwd: root });
    if (config.sandbox_mode === 'read-only') throw Error('Configured sandbox is read-only.');
    const entries = context.file_system_sandbox_policy?.entries ?? [];
    const parent = path.dirname(path.dirname(cwd));
    const writableTemp = entries.some(e => e.access === 'write' && (
      (e.path?.type === 'path' && sameWorkspace(e.path.path, parent)) ||
      (e.path?.type === 'special' && (e.path.value?.kind === 'tmpdir' ||
        (e.path.value?.kind === 'slash_tmp' && sameWorkspace(parent, '/tmp'))))));
    if (context.sandbox_policy.type !== 'danger-full-access' && !writableTemp) throw Error('Host does not grant writing the temporary copy.');
    const sandboxPolicy = { type: 'workspaceWrite', writableRoots: [cwd], networkAccess: false,
      excludeTmpdirEnvVar: true, excludeSlashTmp: true };
    const execute = command => server.request('command/exec', { command, cwd, sandboxPolicy,
      env: { NODE_OPTIONS: null, NODE_PATH: null, TMPDIR: cwd, TEMP: cwd, TMP: cwd, CODEX_KIT_CHILD: '1' },
      ...(timeoutMs == null ? { disableTimeout: true } : { timeoutMs }) }, timeoutMs ?? null);
    const proof = await execute([process.execPath, '-e', [
      "const fs=require('node:fs');",
      "fs.closeSync(fs.openSync(process.argv[1],'r+'));",
      "fs.closeSync(fs.openSync(process.argv[2],'r'));",
      "try { fs.closeSync(fs.openSync(process.argv[2],'r+')); process.exit(2); }",
      "catch(e) { if (!['EACCES','EPERM','EROFS'].includes(e.code)) throw e; }",
      "process.stdout.write('copy-writable/source-read-only');",
    ].join('\n'), copyProbe, sourceProbe]);
    if (proof.exitCode !== 0 || proof.stdout !== 'copy-writable/source-read-only') throw Error('Native sandbox did not demonstrate a writable copy and read-only source.');
    async function checkNodeTestChildren() {
      const result = await execute([process.execPath, '-e', [
        "const r=require('node:child_process').spawnSync(process.execPath,['-e','process.stdout.write(\"ok\")'],{encoding:'utf8'});",
        "if(r.error||r.status!==0||r.stdout!=='ok'){process.stderr.write(String(r.error?.code??r.status));process.exit(1)}",
      ].join('\n')]);
      if (result.exitCode !== 0 || result.stderr) {
        const error = Error('Node test runner child process unavailable in this sandbox: ' + (result.stderr || result.exitCode));
        if (/^(EPERM|EACCES)$/.test(result.stderr?.trim())) error.code = 'KIT_NODE_SPAWN_DENIED';
        throw error;
      }
    }
    return work(execute, info.userAgent ?? 'Codex app-server', checkNodeTestChildren);
  });
}

async function startThread(server, options) {
  const { cwd, writing, model, priorWriter, approvalMode = 'inherit' } = options;
  let threadId = options.threadId;
  if (!['auto', 'inherit'].includes(approvalMode)) throw approvalBlocked('Unknown Codex approval mode.');
  const { config } = await server.request('config/read', { cwd });
  if (writing && config.sandbox_mode === 'read-only') throw approvalBlocked('Blocked by configured read-only sandbox.');
  if (threadId) {
    if ([process.env.CODEX_THREAD_ID, process.env.CODEX_SESSION_ID].includes(threadId)) throw new Error('Refusing to resume the host thread.');
    const { thread } = await server.request('thread/read', { threadId, includeTurns: false });
    if (thread.id !== threadId || (server.channel ? thread.threadSource : thread.originator) !== clientName || !samePath(thread.cwd, cwd)) {
      throw new Error('Resume requires a dedicated Workflow Kit child thread from this workspace.');
    }
  }
  const params = { cwd, runtimeWorkspaceRoots: [path.resolve(cwd)], sandbox: writing ? 'workspace-write' : 'read-only', model,
    config: stageConfig(config, options), developerInstructions: 'Execute only the assigned Workflow Kit stage in this workspace. Never invoke Kit commands, launch another Codex, delegate to other agents, or change Kit state. Ask genuine questions via request_user_input. Report any unavailable required permission.' };
  if (options.browserReview) params.developerInstructions += ' Use Playwright MCP for browser evidence. If an operation is declined or unavailable, record the block, continue only other permitted checks, and return an incomplete review. Never retry a denied operation.';
  const inheritApproval = writing || options.browserReview;
  if (inheritApproval) Object.assign(params, await hostApprovals(server, options, approvalMode));
  else {
    if (options.preflightReview || options.authorStage) matchHostSettings(await activeHostContext(server, cwd, false, true), options);
    params.approvalPolicy = 'never';
  }
  let previousWriterTurnId;
  if (!threadId && priorWriter && ![process.env.CODEX_THREAD_ID, process.env.CODEX_SESSION_ID].includes(priorWriter.threadId) &&
      priorWriter.approvalHost === (server.channel ? 'native-daemon' : 'private-stdio') &&
      isDeepStrictEqual(approvalPolicy(priorWriter.approvalPolicy), params.approvalPolicy) &&
      (!inheritApproval || reviewer(priorWriter.approvalsReviewer) === params.approvalsReviewer)) {
    // Only the archived author of this delivery is eligible. Check the last
    // native turn before attaching and record the predecessor for recovery.
    const reply = await server.request('thread/read', { threadId: priorWriter.threadId, includeTurns: true })
      .catch(error => { if (error.code !== 'THREAD_NOT_FOUND') throw error; });
    const thread = reply?.thread;
    if (thread && thread.id === priorWriter.threadId && samePath(thread.cwd, cwd) &&
        (server.channel ? thread.threadSource : thread.originator) === clientName) {
      if (thread.turns?.some(turn => turn.status === 'inProgress')) throw Error('原写入线程仍有活动回合，请先核对。');
      const last = thread.turns?.at(-1);
      if (last?.id === priorWriter.turnId && last.status === 'completed') {
        threadId = thread.id;
        previousWriterTurnId = last.id;
      }
    }
  }
  // Shared threads retain the daemon's originator, so persist our own source on creation.
  if (server.channel && !threadId) params.threadSource = clientName;
  const started = threadId
    ? await server.request('thread/resume', { ...params, threadId, excludeTurns: true })
    : await server.request('thread/start', params);
  const expectedSandbox = writing ? 'workspaceWrite' : 'readOnly';
  const sandboxError = writing ? approvalBlocked : Error;
  if (started.sandbox?.type !== expectedSandbox || !samePath(started.cwd, cwd)) {
    throw sandboxError('Blocked: Codex did not apply the requested workspace and ' + expectedSandbox + ' sandbox.');
  }
  // The platform's implicit temporary directories have separate flags. These lists
  // identify explicit roots; no stage needs an additional persistent write scope.
  const roots = [...(started.runtimeWorkspaceRoots ?? []), ...(started.sandbox.writableRoots ?? [])];
  if (roots.some(root => !path.isAbsolute(root) || !samePath(root, cwd))) {
    throw sandboxError('Blocked: Codex returned a workspace or writable root outside the requested project scope.');
  }
  if (!inheritApproval && started.approvalPolicy !== 'never') throw new Error('Blocked: read-only review could escalate outside its sandbox.');
  if (inheritApproval && (reviewer(started.approvalsReviewer) !== params.approvalsReviewer ||
      !isDeepStrictEqual(approvalPolicy(started.approvalPolicy), params.approvalPolicy))) {
    throw approvalBlocked('Codex did not apply the required child approval policy and host reviewer.');
  }
  if (!started.thread?.id || (threadId && started.thread.id !== threadId) ||
      [process.env.CODEX_THREAD_ID, process.env.CODEX_SESSION_ID].includes(started.thread.id) ||
      (server.channel && started.thread.threadSource !== clientName)) throw new Error('Codex returned an unexpected thread identity or source.');
  if (model && started.model !== model) throw new Error('Codex could not select the requested model: ' + model);
  if (options.effort && started.reasoningEffort !== options.effort) {
    throw new Error('Codex selected reasoning effort ' + started.reasoningEffort + ' instead of ' + options.effort + '.');
  }
  if (!writing) {
    const servers = await collectPages(server, 'mcpServerStatus/list', { threadId: started.thread.id, detail: 'toolsAndAuthOnly' });
    const active = servers.filter(server => server.runtimeStatus !== 'disabled' || Object.keys(server.tools ?? {}).length);
    const unexpected = active.filter(s => !options.browserReview || s.name !== 'playwright');
    if (unexpected.length) throw new Error('Blocked: MCP servers remain active in read-only review: ' + unexpected.map(s => s.name).join(', '));
    // Current daemons can advertise a cached tool catalog before starting the server on first use.
    // The catalog permits dispatch. Only a completed call supplies browser evidence.
    if (options.browserReview && !(active.length === 1 && ['connected', 'notStarted', 'starting'].includes(active[0].runtimeStatus) &&
        Object.keys(active[0].tools ?? {}).some(name => name.startsWith('browser_')))) {
      const status = active[0]?.runtimeStatus ?? 'unavailable';
      throw approvalBlocked('The child has no available Playwright MCP browser tools (' + status + ', ' + Object.keys(active[0]?.tools ?? {}).length + ' advertised).');
    }
  }
  return { ...started, previousWriterTurnId };
}

function observedItem(item, browserReview) {
  if (browserReview && item?.type === 'mcpToolCall' && item.server === 'playwright' &&
      typeof item.id === 'string' && item.id && /^browser_[a-z0-9_]+$/u.test(item.tool) &&
      ['completed', 'failed'].includes(item.status)) {
    return { type: 'playwright', id: item.id, tool: item.tool, status: item.error ? 'failed' : item.status };
  }
  return commandObservation(item);
}

// Read the journal without issuing a turn. A fix on a reused writer must be
// distinguishable from that thread's previous, already delivered response.
export async function readChildTurn(options) {
  options = { ...options, cwd: realpathSync.native(options.cwd) };
  const { threadId, turnId, cwd } = options;
  if (!threadId || [process.env.CODEX_THREAD_ID, process.env.CODEX_SESSION_ID].includes(threadId)) {
    throw new Error('Recovery requires a dedicated child thread.');
  }
  return withServer(options, async server => {
    const { thread } = await server.request('thread/read', { threadId, includeTurns: true });
    const source = server.channel ? thread?.threadSource : thread?.originator;
    if (thread?.id !== threadId || source !== clientName || !samePath(thread.cwd, cwd) ||
        !Array.isArray(thread.turns)) throw new Error('Cannot verify child thread history for this workspace.');
    if (!thread.turns.length) return { status: 'empty' };
    let turn;
    const issuedByWriter = item => options.writerRunId && item.items?.some(message =>
      message.type === 'userMessage' && message.content?.some(part => part.type === 'text' &&
        part.text?.startsWith('Workflow Kit writer run ' + options.writerRunId + '\n\n')));
    if (options.review) {
      const active = thread.turns.find(item => item.status === 'inProgress');
      if (active) return { turnId: active.id, status: active.status };
      turn = turnId ? thread.turns.find(item => item.id === turnId) : thread.turns.at(-1);
    } else if (options.previousTurnId) {
      const prior = thread.turns.findIndex(item => item.id === options.previousTurnId);
      if (prior < 0) throw Error('Cannot verify the previous writer turn.');
      const later = thread.turns.slice(prior + 1);
      if (!later.length) return { status: 'empty' };
      const matches = later.filter(turnId ? item => item.id === turnId : issuedByWriter);
      if (matches.length === 1) [turn] = matches;
      if (!turn && later.some(item => item.status === 'inProgress')) return { status: 'inProgress' };
    } else if (thread.turns.length === 1) {
      [turn] = thread.turns;
    } else if (turnId) {
      // An archived implementation may be read after its thread hosted fixes.
      turn = thread.turns.find(item => item.id === turnId && issuedByWriter(item));
    }
    if (!turn?.id || (turnId && turn.id !== turnId)) {
      throw new Error('Child thread history does not match the interrupted run.');
    }
    const text = turn.items?.filter(item => item.type === 'agentMessage' && item.phase !== 'commentary').at(-1)?.text;
    const observations = (turn.items ?? []).map(item => observedItem(item, options.browserReview)).filter(item => item?.id &&
      (item.type === 'search' ? turn.status === 'completed' :
        item.exitCode !== null || ['completed', 'failed', 'declined'].includes(item.status)));
    return { turnId: turn.id, status: turn.status, text,
      ...(options.previousTurnId && !turnId && { writerRunId: options.writerRunId }),
      ...(observations.length ? { observations } : {}) };
  });
}

export async function runCodex(options) {
  if (process.env.CODEX_KIT_CHILD === '1') throw new Error('Recursive Kit invocation from a child stage is blocked.');
  // Use the same physical project path for spawn, workspace roots and reply checks.
  options = { ...options, cwd: realpathSync.native(options.cwd) };
  return withServer(options, async server => {
    const started = await startThread(server, options);
    if (options.preflightReview) {
      options.prompt = await options.preflightReview(command => server.request('command/exec', {
        command, cwd: started.cwd, sandboxPolicy: started.sandbox, timeoutMs: 15_000,
      }), started.cwd);
    }
    const threadId = started.thread.id;
    server.threadId = threadId;
    const details = { model: started.model, effort: started.reasoningEffort ?? options.effort,
      approvalHost: server.channel ? 'native-daemon' : 'private-stdio',
      approvalPolicy: started.approvalPolicy, approvalsReviewer: started.approvalsReviewer,
      ...(started.previousWriterTurnId && { previousWriterTurnId: started.previousWriterTurnId }) };
    await options.onThread?.(threadId, details);
    let text;
    let complete;
    const finished = new Promise(resolve => { complete = resolve; });
    const early = [];
    let acknowledge;
    const acknowledged = new Promise(resolve => { acknowledge = resolve; });
    const progress = (kind, text) => options.onProgress?.({ kind, text });
    const approvals = new Map();
    const files = new Map();
    const browserCalls = new Map();
    const mcpApprovalAllowed = started.approvalPolicy?.granular?.mcp_elicitations === true;
    const approvalEvent = (entry, status, reason) => {
      if (entry.status === status) return;
      entry.status = status;
      options.onApproval?.({ requestId: entry.key, kind: entry.kind, scope: entry.scope, status, reason,
        ...(options.browserReview && entry.itemId && { itemId: entry.itemId }) });
    };
    function event(method, p) {
      if (p.threadId !== threadId) return;
      const id = p.turnId ?? p.turn?.id;
      if (!server.turn) {
        if (['item/started', 'item/completed', 'item/autoApprovalReview/started', 'item/autoApprovalReview/completed', 'error', 'turn/completed'].includes(method)) early.push([method, p]);
        return;
      }
      if (id !== server.turn.turnId) return;
      if (method === 'item/started' && p.item?.type === 'fileChange') {
        files.set(p.item.id, { type: p.item.type, count: p.item.changes?.length });
      }
      if (options.browserReview && method === 'item/started' && p.item?.type === 'mcpToolCall' && p.item.server === 'playwright') {
        browserCalls.set(p.item.id, { tool: p.item.tool, args: p.item.arguments });
      }
      if (method === 'item/completed') {
        const observed = observedItem(p.item, options.browserReview);
        if (observed) options.onObservation?.(observed);
        browserCalls.delete(p.item?.id);
        files.delete(p.item?.id);
        for (const entry of approvals.values()) {
          if (!entry.itemId || entry.itemId !== p.item?.id || !['pending', 'resolved'].includes(entry.status)) continue;
          if (p.item?.status === 'declined' || (entry.kind === 'playwright' && p.item?.status === 'failed')) {
            const declined = p.item.status === 'declined';
            approvalEvent(entry, declined ? 'denied' : 'unsupported', declined ? 'Native Codex reported that this operation was declined.' : 'The Playwright operation failed after native approval.');
            if (!options.browserReview) {
              server.stop(approvalBlocked('Blocked: native Codex approval was denied.'));
              return;
            }
            continue;
          }
          if (p.item?.status === 'completed') approvalEvent(entry, 'approved', 'Native Codex completed this operation.');
        }
      }
      if (method === 'item/completed' && p.item?.type === 'agentMessage') {
        if (p.item.phase !== 'commentary') text = p.item.text;
        else if (options.resultReview && typeof p.item.text === 'string' && p.item.text.trim()) {
          progress('review-checkpoint', p.item.text.trim().slice(0, 500));
        }
      }
      if (method === 'item/started') {
        if (p.item?.type === 'commandExecution') progress('command', 'Codex 正在执行命令。');
        if (p.item?.type === 'fileChange') progress('file-change', 'Codex 正在修改工作区文件。');
      }
      if (method === 'error' && p.willRetry) progress('retrying', 'Codex 正在重试连接。');
      if (method === 'item/autoApprovalReview/started' || method === 'item/autoApprovalReview/completed') {
        const approval = { requestId: createHash('sha256').update(JSON.stringify([threadId, id, p.reviewId])).digest('hex'),
          kind: 'auto-review', ...(options.browserReview && typeof p.targetItemId === 'string' && { itemId: p.targetItemId }) };
        if (method === 'item/autoApprovalReview/started') {
          progress('approval', 'Codex 正在等待自动审批。');
          if (options.browserReview) options.onApproval?.({ ...approval, status: 'pending', reason: 'Native Codex is reviewing this operation.' });
        } else if (p.review?.status === 'approved') {
          progress('approved', '自动审批已通过。');
          if (options.browserReview) options.onApproval?.({ ...approval, status: 'approved', reason: 'Native Codex approved this operation.' });
        } else {
          progress('approval-blocked', '自动审批未通过。');
          const reason = String(p.review?.rationale || p.review?.status || 'denied').slice(0, 500);
          options.onApproval?.({ ...approval, status: p.review?.status === 'denied' ? 'denied' : 'unsupported', reason });
          if (!options.browserReview) server.stop(approvalBlocked('Blocked by automatic approval review: ' + reason));
        }
      }
      if (method === 'turn/completed') {
        server.turnEnded = true;
        for (const entry of approvals.values()) {
          if (entry.status === 'pending') approvalEvent(entry, 'withdrawn', 'The turn ended with this request pending.');
          if (entry.kind === 'playwright' && entry.status === 'resolved') {
            approvalEvent(entry, 'unsupported', 'The native request cleared without a verified browser operation.');
          }
        }
        options.onTurnCompleted?.({ turnId: id, status: p.turn.status });
        progress('turn-ended', 'Codex 回合已结束，正在收尾。');
        complete(p.turn);
      }
    }
    server.onEvent = event;
    const interactionId = (p, requestId) => JSON.stringify([p.turnId, p.itemId ?? null, requestId]);
    server.onWithdraw = (p, requestId, method) => {
      if (p.threadId === threadId && server.turn && p.turnId === server.turn.turnId) {
        if (approvalKind(method, p)) {
          const entry = approvals.get(requestId);
          if (entry?.status === 'pending') approvalEvent(entry, 'resolved', 'Native Codex cleared this request.');
        } else options.onQuestionsWithdrawn?.(interactionId(p, requestId));
      }
    };
    server.onRequest = async (method, p, requestId, signal) => {
      const kind = approvalKind(method, p);
      if (kind || /requestApproval$/u.test(method)) {
        if (p.threadId !== threadId) throw Error('Approval belongs to another thread.');
        if (!server.turn) await Promise.race([acknowledged, server.stopped]);
        signal.throwIfAborted();
        if (!server.turn || p.turnId !== server.turn.turnId) throw Error('Approval belongs to another turn.');
        const key = createHash('sha256').update(JSON.stringify([threadId, p.turnId, p.itemId, requestId])).digest('hex');
        const browserRequest = options.browserReview && mcpApprovalAllowed && kind === 'playwright' && (p.serverName === 'playwright' ||
          (method === 'item/tool/requestUserInput' && browserCalls.has(p.itemId)));
        const scope = browserRequest ? 'Playwright MCP in the review thread' : kind && describeApproval(kind, p, options.cwd, files.get(p.itemId));
        // Native form elicitations can omit itemId. Match only an unambiguous
        // in-flight tool name and arguments from Codex's tool approval metadata.
        let itemId = p.itemId;
        if (browserRequest && !itemId && p._meta?.codex_approval_kind === 'mcp_tool_call') {
          const matches = [...browserCalls].filter(([, call]) => call.tool === p._meta.tool_name &&
            isDeepStrictEqual(call.args, p._meta.tool_params));
          if (matches.length === 1) itemId = matches[0][0];
        }
        const entry = { key, kind: kind ?? 'unsupported', scope, itemId };
        if (approvals.has(requestId)) throw Error('Reused native approval request ID.');
        approvals.set(requestId, entry);
        if (!(options.writing || browserRequest) || !server.channel || !scope) {
          const reason = !server.channel ? privateApprovalReason : 'Unsupported approval scope for this child operation.';
          approvalEvent(entry, 'unsupported', reason);
          throw approvalBlocked('Blocked: ' + reason);
        }
        approvalEvent(entry, 'pending', 'Open the child thread in your native Codex client and choose a one-time decision.');
        // The human's native client sends the decision directly. A resolved
        // notification may also mean cancellation, so never turn it into a grant.
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
        if (entry.status === 'pending' && !detachedNativeTurn(server, options)) approvalEvent(entry, 'withdrawn', 'The native approval connection ended.');
        signal.throwIfAborted();
      }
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
