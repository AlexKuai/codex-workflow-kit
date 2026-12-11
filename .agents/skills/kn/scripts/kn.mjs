import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { Project, snapshot } from './project.mjs';
import { checkCopy } from './check-copy.mjs';
import { transition } from './workflow.mjs';
import { startBrowserWindow, browserObservations } from './observations.mjs';

const own = (obj,key) => Object.hasOwn(obj,key);
const readOnly = new Set(['status','list','show']);

function material(root, file) {
  if (typeof file !== 'string' || !file || path.isAbsolute(file)) throw Error('markdownFile 必须为项目内相对路径。');
  const actual = fs.realpathSync(path.resolve(root,file));
  const rel = path.relative(root,actual);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel) || !fs.statSync(actual).isFile()) {
    throw Error('markdownFile 必须指向项目内的文件。');
  }
  return fs.readFileSync(actual,'utf8').replace(/^\uFEFF/,'');
}
function taskName(project, input) {
  let base = input.slug ?? (input.requirement.toLowerCase().match(/[a-z0-9]+/g) ?? []).join('-').slice(0,44).replace(/-$/,'');
  if (!base) base = 'task-' + randomUUID().slice(0,8);
  if (typeof base !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(base) || base.length > 64 || ['constructor','prototype'].includes(base)) {
    throw Error('slug 应为 1–64 位小写英文、数字及连字符。');
  }
  let name = base;
  for (let i=2; own(project.index.tasks,name); i++) name = base + '-' + i;
  return name;
}
function show(task,input) {
  if (input.section === 'requirement') return {requirement:task.requirement};
  if (input.section === 'decisions') return {decisions:task.decisions ?? []};
  const key = {plan:'plans',delivery:'deliveries',review:'reviews'}[input.section];
  if (!['plans','deliveries','reviews'].includes(key)) throw Error('show 需要 section: plan/delivery/review/decisions/requirement。');
  const rows = task[key];
  const row = rows.findLast(r => (input.version == null || r.version === input.version) &&
    (key !== 'reviews' || !input.target || r.target === input.target));
  if (!row) throw Error('没有匹配的记录。');
  // Large file digests are internal provenance, not review material.
  return JSON.parse(JSON.stringify(row,(k,v)=> k === 'files' && v && !Array.isArray(v) && typeof v==='object' ? undefined : v));
}

