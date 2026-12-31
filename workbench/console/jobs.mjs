import {resolveViewLayer} from './public/render-view-layers.mjs';
import {PAINT,runPaintJob,paintPreviewFolder,refreshLinkedDrawings} from './paint.mjs';
import fs from 'node:fs';
import {constants as buffers} from 'node:buffer';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnOwnedWorker,stopOwnedWorker} from './owned-worker.mjs';
import {ROOT,projectDir,read,list} from './store.mjs';
import {renderOptionsCatalog} from './public/render-limits.mjs';
import {processRenderOptions} from './public/uv-selection-geometry.mjs';
import {callProjectFileKernel,callProjectKernel,callProjectStorage,createJobOutput,projectSnapshot,readFrozenJob,writeJobUpdate} from './project-transaction.mjs';

export const paintExportTypes=['paint-export','paint-texture-export','paint-glb-export'];
let baseUrl='';
const active=new Map();
const pendingRenderers=new Map();
const empty=Buffer.alloc(0);
const encode=value=>Buffer.from(JSON.stringify(value));
const parse=bytes=>JSON.parse(bytes.toString('utf8'));
function jobKernel(operation,input){
  const result=callProjectKernel('jobs_call',operation,input,parse);
  if(result===undefined)throw Error('后台任务状态无效');
  return result;
}
const transition=(event,status=null,reason=null)=>jobKernel(2,encode([event,status,reason]));
function rememberTerminal(job,status,error){
  jobKernel(13,encode([job.projectId,job.id,status,typeof error.code==='string'?error.code:null,new Date().toISOString()]));
  wakeJob(job);
}
export const setBaseUrl=url=>{baseUrl=url;};
export const hasPendingJobs=()=>jobKernel(4,empty);
const validJobId=id=>typeof id==='string'&&/^[\w-]{1,100}$/.test(id);
const safe=id=>{if(!validJobId(id))throw Error('任务ID无效');return id;};
const jobsRoot=pid=>path.join(projectDir(pid),'jobs');
const fileKernel=(folder,operation,request)=>callProjectFileKernel(folder,'jobs_call',operation,encode(request),parse);
export const jobDir=(pid,jid)=>path.join(jobsRoot(pid),safe(jid));
export function getJob(pid,jid){
  const result=fileKernel(jobsRoot(pid),0,[pid,safe(jid)]);
  if(result===undefined)throw Object.assign(Error('找不到后台任务记录'),{code:'ENOENT'});
  return result;
}
// A job may have several CLI consumers. Only hold listeners during an
// explicit, bounded wait. Ordinary UI status reads remain immediate.
const completionWaits=new Map();
const pendingJob=job=>job.status==='queued'||job.status==='running';
const waitKey=(pid,jid)=>pid+':'+jid;
function wakeJob(job){
  const readers=completionWaits.get(waitKey(job.projectId,job.id));
  if(readers)for(const wake of readers)wake();
}
export async function waitForJob(pid,jid,milliseconds,connection){
  const current=getJob(pid,jid);
  const delay=Math.min(2000,Number(milliseconds));
  if(!(delay>0)||!pendingJob(current)||connection.destroyed)return current;
  // Reading and subscribing are synchronous with respect to update().
  const key=waitKey(pid,jid);
  const readers=completionWaits.get(key)??new Set();
  completionWaits.set(key,readers);
  await new Promise(resolve=>{
    const timer=setTimeout(wake,delay);
    function wake(){
      clearTimeout(timer);
      connection.off('close',wake);
      readers.delete(wake);
      if(!readers.size)completionWaits.delete(key);
      resolve();
    }
    readers.add(wake);
    connection.once('close',wake);
  });
  // Use the same durable (or recovered) receipt as a fresh status query.
  return connection.destroyed?current:getJob(pid,jid);
}
function readSnapshot(pid,jid,revision){
  const doc=readFrozenJob(jobDir(pid,jid),pid,revision);
  if(doc===undefined)throw snapshotError('missing');
  if(doc===false)throw snapshotError('invalid');
  if(doc===null)throw snapshotError('revision');
  return doc;
}
const workflowError=()=>Error('涂装任务需要对应的涂装工程');
function snapshotError(reason){
  switch(reason){
    case 'missing':return Object.assign(Error('找不到任务的冻结快照'),{code:'ENOENT'});
    case 'invalid':return Object.assign(Error('任务快照损坏，无法读取冻结修订'),{status:422});
    case 'revision':return Object.assign(Error('任务快照与冻结修订不一致'),{status:409});
    case 'workflow':return workflowError();
    default:return Error('无法读取任务的冻结快照');
  }
}
function jobFolders(dir){
  let entries;
  try{entries=fs.readdirSync(dir,{withFileTypes:true});}
  catch(error){if(error.code==='ENOENT')return [];throw error;}
  return entries.filter(entry=>entry.isDirectory()).map(entry=>entry.name);
}
export function snapshotWithJobs(request,document){
  const folder=jobsRoot(request.id),jobIds=jobFolders(folder);
  return projectSnapshot({...request,jobIds},folder,document);
}
export function listJobs(pid){
  const dir=jobsRoot(pid);
  const jobs=fileKernel(dir,10,[pid,jobFolders(dir)]);
  if(!jobs)throw Error('无法读取后台任务列表');
  return jobs;
}
export function latestViewportBake(pid){
  const dir=jobsRoot(pid);
  const result=fileKernel(dir,18,[pid,jobFolders(dir)]);
  if(result===undefined)throw Error('无法读取视口烘焙记录');
  return result;
}
export function reusableBakeJobIds(pid,revision){
  const dir=jobsRoot(pid);
  const result=fileKernel(dir,19,[pid,jobFolders(dir),revision]);
  if(!result)throw Error('无法读取可复用的烘焙任务');
  return result;
}
function jobsForRequest(pid,requestId,mode){
  const dir=jobsRoot(pid);
  const jobs=fileKernel(dir,16,[pid,jobFolders(dir),requestId,mode]);
  if(jobs===undefined)throw Error('无法查询后台任务请求记录');
  return jobs;
}
export function readJobLog(pid,jid){
  const tail=callProjectFileKernel(jobDir(pid,jid),'jobs_call',5,Buffer.alloc(0),parse);
  if(!tail)throw Error('无法读取任务日志');
  return {jobId:jid,...tail};
}
// The caller supplies a job ID, never a process ID. Read current memory
// only on demand, without writing samples into jobs or invalidating ETags.
export function jobUsage(pid,jid){
  const folder=jobDir(pid,jid);
  const entry=active.get(jid);
  const owned=entry?.job.projectId===pid?entry:null;
  const position=jobKernel(20,encode([pid,jid]));
  const child=owned?.child;
  let workerBytes=null;
  if(child?.pid&&child.exitCode===null&&child.signalCode===null){
    const now=performance.now();
    if(owned.sample?.child!==child||now-owned.sample.time>=900){
      let rss=null;
      try{rss=callProjectStorage(folder,'owned-job-memory',child.pid);}
      catch{/* Older tools or processes that just exited have no sample. */}
      owned.sample={child,time:now,bytes:Number.isSafeInteger(rss)&&rss>0?rss:null};
    }
    workerBytes=owned.sample.bytes;
  }
  return {position,workerBytes,serviceBytes:process.memoryUsage.rss()};
}
function update(j,patch){
  const next=writeJobUpdate(jobsRoot(j.projectId),j,patch,new Date().toISOString());
  if(!next)throw Error('无法保存后台任务状态');
  Object.assign(j,next);
  if(!pendingJob(j))wakeJob(j);
}
const fileUrl=(j,name)=>`/api/projects/${j.projectId}/jobs/${j.id}/files/${name}`;
function cancelled(j){if(j.cancelRequested){const e=Error('任务已取消');e.cancelled=true;throw e;}}
function log(j,text){
  const saved=callProjectFileKernel(jobDir(j.projectId,j.id),'jobs_call',6,Buffer.from(text),()=>true);
  if(!saved)throw Error('无法写入任务日志');
}
function stage(j,message,progress={phase:'stage'}){
  cancelled(j);
  update(j,{stage:message,progress});
  log(j,'\n'+message+'\n');
}

