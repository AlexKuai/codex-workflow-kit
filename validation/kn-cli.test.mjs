import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const skills = path.resolve(fileURLToPath(new URL('../.agents/skills/', import.meta.url)));

function copySkills(source, destination) {
  fs.mkdirSync(destination, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.isDirectory()) copySkills(from, to);
    else fs.copyFileSync(from, to);
  }
}

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'kn-命令 '));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
  copySkills(skills, path.join(root, '.agents', 'skills'));
  function call(action,input={},thread='first') {
    const res=spawnSync(process.execPath,['.agents/skills/kn/scripts/kn.mjs',action,'--stdin'],
      {cwd:root,env:{...process.env,CODEX_THREAD_ID:thread},encoding:'utf8',input:JSON.stringify(input)});
    if (res.status !== 0) throw Error(res.stderr);
    return JSON.parse(res.stdout);
  }
  return {root,call};
}

test('copied skills include the root MIT license and reject missing or different notices', t => {
  const { root } = fixture(t);
  const installed = path.join(root, '.agents', 'skills');
  const license = path.join(installed, 'kn', 'LICENSE');
  const original = fs.readFileSync(new URL('../LICENSE', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.deepEqual(fs.readdirSync(installed).sort(), ['kn', 'kn-fix', 'kn-implement', 'kn-plan', 'kn-review']);
  assert.equal(fs.readFileSync(license, 'utf8').replace(/\r\n/g, '\n'), original);

  // Exercise the distribution checker in the fixture, including its regeneration path.
  fs.mkdirSync(path.join(root, 'validation'));
  const checker = path.join(root, 'validation', 'manifest.mjs');
  fs.copyFileSync(new URL('./manifest.mjs', import.meta.url), checker);
  fs.writeFileSync(path.join(root, 'LICENSE'), original);
  const run = (...args) => spawnSync(process.execPath, [checker, ...args], { cwd: root, encoding: 'utf8' });
  fs.writeFileSync(license, original.replace(/\n/g, '\r\n'));
  const valid = run();
  assert.equal(valid.status, 0, valid.stderr);

  fs.unlinkSync(license);
  const missing = run('--write');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /缺少 kn\/LICENSE/);
  fs.writeFileSync(license, original.replace('AlexKuai', 'Someone else'));
  const different = run('--write');
  assert.equal(different.status, 1);
  assert.match(different.stderr, /kn\/LICENSE 与仓库根目录 LICENSE 内容不一致/);
});

test('copied skills keep explicit stages, recover raw Markdown and route code fixes',t=>{
  const {root,call}=fixture(t);
  const p=call('plan',{slug:'sort-names',requirement:'Sort user names.'});
  const file='.kn/input/评审 笔记.md';
  const content='Check `name="quoted"` and C:\\input before accepting.';
  fs.writeFileSync(path.join(root,file),content);
  call('save-plan',{ticket:p.ticket,markdownFile:file});
  assert.equal(call('show',{section:'plan'}).content,content);
  const planReview=call('review');
  assert.equal(planReview.target,'plan');
  const report={ticket:planReview.ticket,reviewer:'/root/plan',markdownFile:file,verdict:'pass',coverage:[],findings:[],rechecks:[]};
  call('bind-reviewer',report);
  call('save-review',report);
  call('save-review',report);
  const write=call('implement',{planVersion:1});
  fs.writeFileSync(path.join(root,'names.js'),'export const sort = x => x;');
  call('save-delivery',{ticket:write.ticket,summary:'Sort added',verification:[],browserImpact:false});
  const codeReview=call('review');
  assert.equal(codeReview.target,'delivery');
  call('bind-reviewer',{ticket:codeReview.ticket,reviewer:'/root/code'});
  const finding={id:'R1',severity:'issue',requirement:'Sort user names',paths:['names.js'],detail:'An unsorted input is returned unchanged.'};
  const result=call('save-review',{ticket:codeReview.ticket,reviewer:'/root/code',markdownFile:file,verdict:'changes',
    coverage:[{path:'names.js',observation:'Function returns the original input.'}],findings:[finding],rechecks:[],
    browser:{impact:false,reason:'Pure library function.'}});
  assert.equal(result.nextCommand,'$kn-fix');
  assert.equal(call('show',{section:'review',target:'plan',version:1}).reviewer,'/root/plan');
  const fix=call('fix',{deliveryVersion:1,findings:['R1']});
  fs.writeFileSync(path.join(root,'names.js'),'export const sort = x => [...x].sort();');
  call('save-delivery',{ticket:fix.ticket,summary:'Sort without mutating input',verification:[]});
  const recheck=call('review');
  call('bind-reviewer',{ticket:recheck.ticket,reviewer:'/root/recheck'});
  const end=call('save-review',{ticket:recheck.ticket,reviewer:'/root/recheck',markdownFile:file,verdict:'pass',
    coverage:[{path:'names.js',observation:'Copy sorted lexicographically.'}],findings:[],
    rechecks:[{id:'R1',outcome:'resolved',observation:'Two out-of-order names now return sorted.'}],
    browser:{impact:false,reason:'Pure library function.'}});
  assert.equal(end.nextCommand,null);
});

test('binding and interrupted writer takeover require the observed workspace and ticket',t=>{
  const {root,call}=fixture(t);
  const p=call('plan',{slug:'auth',requirement:'Update code'});
  call('save-plan',{ticket:p.ticket,content:'A specific plan'});
  const write=call('implement',{planVersion:1,skipReview:true});
  fs.writeFileSync(path.join(root,'code.js'),'first');
  const preview=call('use',{id:'auth'},'second');
  assert.deepEqual(preview.changedPaths,['code.js']);
  const transfer={id:'auth',takeover:true,expectedHash:preview.expectedHash,expectedOwner:preview.expectedOwner,expectedTicket:preview.expectedTicket};
  fs.writeFileSync(path.join(root,'code.js'),'second');
  const refresh=call('use',transfer,'second');
  assert.equal(refresh.requiresTakeover,true);
  call('use',{...transfer,expectedHash:refresh.expectedHash},'second');
  assert.equal(call('status').id,null);
  assert.throws(()=>call('save-delivery',{ticket:write.ticket,summary:'stale',verification:[]},'second'));
  const resumed=call('implement',{planVersion:1},'second');
  assert.deepEqual(resumed.changedPaths,['code.js']);
  call('save-delivery',{ticket:resumed.ticket,summary:'Recovered file',verification:[]},'second');
});
