import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

// Manual release check: requires a logged-in local CLI and the previous release in Git.
const repo = fileURLToPath(new URL('../', import.meta.url));
const skills = '.agents/skills';
const ref = process.argv[2];
if (!ref || process.argv.length !== 3) throw Error('Usage: node validation/release-smoke.mjs <previous-release-commit>');
const git = (...args) => execFileSync('git', args, { cwd: repo, windowsHide: true });
const previous = git('rev-parse', '--verify', '--end-of-options', ref + '^{commit}').toString().trim();
const temp = mkdtempSync(join(tmpdir(), 'Kit 发布验收 '));
try {
  // Materialize the committed package once, independently of the pending release.
  const baseline = join(temp, '上一发行包');
  for (const name of git('ls-tree', '-r', '-z', '--name-only', previous, '--', skills).toString().split('\0').filter(Boolean)) {
    const file = join(baseline, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, git('show', previous + ':' + name));
  }
  const originalVersion = JSON.parse(readFileSync(join(baseline, skills, 'kit/manifest.json'))).version;
  const latestVersion = JSON.parse(readFileSync(join(repo, skills, 'kit/manifest.json'))).version;
  const env = { ...process.env, CODEX_KIT_CHILD: '', CODEX_KIT_TRANSPORT: 'app-server', CODEX_THREAD_ID: randomUUID() };
  for (const withGit of [false, true]) {
    for (const upgrade of [false, true]) {
      const scenario = (withGit ? 'Git 项目' : '普通文件夹') + (upgrade ? ' 覆盖升级' : ' 新装');
      const root = join(temp, scenario);
      const target = join(root, skills);
      const ownSkill = join(target, 'project-notes/SKILL.md');
      const ownText = '---\nname: project-notes\ndescription: 项目约定\n---\n项目原有技能。\n';
      mkdirSync(dirname(ownSkill), { recursive: true });
      writeFileSync(ownSkill, ownText);
      if (withGit) git('-C', root, 'init', '--quiet');
      function copy(source) {
        const from = join(source, skills);
        const manifest = 'kit/manifest.json';
        const { files } = JSON.parse(readFileSync(join(from, manifest)));
        for (const name of [...Object.keys(files), manifest]) {
          mkdirSync(dirname(join(target, name)), { recursive: true });
          copyFileSync(join(from, name), join(target, name));
        }
      }
      const read = (action, input = {}, expectedExit = 0) => {
        const child = spawnSync(process.execPath, [join(target, 'kit/scripts/kit.mjs'), action, '--stdin'], {
          cwd: root, input: JSON.stringify(input), encoding: 'utf8', windowsHide: true, env,
        });
        assert.equal(child.status, expectedExit, child.error?.message || child.stderr || child.stdout);
        return JSON.parse(child.stdout);
      };
      copy(upgrade ? baseline : repo);
      assert.equal(read('help').task, null);
      assert.equal(existsSync(join(root, '.codex-workflow')), false);
      const contract = { kind: 'investigate', allowedChanges: [], excludedChanges: [],
        deliverables: [{ id: 'D1', description: '中文文档' }], acceptanceCriteria: ['原文可追溯'] };
      const history = read('new', { requestId: randomUUID(), requirement: '保存供查阅的旧计划。' });
      const published = read('save-plan', { ...history.draft, markdown: '先核对原文，再记录结果。', contract });
      const historicalFile = join(history.taskDir, published.artifact);
      const historicalBytes = readFileSync(historicalFile);
      const created = read('new', { requestId: randomUUID(), title: '中文验收任务', requirement: '保留项目技能，接续未完成的规划。' });
      const { taskId, draftId, baseVersion, draftRevision } = created.draft;
      const draftText = '保留这段规划原文。\n';
      const draft = read('checkpoint-plan', { taskId, draftId, baseVersion, draftRevision, markdown: draftText });
      const asked = read('ask', { questions: [
        { id: 'language', question: '输出语言？', options: ['中文', '英文'] },
        { id: 'format', question: '输出格式？', options: ['文档', '表格'] },
      ] });
      read('answer', { answers: [{ id: asked[0].id, answer: '中文' }] });
      if (upgrade) copy(repo);
      assert.equal(readFileSync(ownSkill, 'utf8'), ownText);
      const doctor = read('doctor');
      assert.equal(doctor.ok, true);
      assert.equal(doctor.packageVersion, latestVersion);
      assert.deepEqual(doctor.packageIssues, []);
      assert.equal(doctor.git.workTree, withGit);
      const resumed = read('resume');
      assert.equal(resumed.id, taskId);
      assert.equal(resumed.draft.draftId, draft.draftId);
      assert.equal(readFileSync(resumed.draft.draftFile, 'utf8'), draftText);
      assert.deepEqual(resumed.questions.partialAnswers.map(q => q.answer), ['中文']);
      assert.deepEqual(resumed.questions.pending.map(q => q.id), [asked[1].id]);
      read('answer', { answers: [{ id: asked[1].id, answer: '文档' }] });
      const final = read('resume').draft;
      assert.equal(read('save-plan', { taskId, draftId: final.draftId, baseVersion: final.baseVersion,
        draftRevision: final.draftRevision, fromDraft: true, contract }).version, 1);
      assert.equal(read('list').find(row => row.id === taskId).current, true);
      read('use', { id: history.id });
      assert.equal(read('context').state.plan.artifact, published.artifact);
      assert.deepEqual(readFileSync(historicalFile), historicalBytes);
      // Verify that a partial copy is identifiable and that merge-copy repairs it.
      writeFileSync(join(target, 'kit-status/SKILL.md'), '安装不完整\n');
      assert.deepEqual(read('doctor', {}, 1).packageIssues, ['kit-status/SKILL.md']);
      copy(repo);
      assert.equal(read('doctor').ok, true);
      assert.equal(read('status').planVersion, 1);
      console.log(JSON.stringify({ scenario, from: upgrade ? originalVersion : null, to: latestVersion,
        node: process.version, cli: doctor.cliVersion, git: doctor.git.workTree, planVersion: 1 }));
    }
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
