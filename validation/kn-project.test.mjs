import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Project,snapshot } from '../.agents/skills/kn/scripts/project.mjs';
import { checkCopy } from '../.agents/skills/kn/scripts/check-copy.mjs';

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'kn-project-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5}));
  return fs.realpathSync(root);
}

test('concurrent saves never overwrite another session',t=>{
  const root=fixture(t), a=new Project(root), b=new Project(root);
  const task={id:'first',requirement:'test'};
  a.commit(task,null);
  assert.throws(()=>b.commit({...task,requirement:'stale'},null));
  assert.deepEqual(new Project(root).read('first'),task);
});

test('snapshots include ordinary untracked code and ignore KN metadata',t=>{
  const root=fixture(t), empty=snapshot(root);
  new Project(root);
  fs.mkdirSync(path.join(root, '.playwright-mcp'));
  fs.writeFileSync(path.join(root, '.playwright-mcp', 'page.yml'), 'generated during review');
  assert.equal(snapshot(root).hash,empty.hash);
  fs.writeFileSync(path.join(root,'a.js'),'alpha');
  const before=snapshot(root);
  fs.writeFileSync(path.join(root,'a.js'),'bravo');
  assert.notEqual(snapshot(root).hash,before.hash);
});

test('unreadable Git metadata cannot silently change snapshot inventory', t => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, '.git'), 'gitdir: absent-metadata');
  assert.throws(() => snapshot(root), /Git/);
});

test('isolated checks reject stale inputs before executing commands',t=>{
  const root=fixture(t);
  const result=checkCopy(root,{workspaceHash:'stale',command:['node','--version']});
  assert.equal(result.status,'blocked');
});
