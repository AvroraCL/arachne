import {cloneProject} from './project-snapshot-clone.mjs';
import {getHeapStatistics} from 'node:v8';
import {isDeepStrictEqual} from 'node:util';
import {applyCapacity,capacity} from './public/uv-selection-geometry.mjs';
import {checkProjectGrowth} from './public/project-capacity.mjs';
import {readMachinePolicy,retainedSteps,checkpointWithCopy} from './studio-storage.mjs';
import {dataDirectory} from './release-paths.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {unifyProjectImageColors} from './public/image-color-spaces.mjs';
import {callProjectStorage,replaceJsonFile} from './project-transaction.mjs';
import {resolveSource,portableSource,workspacePathLayout} from './workspace-paths.mjs';
import {listProjectRecords,readProjectRecord,readProjectRecordBytes,readProjectSnapshotRecord,readProjectHead,publishNewProject,recoverProjectTransaction} from './project-transaction.mjs';
import {prepareProjectFork} from './file-fingerprint.mjs';
import {listEditJournals,recordEdit,finishJournal,restoreEdit} from './edit-recovery.mjs';
import {brushDraft,changedProjectFile,commitDraftBatch,commitProjectRevision,draftDelta,listProjectHistory,moveProjectHistory,startDraftCommit} from './project-history-store.mjs';

export const ROOT=path.dirname(fileURLToPath(import.meta.url));
export const DATA=dataDirectory(ROOT);
const projects=path.join(DATA,'projects');
fs.mkdirSync(projects,{recursive:true});
export function syncCapacity(){
  process.env.ARACHNE_CAPACITY=applyCapacity(readMachinePolicy(DATA));
}
syncCapacity();
// Workers and offline Chromium launches inherit the same startup selection.
process.env.ARACHNE_GPU_BACKEND??=readMachinePolicy(DATA).gpuBackend??'auto';
export {replaceJsonFile as atomic} from './project-transaction.mjs';
const projectIdPattern=/^[\w-]{1,100}$/;
export function projectDir(id){
  if(!projectIdPattern.test(id))throw Error('工程 ID 无效');
  return path.join(projects,id);
}
const projectFile=id=>path.join(projectDir(id),'project.json');
const draftFile=id=>path.join(projectDir(id),'project-draft.json');
const usesRecoveryDraft=doc=>doc.workflowType==='pbr_paint';

export function readProjectCheckpoint(id){
  const {revision,savedAt}=checkpoint(id,'read-formal',id);
  return {revision,savedAt:Number.isFinite(Date.parse(savedAt))?savedAt:fs.statSync(projectFile(id)).mtime.toISOString()};
}

function checkpoint(id,operation,request){
  const result=callProjectStorage(projectDir(id),operation,request);
  switch(result.error){
    case 'missing': throw Object.assign(Error('找不到该工程'),{status:404});
    case 'document': throw Object.assign(Error('工程文件损坏，无法读取保存记录'),{status:422});
    case 'workflow': throw Object.assign(Error('制作操作不存在'),{status:404});
    case 'name': throw Error('请为未命名工程输入有效名称');
    case 'source': throw Error('登记路径无效或越出工作区');
  }
  if(result.conflict!==undefined)
    throw Object.assign(Error('工程修订已变化'),{status:409,currentRevision:result.conflict});
  return result;
}

