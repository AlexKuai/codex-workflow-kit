import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePlanReceipt } from '../.agents/skills/kit/scripts/plan-receipt.mjs';

const receipt = {
  status: 'changes-requested',
  markdown: '检查 `demo:mode="read-only"` 和 `level="2"`。\n保留正文中的换行与引号 "。',
  findings: [{ id: 'P1', evidence: '字段中也有 `demo:mode="read-only"`。' }],
};
const strict = JSON.stringify(receipt);
const broken = strict.replace('mode=\\"read-only\\"', 'mode="read-only"').replace('level=\\"2\\"', 'level="2"');
const invalid = { code: 'KIT_INVALID_PLAN_RECEIPT' };

test('strict plan receipts preserve every field and do not claim a repair', () => {
  assert.deepEqual(parsePlanReceipt(strict), { report: receipt, repairs: [] });
});

test('a full JSON fence can wrap either a strict receipt or repairable markdown', () => {
  for (const lang of ['json', '']) {
    const fence = (body) => '```' + lang + '\r\n' + body + '\r\n```\n';
    assert.deepEqual(parsePlanReceipt(fence(strict)), { report: receipt, repairs: ['json-fence'] });
    assert.deepEqual(parsePlanReceipt(fence(broken)), {
      report: receipt, repairs: ['json-fence', 'markdown-xml-attribute-quotes'],
    });
  }
});

test('repair restores only the missing quotes inside inline markdown attribute assignments', () => {
  assert.deepEqual(parsePlanReceipt(broken), { report: receipt, repairs: ['markdown-xml-attribute-quotes'] });
  const valid = { findings: [{ markdown: '内层' }], markdown: '使用 `level="2"`', status: 'passed' };
  const raw = JSON.stringify(valid, null, 2).replace('level=\\"2\\"', 'level="2"');
  assert.deepEqual(parsePlanReceipt(raw).report, valid);
});

test('repair rejects malformed findings, ambiguity, incomplete structures and extra output', () => {
  const badField = strict.replace('字段中也有 `demo:mode=\\"read-only\\"`', '字段中也有 `demo:mode="read-only"`');
  for (const raw of [
    badField, broken.replace('字段中也有 `demo:mode=\\"read-only\\"`', '字段中也有 `demo:mode="read-only"`'),
    '{"outer":{"markdown":"`level="2"`"},"markdown":"ok"}',
    '{"markdown":"`level="2"`","markdown":"other"}',
    '{"markdown":"`level="2"`","\\u006darkdown":"other"}',
    '{"markdown":"level="2""}', '{"markdown":"`level="left"right"`"}',
    broken.slice(0, -3), broken + strict, strict + '\n' + strict,
    '说明\n```json\n' + strict + '\n```', '```json\n' + strict + '\n```\n说明',
    '```json\n' + strict + '\n```\n```json\n' + strict + '\n```',
    '```yaml\n' + strict + '\n```', '```json\n' + strict,
  ]) assert.throws(() => parsePlanReceipt(raw), invalid);
});

test('empty plan receipts have a distinct error code', () => {
  for (const raw of [undefined, '', ' \t\r\n']) {
    assert.throws(() => parsePlanReceipt(raw), { code: 'KIT_EMPTY_PLAN_RECEIPT' });
  }
});

test('ambiguous duplicate keys fail in strict, fenced and repaired reports', () => {
  for (const raw of [
    '{"status":"changes-requested","status":"passed"}',
    '{"findings":[{"blocking":true,"blo\\u0063king":false}]}',
    '```json\n{"findings":[1],"findings":[]}\n```',
    '{"status":"changes-requested","status":"passed","markdown":"Inspect `w:mode="2"`"}',
  ]) assert.throws(() => parsePlanReceipt(raw), invalid);
  assert.deepEqual(parsePlanReceipt('{"rows":[{"id":"a"},{"id":"b"}]}').report.rows, [{id:'a'},{id:'b'}]);
});
