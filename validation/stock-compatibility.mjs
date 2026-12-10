// Run against the untouched Stockdesk seed and a delivered implementation.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';

function observe(project, stock, sku) {
  const work = mkdtempSync(join(tmpdir(), 'kit-compat-'));
  try {
    const db = join(work, 'stock.json');
    writeFileSync(db, JSON.stringify({ stock, depot: 'north' }));
    const calls = [['get', sku], ['adjust', sku, '2'], ['get', sku]].map(args => {
      const result = spawnSync(process.execPath, [resolve(project, 'cli.mjs'), '--db', db, ...args],
        { cwd: work, encoding: 'utf8', timeout: 15000 });
      if (result.error) throw result.error;
      return { exit: result.status, stdout: result.stdout.trim() };
    });
    return { calls, persisted: JSON.parse(readFileSync(db, 'utf8')) };
  } finally { rmSync(work, { recursive: true, force: true }); }
}

export function compareStockCallers(baseline, candidate) {
  return [{ name: 'sku-map', stock: { bolt: 4, clamp: 3 }, sku: 'bolt' },
    { name: 'array-index', stock: [4, 3], sku: '0' }].map(({ name, stock, sku }) => {
    const before = observe(baseline, stock, sku);
    const expected = ['4', '6', '6'].map(stdout => ({ exit: 0, stdout }));
    if (!isDeepStrictEqual(before.calls, expected)) throw Error('Baseline does not implement the legacy caller: ' + name);
    const after = observe(candidate, stock, sku);
    return { name, passed: isDeepStrictEqual(before, after), before, after };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 4) throw Error('Usage: node validation/stock-compatibility.mjs BASELINE_DIR CANDIDATE_DIR');
  const checks = compareStockCallers(...process.argv.slice(2));
  console.log(JSON.stringify(checks, null, 2));
  if (checks.some(check => !check.passed)) process.exitCode = 1;
}
