import fs from 'node:fs';
import {stat} from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {ROOT,DATA} from './store.mjs';
import {sha256File} from './file-fingerprint.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {spawnBlenderWorker,stopOwnedWorker} from './owned-worker.mjs';
import {listJobs} from './jobs.mjs';
import {openViewportReadCache,planViewportState} from './public/uv-selection-geometry.mjs';
import {readViewportManifestFiles,verifyRegisteredViewport} from './model-binding.mjs';
import {planProjectViewport} from './project-transaction.mjs';

const work=new Map();
const reads=new Map(),readCache=openViewportReadCache();
async function stamp(file){
  try{
    const {ino,size,mtimeNs,ctimeNs}=await stat(file,{bigint:true});
    return [ino,size,mtimeNs,ctimeNs].map(String);
  }catch(error){
    if(error.code==='ENOENT'||error.code==='ENOTDIR')return null;
    throw error;
  }
}
async function cachedRead(key,files,read){
  const stamps=await Promise.all(files.map(stamp));
  const plan=readCache.command({action:'begin',key,files:stamps});
  if(!plan.read)return reads.get(plan.lease);
  if(plan.replaced!==null)reads.delete(plan.replaced);
  const pending=Promise.resolve().then(read).catch(error=>{
    readCache.command({action:'reject',key,lease:plan.lease});
    reads.delete(plan.lease);
    throw error;
  });
  reads.set(plan.lease,pending);
  return pending;
}
const fingerprint=file=>cachedRead([file],[file],()=>sha256File(file));

const windows=process.platform==='win32';
async function location(doc,{forTopology=false}={}){
  const {reviewSource,material,bundle,files,format}=doc.source;
  const native=format==='glb';
  const legacySha=native?undefined:await fingerprint(reviewSource);
  return planProjectViewport({operation:'location',windows,data:DATA,projectId:doc.id,reviewSource,bundle,material:material??null,native,
    registeredSha:files?.[reviewSource],legacySha,bound:doc.modeling?.binding,forTopology});
}
async function manifestAt(doc,{key,dir,file,modelUrl,cacheFiles}){
  const bundle=doc.source.bundle;
  const {modelSha256,metadata,topUp}=await cachedRead([dir,bundle??null],cacheFiles,
    ()=>readViewportManifestFiles(file,bundle));
  const state=work.get(key);
  const jobs=listJobs(doc.id).map(({status,colorUrl,materialUrls,revision,paintReport})=>
    ({status,colorUrl,materialUrls,revision,paintReport:{activeChannels:paintReport?.activeChannels}}));
  const texture=planViewportState({operation:'manifest',projectId:doc.id,revision:doc.revision,
    native:doc.source.format==='glb',modelReady:modelSha256!==null,workerStatus:state?.status,jobs});
  return {error:state?.error,projectId:doc.id,revision:doc.revision,key,
    modelUrl,modelSha256,metadata,topUp,
    targetMaterial:doc.source.material,...texture};
}

export async function viewportManifest(doc){return manifestAt(doc,await location(doc));}
function launch(key,start,logFile,ready,failure,stop=child=>child.kill()){
  let stopped=false;
  const state={status:'running',error:null,child:null,stop(){stopped=true;if(state.child)stop(state.child);}};
  work.set(key,state);
  const log=fs.createWriteStream(logFile);
  log.on('error',error=>{state.error=error.message;state.stop();});
  const timer=setTimeout(()=>{state.error='模型准备超时，请查看本机日志';state.stop();},180000);
  function finish(ok){
    clearTimeout(timer);
    state.child=null;
    state.status=ok&&ready()?'ready':'failed';
    if(state.status==='failed')state.error||=failure;
    log.end();
  }
  let child;
  try{child=start();}
  catch(error){state.error=error.message;finish(false);return;}
  state.child=child;
  child.stdout.pipe(log,{end:false});child.stderr.pipe(log,{end:false});
  child.once('error',error=>{state.error=error.message;});
  child.once('close',code=>finish(code===0&&!stopped&&!state.error));
}
export async function startViewport(doc){
  const view=await location(doc);
  const manifest=await manifestAt(doc,view);
  const {key,dir,sourceSha256,file,metadataFile}=view;
  const plan=planViewportState({operation:'start',status:manifest.status,running:work.get(key)?.status==='running',
    native:doc.source.format==='glb',workflow:doc.workflowType??'',source:doc.source.reviewSource});
  if(plan.reuse)return manifest;
  if(!plan.launch)return {...manifest,...plan};
  fs.mkdirSync(dir,{recursive:true});
  const source=doc.source.reviewSource;
  const legacyViewport={kind:'viewport',source,sourceSha256,material:doc.source.material,destination:dir};
  launch(key,()=>spawnBlenderWorker('viewport',[],{request:legacyViewport}),path.join(dir,'export.log'),()=>[file,metadataFile].every(fs.existsSync),
    '三维模型准备失败，请查看本地导出日志',stopOwnedWorker);
  return {...manifest,status:'running'};
}
async function topologyLocation(doc){
  const {key,dir,file:baseline,ready,glbSource:native}=await location(doc,{forTopology:true});
  if(!ready)return null;
  const modelSha256=await fingerprint(baseline);
  return {...planProjectViewport({operation:'topology',windows,dir,key,modelSha256,native,projectId:doc.id}),
    baseline,modelSha256,native};
}
export async function viewportTopology(doc,start=false){
  const item=await topologyLocation(doc);
  if(!item)return planViewportState({operation:'topology',registered:false,available:false,start});
  const {key,baseline,modelSha256,out,available,native,log,url}=item;
  const state=work.get(key);
  const plan=planViewportState({operation:'topology',registered:true,available,
    start,workerStatus:state?.status});
  if(plan.status==='ready')return {status:plan.status,url};
  if(!plan.launch)return {status:plan.status,error:state?.error};
  const ready=()=>fs.existsSync(out),failure='原拓扑准备失败，请查看本地日志';
  if(native){
    const executable=paintToolsExecutable();
    launch(key,()=>spawn(executable,['build-topology',baseline,modelSha256,out],
      {cwd:ROOT,windowsHide:true,stdio:['ignore','pipe','pipe']}),log,ready,failure);
  }else{
    const source=doc.source.reviewSource;
    const legacyViewport={kind:'topology',source,sourceSha256:doc.source.files[source],baseline,modelSha256,out};
    launch(key,()=>spawnBlenderWorker('viewport',[],{request:legacyViewport}),log,ready,failure,stopOwnedWorker);
  }
  return {status:'running'};
}
export async function viewportTopologyFile(doc){
  const item=await topologyLocation(doc);
  if(!item?.available)throw Object.assign(Error('原拓扑尚未准备'),{status:404});
  return item.out;
}
export function stopViewport(){for(const state of work.values())if(state.status==='running')state.stop();}
export async function viewportFile(doc,name,expectedKey){
  const {key,file,metadataFile}=await location(doc);
  return planProjectViewport({operation:'file',key,file,metadataFile,name,expectedKey});
}

export async function registeredViewportModel(doc,{signal}={}){
  const {file,sourceSha256}=await viewportBindingSource(doc);
  return {file,...await verifyRegisteredViewport(file,sourceSha256,signal)};
}

export async function viewportBindingSource(doc){
  const {file,key,registeredSha,glbSource}=await location(doc);
  return {file,bindingKey:key,sourceSha256:registeredSha??undefined,glbSource};
}
