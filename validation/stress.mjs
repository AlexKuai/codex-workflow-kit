import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const cases = new Map([
  ['lock-wait', ['lock-wait.test.mjs', 'a waiting editor observes the preceding process commit and acquires its released lock']],
  ['writer-race', ['store.test.mjs', 'simultaneous claims from separate processes admit exactly one workspace writer']],
  ['launch-drift', ['launch-snapshot.test.mjs', 'workspace changes between the baseline and final claim block dispatch']],
]);

const [scenario = 'all', count = '20', ...extra] = process.argv.slice(2);
const repeat = Number(count);
if (extra.length || (scenario !== 'all' && !cases.has(scenario)) ||
    !/^[1-9]\d*$/.test(count) || !Number.isSafeInteger(repeat)) {
  console.error('Usage: node validation/stress.mjs [all|' + [...cases.keys()].join('|') + '] [positive integer]');
  process.exit(2);
}

const platform = `${process.platform}/${process.arch} Node ${process.version}`;
const directory = fileURLToPath(new URL('.', import.meta.url));
for (const [name, [file, title]] of cases) {
  if (scenario !== 'all' && scenario !== name) continue;
  console.log(`${platform} | ${name} | validation/${file} | ${title}`);
  const failed = [];
  for (let round = 1; round <= repeat; round++) {
    const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=^' + title + '$', file], {
      cwd: directory, encoding: 'utf8', windowsHide: true, timeout: 90_000,
    });
    // An empty name-pattern match can still exit zero. Require the named assertion to pass.
    const passed = result.stdout?.split(/\r?\n/).some(line => /^ok \d+ - (.*)$/.exec(line)?.[1] === title);
    if (result.status === 0 && passed) continue;
    failed.push(round);
    console.error(`FAIL ${platform} | ${name} | round ${round}/${repeat} | validation/${file} | ${title}`);
    console.error(result.error?.message || result.signal || (result.status === 0 ? 'Named test did not pass' : 'Exit ' + result.status));
    console.error((result.stdout || '') + (result.stderr || ''));
  }
  const summary = `${platform} | ${name}: ${repeat - failed.length}/${repeat} passed` +
    (failed.length ? `; failed rounds: ${failed.join(', ')}` : '');
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, '- ' + summary + '\n');
  if (failed.length) process.exitCode = 1;
}
