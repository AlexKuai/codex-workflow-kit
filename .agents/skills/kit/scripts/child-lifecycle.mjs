import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

// POSIX children in their own process group can be stopped with their descendants.
// Windows uses the OS process tree while the original CLI is still alive.
export const childGroup = { detached: process.platform !== 'win32' };

function forceStop(child, tree) {
  if (tree && process.platform === 'win32') {
    const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    const result = spawnSync(taskkill, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 3000 });
    if (result.status === 0) return;
  } else if (tree) {
    try { process.kill(-child.pid, 'SIGKILL'); return; }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
  }
  child.kill('SIGKILL');
}

// A Codex process can exit while a dev server or MCP process still holds its pipes.
// Let buffered records arrive first. Only dispose our handles once the drain expires.
export function watchChild(child, { onDiagnostic } = {}) {
  let settle, exit, drain, terminate, abandon, settled = false;
  const ended = new Promise(resolve => { settle = resolve; });

  function finish(result) {
    if (settled) return;
    settled = true;
    clearInterval(drain);
    clearTimeout(terminate);
    clearTimeout(abandon);
    settle(result);
  }

  function releasePipes() {
    for (const stream of child.stdio) stream?.destroy();
  }

  child.once('exit', (code, signal) => {
    if (settled) return;
    exit = { code, signal };
    clearTimeout(terminate);
    clearTimeout(abandon);
    // Count event loop opportunities so suspension does not consume the drain window.
    let ticks = 0;
    drain = setInterval(() => {
      if (++ticks < 20) return;
      releasePipes();
      try {
        onDiagnostic?.({ kind: 'stdio-open-after-exit', text: 'Codex 已退出，标准流在等待结束时仍未关闭。已释放本次连接。' });
        finish(exit);
      } catch (error) {
        finish({ ...exit, error });
      }
    }, 100);
  });
  child.on('error', error => {
    // A spawn failure has no process to stop. A later kill error still needs
    // the bounded fallback below to release our handles.
    if (!child.pid) finish({ error });
  });
  child.once('close', (code, signal) => finish({ code, signal }));

  async function close(tree = false) {
    if (!settled && !exit && !terminate) {
      if (child.stdin?.writable) child.stdin.end();
      terminate = setTimeout(() => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        try { forceStop(child, tree); }
        catch (error) { releasePipes(); child.unref(); finish({ error }); return; }
        abandon = setTimeout(() => {
          releasePipes();
          child.unref();
          finish({ error: new Error('Unable to verify that the Codex child exited after shutdown.') });
        }, 1500);
      }, 1500);
    }
    return ended;
  }
  return { ended, close };
}
