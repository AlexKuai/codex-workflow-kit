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
  if (digest(data) !== sha256) throw Error('评审材料内容与运行指纹不符');
  return JSON.parse(data);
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
}

export function readReviewMaterial(source, section, offset = 0, limit = 4096) {
  const { sections } = loadMaterials(source);
  let value = sections;
  for (const key of section.split('.')) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) throw Error('评审材料中没有 ' + section);
    value = value[key];
  }
  const body = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > body.length ||
      !Number.isSafeInteger(limit) || limit <= 0 || limit > 16384) throw Error('无效的评审材料分页参数');
  const end = Math.min(body.length, offset + limit);
  return { section, offset, text: body.slice(offset, end), nextOffset: end < body.length ? end : null };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [file, sha256, section, offset, limit] = process.argv.slice(2);
  try {
    console.log(JSON.stringify(readReviewMaterial({ file, sha256 }, section,
      offset === undefined ? 0 : Number(offset), limit === undefined ? 4096 : Number(limit))));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
