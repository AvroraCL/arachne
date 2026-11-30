import {PAINT,runPaintJob,paintPreviewFolder} from './paint.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
import {StringDecoder} from 'node:string_decoder';
import {ROOT,projectDir,read,list,atomic} from './store.mjs';
import {cyclesResource} from './cycles-resource.mjs';
import {renderBookmarkLimit} from './public/paint-delivery-options.mjs';
import {renderOptionsCatalog} from './public/cycles-limits.mjs';
import {textureExportPresets} from './public/texture-export-presets.mjs';
import {processRenderOptions} from './public/uv-selection-geometry.mjs';
import {callProjectFileKernel,callProjectKernel} from './project-transaction.mjs';

export const paintExportTypes=['paint-export','paint-texture-export','paint-glb-export'];
let baseUrl='',stopping=false,generation=0;
const active=new Map(),pending=new Map();
const encode=value=>Buffer.from(JSON.stringify(value));
const parse=bytes=>JSON.parse(bytes.toString('utf8'));
function jobKernel(operation,input){
  const result=callProjectKernel('jobs_call',operation,input,parse);
  if(result===undefined)throw Error('后台任务状态无效');
  return result;
}
const transition=(event,status=null,reason=null)=>jobKernel(2,encode([event,status,reason]));
export const setBaseUrl=url=>{baseUrl=url;};
export const jobUpdates=()=>generation;
export const hasPendingJobs=()=>active.size>0||pending.size>0;
const validJobId=id=>typeof id==='string'&&/^[\w-]{1,100}$/.test(id);
const safe=id=>{if(!validJobId(id))throw Error('任务ID无效');return id;};
export const jobDir=(pid,jid)=>path.join(projectDir(pid),'jobs',safe(jid));
const failedRecovery=new Map();
function damagedJob(pid,jid,reason){
  return {id:jid,projectId:pid,status:'corrupt',stage:'任务记录无法恢复',
    error:`任务 ${jid} 无法恢复：${reason}。原始 job.json 已保留。`};
}
export function getJob(pid,jid){
  const folder=jobDir(pid,jid),file=path.join(folder,'job.json');
  let result;
  try{
    result=callProjectFileKernel(folder,'jobs_call',0,encode([pid,jid]),parse);
  }catch(error){
    return damagedJob(pid,jid,`无法读取记录（${error.code||'读取失败'}）`);
  }
  if(result===undefined)throw Object.assign(Error('找不到后台任务记录'),{code:'ENOENT'});
  if(result.reason)return damagedJob(pid,jid,result.reason);
  return failedRecovery.get(file)||result.job;
}
function readSnapshot(pid,jid,revision){
  const doc=callProjectFileKernel(jobDir(pid,jid),'jobs_call',4,encode([pid,revision]),parse);
  if(doc===undefined)throw Object.assign(Error('找不到任务的冻结快照'),{code:'ENOENT'});
  if(doc===false)throw Object.assign(Error('任务快照损坏，无法读取冻结修订'),{status:422});
  if(doc===null)throw Object.assign(Error('任务快照与冻结修订不一致'),{status:409});
  return doc;
}
export function listJobs(pid){
  const dir=path.join(projectDir(pid),'jobs');
  let entries;
  try{entries=fs.readdirSync(dir,{withFileTypes:true});}
  catch(error){if(error.code==='ENOENT')return [];throw error;}
  return entries.filter(entry=>entry.isDirectory()&&validJobId(entry.name)).flatMap(entry=>{
    try{return [getJob(pid,entry.name)];}
    catch(error){if(['ENOENT','ENOTDIR'].includes(error.code))return [];throw error;}
  }).sort((a,b)=>(b.created||'').localeCompare(a.created||'')||a.id.localeCompare(b.id));
}
export function readJobLog(pid,jid){
  const tail=callProjectFileKernel(jobDir(pid,jid),'jobs_call',5,Buffer.alloc(0),parse);
  if(!tail)throw Error('无法读取任务日志');
  return {jobId:jid,...tail};
}
function update(j,patch){
  const next={...j,...patch,updated:new Date().toISOString()};
  atomic(path.join(jobDir(j.projectId,j.id),'job.json'),next);
  Object.assign(j,next);
  generation++;
}
const fileUrl=(j,name)=>`/api/projects/${j.projectId}/jobs/${j.id}/files/${name}`;
function cancelled(j){if(j.cancelRequested){const e=Error('任务已取消');e.cancelled=true;throw e;}}
function log(j,text){
  const saved=callProjectFileKernel(jobDir(j.projectId,j.id),'jobs_call',6,Buffer.from(text),()=>true);
  if(!saved)throw Error('无法写入任务日志');
}
function stage(j,message){cancelled(j);update(j,{stage:message});log(j,'\n'+message+'\n');}