export function saveProjectCheckpoint(id,expected,name){
  if(name!==undefined){
    if(typeof name!=='string'||!name.trim())throw Error('请输入工程名称');
    name=name.trim();
  }
  flushProject(id);
  const cached=hotProjects.get(id),stamp=cached?.diskStamp;
  if(stamp&&stamp!==projectFileState(id)?.version){
    // Preserve corrupt-file diagnostics and allow an exact draft restoration.
    const restored=readProjectRecord(projects,id,workspacePathLayout());
    if(!isDeepStrictEqual(restored,cached.doc)||stamp.split('|')[0]!==projectFileState(id)?.version.split('|')[0])
      throw changedProjectFile();
  }
  const valid=Number.isSafeInteger(expected)&&expected>=0;
  const args=[id,valid?expected:null,new Date().toISOString(),workspacePathLayout()];
  if(name!==undefined)args.push(name);
  // Saving an unchanged project still validates the revision and refreshes savedAt.
  // Only publishing a draft or naming a template should rotate recovery copies.
  const copies=name!==undefined||fs.existsSync(draftFile(id))?readMachinePolicy(DATA).copies:0;
  const {revision,savedAt,cleanupWarning}=checkpointWithCopy(projectDir(id),copies,
    ()=>checkpoint(id,'publish-formal',args));
  if(cleanupWarning)console.warn('工程已保存，无法清理恢复草稿',cleanupWarning);
  const hot=hotProjects.get(id);
  if(name!==undefined||cleanupWarning)hotProjects.delete(id);
  else if(hot&&!hot.pending.length){
    // Publishing updates the file even when the revision stays the same.
    // Existing read-only snapshots must keep their original timestamp.
    const state=projectFileState(id);
    hot.doc={...hot.doc,updated:savedAt};
    hot.previewSnapshot=null;
    hot.diskStamp=state?.version??null;
    hot.bytes=Number(state?.size??0);
  }
  return name===undefined?{revision,savedAt}:{revision,savedAt,name};
}
function projectFileState(id){
  recoverProjectTransaction(projectDir(id));
  const options={bigint:true,throwIfNoEntry:false};
  const draft=fs.statSync(draftFile(id),options);
  const formal=fs.statSync(projectFile(id),options),stat=draft??formal;
  // Both halves matter. A draft must not hide an externally restored formal file.
  const stamp=s=>s?`${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`:'-';
  return stat?.isFile()?{version:stamp(formal)+'|'+stamp(draft),size:stat.size}:null;
}

const HOT_PROJECT_LIMIT=4;
// Use serialized draft sizes as a lower-bound estimate. Oversized documents
// stay in the native store, where revisions and history are already atomic.
// Reserve headroom for the parsed document, the in-flight mutation and native
// history buffers. Both the host limit and a constrained Node heap are binding.
const HOT_PROJECT_BYTES=Math.floor(Math.min(
  getHeapStatistics().heap_size_limit/32,capacity.memoryMiB*1024**2/128,192*1024**2
));
const previewDocumentLimit=BigInt(Math.floor(HOT_PROJECT_BYTES*2/3));
const DEFERRED_BYTES=24*1024*1024;
const DEFERRED_FLUSH_DEBOUNCE_MS=350;
const DEFERRED_FLUSH_MAX_WAIT_MS=1500;
const hotProjects=new Map();
export const editVersions=id=>listEditJournals(projectDir(id),hotProjects.get(id)?.journal?.stem);
export const recoverEditVersion=(id,key)=>restoreEdit(projectDir(id),id,key,hotProjects.get(id)?.journal?.stem);

function trimProjects(){
  let bytes=0;
  for(const entry of hotProjects.values())bytes+=entry.bytes;
  for(const [id,entry] of hotProjects){
    if(hotProjects.size<=HOT_PROJECT_LIMIT&&bytes<=HOT_PROJECT_BYTES)break;
    if(entry.pending.length)continue;
    bytes-=entry.bytes;
    if(previewProject?.id===id)previewProject=null;
    hotProjects.delete(id);
  }
}

function rememberHotProject(id,doc,diskStamp,size,{checkedScene=false,readOnly=false}={}){
  const snapshot=readOnly?doc:cloneProject(doc);
  const existing=hotProjects.get(id);
  if(existing){
    existing.doc=snapshot;
    existing.checkedScene=checkedScene;
    if(diskStamp!==undefined)existing.diskStamp=diskStamp;
    existing.previewSnapshot=null;
    if(size!==undefined)existing.bytes=Number(size);
    hotProjects.delete(id);
    hotProjects.set(id,existing);
    if(diskStamp!==undefined)trimProjects();
    return existing;
  }
  const entry={bytes:Number(size??projectFileState(id)?.size??0),doc:snapshot,checkedScene,diskStamp:diskStamp??null,previewSnapshot:null,pending:[],timer:null,firstQueuedAt:0,flushError:null};
  hotProjects.set(id,entry);
  if(diskStamp!==undefined)trimProjects();
  return entry;
}

