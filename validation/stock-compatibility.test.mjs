import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareStockCallers } from './stock-compatibility.mjs';

test('stock calibration catches stale writes and rejected legacy arrays independently of the return value', t => {
  const root = mkdtempSync(join(tmpdir(), 'kit-legacy-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const baseline = join(root, 'baseline'), candidate = join(root, 'candidate');
  mkdirSync(baseline); mkdirSync(candidate);
  const cli = `import {readFileSync, writeFileSync} from 'node:fs';
const [, file, command, sku, delta] = process.argv.slice(2);
const data = JSON.parse(readFileSync(file, 'utf8'));
if (command === 'adjust') {
  data.stock[sku] += Number(delta);
  writeFileSync(file, JSON.stringify(data));
}
console.log(data.stock[sku]);`;
  writeFileSync(join(baseline, 'cli.mjs'), cli);
  for (const [change, exit] of [['if (!Array.isArray(data.stock)) writeFileSync', 0],
    ['if (Array.isArray(data.stock)) process.exit(1); writeFileSync', 1]]) {
    writeFileSync(join(candidate, 'cli.mjs'), cli.replace('  writeFileSync(file', '  ' + change + '(file'));
    const [map, array] = compareStockCallers(baseline, candidate);
    assert.equal(map.passed, true);
    assert.equal(array.passed, false);
    assert.equal(array.after.calls[1].exit, exit);
    assert.equal(array.after.calls[2].stdout, '4');
  }
});
