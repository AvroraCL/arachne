import {blenderExecutable,blenderScriptArgs} from './blender-runtime.mjs';
import {paintToolsExecutable,paintToolsPath} from './paint-tools.mjs';
import {registeredViewportModel,viewportManifest} from './viewport.mjs';
import {projectionReferences} from './workspace-paths.mjs';
import {pinSurfaceInputs} from './paint-surface-bindings.mjs';
import {modelFingerprint,validateModelState,verifyModelStepTargets} from './model-binding.mjs';
import {checkModelGeometryReport,modelGeometryCacheKey,modelGeometryCacheKind} from './public/uv-selection-geometry.mjs';
export {modelFingerprint,validateModelState,nativeModelSteps} from './model-binding.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
import {spawnOwnedWorker,stopOwnedWorker} from './owned-worker.mjs';
import {ROOT,DATA,atomic,hash,commit,read} from './store.mjs';
import {createGeometryQueue,waitForGeometry} from './geometry-queue.mjs';
import {verifyFileBatch} from './file-fingerprint.mjs';

const builds=new Map(),verified=new Map(),verifying=new Map();
const buildQueue=createGeometryQueue(),verificationQueue=createGeometryQueue();
let surfaceWorker;
export function surfaceWorkerFingerprint(){
  const file=paintToolsPath();
  if(!fs.existsSync(file))return 'native-surface-unavailable';
  return surfaceWorker??=hash(file);
}
function verifyCacheFiles(folder,files){
  const checks=[];
  for(const [name,sha256] of Object.entries(files)){
    const file=path.join(folder,name),stat=fs.statSync(file);
    const key=[stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs,sha256].join(':');
    if(verified.get(file)!==key)checks.push({file,key,sha256,changed:'建模缓存文件指纹变化'});
  }
  if(!checks.length)return;
  const signature=JSON.stringify(checks.map(({file,key})=>[file,key]));
  const pending=verifying.get(folder);
  if(pending?.signature===signature)return pending.promise;
  const promise=verificationQueue.submit(()=>verifyFileBatch(checks)).then(()=>{
    for(const {file,key} of checks)verified.set(file,key);
  }).finally(()=>{
    if(verifying.get(folder)?.promise===promise)verifying.delete(folder);
  });
  verifying.set(folder,{signature,promise});
  return promise;
}
const digest=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const invalid=()=>{throw Error('建模命令或模型绑定无效');};
export function saveProjectModel(doc,{revision,modeling}){
  if(revision!==doc.revision)throw Object.assign(Error('工程修订已变化'),{status:409,currentRevision:doc.revision});
  validateModelState(modeling,{pendingBinding:true});
  if(modeling.version===2&&doc.source.format!=='glb')invalid();
  const model=registeredViewportModel(doc);
  if(viewportManifest(doc).key!==modeling.binding||model.sha256!==modeling.modelSha256)invalid();
  const nativeSteps=verifyModelStepTargets(model.file,modeling);
  const bound={...modeling,nativeSteps};
  if(modeling.nativeSteps===undefined)validateModelState(bound);
  return commit(doc.id,revision,next=>{pinSurfaceInputs(next);next.modeling=structuredClone(bound);return next;},[{op:'model',steps:bound.steps.length}]);
}
function location(doc,legacyScene){
  const fingerprint=modelFingerprint(doc),{source}=doc;
  const folder=source.cacheRun==null?null:path.dirname(source.cacheRun);
  const relative=folder&&path.relative(DATA,folder);
  const local=Boolean(relative&&!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative));
  const kind=modelGeometryCacheKind(Boolean(fingerprint),Boolean(doc.textureSetName),source.format==='glb',Boolean(source.preservedSurface),local);
  if(kind===0)return null;
  if(kind===1)return {key:folder,folder,fingerprint};
  const key=modelGeometryCacheKey({material:source.material,files:Object.entries(source.files),fingerprint,legacyScene,
    worker:legacyScene?undefined:surfaceWorkerFingerprint()});
  return {key,folder:path.join(DATA,'model-geometry',key),fingerprint};
}
export async function modelGeometry(doc,{legacyScene=false}={}){
  const item=location(doc,legacyScene);if(!item)return {source:doc.source,status:'ready'};
  const state=builds.get(item.key);
  if(['queued','running'].includes(state?.status))return {...item,status:state.status,stage:state.stage};
  const reportFile=path.join(item.folder,'report.json');
  if(!fs.existsSync(reportFile))
    return {...item,status:state&&state.status!=='ready'?state.status:'idle',error:state?.error};
  try{
    const bytes=fs.readFileSync(reportFile);
    checkModelGeometryReport(bytes,item.fingerprint,doc.source.files[doc.source.reviewSource]);
    const report=JSON.parse(bytes.toString('utf8'));
    await verifyCacheFiles(item.folder,report.files);
    const source={...doc.source,...(legacyScene?{reviewSource:path.join(item.folder,'model.blend')}:{}),cacheRun:path.join(item.folder,'cache'),bundle:path.join(item.folder,'guides')};
    return {...item,status:'ready',stage:'模型表面已就绪',source,report};
  }catch(error){return {...item,status:'failed',error:error.message,invalid:true};}
}
function referenceDocuments(doc){
  const bindings=doc.paint?.surfaceBindings;
  if(!bindings)return [];
  const [references,historical]=projectionReferences(doc.source,bindings);
  return references.map(([key,sha])=>[key,{...doc,modeling:bindings[key],source:sha===null?doc.source:historical[sha]}]);
}
export async function modelGeometryStatus(doc){
  const current=await modelGeometry(doc);
  let result=current,reference=null;
  if(current.status==='ready')for(const [key,snapshot] of referenceDocuments(doc)){
    const pending=await modelGeometry(snapshot);
    if(pending.status!=='ready'){result=pending;reference=key;break;}
  }
  const state=builds.get(result.key);
  return {revision:doc.revision,fingerprint:current.fingerprint||null,status:result.status,
    stage:reference?'恢复绘制表面 · '+(result.stage||state?.stage||'准备中'):result.stage||state?.stage,error:result.error,
    logUrl:result.folder&&fs.existsSync(path.join(result.folder,'build.log'))?`/api/projects/${doc.id}/paint/model-log`+(reference?'?binding='+reference:''):null};
}
export function modelGeometryLog(doc,binding){
  let snapshot=doc;
  if(binding){const entry=referenceDocuments(doc).find(([key])=>key===binding);if(!entry)throw Error('绘制表面版本不存在');snapshot=entry[1];}
  const result=location(snapshot,false);if(!result?.folder)throw Error('当前模型没有准备日志');
  return path.join(result.folder,'build.log');
}
export async function preparePaintGeometry(doc,options={}){
  if(options.legacyScene&&doc.source.format==='glb')throw Error('GLB 工程支持路径追踪出图、GLB 和贴图导出');
  const baseline=doc.source.format==='glb'?await prepareModelGeometry({...doc,modeling:undefined},{...options,frozen:true}):null;
  const fingerprint=modelFingerprint(doc);
  const current=baseline&&!fingerprint?baseline:await prepareModelGeometry(doc,options),surfaceSources={};
  const entry=(key,source)=>({source,bindingFingerprint:digest([source.files,key])});
  surfaceSources.original=entry('original',baseline?.source||doc.source);
  if(fingerprint)surfaceSources[fingerprint]=entry(fingerprint,current.source);
  await Promise.all(referenceDocuments(doc).map(async([key,snapshot])=>{
    if(surfaceSources[key])return;
    const ready=await prepareModelGeometry(snapshot,{...options,frozen:true});
    surfaceSources[key]=entry(key,ready.source);
  }));
  return {...current,surfaceSources};
}
export async function prepareModelGeometry(doc,{signal,frozen=false,legacyScene=false}={}){
  if(signal?.aborted)return waitForGeometry(Promise.resolve(),signal);
  const ready=await waitForGeometry(modelGeometry(doc,{legacyScene}),signal);
  if(signal?.aborted)return waitForGeometry(Promise.resolve(),signal);
  if(ready.status==='ready')return ready;
  const previous=builds.get(ready.key);
  if(['queued','running'].includes(previous?.status)){
    previous.frozen||=frozen;
    return waitForGeometry(previous.promise,signal);
  }
  const state={status:'queued',stage:'等待模型表面准备',frozen,controller:new AbortController()};builds.set(ready.key,state);
  // Sample registrations are read-only. Resolve their original surface in the data directory
  // before taking the build slot so the edited worker can retain its UV protection masks.
  const original=ready.fingerprint&&doc.source.format==='glb'
    ?prepareModelGeometry({...doc,modeling:undefined},{frozen:true,signal:state.controller.signal})
    :Promise.resolve(null);
  state.promise=original.then(baseline=>buildQueue.submit(async()=>{
    if(!state.frozen&&modelFingerprint(read(doc.id))!==ready.fingerprint)
      throw Object.assign(Error('模型已经更新，跳过旧表面准备'),{status:409,cancelled:true});
    state.status='running';state.stage='保存模型副本';
    const executable=legacyScene?blenderExecutable():paintToolsExecutable();
    fs.mkdirSync(ready.folder,{recursive:true});
    const requests=path.join(DATA,'model-builds');fs.mkdirSync(requests,{recursive:true});
    // A restarted server must never replace a still-starting worker's input.
    const cfg=path.join(requests,crypto.randomUUID()+'.json');
    const model=legacyScene?null:registeredViewportModel(doc);
    if(model&&doc.modeling&&model.sha256!==doc.modeling.modelSha256)invalid();
    atomic(cfg,{source:baseline?.source||doc.source,modeling:ready.fingerprint?doc.modeling:null,out:ready.folder,modelFingerprint:ready.fingerprint,
      ...(model?{model:model.file,modelSha256:model.sha256}:{})});
    return new Promise((resolve,reject)=>{
      const log=fs.createWriteStream(path.join(ready.folder,'build.log'));
      const child=legacyScene
        ?spawnOwnedWorker(executable,blenderScriptArgs(path.join(ROOT,'project_model.py'),[cfg]),
          {cwd:ROOT,legacyScene:cfg})
        :spawn(executable,['glb-surface',cfg,'--owned'],{cwd:ROOT,stdio:['pipe','pipe','pipe'],windowsHide:true});
      if(!legacyScene)child.stdin.on('error',()=>{});
      state.child=child;child.stdout.pipe(log,{end:false});child.stderr.pipe(log,{end:false});
      let partial='';
      child.stdout.on('data',data=>{
        const lines=(partial+data.toString()).split(/\r?\n/);partial=lines.pop();
        for(const line of lines)if(line.startsWith('ARACHNE_MODEL_STAGE ')){
          try{const value=JSON.parse(line.slice(20));if(typeof value.stage==='string')state.stage=value.stage;}catch{}
        }
      });
      const abort=()=>stopOwnedWorker(child);state.controller.signal.addEventListener('abort',abort,{once:true});
      const timer=setTimeout(()=>{state.timeout=true;stopOwnedWorker(child);},20*60*1000);
      log.on('error',error=>{stopOwnedWorker(child);reject(error);});
      child.on('error',reject);
      child.on('close',async code=>{
        fs.rmSync(cfg,{force:true});
        clearTimeout(timer);state.controller.signal.removeEventListener('abort',abort);log.end();state.child=null;
        if(code!==0){reject(Error(state.timeout?'模型表面准备超时，可重试':'模型表面准备失败，请查看建模日志后重试'));return;}
        state.status='ready';
        try{const result=await modelGeometry(doc,{legacyScene});if(result.status!=='ready')throw Error(result.error||'模型表面准备未完成');state.stage=result.stage;resolve(result);}
        catch(error){reject(error);}
      });
    });
  },state.controller.signal)).catch(error=>{
    state.status=error.cancelled?'cancelled':'failed';state.error=error.message;throw error;
  });
  return waitForGeometry(state.promise,signal);
}
export function stopModelGeometry(){
  buildQueue.close();
  verificationQueue.close();
  for(const state of builds.values())state.controller?.abort();
}
