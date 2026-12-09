// Completed native items only. The model's final JSON is a separate source of evidence.
export function commandObservation(item) {
  const id = typeof item?.id === 'string' ? item.id : null;
  if (['webSearch', 'web_search'].includes(item?.type)) return { id, type: 'search' };
  if (!['commandExecution', 'command_execution'].includes(item?.type)) return null;
  const code = item.exitCode ?? item.exit_code;
  const duration = item.durationMs ?? item.duration_ms;
  return { id, type: 'command', command: typeof item.command === 'string' ? item.command : '',
    exitCode: Number.isSafeInteger(code) ? code : null, status: typeof item.status === 'string' ? item.status : null,
    durationMs: Number.isFinite(duration) && duration >= 0 ? duration : null };
}

export function commandEvidence(observations, checks = []) {
  const commands = observations.filter(item => item.type === 'command')
    .map(({ command, exitCode, status, durationMs }) => ({ command, exitCode, status, durationMs }));
  const failed = commands.filter(c => c.status === 'failed' || (c.exitCode !== null && c.exitCode !== 0));
  const webSearches = observations.filter(item => item.type === 'search').length;
  const summary = { total: commands.length, failed: failed.length, webSearches,
    checks: checks.map(({ name, command }) => {
      const matches = commands.filter(item => item.command.includes(command.join(' ')));
      return { name, ran: matches.length, lastExitCode: matches.at(-1)?.exitCode ?? null };
    }),
    failedCommands: failed.slice(0, 5).map(({ command, exitCode }) =>
      ({ command: command.length > 200 ? command.slice(0, 200) + '…' : command, exitCode })) };
  return { log: { commands, webSearches }, summary };
}