function scheduleDeferredFlush(id,entry,retry=false){
  const now=Date.now();
  if(!entry.firstQueuedAt)entry.firstQueuedAt=now;
  if(entry.timer){clearTimeout(entry.timer);entry.timer=null;}
  const remaining=Math.max(0,DEFERRED_FLUSH_MAX_WAIT_MS-(now-entry.firstQueuedAt));
  const delay=Math.min(DEFERRED_FLUSH_DEBOUNCE_MS,remaining);
  entry.timer=setTimeout(()=>{
    entry.timer=null;
    startDeferredFlush(id,entry,retry);
  },retry?2000:delay);
  entry.timer.unref?.();
}

function batchCount(pending){
  const first=pending[0];
  let count=1;
  if(first.delta)while(count<16&&pending[count]?.delta&&pending[count].limit===first.limit)count++;
  return count;
}

function markCommitted(id,entry,count){
  entry.pending.splice(0,count);
  const state=projectFileState(id);
  entry.diskStamp=state?.version??null;
  entry.bytes=Number(state?.size??0);
  entry.flushError=null;
  if(entry.pending.length)return;
  if(entry.journal){
    try{finishJournal(projectDir(id),entry.journal,readMachinePolicy(DATA).copies??2);}
    catch(error){console.warn('草稿已保存，无法整理编辑备份',error.message);}
    entry.journal=null;
  }
  if(entry.bytes>Number(previewDocumentLimit))hotProjects.delete(id);
  trimProjects();
}

function finishBackground(id,entry,timedOut=false){
  const {job,count}=entry.inFlight;
  entry.inFlight=null;
  const result=job.finish(timedOut);
  if(!result)return false; // A legacy helper requires the single-edit path.
  finishRevision(result);
  markCommitted(id,entry,count);
  return true;
}

function startDeferredFlush(id,entry,retry=false){
  if(entry.inFlight||!entry.pending.length)return;
  entry.firstQueuedAt=0;
  const failed=error=>{
    if(!entry.pending.length)return;
    entry.flushError=error;
    console.warn('延迟写入工程恢复草稿失败',id,error?.message||error);
    if(!retry&&error.status!==409)scheduleDeferredFlush(id,entry,true);
  };
  try{
    if(entry.flushError||process.env.ARACHNE_DISABLE_STORAGE_WORKER==='1'||!Atomics.waitAsync)
      return flushProject(id);
    if(entry.diskStamp&&entry.diskStamp!==projectFileState(id)?.version)throw changedProjectFile();
    const count=batchCount(entry.pending);
    const job=startDraftCommit(projectDir(id),entry.pending.slice(0,count),entry.diskStamp);
    if(!job){
      // Another project owns the single background channel.
      entry.timer=setTimeout(()=>{entry.timer=null;startDeferredFlush(id,entry,retry);},30).unref();
      return;
    }
    entry.inFlight={job,count};
    job.ready.then(status=>{
      if(entry.inFlight?.job!==job)return; // A synchronous save already drained it.
      if(!finishBackground(id,entry,status==='timed-out'))return flushProject(id);
      if(entry.pending.length&&!entry.timer)startDeferredFlush(id,entry);
    }).catch(failed);
  }catch(error){failed(error);}
}

export function hasPendingProjectFlush(id){
  return Boolean(hotProjects.get(id)?.pending.length);
}

export function draftStatus(id){
  const entry=hotProjects.get(id);
  if(!entry?.pending.length)return 'ready';
  if(entry.flushError?.status===409)return 'conflict';
  return entry.flushError?'failed':'pending';
}

