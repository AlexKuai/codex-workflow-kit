import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cases = new Map([
  ['lock-wait', ['lock-wait.test.mjs', 'a waiting editor observes the preceding process commit and acquires its released lock']],
  ['writer-race', ['store.test.mjs', 'simultaneous claims from separate processes admit exactly one workspace writer']],
  ['launch-drift', ['launch-snapshot.test.mjs', 'workspace changes between the baseline and final claim block dispatch']],
]);

const [scenario = 'all', count = '20', ...extra] = process.argv.slice(2);
const repeat = Number(count);
function usage(reason) {
  if (reason) console.error(reason);
  console.error('Usage: node validation/stress.mjs [scenario or validation/file.test.mjs::pattern] [positive integer]');
  process.exit(2);
}
if (extra.length || !/^[1-9]\d*$/.test(count) || !Number.isSafeInteger(repeat)) usage();

const platform = `${process.platform}/${process.arch} Node ${process.version}`;
const directory = fileURLToPath(new URL('.', import.meta.url));
const groups = [];
for (const group of scenario === 'all' ? cases.keys() : scenario.split(/[;\n]/).map(text => text.trim())) {
  if (cases.has(group)) {
    const [file, title] = cases.get(group);
    groups.push({ name: group, file, pattern: '^' + title + '$' });
  } else {
    const match = /^(?:validation\/)?([\w-]+\.test\.mjs)::(.*)$/u.exec(group);
    if (!match || !existsSync(join(directory, match[1]))) usage('Unknown test group: ' + group);
    groups.push({ name: match[1], file: match[1], pattern: match[2] });
  }
}
for (const group of groups) {
  try { group.matcher = new RegExp(group.pattern); }
  catch (error) { usage(error.message); }
}
for (const { name, file, pattern, matcher } of groups) {
  console.log(`${platform} | ${name} | validation/${file} | ${pattern}`);
  const failed = [];
  for (let round = 1; round <= repeat; round++) {
    const args = ['--test', '--test-reporter=tap', ...(pattern ? ['--test-name-pattern=' + pattern] : []), file];
    const result = spawnSync(process.execPath, args, {
      cwd: directory, encoding: 'utf8', windowsHide: true, timeout: 90_000,
    });
    // An empty name-pattern match can still exit zero. Require the named assertion to pass.
    const passed = result.stdout?.split(/\r?\n/).some(line => {
      const title = /^\s*ok \d+ - (.+)$/.exec(line)?.[1];
      return title && !/ # (SKIP|TODO)/i.test(title) && !title.endsWith(file) && matcher.test(title);
    });
    if (result.status === 0 && passed) continue;
    failed.push(round);
    console.error(`FAIL ${platform} | ${name} | round ${round}/${repeat} | validation/${file} | ${pattern}`);
    console.error(result.error?.message || result.signal || (result.status === 0 ? 'Named test did not pass' : 'Exit ' + result.status));
    console.error((result.stdout || '') + (result.stderr || ''));
  }
  const summary = `${platform} | ${name}: ${repeat - failed.length}/${repeat} passed` +
    (failed.length ? `; failed rounds: ${failed.join(', ')}` : '');
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '- ' + summary + '\n');
  if (failed.length) process.exitCode = 1;
}
