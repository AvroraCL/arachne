import fs from 'node:fs';
import {stat} from 'node:fs/promises';
import path from 'node:path';
import {DATA} from './store.mjs';
import {sha256File} from './file-fingerprint.mjs';
import {spawnViewportWorker,stopOwnedWorker} from './owned-worker.mjs';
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
function launch(key,request,logFile,ready,failure){
  const state={status:'running',error:null,child:null};
  work.set(key,state);
  let child;
  try{child=spawnViewportWorker(logFile,request);}
  catch(error){state.status='failed';state.error=error.message;return;}
  state.child=child;
  let detail='';
  child.stderr.setEncoding('utf8').on('data',chunk=>{detail=(detail+chunk).slice(-2048);});
  child.once('error',error=>{state.error=error.message;});
  child.once('close',code=>{
    state.child=null;
    state.status=code===0&&!state.error&&ready()?'ready':'failed';
    if(state.status==='failed')state.error||=code===124?'模型准备超时，请查看本机日志':detail.trim()||failure;
  });
}
export async function startViewport(doc){
  const view=await location(doc);
  const manifest=await manifestAt(doc,view);
  const {key,dir,sourceSha256,file,metadataFile}=view;
  const plan=planViewportState({operation:'start',status:manifest.status,running:work.get(key)?.status==='running',
    native:doc.source.format==='glb',workflow:doc.workflowType??'',source:doc.source.reviewSource});
  if(plan.reuse)return manifest;
  if(!plan.launch)return {...manifest,...plan};
  const source=doc.source.reviewSource;
  const legacyViewport={kind:'viewport',source,sourceSha256,material:doc.source.material,destination:dir};
  launch(key,legacyViewport,path.join(dir,'export.log'),()=>[file,metadataFile].every(fs.existsSync),
    '三维模型准备失败，请查看本地导出日志');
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
  const source=doc.source.reviewSource;
  const request=native?{kind:'nativeTopology',baseline,modelSha256,out}:
    {kind:'topology',source,sourceSha256:doc.source.files[source],baseline,modelSha256,out};
  launch(key,request,log,()=>fs.existsSync(out),'原拓扑准备失败，请查看本地日志');
  return {status:'running'};
}
export async function viewportTopologyFile(doc){
  const item=await topologyLocation(doc);
  if(!item?.available)throw Object.assign(Error('原拓扑尚未准备'),{status:404});
  return item.out;
}
export function stopViewport(){for(const state of work.values())if(state.child)stopOwnedWorker(state.child);}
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