export function flushProject(id){
  return drainProject(id,false);
}
function drainProject(id,resumeBrush){
  const entry=hotProjects.get(id);
  if(!entry)return false;
  if(entry.timer){clearTimeout(entry.timer);entry.timer=null;}
  if(!entry.pending.length)return false;
  const folder=projectDir(id);
  entry.firstQueuedAt=0;
  try{
    if(entry.inFlight&&finishBackground(id,entry)&&resumeBrush&&entry.pending.length){
      // Under sustained painting the previous batch may still be writing.
      // Wait for that one, then hand the bounded next batch to the worker.
      // Explicit saves, storage failures and byte pressure always drain all.
      startDeferredFlush(id,entry);
      return true;
    }
    // A failed rename can leave a recoverable native journal. On retry the
    // transaction may already be installed. Never infer identity from rev alone.
    while(entry.pending.length){
      const item=entry.pending[0];
      let count=batchCount(entry.pending);
      try{
        if(entry.diskStamp&&entry.diskStamp!==projectFileState(id)?.version)throw changedProjectFile();
        let saved=item.delta&&commitDraftBatch(folder,entry.pending.slice(0,count),entry.diskStamp);
        if(!saved){
          count=1;
          saved=commitProjectRevision(folder,item.expected,item.next,item.updated,{summary:item.summary},item.draft,item.limit,item.weldStart,entry.diskStamp);
        }
        finishRevision(saved);
      }catch(error){
        const last=entry.pending[count-1].next;
        if(!entry.flushError||error.status!==409||(error.code!=='EBASECHANGED'&&error.currentRevision!==last.revision)||
           !isDeepStrictEqual(readProjectRecord(projects,id,workspacePathLayout()),last))throw error;
      }
      markCommitted(id,entry,count);
    }
    return true;
  }catch(error){
    if(entry.pending.length)entry.flushError=error;
    else hotProjects.delete(id);
    throw error;
  }
}

export function flushAllProjects(){
  let flushed=false,failure;
  for(const id of [...hotProjects.keys()]){
    try{if(flushProject(id))flushed=true;}
    catch(error){failure??=error;}
  }
  if(failure)throw failure;
  return flushed;
}

export function projectFileVersion(id){
  const hot=hotProjects.get(id);
  if(hot?.pending.length)return `hot:${hot.doc.revision}`;
  return projectFileState(id)?.version??null;
}
export function read(id){
  const hot=hotProjects.get(id);
  if(hot){
    if(hot.pending.length)return cloneProject(hot.doc);
    const stamp=projectFileState(id)?.version??null;
    if(stamp&&stamp===hot.diskStamp)return cloneProject(hot.doc);
    hotProjects.delete(id);
  }
  const initial=projectFileState(id);
  const doc=readProjectRecord(projects,id,workspacePathLayout());
  const state=projectFileState(id);
  if(initial?.version!==state?.version)throw changedProjectFile();
  if(doc?.workflowType==='pbr_paint'&&state&&state.size<=previewDocumentLimit)
    rememberHotProject(id,doc,state.version,state.size);
  return doc;
}

// Share one parsed document across nearby read-only workbench requests.

