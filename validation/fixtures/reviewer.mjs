import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureHost } from './host-record.mjs';

export function reviewerFixture(t, root) {
  const home = mkdtempSync(join(tmpdir(), 'kit-test-reviewer-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const host = fixtureHost(home, root);
  host.write({ settings: { ...host.context, model: 'test-model', effort: 'high',
    file_system_sandbox_policy: { kind: 'restricted', entries: [
      { path: { type: 'special', value: { kind: 'root' } }, access: 'read' },
      { path: { type: 'path', path: host.context.cwd }, access: 'write' },
    ] } } });
  return { id: host.id, file: host.file, env: { ...host.env, CODEX_KIT_CHILD: '', KIT_TEST_EXEC: 'review-report',
    CODEX_KIT_TRANSPORT: 'exec', CODEX_KIT_CLI: fileURLToPath(new URL('./exec-cli.mjs', import.meta.url)) },
    write(report, files = {}, modes = {}) {
      writeFileSync(join(home, 'writer-fixture.json'), JSON.stringify({ report: { verificationRequests: [], ...report }, files, modes }));
    },
    reply: report => writeFileSync(join(home, 'review.json'), JSON.stringify(report)) };
}

export function textReview(coverage = []) {
  return { status: 'passed', markdown: 'Checked the text delivery.', findings: [], coverage,
    checks: [{ description: 'Read the delivery', status: 'passed', evidence: 'Inspected its contents.' }],
    browser: { required: false, status: 'not-applicable', reason: 'Plain text delivery', scenarios: [] } };
}

// Caller supplies evidence for the actual fixture and groups it by check status.
export function engineeringChecks(groups) {
  return Object.entries(groups).flatMap(([status, checks]) =>
    Object.entries(checks).map(([description, evidence]) => ({ description, status, evidence })));
}

export function codeReview(coverage, checks) {
  return { status: 'passed', markdown: 'Checked the changed files and their behavior.', findings: [], coverage, checks,
    browser: { required: false, status: 'not-applicable', reason: 'No browser interface in this delivery.', scenarios: [] } };
}
