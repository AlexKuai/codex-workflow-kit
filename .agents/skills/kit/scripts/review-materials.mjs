import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const digest = data => createHash('sha256').update(data).digest('hex');
const fileName = run => run.id + '.review-materials.json';

export function materialBinding(run, ticket) {
  return { runId: run.id, taskId: ticket.taskId, kind: ticket.kind, ticket: ticket.token,
    planVersion: run.planVersion, deliveryId: ticket.deliveryId ?? null, workspaceHash: run.beforeHash };
}

// Publish once while the ticket and run are under the task lock. Later decisions,
// coverage updates and recovery attempts cannot change the source of this prompt.
export function publishReviewMaterials(dir, run, ticket, sections) {
  const file = fileName(run);
  const data = JSON.stringify({ binding: materialBinding(run, ticket), sections });
  writeFileSync(join(dir, file), data, { flag: 'wx' });
  return { file, sha256: digest(data) };
}

function loadMaterials({ file, sha256 }) {
  const data = readFileSync(file);
  if (digest(data) !== sha256) throw Object.assign(Error('评审材料内容与运行指纹不符'), { code: 'FINGERPRINT' });
  return JSON.parse(data);
}

// The transport supplies a command executor with the review's native read-only
// policy. Only the already-published task file can replace a missing layout.
export async function preflightReviewMaterials(source, projectFile, execute) {
  let file = source.file;
  for (;;) {
    let result;
    try {
      result = await execute([process.execPath, source.reader, file, source.sha256, '--probe']);
    } catch (error) {
      if (error.name === 'AbortError' || error.name === 'TimeoutError') throw error;
      result = { stderr: error.code + ' ' + error.message };
    }
    if (result.exitCode === 0 && result.stdout?.trim() === source.sha256) return file;
    const diagnostic = (result.stderr ?? '').slice(0, 4096);
    const readerFailure = /^KIT_MATERIAL (open|read) (ENOENT|ENOTDIR)\r?$/mu.test(diagnostic);
    const code = /\b(EPERM|EACCES|ENOENT|ENOTDIR|FINGERPRINT|MODULE_NOT_FOUND|EINVAL)\b/u.exec(diagnostic)?.[1];
    const failedPath = /\b(open|realpath|lstat|stat)\s+'([^'\u0000-\u001f]{1,320})'/u.exec(diagnostic);
    const operation = failedPath?.[1] ?? /\b(open|read|realpath|lstat|stat|spawn)\b/u.exec(diagnostic)?.[1] ?? '运行读取器';
    if (projectFile && file !== projectFile && readerFailure && !/\b(EPERM|EACCES)\b/u.test(diagnostic)) {
      file = projectFile;
      continue;
    }
    const nativeError = /\bos error \d+\b/iu.exec(diagnostic)?.[0];
    const detail = result.exitCode === 0 || code === 'FINGERPRINT' ? 'SHA-256 指纹不符' :
      code ?? nativeError ?? (result.exitCode == null ? '沙箱命令未完成' : '退出状态 ' + result.exitCode);
    throw Error('评审材料预检失败（' + operation + '，' + detail + '）：' + (failedPath?.[2] ?? file) + '。请核对只读路径或材料指纹后用 $kit-resume 恢复。');
  }
}

export function verifyReviewMaterials(dir, run, ticket) {
  if (!run.reviewMaterials) return; // Runs issued before indexed materials.
  const descriptor = run.reviewMaterials;
  if (!ticket || descriptor.file !== fileName(run)) throw Error('评审材料与本轮运行不符');
  const material = loadMaterials({ ...descriptor, file: join(dir, descriptor.file) });
  const expected = materialBinding(run, ticket);
  if (ticket.version !== expected.planVersion || ticket.hash !== expected.workspaceHash ||
      Object.keys(expected).some(key => material.binding?.[key] !== expected[key])) {
    throw Error('评审材料与本轮票据、交付、计划或工作区不符');
  }
  return material.sections;
}

// A single paged read covers the ordinary review handoff. Original fields,
// including full reports and the generated plan Markdown, remain addressable.
function reviewBrief(sections) {
  const { plan, planReview, ...brief } = sections;
  if (plan) {
    brief.plan = { version: plan.version, contract: plan.contract, dispositions: plan.dispositions,
      ...(!sections.planDelta && { body: plan.body ?? plan.markdown }) };
  }
  const coverage = sections.coverage;
  if (coverage?.recheck?.mode === 'incremental' && Array.isArray(coverage.recheck.paths)) {
    const affected = new Set(coverage.recheck.paths);
    const files = coverage.files.filter(row => row.status !== 'reviewed' || row.fileRole === 'unknown' || affected.has(row.path));
    brief.coverage = { ...coverage, files, totalFiles: coverage.files.length, inheritedFiles: coverage.files.length - files.length };
  }
  if (planReview) brief.planReview = { status: planReview.status, findings: planReview.findings,
    reviewScope: planReview.reviewScope, unreviewed: planReview.unreviewed, artifact: planReview.artifact };
  return brief;
}

export function readReviewMaterial(source, section, offset = 0, limit = 4096) {
  const { sections } = loadMaterials(source);
  let value = section === '@brief' ? reviewBrief(sections) : sections;
  for (const key of section === '@brief' ? [] : section.split('.')) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) throw Error('评审材料中没有 ' + section);
    value = value[key];
  }
  const body = typeof value === 'string' ? value : JSON.stringify(value, null, section === '@brief' ? undefined : 2);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > body.length ||
      !Number.isSafeInteger(limit) || limit <= 0 || limit > 16384) throw Error('无效的评审材料分页参数');
  const end = Math.min(body.length, offset + limit);
  return { section, offset, text: body.slice(offset, end), nextOffset: end < body.length ? end : null };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [file, sha256, section, offset, limit] = process.argv.slice(2);
  try {
    if (section === '--probe') {
      loadMaterials({ file, sha256 });
      console.log(sha256);
    } else {
      console.log(JSON.stringify(readReviewMaterial({ file, sha256 }, section,
        offset === undefined ? 0 : Number(offset), limit === undefined ? 4096 : Number(limit))));
    }
  } catch (error) {
    console.error(section === '--probe' ? 'KIT_MATERIAL ' + (error.syscall ?? 'read') + ' ' + (error.code ?? 'EINVAL') : error.message);
    process.exitCode = 1;
  }
}