let previewProject=null,previewExpires;
function retainPreviewProject(snapshot){
  previewProject=snapshot;
  clearTimeout(previewExpires);
  previewExpires=setTimeout(()=>{previewProject=null;},5000).unref();
}
export function readPreviewProject(id,{cachedOnly=false}={}){
  // Callers treat this document as read-only. Scene edits replace individual
  // fields in a new paint object. Mutable edits always use isolated copies.
  const hot=hotProjects.get(id);
  if(hot?.pending.length){
    const version=`hot:${hot.doc.revision}`;
    if(hot.previewSnapshot?.version!==version)hot.previewSnapshot={id,version,document:hot.doc};
    return hot.previewSnapshot;
  }
  const state=projectFileState(id),version=state?.version??null;
  if(hot&&version&&version===hot.diskStamp){
    if(hot.previewSnapshot?.version!==version)hot.previewSnapshot={id,version,document:hot.doc};
    return hot.previewSnapshot;
  }
  if(previewProject?.id===id&&previewProject.version===version){
    retainPreviewProject(previewProject);
    return previewProject;
  }
  if(cachedOnly)return null;
  previewProject=null;
  clearTimeout(previewExpires);
  const snapshot={id,version,document:read(id)};
  // A second process can replace the draft during the native read.
  if(snapshot.document.workflowType==='pbr_paint'&&state&&state.size<=previewDocumentLimit&&projectFileVersion(id)===version){
    const updatedHot=hotProjects.get(id);
    if(updatedHot&&updatedHot.diskStamp===version){
      // Retain just the immutable hot copy, not the transient result of read().
      snapshot.document=updatedHot.doc;
      updatedHot.previewSnapshot=snapshot;
    }
    retainPreviewProject(snapshot);
  }
  return snapshot;
}
export function readProjectBytes(id){
  flushProject(id);
  return readProjectRecordBytes(projects,id,workspacePathLayout());
}
export function readProjectSnapshot(id,knownRevision){
  // A client already holding this revision only needs job and draft status.
  // Polling must not flush a burst early or repeatedly retry a failed write.
  const hot=hotProjects.get(id);
  if(hot?.pending.length&&knownRevision===String(hot.doc.revision)){
    return {head:{revision:knownRevision,paint:usesRecoveryDraft(hot.doc)}};
  }
  flushProject(id);
  return readProjectSnapshotRecord(projects,id,workspacePathLayout());
}
export function currentProjectHead(id){
  const hot=hotProjects.get(id);
  if(hot&&(hot.pending.length||hot.diskStamp&&projectFileState(id)?.version===hot.diskStamp))
    return {value:hot.doc.revision,paint:usesRecoveryDraft(hot.doc)};
  return readProjectHead(projects,id,workspacePathLayout());
}
export const currentProjectRevision=id=>currentProjectHead(id).value;
// The catalog describes persisted files. A blocked draft must neither hide
// other projects nor be retried on every navigation or background refresh.
export function prepareProjectCatalog(){
  for(const id of [...hotProjects.keys()]){
    const entry=hotProjects.get(id);
    if(!entry?.pending.length||entry.flushError)continue;
    try{flushProject(id);}
    catch(error){
      if(!entry.flushError)throw error;
      if(error.status!==409)scheduleDeferredFlush(id,entry,true);
    }
  }
}
export function list({includeSource=false,withSizes=false}={}){
  prepareProjectCatalog();
  const rows=withSizes?callProjectStorage(projects,'catalog-sized',null):listProjectRecords(projects,includeSource);
  for(const row of rows)if(hasPendingProjectFlush(row.id))row.draftStatus=draftStatus(row.id);
  return rows;
}

export function prepareMaterialProject(id,request){
  if(request.action==='projects')return prepareProjectCatalog();
  if(id)return flushProject(id);
  // The native CLI resolves exact names and rejects ambiguous matches.
  // Never let a name-based write bypass a failed draft on the same project.
  prepareProjectCatalog();
  if(![...hotProjects.values()].some(entry=>entry.flushError))return;
  for(const row of listProjectRecords(projects,false)){
    if(row.name===request.name||hotProjects.get(row.id)?.doc.name===request.name)flushProject(row.id);
  }
}