export function runProcess(j,exe,args,{onLine}={}){
  cancelled(j);
  return new Promise((resolve,reject)=>{
    const env=process.env;
    const output=createJobOutput(jobDir(j.projectId,j.id),Boolean(onLine));
    let child;
    try{child=spawnOwnedWorker(exe,args,{cwd:ROOT,env});}
    catch(error){output.dispose();reject(error);return;}
    const entry=active.get(j.id);
    if(entry)entry.child=child;
    let logFailure,progressFailure;
    const record=(consume,bytes)=>{
      if(logFailure)return;
      let lines;
      try{lines=consume(bytes);}
      catch(error){logFailure=error;stopOwnedWorker(child);return;}
      if(!onLine||progressFailure)return;
      try{for(const line of lines)onLine(line);}
      catch(error){progressFailure=error;stopOwnedWorker(child);}
    };
    child.stdout.on('data',bytes=>record(output.stdout,bytes));
    child.stderr.on('data',bytes=>record(output.stderr,bytes));
    child.on('error',reject);
    child.on('close',code=>{
      record(output.finish);
      output.dispose();
      if(entry?.child===child)delete entry.child;
      if(j.cancelRequested){const e=Error('任务已取消');e.cancelled=true;reject(e);}
      else if(logFailure)reject(Error('无法写入任务日志，请检查工作台数据目录的空间和权限',{cause:logFailure}));
      else if(progressFailure)reject(progressFailure);
      else if(code!==0)reject(Error('工具执行失败，请查看运行日志'));
      else resolve();
    });
  });
}
export function mime(name){return ({'.icc':'application/vnd.iccprofile','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml','.woff2':'font/woff2','.woff':'font/woff','.ttf':'font/ttf','.otf':'font/otf','.ttc':'font/collection','.json':'application/json','.html':'text/html','.css':'text/css','.mjs':'text/javascript','.js':'text/javascript','.wasm':'application/wasm','.log':'text/plain','.glb':'model/gltf-binary'})[path.extname(name).toLowerCase()]||'application/octet-stream';}
const planSubmission=request=>processRenderOptions({operation:'jobSubmission',catalog:renderOptionsCatalog,request});
function submissionRecord(job){
  if(!job)return null;
  const {id,type,revision,requestId,retryOf,paintSettings,renderBookmark,texturePreset,textureSize,paintPreviewId,paintConfirmedAt}=job;
  return {id,type,revision,requestId,retryOf,paintSettings,renderBookmark,texturePreset,textureSize,paintPreviewId,paintConfirmedAt,
    legacyRender:Boolean(job.cycles||job.passesUrl)};
}
function enqueue(pid,items,{doc,retryOf,revision,renderer}){
  if(!jobKernel(7,empty))throw Object.assign(Error('工作台正在关闭'),{status:503});
  const submissions=items.map(item=>({id:crypto.randomUUID(),created:new Date().toISOString(),...item}));
  const updated=new Date().toISOString();
  const folder=jobsRoot(pid);
  const jobs=retryOf
    ?callProjectStorage(folder,'job-retry-publish',[pid,retryOf,revision,buffers.MAX_STRING_LENGTH,submissions,updated])
    :callProjectStorage(folder,'job-publish',[doc,submissions,updated]);
  if(jobs?.snapshotError)throw snapshotError(jobs.snapshotError);
  if(!jobs)throw Error('无法保存后台任务和冻结修订');
  jobKernel(3,encode(jobs));
  if(renderer)pendingRenderers.set(jobs[0].id,renderer.run);
  drain();
  return jobs.map(job=>active.get(job.id)?.job??job);
}
export function submitViewLayers(doc,{revision,requestId,names,settings}){
  if(doc.workflowType!==PAINT||!Array.isArray(names)||!names.length||new Set(names).size!==names.length||
    names.some(name=>typeof name!=='string')||typeof requestId!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(requestId))
    throw Error('视图层请求无效');
  if(revision!==doc.revision)throw Object.assign(Error('工程修订已变化'),{status:409});
  const existing=jobsForRequest(doc.id,requestId+':','prefix');
  const drafts=names.map((viewLayer,index)=>{
    const {samples}=resolveViewLayer(doc,viewLayer);
    const key=requestId+':'+index,prior=existing.find(job=>job.requestId===key);
    const {fields}=planSubmission({kind:'single',type:'paint-render',revision,retryOf:null,previous:null,
      prior:submissionRecord(prior),options:{settings:{...settings,viewLayer,samples}}});
    return {type:'paint-render',requestId:key,fields,prior};
  });
  if(existing.length){
    if(existing.length!==names.length||drafts.some(d=>!d.prior))throw Error('请求编号已用于其他视图层');
    return drafts.map(d=>d.prior);
  }
  return enqueue(doc.id,drafts.map(({type,requestId,fields})=>({type,fields:{...fields,requestId}})),{doc});
}
export function submitRenderBatch(doc,{revision,requestId,bookmarkIds,settings}){
  if(doc.workflowType!==PAINT)throw Error('请选择涂装工程');
  if(revision!==doc.revision)throw Object.assign(Error('工程修订已变化'),{status:409,currentRevision:doc.revision});
  if(settings?.viewLayer!==undefined){
    const {samples}=resolveViewLayer(doc,settings.viewLayer);
    settings={...settings,samples};
  }
  const existing=typeof requestId==='string'
    ?jobsForRequest(doc.id,requestId+':','prefix'):[];
  const byId=new Map(existing.map(job=>[job.id,job]));
  const planned=planSubmission({kind:'batch',revision,requestId:requestId??null,bookmarkIds:bookmarkIds??null,
    settings:settings??null,bookmarks:doc.paint.renderBookmarks??[],existing:existing.map(submissionRecord)});
  const drafts=planned.filter(item=>!item.reuse).map(({fields})=>({type:'paint-render',fields}));
  const jobs=drafts.length?enqueue(doc.id,drafts,{doc}):[];
  let index=0;
  return planned.map(({reuse})=>reuse?byId.get(reuse):jobs[index++]);
}
export function submit(pid,type,revision,requestId,task=null,retryOf=null,renderOptions=null,renderer=null){
  return submitJob(pid,type,revision,requestId,task,retryOf?getJob(pid,retryOf):null,renderOptions,renderer);
}
function submitJob(pid,type,revision,requestId,task,previous,renderOptions,renderer){
  if(previous?.extensionRenderer)throw Error('请从插件重新提交外部渲染任务');
  const retryOf=previous?.id??null;
  const prior=requestId?jobsForRequest(pid,requestId,'exact'):null;
  let doc;
  if(!previous&&renderOptions?.settings?.viewLayer!==undefined){
    if(renderer||type!=='paint-render')throw Error('视图层仅支持内置出图');
    doc=read(pid);
    if(revision!==doc.revision)throw Object.assign(Error('项目版本已改变'),{status:409});
    const {samples}=resolveViewLayer(doc,renderOptions.settings.viewLayer);
    renderOptions={...renderOptions,settings:{...renderOptions.settings,samples}};
  }
  const {reuse,fields}=planSubmission({kind:'single',type,revision,retryOf,previous:submissionRecord(previous),
    prior:submissionRecord(prior),options:renderOptions});
  if(type==='paint-render'){
    const native=(previous??renderOptions)?.nativeTrace===true;
    if(reuse&&native!==(prior.nativeTrace===true))throw Error('请求编号已用于其他渲染器');
    if(native)fields.nativeTrace=true;
  }
  if(reuse)return prior;
  if(!previous){
    doc??=read(pid);
    if(revision!==doc.revision)throw Object.assign(Error('项目版本已改变'),{status:409});
  }else if(fields.paintPreviewId!==undefined){
    doc=readSnapshot(pid,retryOf,revision);
  }
  if(doc&&(doc.workflowType===PAINT)!==type.startsWith('paint-'))throw workflowError();
  if(fields.paintPreviewId!==undefined){
    const current=read(pid);
    if(current.revision!==revision)throw Object.assign(Error('工程修订已变化，请重新确认当前预览'),{status:409,currentRevision:current.revision});
    paintPreviewFolder(doc,getJob(pid,fields.paintPreviewId));
    fields.paintConfirmedAt??=new Date().toISOString();
  }
  if(renderer)fields.extensionRenderer={id:renderer.id,version:renderer.version};
  const [job]=enqueue(pid,[{type,requestId:requestId||null,retryOf,task:task||null,fields}],{doc,retryOf,revision,renderer});
  return job;
}
export function retryJob(pid,jid,requestId,task=null,requiredType){
  const old=getJob(pid,jid);
  if(requiredType&&old.type!==requiredType)throw Error('只能重试出图任务');
  if(!transition('retry',old.status))throw Error('只有失败、取消或中断任务可重试');
  return submitJob(pid,old.type,old.revision,requestId,task,old,null);
}
function drain(){
  if(!baseUrl)return;
  const ready=jobKernel(1,empty).map(job=>{
    const entry={job,controller:new AbortController()};
    active.set(job.id,entry);
    return entry;
  });
  for(const entry of ready){
    const {job}=entry;
    entry.done=executeJob(entry).catch(error=>{
      console.error(`无法记录任务 ${job.id} 的最终状态：${error.message}`);
      rememberTerminal(job,job.cancelRequested?'cancelled':'failed',error);
    }).finally(()=>{active.delete(job.id);jobKernel(9,encode(job.id));drain();});
  }
}
async function executeJob(entry){
  const {job,controller}=entry,signal=controller.signal;
  try{
    const renderExtension=pendingRenderers.get(job.id);
    pendingRenderers.delete(job.id);
    if(!!job.extensionRenderer!==!!renderExtension)throw Error('外部渲染任务需要重新授权');
    update(job,{...transition('start'),startedAt:new Date().toISOString()});
    const snapshot=path.join(jobDir(job.projectId,job.id),'snapshot.json');
    const doc=readSnapshot(job.projectId,job.id,job.revision);
    await runPaintJob(job,doc,{renderExtension,stage,update,runProcess,getJob,reusableBakeJobIds,signal,snapshot});
    cancelled(job);
    let drawingSync;
    if(job.type==='paint-render'){
      try{drawingSync=await refreshLinkedDrawings(doc,job,jobDir(job.projectId,job.id),signal);}
      catch(error){drawingSync='保留原底图，'+error.message;}
      cancelled(job);
    }
    update(job,{...transition('complete'),...(drawingSync&&{drawingSync})});
  }catch(error){
    if(job.cancelRequested||error.cancelled)update(job,transition('abort'));
    else{
      try{log(job,'\nERROR '+error.stack+'\n');}catch(logError){console.warn('无法记录任务日志',logError.code);}
      update(job,transition('fail',null,error.message));
    }
  }
}
// Only remove entries that are still waiting when the request reaches the
// scheduler. A job may have started since the UI captured the selection.
export function cancelWaiting(pid,ids){
  if(!Array.isArray(ids)||!ids.every(validJobId))throw Error('排队任务列表无效');
  const removed=[];
  for(const id of new Set(ids)){
    const queued=jobKernel(8,encode([pid,id]));
    if(!queued)continue;
    cancelQueued(queued);
    removed.push(id);
  }
  drain();
  return {cancelled:removed};
}
function cancelQueued(job){
  pendingRenderers.delete(job.id);
  try{update(job,transition('cancel',job.status));}
  catch(error){rememberTerminal(job,'cancelled',error);return getJob(job.projectId,job.id);}
  return job;
}
export async function cancel(pid,jid){
  const q=jobKernel(8,encode([pid,safe(jid)]));
  if(q){
    try{return cancelQueued(q);}finally{drain();}
  }
  const current=active.get(jid),live=current?.job.projectId===pid?current.job:null;
  const j=live||getJob(pid,jid),patch=transition('cancel',j.status);
  if(!patch)return j;
  j.cancelRequested=true;
  const a=current?.job===j?current:null;
  let failure;
  try{update(j,patch);}catch(error){failure=error;}
  // Acknowledge the saved state. The worker keeps its queue slot until cleanup finishes.
  a?.controller?.abort();
  if(a?.child)stopOwnedWorker(a.child);
  if(failure)throw failure;
  return j;
}
export function recover(){
  for(const project of list()){
    try{
      const dir=jobsRoot(project.id);
      const warnings=fileKernel(dir,11,[project.id,jobFolders(dir),new Date().toISOString()]);
      if(!warnings)throw Error('无法恢复后台任务');
      for(const warning of warnings)console.warn(`工程 ${project.id}：${warning}`);
    }catch(error){console.warn(`无法读取工程 ${project.id} 的任务目录：${error.code||error.message}`);}
  }
}
export async function stop(){
  const waiting=jobKernel(14,empty);
  const workers=[...active.values()];
  const cancellations=await Promise.allSettled([...waiting,...workers.map(({job})=>[job.projectId,job.id])]
    .map(([project,id])=>cancel(project,id)));
  await Promise.allSettled(workers.map(entry=>entry.done));
  for(const result of cancellations)if(result.status==='rejected')console.error('无法记录任务取消状态',result.reason);
}
