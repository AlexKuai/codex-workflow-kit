import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root=fileURLToPath(new URL('../.agents/skills/',import.meta.url));
const entries=['kn','kn-fix','kn-implement','kn-plan','kn-review'];
assert.deepEqual(fs.readdirSync(root).sort(),entries,'Unexpected distributed skills');
const files={};
function visit(dir) {
  for (const name of fs.readdirSync(path.join(root,dir)).sort()) {
    const rel=dir ? dir+'/'+name : name;
    const file=path.join(root,rel);
    const stat=fs.lstatSync(file);
    if (stat.isDirectory()) {visit(rel);continue;}
    assert.ok(stat.isFile(),'Unexpected non-file '+rel);
    if (rel==='kn/manifest.json') continue;
    const body=fs.readFileSync(file,'utf8').replace(/\r\n/g,'\n');
    files[rel]=createHash('sha256').update(body).digest('hex');
    if (rel.endsWith('.md')) for (const match of body.matchAll(/\[[^\]]*\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g)) {
      if (/^(?:https?:|#)/.test(match[1])) continue;
      const link=path.resolve(path.dirname(file),match[1].split('#')[0]);
      assert.ok(link.startsWith(root) && fs.existsSync(link),'Invalid link '+rel+' -> '+match[1]);
    }
  }
}
visit('');
for (const name of entries) {
  const front=fs.readFileSync(path.join(root,name,'SKILL.md'),'utf8');
  assert.ok(new RegExp('^name: '+name+'\\r?$','m').test(front),name);
  assert.match(fs.readFileSync(path.join(root,name,'agents/openai.yaml'),'utf8'),/allow_implicit_invocation:\s*false/);
}
const target=path.join(root,'kn','manifest.json');
const json=JSON.stringify({skills:entries,files},null,2)+'\n';
if (process.argv.includes('--write')) fs.writeFileSync(target,json);
else assert.equal(fs.readFileSync(target,'utf8').replace(/\r\n/g,'\n'),json,'Regenerate distribution manifest');
console.log(entries.length+' KN skills, '+Object.keys(files).length+' distribution files verified');
