import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { coverageMarkdown, expectedCoverage, saveCoverage } from '../.agents/skills/kit/scripts/coverage.mjs';
import { snapshot } from '../.agents/skills/kit/scripts/snapshot.mjs';

const inspected = (scope, tool) => ({ status: 'reviewed', scope, tool });
const fullImage = {
  content: inspected('one image, legend says 4173', 'image viewer'),
  rendering: inspected('whole 120 by 40 view', 'image viewer'),
};
const row = (path, evidence, inspection) => ({ path, fileRole: ['config.json', 'index.html'].includes(path) ? 'code' : 'non-code', status: 'reviewed', evidence, inspection });

test('mixed deliverables retain independent obligations across reviews and edits', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-deliverables-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (name, data) => fs.writeFileSync(path.join(root, name), data);
  write('old.PdF', 'obsolete');
  const before = snapshot(root);
  fs.unlinkSync(path.join(root, 'old.PdF'));
  write('config.json', '{"port":4173}');
  write('guide.md', 'Use [the settings](config.json) to start the app on port 4173.');
  write('index.html', '<output>4173</output>');
  write('legend.SVG', '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40"><text x="5" y="24">4173</text></svg>');
  const after = snapshot(root);
  const id = randomUUID();
  const delivery = { id, action: 'implement', planVersion: 1, beforeFile: id + '.before.json',
    afterFile: id + '-' + randomUUID() + '.after.json', beforeHash: before.hash, afterHash: after.hash };
  const saved = { [delivery.beforeFile]: JSON.stringify(before), [delivery.afterFile]: JSON.stringify(after) };
  const state = { plan: { version: 1 }, delivery };
  const draft = () => expectedCoverage(state, snapshot(root), name => saved[name], true);
  const keep = coverage => { state.resultReview = { version: 1, coverageVersion: 1, coverage }; };
  const initial = draft();
  assert.deepEqual(initial.files.filter(f => f.requiresInspection).map(f => f.path), ['legend.SVG']);
  const guide = fs.readFileSync(path.join(root, 'guide.md'), 'utf8');
  const target = guide.match(/\[the settings\]\(([^)]+)\)/u)[1];
  const { port } = JSON.parse(fs.readFileSync(path.join(root, target), 'utf8'));
  assert.ok(guide.includes('port ' + port));
  assert.ok(fs.readFileSync(path.join(root, 'index.html'), 'utf8').includes('<output>' + port + '</output>'));
  keep(saveCoverage(initial, [row('guide.md', 'The settings link resolves to port ' + port),
    row('config.json', 'Checked port ' + port), row('index.html', 'Inspected output for port ' + port),
    row('old.PdF', 'Checked removal of the obsolete document'), row('legend.SVG', 'File hash changed')]));
  assert.equal(state.resultReview.coverage.complete, false);
  const pending = draft().files.filter(f => f.status !== 'reviewed');
  assert.deepEqual(pending.map(f => [f.path, f.status]), [['legend.SVG', 'unread']]);
  keep(saveCoverage(draft(), [row('legend.SVG', 'Legend fits in viewport', fullImage)]));
  const complete = draft();
  assert.equal(complete.complete, true);
  assert.deepEqual(complete.files.find(f => f.path === 'legend.SVG').inspection, fullImage);
  // A legacy report can carry ordinary evidence. Recheck visual evidence that it never recorded.
  delete state.resultReview.coverage.files.find(f => f.path === 'legend.SVG').inspection;
  assert.equal(draft().complete, false);
  keep(complete);
  write('legend.SVG', '<svg xmlns="http://www.w3.org/2000/svg"/>');
  assert.equal(draft().files.find(f => f.path === 'legend.SVG').inspection, undefined);
  assert.equal(draft().complete, false);
});

test('content extraction, partial rendering, unavailable readers and complete inspection have distinct outcomes', () => {
  const expected = { files: [{ path: 'brief.docx', change: 'added', requiresInspection: true, status: 'unread', evidence: '' }], issues: [] };
  const content = inspected('pages 1–4 including the appendix', 'Word reader');
  const rendering = { status: 'partial', scope: 'pages 1–2 and 4', tool: 'Word viewer', reason: 'page 3 did not load' };
  const save = inspection => saveCoverage(expected, [row('brief.docx', 'Compared the appendix to the documented settings', inspection)]);
  const partial = save({ content, rendering });
  assert.equal(partial.complete, false);
  assert.equal(partial.files[0].status, 'partial');
  const markdown = coverageMarkdown('D1', 'incomplete', partial, []);
  for (const substring of ['pages 1–4', 'pages 1–2 and 4', 'Word reader', 'Word viewer', 'page 3 did not load']) {
    assert.ok(markdown.includes(substring));
  }
  assert.equal(save({ content, rendering: { status: 'unread', reason: 'Renderer unavailable, all pages remain' } }).complete, false);
  const unavailable = { status: 'unread', reason: 'File unreadable, extent unknown' };
  assert.equal(save({ content: unavailable, rendering: unavailable }).files[0].status, 'unread');
  assert.equal(save({ content, rendering: inspected('all four pages', 'Word viewer') }).complete, true);
  assert.equal(save({ content, rendering: { status: 'not-applicable', reason: 'D1 asks only to export accessible text' } }).complete, true);
  assert.throws(() => save({ content, rendering: { status: 'not-applicable' } }), /reason/u);
  assert.throws(() => save({ content, rendering: { ...rendering, scope: '' } }), /scope/u);
  assert.throws(() => save({ content: { status: 'not-applicable' }, rendering }), /status/u);
  assert.throws(() => save({ content: { ...content, tool: '' }, rendering }), /tool/u);
  const reset = saveCoverage(partial, [{ path: 'brief.docx', status: 'unread', evidence: 'Review restarted after misidentifying document' }]);
  assert.equal(reset.files[0].inspection, undefined);
});
