import fs from 'node:fs';
import {stat} from 'node:fs/promises';
import {DATA} from './store.mjs';
import {hasOriginalPaint} from './viewport-source-paint.mjs';
import {sha256File} from './file-fingerprint.mjs';
import {spawnViewportWorker,stopOwnedWorker} from './owned-worker.mjs';
import {latestViewportBake} from './jobs.mjs';
import {openViewportReadCache,planViewportState} from './public/uv-selection-geometry.mjs';
import {verifyRegisteredViewport} from './model-binding.mjs';
import {planProjectViewport,readViewportFiles} from './project-transaction.mjs';
import {legacyBlendNotice,usesLegacyBlend,registeredGlbChanged,registeredGlbMissing} from './public/model-compatibility.mjs';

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
function cachedRead(key,stamps,read){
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
async function fingerprint(file,version){
  const fileStamp=version===undefined?await stamp(file):version;
  return cachedRead([file],[fileStamp],()=>sha256File(file));
}

const windows=process.platform==='win32';
async function location(doc,{forTopology=false}={}){
  const {reviewSource,material,bundle,files,format}=doc.source;
  const native=format==='glb',legacy=usesLegacyBlend(doc),registeredSha=files?.[reviewSource];
  let legacySha;
  if(!native){
    // A .blend cache belongs to the registered revision of its source.
    // Older records without a digest can still locate it using the original file.
    if(legacy&&registeredSha)legacySha=registeredSha;
    else{
      try{legacySha=await fingerprint(reviewSource);}
      catch(error){
        if(legacy&&(error.code==='ENOENT'||error.code==='ENOTDIR'))return null;
        throw error;
      }
    }
  }
  return planProjectViewport({operation:'location',windows,data:DATA,projectId:doc.id,reviewSource,bundle,material:material??null,native,
    registeredSha,legacySha,bound:doc.modeling?.binding,forTopology});
}
// Reuse the hashed viewport file. The expected registration belongs to
// this document and must be checked even when another document warmed the cache.
function verifyModel(cache,sha){
  if(cache.glbSource&&sha!==cache.registeredSha)throw Error(registeredGlbChanged);
}
async function manifestAt(doc,cache){
  const {key,dir,file,modelUrl,cacheFiles}=cache;
  const bundle=doc.source.bundle;
  const stamps=await Promise.all(cacheFiles.map(stamp));
  const {modelSha256,metadata,topUp}=await cachedRead([dir,bundle??null],stamps,async()=>{
    const {report,topUp}=readViewportFiles(dir,stamps[0]!==null,bundle);
    const modelSha256=report?await fingerprint(file,stamps[0]).catch(error=>{
      if(error.code==='ENOENT')return null;
      throw error;
    }):null;
    return {modelSha256,metadata:modelSha256===null?null:report[0],topUp};
  });
  if(modelSha256!==null)verifyModel(cache,modelSha256);
  const state=work.get(key);
  const baked=latestViewportBake(doc.id);
  const texture=planViewportState({operation:'manifest',projectId:doc.id,revision:doc.revision,
    native:doc.source.format==='glb',modelReady:modelSha256!==null,workerStatus:state?.status,jobs:baked?[baked]:[]});
  return {error:state?.error,projectId:doc.id,revision:doc.revision,key,
    modelUrl,modelSha256,metadata,topUp,
    targetMaterial:doc.source.material,...texture,
    ...(hasOriginalPaint(doc,metadata,modelSha256)?{sourcePaintUnchanged:true}:{})};
}

export async function viewportManifest(doc){
  const cache=await location(doc);
  if(!cache||usesLegacyBlend(doc)&&!cache.ready)
    return {projectId:doc.id,revision:doc.revision,status:'failed',error:legacyBlendNotice,key:cache?.key};
  const manifest=await manifestAt(doc,cache);
  if(manifest.status!=='ready'&&usesLegacyBlend(doc))return {...manifest,status:'failed',error:legacyBlendNotice};
  return manifest;
}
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
  const manifest=await viewportManifest(doc);
  if(manifest.status==='ready'||usesLegacyBlend(doc))return manifest;
  throw Error(doc.source.format==='glb'?registeredGlbMissing:'模型格式不再支持，请导入 GLB');
}
async function topologyLocation(doc){
  const cache=await location(doc,{forTopology:true});
  if(!cache?.ready)return null;
  const {key,dir,file:baseline,glbSource:native}=cache;
  const modelSha256=await fingerprint(baseline);
  verifyModel(cache,modelSha256);
  return {...planProjectViewport({operation:'topology',windows,dir,key,modelSha256,native,projectId:doc.id}),
    baseline,modelSha256,native};
}
export async function viewportTopology(doc,start=false){
  const item=await topologyLocation(doc);
  if(!item&&usesLegacyBlend(doc))return {status:'failed',error:legacyBlendNotice};
  if(!item)return planViewportState({operation:'topology',registered:false,available:false,start});
  const {key,baseline,modelSha256,out,available,native,log,url}=item;
  const state=work.get(key);
  const plan=planViewportState({operation:'topology',registered:true,available,
    start,workerStatus:state?.status});
  if(plan.status==='ready')return {status:plan.status,url};
  if(!native)return {status:'failed',error:usesLegacyBlend(doc)?legacyBlendNotice:'模型格式不再支持，请导入 GLB'};
  if(!plan.launch)return {status:plan.status,error:state?.error};
  launch(key,{baseline,modelSha256,out},log,()=>fs.existsSync(out),'原拓扑准备失败，请查看本地日志');
  return {status:'running'};
}
export async function viewportTopologyFile(doc){
  const item=await topologyLocation(doc);
  if(!item?.available)throw Object.assign(Error('原拓扑尚未准备'),{status:404});
  return item.out;
}
export function stopViewport(){for(const state of work.values())if(state.child)stopOwnedWorker(state.child);}
export async function viewportFile(doc,name,expectedKey){
  const cache=await location(doc);
  if(!cache?.ready&&usesLegacyBlend(doc))throw Object.assign(Error(legacyBlendNotice),{status:404});
  const {key,file,metadataFile}=cache;
  const selected=planProjectViewport({operation:'file',key,file,metadataFile,name,expectedKey});
  if(cache.glbSource&&selected===file)verifyModel(cache,await fingerprint(file));
  return selected;
}

export async function registeredViewportModel(doc,{signal,renderVisibility}={}){
  const {file,sourceSha256}=await viewportBindingSource(doc);
  return {file,...await verifyRegisteredViewport(file,sourceSha256,{signal,renderVisibility})};
}

export async function viewportBindingSource(doc){
  const cache=await location(doc);
  if(!cache?.ready&&usesLegacyBlend(doc))throw Object.assign(Error(legacyBlendNotice),{status:422});
  const {file,key,registeredSha,sourceSha256,glbSource}=cache;
  return {file,bindingKey:key,sourceSha256:registeredSha??sourceSha256??undefined,glbSource};
}
