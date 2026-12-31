import {paintToolsExecutable,paintToolsPath} from './paint-tools.mjs';
import {registeredViewportModel,viewportBindingSource} from './viewport.mjs';
import {projectionReferences} from './workspace-paths.mjs';
import {pinSurfaceInputs} from './paint-surface-bindings.mjs';
import {bindModelFile,modelFingerprint} from './model-binding.mjs';
import {modelGeometryCacheKey,modelGeometryCacheKind,processPaintFingerprint} from './public/uv-selection-geometry.mjs';
export {modelFingerprint,validateModelState,nativeModelSteps} from './model-binding.mjs';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {stopOwnedWorker} from './owned-worker.mjs';
import {ROOT,DATA,commit,read} from './store.mjs';
import {createGeometryQueue,waitForGeometry} from './geometry-queue.mjs';
import {prepareModelBuild,createFileFingerprint,verifyFileBatch} from './file-fingerprint.mjs';
import {createModelBuildOutput,modelCacheCommand} from './project-transaction.mjs';

const builds=new Map(),verifying=new Map();
const buildQueue=createGeometryQueue(),verificationQueue=createGeometryQueue();
const buildState=(key,event,fields)=>modelCacheCommand(null,{action:'build',key,event,...fields});
const workerDigest=createFileFingerprint();
export function surfaceWorkerFingerprint(){
  return workerDigest(paintToolsPath())??'native-surface-unavailable';
}
function verifyCacheFiles(folder,{checks,signature}){
  if(!checks.length)return;
  const pending=verifying.get(folder);
  if(pending?.signature===signature)return pending.promise;
  const promise=verificationQueue.submit(()=>verifyFileBatch(checks)).then(()=>{
    modelCacheCommand(folder,{action:'confirm',checks});
  }).finally(()=>{
    if(verifying.get(folder)?.promise===promise)verifying.delete(folder);
  });
  verifying.set(folder,{signature,promise});
  return promise;
}
export async function saveProjectModel(doc,{revision,modeling}){
  if(revision!==doc.revision)throw Object.assign(Error('工程修订已变化'),{status:409,currentRevision:doc.revision});
  const bound=await bindModelFile(await viewportBindingSource(doc),modeling);
  return commit(doc.id,revision,next=>{pinSurfaceInputs(next);next.modeling=bound;return next;},[{op:'model',steps:bound.steps.length}]);
}
function location(doc){
  const fingerprint=modelFingerprint(doc),{source}=doc;
  const folder=source.cacheRun==null?null:path.dirname(source.cacheRun);
  const relative=folder&&path.relative(DATA,folder);
  const local=Boolean(relative&&!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative));
  const kind=modelGeometryCacheKind(Boolean(fingerprint),Boolean(doc.textureSetName),source.format==='glb',Boolean(source.preservedSurface),local);
  if(kind===0)return null;
  if(kind===1)return {key:folder,folder,fingerprint};
  const key=modelGeometryCacheKey({material:source.material,files:Object.entries(source.files),fingerprint,legacyScene:false,
    worker:surfaceWorkerFingerprint()});
  return {key,folder:path.join(DATA,'model-geometry',key),fingerprint};
}
export async function modelGeometry(doc,{checkBuiltCache=false}={}){
  const item=location(doc);if(!item)return {source:doc.source,status:'ready'};
  const {build}=buildState(item.key,'status');
  if(!checkBuiltCache&&['queued','running'].includes(build?.status))return {...item,status:build.status,stage:build.stage};
  try{
    const cache=modelCacheCommand(item.folder,{
      action:'read',windows:process.platform==='win32',folder:item.folder,fingerprint:item.fingerprint,
      sourceSha256:doc.source.files[doc.source.reviewSource]
    });
    if(!cache)return {...item,status:build&&build.status!=='ready'?build.status:'idle',stage:build?.stage,error:build?.error};
    await verifyCacheFiles(item.folder,cache);
    return {...item,status:'ready',stage:'模型表面已就绪',source:{...doc.source,...cache.paths},report:cache.report};
  }catch(error){return {...item,status:'failed',stage:build?.stage,error:error.message,invalid:true};}
}
function referenceDocuments(doc){
  const bindings=doc.paint?.surfaceBindings;
  if(!bindings)return [];
  const [references,historical]=projectionReferences(doc.source,bindings);
  for(const [sha,snapshot] of Object.entries(historical)){
    const file=path.join(path.dirname(snapshot.reviewSource),'metadata.json'),bytes=fs.readFileSync(file);
    if(createHash('sha256').update(bytes).digest('hex')!==snapshot.files[file])throw Error('历史模型登记已改变');
    const meta=JSON.parse(bytes);
    if(meta.source_sha256!==sha||!/^[0-9a-f]{64}$/.test(meta.uv_before))throw Error('历史模型 UV 登记无效');
    snapshot.uvSha256=meta.uv_before;
  }
  return references.map(([key,sha])=>[key,{...doc,modeling:bindings[key],source:sha===null?doc.source:historical[sha]}]);
}
export async function modelGeometryStatus(doc){
  const current=await modelGeometry(doc);
  let result=current,reference=null;
  if(current.status==='ready')for(const [key,snapshot] of referenceDocuments(doc)){
    const pending=await modelGeometry(snapshot);
    if(pending.status!=='ready'){result=pending;reference=key;break;}
  }
  return {revision:doc.revision,fingerprint:current.fingerprint||null,status:result.status,
    stage:reference?'恢复绘制表面 · '+(result.stage||'准备中'):result.stage,error:result.error,
    logUrl:result.folder&&fs.existsSync(path.join(result.folder,'build.log'))?`/api/projects/${doc.id}/paint/model-log`+(reference?'?binding='+reference:''):null};
}
export function modelGeometryLog(doc,binding){
  let snapshot=doc;
  if(binding){const entry=referenceDocuments(doc).find(([key])=>key===binding);if(!entry)throw Error('绘制表面版本不存在');snapshot=entry[1];}
  const result=location(snapshot);if(!result?.folder)throw Error('当前模型没有准备日志');
  return path.join(result.folder,'build.log');
}
export async function preparePaintGeometry(doc,options={}){
  const baseline=doc.source.format==='glb'?await prepareModelGeometry({...doc,modeling:undefined},{...options,frozen:true}):null;
  const fingerprint=modelFingerprint(doc);
  const current=baseline&&!fingerprint?baseline:await prepareModelGeometry(doc,options),surfaceSources={};
  const entry=(key,source)=>({
    source,bindingFingerprint:processPaintFingerprint({kind:'projectionSurface',files:source.files,key})
  });
  surfaceSources.original=entry('original',baseline?.source||doc.source);
  if(fingerprint)surfaceSources[fingerprint]=entry(fingerprint,current.source);
  await Promise.all(referenceDocuments(doc).map(async([key,snapshot])=>{
    if(surfaceSources[key])return;
    const ready=await prepareModelGeometry(snapshot,{...options,frozen:true});
    surfaceSources[key]=entry(key,ready.source);
  }));
  return {...current,surfaceSources};
}
export async function prepareModelGeometry(doc,{signal,frozen=false,projectionBatch}={}){
  if(signal?.aborted)return waitForGeometry(Promise.resolve(),signal);
  const ready=await waitForGeometry(modelGeometry(doc),signal);
  if(signal?.aborted)return waitForGeometry(Promise.resolve(),signal);
  if(ready.status==='ready')return ready;
  const {key}=ready;
  const {id,started}=buildState(key,'claim',{frozen});
  if(!started)return waitForGeometry(builds.get(id).promise,signal);
  const controller=new AbortController(),owner=controller.signal;
  const update=(event,fields)=>buildState(key,event,{id,...fields});
  // Sample registrations are read-only. Resolve their original surface in the data directory
  // before taking the build slot so the edited worker can retain its UV protection masks.
  const original=ready.fingerprint&&doc.source.format==='glb'
    ?prepareModelGeometry({...doc,modeling:undefined},{frozen:true,signal:owner})
    :Promise.resolve(null);
  const promise=original.then(baseline=>buildQueue.submit(async()=>{
    const matchesRevision=!update('needsRevision')||modelFingerprint(read(doc.id))===ready.fingerprint;
    if(!update('start',{matchesRevision}))
      throw Object.assign(Error('模型已经更新，跳过旧表面准备'),{status:409,cancelled:true});
    const executable=paintToolsExecutable();
    const model=await registeredViewportModel(doc,{signal:owner});
    if(doc.modeling&&model.sha256!==doc.modeling.modelSha256)
      throw Error('工程建模绑定与登记模型不一致');
    const batch=!ready.fingerprint&&doc.source.format==='glb'?projectionBatch:undefined;
    const projection=batch?.get(model.sha256);
    const cfg=await prepareModelBuild(DATA,{source:baseline?.source||doc.source,modeling:ready.fingerprint?doc.modeling:null,out:ready.folder,modelFingerprint:ready.fingerprint,
      model:model.file,modelSha256:model.sha256,projection});
    if(owner.aborted){
      fs.rmSync(cfg,{force:true});
      owner.throwIfAborted();
    }
    return new Promise((resolve,reject)=>{
      const child=spawn(executable,['glb-surface',cfg,'--owned'],{cwd:ROOT,stdio:['pipe','pipe','pipe'],windowsHide:true});
      child.stdin.on('error',()=>{});
      const output=createModelBuildOutput(ready.folder);
      let timedOut=false;
      const accept=stages=>{if(stages.length)update('stage',{stage:stages.at(-1)});};
      const receive=write=>data=>{
        try{accept(write(data));}catch(error){stopOwnedWorker(child);reject(error);}
      };
      child.stdout.on('data',receive(output.stdout));child.stderr.on('data',receive(output.stderr));
      const abort=()=>stopOwnedWorker(child);owner.addEventListener('abort',abort,{once:true});
      const timer=setTimeout(()=>{timedOut=true;stopOwnedWorker(child);},20*60*1000);
      child.on('error',reject);
      child.on('close',async code=>{
        fs.rmSync(cfg,{force:true});
        clearTimeout(timer);owner.removeEventListener('abort',abort);
        try{accept(output.finish());}catch(error){reject(error);return;}finally{output.dispose();}
        if(code!==0){reject(Error(timedOut?'模型表面准备超时，可重试':'模型表面准备失败，请查看建模日志后重试'));return;}
        try{
          const result=await modelGeometry(doc,{checkBuiltCache:true});
          if(result.status!=='ready')throw Error(result.error||'模型表面准备未完成');
          update('complete');
          // Only a freshly produced and verified result can seed this batch.
          if(batch&&result.report)batch.set(model.sha256,{folder:ready.folder,report:result.report});
          resolve(result);
        }
        catch(error){reject(error);}
      });
    });
  },owner)).catch(error=>{
    update('fail',{cancelled:!!error.cancelled,error:error.message});
    throw error;
  }).finally(()=>builds.delete(id));
  builds.set(id,{controller,promise});
  return waitForGeometry(promise,signal);
}
export function stopModelGeometry(){
  buildQueue.close();
  verificationQueue.close();
  for(const {controller} of builds.values())controller.abort();
}