function run(action,input) {
  const root = fs.realpathSync(process.cwd());
  const thread = process.env.CODEX_THREAD_ID || process.env.CODEX_SESSION_ID;
  if (!thread || ['__proto__','prototype','constructor'].includes(thread)) throw Error('请在当前 Codex 会话中运行 KN；缺少会话标识。');
  if (own(input,'markdownFile')) {
    if (own(input,'content')) throw Error('仅提供 markdownFile 或 content 之一。');
    input.content = material(root,input.markdownFile);
    delete input.markdownFile;
  }
  const project = new Project(root);
  const {bindings,tasks} = project.index;
  const bound = own(bindings,thread) ? bindings[thread] : null;
  const list = () => Object.entries(tasks).map(([id,item])=>({id,title:item.title,bound:id===bound,active:!!item.owner}));
  if (action === 'list') return {tasks:list()};
  if (action === 'use') {
    const selected = project.read(input.id);
    if (bound !== input.id && bound && tasks[bound].owner === thread) throw Error('先完成或恢复当前阶段，再切换任务。');
    const owner = tasks[input.id].owner;
    if (owner && owner !== thread) {
      const current = snapshot(root);
      const baseline = selected.active.baseline?.files;
      const changedPaths = baseline ? [...new Set([...Object.keys(baseline),...Object.keys(current.files)])]
        .filter(p => baseline[p] !== current.files[p]).sort() : [];
      if (input.takeover !== true || input.expectedOwner !== owner ||
          input.expectedTicket !== selected.active.ticket || input.expectedHash !== current.hash) {
        return {id:selected.id,requiresTakeover:true,stage:selected.active.kind,expectedOwner:owner,
          expectedTicket:selected.active.ticket,expectedHash:current.hash,changedPaths,
          message:'请先确认原会话已停止，核对已写入文件，再明确接管。'};
      }
      if (bindings[owner] === selected.id) delete bindings[owner];
      bindings[thread]=selected.id;
      const oldTicket = selected.active.ticket;
      selected.transfers ??= [];
      selected.transfers.push({from:owner,to:thread,ticket:oldTicket,at:new Date().toISOString()});
      if (selected.active.kind === 'review') {
        selected.interruptedReview = selected.active;
        if (selected.pendingQuestion?.ticket === oldTicket) {
          selected.transfers.at(-1).interruptedQuestion = selected.pendingQuestion;
          selected.pendingQuestion = null;
        }
        selected.active=null;
      } else {
        selected.active.ticket=randomUUID();
        selected.active.author=thread;
        if (selected.pendingQuestion?.ticket === oldTicket) selected.pendingQuestion.ticket=selected.active.ticket;
      }
      project.commit(selected,selected.active ? thread : null);
      return {id:selected.id,nextCommand:'$kn',message:'已接管。核对状态后接续当前阶段。'};
    }
    bindings[thread]=selected.id;
    project.commit();
    return {id:selected.id,nextCommand:'$kn',message:'已绑定任务。'};
  }
  let task;
  const create = action === 'plan' && (!bound || input.newTask === true);
  if (create) {
    if (bound && tasks[bound].owner === thread) throw Error('请先完成当前活动阶段。');
    if (typeof input.requirement !== 'string' || !input.requirement.trim()) throw Error('请提供新任务的代码需求。');
    const id = taskName(project,input);
    task={id,requirement:input.requirement.trim(),plans:[],deliveries:[],reviews:[]};
    bindings[thread]=id;
  } else if (bound) task=project.read(bound);
  else if (action === 'status') return {id:null,tasks:list(),nextCommand:'$kn-plan <代码需求>',message:'可开始新任务，也可明确选择已有任务。'};
  else throw Error('当前会话尚未绑定任务，请用 $kn 选择任务或 $kn-plan 新建。');
  if (input.taskId != null && input.taskId !== task.id) throw Error('任务绑定已变化，请用 $kn 核对。');
  if (action === 'check-copy') {
    const ticket=task.active;
    if (!ticket || ticket.kind!=='review' || ticket.target!=='delivery' || ticket.ticket!==input.ticket ||
        tasks[task.id]?.owner!==thread) throw Error('请使用当前成果评审票据。');
    if (input.workspaceHash !== ticket.snapshot.hash) throw Error('请使用本轮评审所绑定的工作区指纹。');
    const evidence=checkCopy(root,input);
    task.copyChecks ??= [];
    task.copyChecks.push({ticket:input.ticket,deliveryVersion:ticket.version,required:true,command:input.command,expectedOutput:input.expectedOutput,
      workspaceHash:input.workspaceHash,at:new Date().toISOString(),...evidence});
    project.commit(task,thread);
    return evidence;
  }
  if (action === 'show') return {taskId:task.id,...show(task,input)};
  if (!readOnly.has(action)) {
    if (tasks[task.id]?.owner && tasks[task.id].owner !== thread) throw Error('此阶段属于另一个主会话。');
    if (['implement','fix'].includes(action)) {
      for (const [id,item] of Object.entries(tasks)) {
        if (id !== task.id && item.owner && ['implement','fix'].includes(project.read(id).active?.kind)) {
          throw Error('同一工作区已有写入进行中，请先完成该任务。');
        }
      }
    }
  }
  let workspace;
  const ctx={thread,now:new Date().toISOString(),snapshot:()=>workspace ??= snapshot(root),
    startBrowserWindow: id=>startBrowserWindow(root,id), browserObservations: cursor=>browserObservations(root,cursor)};
  const result = transition(task,action,input,ctx);
  if (!readOnly.has(action)) project.commit(task,task.active ? thread : null);
  return {taskId:task.id,...result};
}

try {
  const [action='status',...args]=process.argv.slice(2);
  if (args.some(arg=>arg!=='--stdin')) throw Error('用法：kn.mjs <action> [--stdin]');
  const raw=args.includes('--stdin') ? fs.readFileSync(0,'utf8').replace(/^\uFEFF/,'').trim() : '';
  const input=raw ? JSON.parse(raw) : {};
  if (!input || typeof input!=='object' || Array.isArray(input)) throw Error('输入应为 JSON 对象。');
  console.log(JSON.stringify(run(action,input)));
} catch(error) {
  console.error(JSON.stringify({error:error.message}));
  process.exitCode=1;
}
