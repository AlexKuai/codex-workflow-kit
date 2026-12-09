import { fileURLToPath } from 'node:url';
import { sameWorkspace } from './session-record.mjs';

export function sameCommandWorkspace(cwd, root) {
  try { return sameWorkspace(typeof cwd === 'string' && cwd.startsWith('file:') ? fileURLToPath(cwd) : cwd, root); }
  catch { return false; }
}

// A native argv preserves argument boundaries. Shell receipts can also wrap a
// single command. Recognize only literal words with unambiguous boundaries.
const psKeyword = /^(begin|break|catch|class|clean|continue|data|define|do|dynamicparam|else|elseif|end|enum|exit|filter|finally|for|foreach|from|function|hidden|if|in|inlineScript|parallel|param|process|return|sequence|static|switch|throw|trap|try|until|using|var|while|workflow)$/i;

function literalWords(script, powershell = false) {
  if (typeof script !== 'string' || /[\r\n]/.test(script)) return null;
  const word = /(?:([\p{L}\p{M}\p{N}_./:+\\-]+)|"([\p{L}\p{M}\p{N}_ ./:+\\-]+)"|'([\p{L}\p{M}\p{N}_ ./:+\\-]+)')(?:[ \t]+|$)/uy;
  const trimmed = script.trim();
  const explicitCall = powershell && /^&[ \t]+/.test(trimmed);
  const input = explicitCall ? trimmed.slice(1).trimStart() : trimmed;
  // A quoted PowerShell string or number at statement start evaluates to a
  // value. Only the call operator executes a quoted executable name.
  if (powershell && !explicitCall && !/^(?:[\p{L}_]|\.{1,2}[\\/]|[\\/])/u.test(input)) return null;
  const args = [];
  while (word.lastIndex < input.length) {
    const match = word.exec(input);
    if (!match) return null;
    if (!powershell && (match[1]?.includes('\\') || /\\\\|\\$/.test(match[2] ?? ''))) return null;
    args.push(match[1] ?? match[2] ?? match[3]);
  }
  if (powershell && !explicitCall && psKeyword.test(args[0])) return null;
  return args;
}

export function matchesCommand(item, expected) {
  const args = item.argv ?? literalWords(item.command);
  if (!item.argv && /^\s*["']/.test(item.command ?? '')) return false;
  if (!Array.isArray(args)) return false;
  const equal = actual => actual?.length === expected.length && expected.every((arg, i) => actual[i] === arg);
  if (equal(args)) return true;
  if (args.length !== 3) return false;
  const shell = args[0].split(/[\\/]/).at(-1).toLowerCase();
  const powershell = /^(pwsh|powershell)(\.exe)?$/.test(shell) && args[1].toLowerCase() === '-command';
  const posix = /^(sh|bash|zsh)$/.test(shell) && ['-c', '-lc'].includes(args[1]);
  return (powershell || posix) && equal(literalWords(args[2], powershell));
}

// Completed native items only. The model's final JSON is a separate source of evidence.
export function commandObservation(item) {
  const id = typeof item?.id === 'string' ? item.id : null;
  if (['webSearch', 'web_search'].includes(item?.type)) return { id, type: 'search' };
  if (!['commandExecution', 'command_execution'].includes(item?.type)) return null;
  const code = item.exitCode ?? item.exit_code;
  const duration = item.durationMs ?? item.duration_ms;
  const argv = Array.isArray(item.command) && item.command.every(arg => typeof arg === 'string') ? item.command : undefined;
  return { id, type: 'command', ...(argv && { argv }), ...(typeof item.cwd === 'string' && { cwd: item.cwd }),
    command: argv ? JSON.stringify(argv) : typeof item.command === 'string' ? item.command : '',
    exitCode: Number.isSafeInteger(code) ? code : null, status: typeof item.status === 'string' ? item.status : null,
    durationMs: Number.isFinite(duration) && duration >= 0 ? duration : null };
}

// Keep the author/reviewer declaration intact alongside the native result.
export function verifyCheckObservations(summary, rows = [], available = true) {
  return summary.checks.map(check => {
    const row = rows.find(item => item.name === check.name);
    let verification = 'unverified';
    if (check.ran && check.lastExitCode !== null && (available || check.lastExitCode !== 0)) {
      verification = check.lastExitCode === 0 ? 'passed' : 'failed';
      if (row && (row.exitCode !== check.lastExitCode || row.status !== verification)) verification = 'conflict';
    }
    return { ...check, verification };
  });
}

export function commandEvidence(observations, checks = []) {
  const commands = observations.filter(item => item.type === 'command')
    .map(({ command, argv, checkNames, receipt, exitCode, status, durationMs }) => ({
      command, ...(argv && { argv }), ...(checkNames && { checkNames }), ...(receipt && { receipt }), exitCode, status, durationMs,
    }));
  const failed = commands.filter(c => c.status === 'failed' || (c.exitCode !== null && c.exitCode !== 0));
  const webSearches = observations.filter(item => item.type === 'search').length;
  const summary = { total: commands.length, failed: failed.length, webSearches,
    checks: checks.map(({ name, command }) => {
      const matches = commands.filter(item => item.checkNames ? item.checkNames.includes(name) : matchesCommand(item, command));
      const last = matches.at(-1);
      const inconsistent = last?.status === 'failed' && last.exitCode === 0;
      return { name, ran: matches.length, lastExitCode: inconsistent ? null : last?.exitCode ?? null };
    }),
    failedCommands: failed.slice(0, 5).map(({ command, exitCode }) =>
      ({ command: command.length > 200 ? command.slice(0, 200) + '…' : command, exitCode })) };
  return { log: { commands, webSearches }, summary };
}