export function runProcess(j,exe,args,{onLine}={}){
  cancelled(j);
  return new Promise((resolve,reject)=>{
    const env={...process.env,PYTHONUTF8:'1'};
    const child=spawn(exe,args,{cwd:ROOT,windowsHide:true,shell:false,env});
    if(!active.has(j.id))active.set(j.id,{});active.get(j.id).child=child;
    const decoder=new StringDecoder('utf8');
    let pendingLine='';
    let logFailure,progressFailure;
    const reportLine=line=>{
      if(progressFailure)return;
      try{onLine(line);}
      catch(error){progressFailure=error;child.kill();}
    };
    const append=output=>{
      if(logFailure)return;
      try{log(j,output);}
      catch(error){logFailure=error;child.kill();}
    };
    child.stdout.on('data',b=>{
      const output=decoder.write(b);append(output);
      if(!onLine)return;
      const lines=(pendingLine+output).split(/\r?\n/);pendingLine=lines.pop();
      if(pendingLine.length>65536)pendingLine='';
      for(const line of lines)reportLine(line);
    });
    child.stderr.on('data',b=>append(b.toString()));
    child.on('error',reject);child.on('close',code=>{const tail=decoder.end();if(tail)append(tail);if(onLine&&pendingLine+tail)reportLine(pendingLine+tail);const a=active.get(j.id);if(a?.child===child)delete a.child;
      if(j.cancelRequested){const e=Error('任务已取消');e.cancelled=true;reject(e);}
      else if(logFailure)reject(Error('无法写入任务日志，请检查工作台数据目录的空间和权限',{cause:logFailure}));
      else if(progressFailure)reject(progressFailure);
      else if(code!==0)reject(Error('工具执行失败，请查看运行日志'));else resolve();});
  });
}
export function mime(name){return ({'.icc':'application/vnd.iccprofile','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml','.woff2':'font/woff2','.woff':'font/woff','.ttf':'font/ttf','.otf':'font/otf','.ttc':'font/collection','.json':'application/json','.html':'text/html','.css':'text/css','.mjs':'text/javascript','.js':'text/javascript','.wasm':'application/wasm','.log':'text/plain','.glb':'model/gltf-binary'})[path.extname(name).toLowerCase()]||'application/octet-stream';}
function queuedJob(doc,type,requestId,retryOf=null,task=null){
  return {id:crypto.randomUUID(),projectId:doc.id,type,revision:doc.revision,retryOf,requestId:requestId||null,
    task:task?{labId:task.labId,taskId:task.taskId,attemptId:task.attemptId}:null,status:'queued',stage:'等待执行',created:new Date().toISOString()};
}
const planSubmission=request=>processRenderOptions({operation:'jobSubmission',catalog:renderOptionsCatalog,request});
function submissionRecord(job){
  if(!job)return null;
  const {id,type,revision,requestId,retryOf,paintSettings,renderBookmark,texturePreset,paintPreviewId,paintConfirmedAt}=job;
  return {id,type,revision,requestId,retryOf,paintSettings,renderBookmark,texturePreset,paintPreviewId,paintConfirmedAt};
}
function enqueue(doc,items){
  if(stopping)throw Object.assign(Error('工作台正在关闭'),{status:503});
  const updated=new Date().toISOString();
  const jobs=items.map(job=>({id:job.id,record:{...job,updated}}));
  const saved=callProjectFileKernel(path.join(projectDir(doc.id),'jobs'),'jobs_call',3,encode({snapshot:doc,jobs}),()=>true);
  if(!saved)throw Error('无法保存后台任务和冻结修订');
  jobKernel(7,encode(items.map(({id,type})=>[id,type])));
  for(const job of items){job.updated=updated;pending.set(job.id,job);}
  generation+=items.length;
  drain();
}
export function submitRenderBatch(doc,{revision,requestId,bookmarkIds,settings}){
  if(doc.workflowType!==PAINT)throw Error('请选择涂装工程');
  if(revision!==doc.revision)throw Object.assign(Error('工程修订已变化'),{status:409,currentRevision:doc.revision});
  const existing=typeof requestId==='string'
    ?listJobs(doc.id).filter(job=>typeof job.requestId==='string'&&job.requestId.startsWith(requestId+':')):[];
  const byId=new Map(existing.map(job=>[job.id,job]));
  const planned=planSubmission({kind:'batch',revision,requestId:requestId??null,bookmarkIds:bookmarkIds??null,
    settings:settings??null,bookmarks:doc.paint.renderBookmarks??[],existing:existing.map(submissionRecord),limit:renderBookmarkLimit});
  const next=[];
  const items=planned.map(({reuse,fields})=>{
    if(reuse)return byId.get(reuse);
    const job={...queuedJob(doc,'paint-render',fields.requestId),...fields};
    next.push(job);
    return job;
  });
  if(next.length)enqueue(doc,next);
  return items;
}
export function submit(pid,type,revision,requestId,task=null,retryOf=null,renderOptions=null){
  const previous=retryOf?getJob(pid,retryOf):null;
  const prior=requestId?listJobs(pid).find(j=>j.requestId===requestId):null;
  const {reuse,fields}=planSubmission({kind:'single',type,revision,retryOf,previous:submissionRecord(previous),
    prior:submissionRecord(prior),options:renderOptions,presets:Object.keys(textureExportPresets)});
  if(reuse)return prior;
  const doc=retryOf?readSnapshot(pid,retryOf,revision):read(pid);
  if(!retryOf&&revision!==doc.revision){const e=Error('项目版本已改变');e.status=409;throw e;}
  if((doc.workflowType===PAINT)!==type.startsWith('paint-'))throw Error('涂装任务需要对应的涂装工程');
  if(fields.paintPreviewId!==undefined){
    const current=read(pid);
    if(current.revision!==revision)throw Object.assign(Error('工程修订已变化，请重新确认当前预览'),{status:409,currentRevision:current.revision});
    paintPreviewFolder(doc,getJob(pid,fields.paintPreviewId));
    fields.paintConfirmedAt??=new Date().toISOString();
  }
  const j={...queuedJob(doc,type,requestId,retryOf,task),...fields};
  enqueue(doc,[j]);
  return j;
}
export function retryJob(pid,jid,requestId,task=null){
  const old=getJob(pid,jid);
  if(!transition('retry',old.status))throw Error('只有失败、取消或中断任务可重试');
  return submit(pid,old.type,old.revision,requestId,task,jid);
}
function drain(){
  if(stopping||!baseUrl||!pending.size)return;
  const ready=jobKernel(1,Buffer.alloc(0)).map(({id,lane})=>{
    const entry={job:pending.get(id),lane,controller:new AbortController()};
    pending.delete(id);
    active.set(id,entry);
    return entry;
  });
  for(const entry of ready){
    const {job}=entry;
    entry.done=executeJob(entry).catch(error=>{
      console.error(`无法记录任务 ${job.id} 的最终状态：${error.message}`);
      const file=path.join(jobDir(job.projectId,job.id),'job.json');
      failedRecovery.set(file,damagedJob(job.projectId,job.id,'无法保存任务状态'));
      generation++;
    }).finally(()=>{active.delete(job.id);jobKernel(9,encode(job.id));drain();});
  }
}
async function executeJob(entry){
  const {job,lane,controller}=entry,signal=controller.signal;
  try{
    update(job,transition('start'));
    const snapshot=path.join(jobDir(job.projectId,job.id),'snapshot.json');
    const doc=readSnapshot(job.projectId,job.id,job.revision);
    const registerBrowser=browser=>{entry.browser=browser;};
    const action=()=>runPaintJob(job,doc,{stage,update,runProcess,getJob,listJobs,signal,registerBrowser,snapshot});
    if(lane==='file')await action();
    else await cyclesResource.run('production',action,{signal,onQueued:()=>stage(job,'等待当前渲染任务释放设备')});
    cancelled(job);
    update(job,transition('complete'));
  }catch(error){
    if(job.cancelRequested||error.cancelled)update(job,transition('abort'));
    else{
      try{log(job,'\nERROR '+error.stack+'\n');}catch(logError){console.warn('无法记录任务日志',logError.code);}
      update(job,transition('fail',null,error.message));
    }
  }
}
export async function cancel(pid,jid){
  const pendingJob=pending.get(jid),q=pendingJob?.projectId===pid?pendingJob:null;
  const current=active.get(jid),live=q||(current?.job.projectId===pid?current.job:null);
  const j=live||getJob(pid,jid),patch=transition('cancel',j.status);
  if(!patch)return j;
  j.cancelRequested=true;
  if(q){jobKernel(8,encode(jid));pending.delete(jid);}
  const a=current?.job===j?current:null;
  let failure;
  try{update(j,patch);}catch(error){failure=error;}
  a?.controller?.abort();
  if(a?.browser)await a.browser.close().catch(()=>{});
  if(a?.child){
    const child=a.child;
    if(process.platform==='win32'&&child.pid)spawn('taskkill',['/PID',String(child.pid),'/T','/F'],{windowsHide:true,shell:false}).on('error',()=>child.kill());
    else{
      child.kill('SIGTERM');
      const force=setTimeout(()=>child.kill('SIGKILL'),1800).unref();
      child.once('close',()=>clearTimeout(force));
    }
  }
  if(q)drain();
  if(failure)throw failure;
  return j;
}
export function recover(){
  for(const project of list()){
    let jobs;
    try{jobs=listJobs(project.id);}
    catch(error){console.warn(`无法读取工程 ${project.id} 的任务目录：${error.code||error.message}`);continue;}
    for(const job of jobs){
      if(job.status==='corrupt'){console.warn(`工程 ${project.id}：${job.error}`);continue;}
      const patch=transition('interrupt',job.status);
      if(!patch)continue;
      try{update(job,patch);}
      catch(error){
        const diagnostic=damagedJob(project.id,job.id,`无法写入中断状态（${error.code||'写入失败'}）`);
        failedRecovery.set(path.join(jobDir(project.id,job.id),'job.json'),diagnostic);
        console.warn(`工程 ${project.id}：${diagnostic.error}`);
      }
    }
  }
}
export async function stop(){
  stopping=true;
  const workers=[...active.values()];
  const cancellations=await Promise.allSettled([...pending.values(),...workers.map(entry=>entry.job)]
    .map(job=>cancel(job.projectId,job.id)));
  await Promise.allSettled(workers.map(entry=>entry.done));
  for(const result of cancellations)if(result.status==='rejected')console.error('无法记录任务取消状态',result.reason);
}
