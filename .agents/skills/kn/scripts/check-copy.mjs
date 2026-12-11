import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { snapshot } from './project.mjs';

const blocked = reason => ({status:'blocked',reason});
const secret = /(?:^|\/)(?:\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|\.git|\.codex|\.agents|\.aws|\.ssh)(?:\/|$)|\.(?:pem|p12|pfx|key)$/i;

// Explicitly invoked by the host, using the command selected for this check.
// The probe and the test process inherit the same native sandbox. The probe
// only opens the original ordinary file; it never changes its contents.
const probe = `
const fs=require('node:fs'), cp=require('node:child_process');
const [source,probe,...argv]=process.argv.slice(1);
try {fs.closeSync(fs.openSync(source,'r'));fs.closeSync(fs.openSync(probe,'wx'));}
catch {process.exit(120)}
try {fs.closeSync(fs.openSync(source,'r+'));process.exit(120)}
catch(e){if(!['EACCES','EPERM','EROFS'].includes(e.code))process.exit(120)}
fs.unlinkSync(probe);
process.stdout.write('KN_SANDBOX_READY\\n');
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
  /^(?:path|pathext|systemroot|windir|comspec|temp|tmp|tmpdir|lang|lc_all|tz)$/i.test(key)));
const r=cp.spawnSync(argv[0],argv.slice(1),{env,shell:false,stdio:'inherit',windowsHide:true});
if(r.error){console.error(r.error.message);process.exit(121)}
process.exit(r.status ?? 121)`;

export function checkCopy(root,input) {
  if (!Array.isArray(input.command) || !input.command.length ||
      input.command.some(a=>typeof a!=='string'||a.includes('\0')) || !input.command[0]) throw Error('需要 command argv 数组。');
  if (input.expectedOutput !== undefined && typeof input.expectedOutput !== 'string') throw Error('expectedOutput 应为字符串。');
  const before=snapshot(root);
  if (!input.workspaceHash || input.workspaceHash!==before.hash) return blocked('交付指纹已变化，请重新打开评审。');
  const entries=Object.entries(before.files).filter(([name])=>!secret.test(name));
  if (entries.some(([,value])=>value.startsWith('link:'))) return blocked('副本包含符号链接，请提供可独立复现的普通文件。');
  if (entries.length>20000) return blocked('副本超过 20000 个文件。');
  const temp=fs.realpathSync(os.tmpdir());
  const rel=path.relative(root,temp);
  if (!rel || (!rel.startsWith('..'+path.sep) && rel!=='..' && !path.isAbsolute(rel))) return blocked('临时目录必须位于项目外。');
  const dir=fs.mkdtempSync(path.join(temp,'kn-check-'));
  try {
    let bytes=0, source;
    for (const [name] of entries) {
      const original=path.join(root,name), dest=path.join(dir,name);
      const resolved=fs.realpathSync(original);
      if (path.relative(root,resolved)!==path.normalize(name)) return blocked('源路径已变化，请重新取证。');
      const s=fs.lstatSync(original);
      if (!s.isFile() || (bytes+=s.size)>64*1024*1024) return blocked('副本文件类型或大小不受支持。');
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      fs.copyFileSync(original,dest,fs.constants.COPYFILE_EXCL);
      fs.chmodSync(dest,0o600|(s.mode&0o111));
      if (!source) try {fs.closeSync(fs.openSync(original,'r+'));source=original;} catch {}
    }
    if (!source || snapshot(root).hash!==before.hash) return blocked('无法核实可写原件和一致的副本。');
    const copied = snapshot(dir).files;
    if (entries.some(([name, fingerprint]) => copied[name] !== fingerprint) || Object.keys(copied).length !== entries.length) {
      return blocked('副本内容与本轮评审指纹不一致。');
    }
    // No shell, no turns, no AI sessions. Managed config remains in force.
    const r=spawnSync('codex',['sandbox','--cd',dir,'--permission-profile',':workspace','--include-managed-config','--',
      process.execPath,'-e',probe,source,path.join(dir,'.kn-probe-'+path.basename(dir)),...input.command],
      {cwd:dir,encoding:'utf8',windowsHide:true,timeout:120000,maxBuffer:2*1024*1024,
       env:{...process.env,NODE_OPTIONS:'',NODE_PATH:'',TMPDIR:dir,TMP:dir,TEMP:dir}});
    const prefix='KN_SANDBOX_READY\n', stdout=(r.stdout??'').replace(/\r\n/g,'\n');
    if (r.error || !stdout.startsWith(prefix) || r.status==null || r.status===121) return blocked('沙箱未完成检查：'+(r.error?.message||r.stderr||'权限探针失败').slice(-1000));
    if (snapshot(root).hash!==before.hash) return blocked('检查期间原项目发生变化。');
    const output=stdout.slice(prefix.length);
    const match=input.expectedOutput===undefined || output.replace(/\n$/,'')===input.expectedOutput.replace(/\r\n/g,'\n').replace(/\n$/,'');
    return {status:r.status===0 && match?'passed':'failed',workspaceHash:before.hash,command:input.command,
      exitCode:r.status,matched:match,stdout:output.slice(-4000),stderr:(r.stderr??'').slice(-2000)};
  } finally {fs.rmSync(dir,{recursive:true,force:true,maxRetries:4});}
}