export function manageProject(id,{action,name,revision}){
  const dir=projectDir(id);
  flushProject(id);
  const result=callProjectStorage(dir,'manage-project',{id,action,name,revision,updated:new Date().toISOString()});
  if(result.conflict!==undefined)throw Object.assign(Error('工程已变化，请重新打开工程列表'),{status:409,currentRevision:result.conflict});
  if(result.error){
    const messages={missing:'工程已不存在',document:'工程文件无效，无法管理',id:'工程路径无效',
      name:'请输入 1 至 100 个字符的工程名',trash:'无法移入系统回收站，请检查权限和可用空间'};
    throw Object.assign(Error(messages[result.error]||'无法管理工程'),{status:result.error==='missing'?404:400});
  }
  if(action!=='inspect')hotProjects.delete(id);
  return result;
}
function finishRevision({logWarning,pruneWarning,cleanupWarning}){
  if(cleanupWarning)console.warn('工程已保存，待清理保存记录',cleanupWarning);
  if(pruneWarning)console.warn('无法清理已移出撤销历史的快照',pruneWarning);
  if(logWarning)console.warn('工程已保存，无法写入操作日志',logWarning);
}
function historyLimit(id){
  return retainedSteps(projectDir(id),readMachinePolicy(DATA));
}
export function commit(id,expected,mutator,summary,weldStart){
  return commitCurrent(read(id),expected,mutator,summary,weldStart);
}
// Use a document read after the caller's last await. Native storage rechecks
// the expected revision on disk before publishing the edit.
export function commitCurrent(before,expected,mutator,summary,weldStart,{deferred=false,scenePatch=false,readOnlyScene=false}={}){
  if(expected!==before.revision){const e=Error('项目已被修改，请读取最新版本再操作');e.status=409;throw e;}
  // Only a borrowed, unmodified hot snapshot can carry this proof. A
  // replacement on disk, undo, or any other edit forces normal validation.
  const hot=hotProjects.get(before.id);
  // Keep an unwritable queue bounded. Retry before accepting another edit.
  if(hot?.flushError)flushProject(before.id);
  if(hot?.pending.length&&hot.doc.revision!==expected)
    throw Object.assign(Error('项目已被修改，请读取最新版本再操作'),{status:409,currentRevision:hot.doc.revision});
  const fromPreview=scenePatch&&hot?.doc===before;
  const checked=fromPreview&&hot.checkedScene;
  // Single-field Rust scene replacements neither mutate nor return nested
  // input objects to a writer. Both ends must be immutable before sharing
  // dense tracks across snapshots. Keep first validation on a private copy.
  const readOnly=fromPreview&&readOnlyScene;
  const copy=checked&&readOnly?{...before,paint:{...before.paint}}:cloneProject(before);
  const next=scenePatch?mutator(copy,checked):mutator(copy);
  if(next.paint)checkProjectGrowth(before.paint,next.paint);
  const updated=new Date().toISOString();
  const draft=usesRecoveryDraft(before);
  if(deferred&&draft){
    next.revision=expected+1;next.updated=updated;
    const canBorrow=readOnly&&hot.bytes>=64*1024&&hot.diskStamp&&!hot.pending.length
      ?()=>projectFileState(before.id)?.version===hot.diskStamp:null;
    const previous=hot?.doc;
    const entry=rememberHotProject(before.id,next,undefined,undefined,{checkedScene:scenePatch,readOnly});
    // A queued revision can also reuse the private, read-only cache snapshot.
    // Following edits always replace entry.doc and leave this revision intact.
    const brush=!readOnly&&weldStart==null&&Array.isArray(summary)&&summary.some(item=>item?.op==='image')
      ?brushDraft(previous,entry.doc):null;
    let journal;
    try{journal=recordEdit(projectDir(before.id),hot?.journal,before,next,canBorrow,brush?.delta);}
    catch{/* Older helpers or unavailable recovery storage require a synchronous draft below. */}
    if(journal)entry.journal=journal;
    const delta=readOnly&&weldStart==null?draftDelta(before,entry.doc):brush?.delta;
    // Charge retained brush blocks or panorama data just once per queue.
    const shared=delta?.hdr?entry.doc.paint.renderLighting.world.hdr.length:(brush?.shared??0);
    const bytes=brush?Buffer.byteLength(JSON.stringify(delta.document)):Math.max(0,entry.bytes-shared);
    const waiting=entry.pending.slice(entry.inFlight?.count??0);
    const full=Math.max(entry.bytes,shared)+bytes+waiting.reduce((n,item)=>n+item.bytes,0)>=DEFERRED_BYTES;
    const flushNow=full||waiting.length>=15;
    entry.pending.push({expected,next:entry.doc,updated,summary,weldStart,draft,limit:historyLimit(before.id),delta,bytes});
    // At most one batch in flight and one waiting. Explicit saves and
    // sustained pressure apply backpressure instead of growing indefinitely.
    if(!journal||waiting.length>=16||flushNow&&entry.inFlight&&waiting.length){
      drainProject(before.id,Boolean(journal&&brush&&!full&&waiting.length===15));
    }else if(!entry.inFlight&&(flushNow||brush&&waiting.length>=2)){
      // Start a small brush batch while the next strokes are still arriving.
      clearTimeout(entry.timer);entry.timer=null;
      startDeferredFlush(before.id,entry);
    }else scheduleDeferredFlush(before.id,entry);
    return next;
  }
  flushProject(before.id);
  const folder=projectDir(before.id);
  const saved=commitProjectRevision(folder,expected,next,updated,{summary},draft,historyLimit(before.id),weldStart,hot?.diskStamp);
  next.revision=saved.revision;next.updated=updated;
  finishRevision(saved);
  if(draft){
    const state=projectFileState(before.id);
    if(state&&state.size<=previewDocumentLimit)rememberHotProject(before.id,next,state.version,state.size,{checkedScene:scenePatch,readOnly});
    else hotProjects.delete(before.id);
  }else hotProjects.delete(before.id);
  return next;
}
export function upgradeProjectImageColors(id){
  flushProject(id);
  const doc=read(id);
  if(doc.workflowType!=='pbr_paint')throw Error('请选择涂装工程');
  if(doc.paint.workingColorSpace!==undefined)return doc;
  unifyProjectImageColors(doc.paint);
  // This format upgrade preserves the authored revision and both history stacks.
  replaceJsonFile(draftFile(id),{...doc,source:portableSource(doc.source)});
  hotProjects.delete(id);
  return doc;
}
export function projectHistory(id,revision=currentProjectRevision(id)){
  flushProject(id);
  return listProjectHistory(projectDir(id),{revision},historyLimit(id),()=>read(id));
}
export async function historySnapshotUsage(id){
  flushProject(id);
  const folder=path.join(projectDir(id),'history-snapshots');
  let files;
  try{files=await fs.promises.readdir(folder,{withFileTypes:true});}
  catch(error){if(error.code==='ENOENT')return {bytes:0};throw error;}
  let bytes=0;
  for(const file of files){
    if(!file.isFile()||!/^[a-f0-9]{64}\.json\.gz$/.test(file.name))continue;
    try{bytes+=(await fs.promises.stat(path.join(folder,file.name))).size;}
    catch(error){if(error.code!=='ENOENT')throw error;}
  }
  return {bytes};
}
export function travel(id,expected,direction,steps=1,receipt=false){
  flushProject(id);
  const result=moveProjectHistory(projectDir(id),id,expected,direction,steps,new Date().toISOString(),historyLimit(id),receipt);
  finishRevision(result);
  if(receipt){
    hotProjects.delete(id);
    return {previousRevision:result.previousRevision,revision:result.revision};
  }
  const state=projectFileState(id);
  if(result.restored?.workflowType==='pbr_paint'&&state&&state.size<=previewDocumentLimit)
    rememberHotProject(id,result.restored,state.version,state.size);
  else hotProjects.delete(id);
  return result.restored;
}
export async function forkProject(sourceId,snapshot,name,{prepareAssets,copyPaintAssets=false,paintAssetsSource,restoredPaintSource,restoreCheck}={}){
  flushProject(sourceId);
  const sourceAssets=path.join(projectDir(sourceId),'assets');
  const source=resolveSource(snapshot.source);
  const {document,stage}=await prepareProjectFork(projects,{
    sourceAssets,snapshot:{...snapshot,source:portableSource(source)},name,
    updated:new Date().toISOString(),copyPaintAssets,paintAssetsSource,restoredPaintSource,restoreCheck,draft:Boolean(prepareAssets)
  });
  if(stage){
    const folder=path.join(projects,stage);
    try{
      await prepareAssets(path.join(folder,'assets'));
      publishNewProject(projects,stage,document);
    }catch(error){
      fs.rmSync(folder,{recursive:true,force:true});
      throw error;
    }
  }
  if(stage||!restoreCheck?.receiptOnly)document.source=source;
  return document;
}
