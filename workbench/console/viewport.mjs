import {blenderExecutable,blenderScriptArgs} from './blender-runtime.mjs';
import fs from 'node:fs';
import {stat} from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {ROOT,DATA} from './store.mjs';
import {sha256File} from './file-fingerprint.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {spawnOwnedWorker,stopOwnedWorker} from './owned-worker.mjs';
import {listJobs} from './jobs.mjs';
import {legacyTopologyCacheTag,legacyViewportCacheKeys,openViewportReadCache,planViewportState} from './public/uv-selection-geometry.mjs';
import {readViewportManifestFiles,verifyRegisteredViewport} from './model-binding.mjs';

const work=new Map();
const exporter=path.join(ROOT,'viewport_export.py');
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

function readyViewport(dir){
  return fs.existsSync(path.join(dir,'metadata.json'))&&fs.existsSync(path.join(dir,'model.glb'));
}
async function location(doc){
  if(doc.source.format==='glb'){
    const dir=path.dirname(doc.source.reviewSource);
    return {dir,key:doc.source.files[doc.source.reviewSource].slice(0,32)};
  }
  const sourceSha256=await fingerprint(doc.source.reviewSource);
  const keys=legacyViewportCacheKeys(sourceSha256,doc.source.material,doc.modeling?.binding);
  const locations=keys.map(key=>({key,dir:path.join(DATA,'viewport',key)}));
  const selected=locations.find(({dir})=>readyViewport(dir))??locations[0];
  return {...selected,sourceSha256};
}
async function manifestAt(doc,{key,dir}){
  const file=path.join(dir,'model.glb'),bundle=doc.source.bundle;
  const files=[file,path.join(dir,'metadata.json')];
  if(bundle)files.push(path.join(bundle,'cameras.json'),path.join(bundle,'resolved_config.json'));
  const {modelSha256,metadata,topUp}=await cachedRead([dir,bundle??null],files,
    ()=>readViewportManifestFiles(file,bundle));
  const state=work.get(key);
  const jobs=listJobs(doc.id).map(({status,colorUrl,materialUrls,revision,paintReport})=>
    ({status,colorUrl,materialUrls,revision,paintReport:{activeChannels:paintReport?.activeChannels}}));
  const texture=planViewportState({operation:'manifest',projectId:doc.id,revision:doc.revision,
    native:doc.source.format==='glb',modelReady:modelSha256!==null,workerStatus:state?.status,jobs});
  return {error:state?.error,projectId:doc.id,revision:doc.revision,key,
    modelUrl:`/api/projects/${doc.id}/viewport/files/model.glb?key=${key}`,modelSha256,metadata,topUp,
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
  const {key,dir,sourceSha256}=view;
  const plan=planViewportState({operation:'start',status:manifest.status,running:work.get(key)?.status==='running',
    native:doc.source.format==='glb',workflow:doc.workflowType??'',source:doc.source.reviewSource});
  if(plan.reuse)return manifest;
  if(!plan.launch)return {...manifest,...plan};
  const blender=blenderExecutable();
  fs.mkdirSync(dir,{recursive:true});
  const source=doc.source.reviewSource;
  const legacyViewport={kind:'viewport',source,sourceSha256,material:doc.source.material,destination:dir};
  launch(key,()=>spawnOwnedWorker(blender,blenderScriptArgs(exporter,[],{factory:false}),
    {cwd:ROOT,legacyViewport}),path.join(dir,'export.log'),()=>readyViewport(dir),
    '三维模型准备失败，请查看本地导出日志',stopOwnedWorker);
  return {...manifest,status:'running'};
}
async function topologyLocation(doc){
  const {key,dir}=await location(doc);
  const baseline=path.join(dir,'model.glb');
  if(!fs.existsSync(baseline)||!fs.existsSync(path.join(dir,'metadata.json')))return null;
  const modelSha256=await fingerprint(baseline);
  if(doc.source.format==='glb')return {key:key+'/topology',dir,tag:'topology',baseline,modelSha256,out:path.join(dir,'topology.json')};
  const tag=legacyTopologyCacheTag(modelSha256);
  return {key:key+'/'+tag,dir,tag,baseline,modelSha256,out:path.join(dir,tag+'.json')};
}
export async function viewportTopology(doc,start=false){
  const item=await topologyLocation(doc);
  if(!item)return planViewportState({operation:'topology',registered:false,available:false,start});
  const {key,dir,tag,baseline,modelSha256,out}=item;
  const state=work.get(key);
  const plan=planViewportState({operation:'topology',registered:true,available:fs.existsSync(out),
    start,workerStatus:state?.status});
  if(plan.status==='ready')return {status:plan.status,url:'/api/projects/'+doc.id+'/viewport/topology/file'};
  if(!plan.launch)return {status:plan.status,error:state?.error};
  const native=doc.source.format==='glb';
  const log=path.join(dir,tag+'.log'),ready=()=>fs.existsSync(out),failure='原拓扑准备失败，请查看本地日志';
  if(native){
    const executable=paintToolsExecutable();
    launch(key,()=>spawn(executable,['build-topology',baseline,modelSha256,out],
      {cwd:ROOT,windowsHide:true,stdio:['ignore','pipe','pipe']}),log,ready,failure);
  }else{
    const blender=blenderExecutable();
    const source=doc.source.reviewSource;
    const legacyViewport={kind:'topology',source,sourceSha256:doc.source.files[source],baseline,modelSha256,out};
    launch(key,()=>spawnOwnedWorker(blender,blenderScriptArgs(exporter,[],{factory:false}),
      {cwd:ROOT,legacyViewport}),log,ready,failure,stopOwnedWorker);
  }
  return {status:'running'};
}
export async function viewportTopologyFile(doc){
  const item=await topologyLocation(doc);
  if(!item||!fs.existsSync(item.out))throw Object.assign(Error('原拓扑尚未准备'),{status:404});
  return item.out;
}
export function stopViewport(){for(const state of work.values())if(state.status==='running')state.stop();}
export async function viewportFile(doc,name,expectedKey){
  if(!['model.glb','metadata.json'].includes(name))throw Error('三维文件不存在');
  const {dir,key}=await location(doc);
  if(expectedKey&&expectedKey!==key)throw Object.assign(Error('视口模型版本已改变'),{status:409});
  return path.join(dir,name);
}

export async function registeredViewportModel(doc,{signal}={}){
  const {file,sourceSha256}=await viewportBindingSource(doc);
  return {file,...await verifyRegisteredViewport(file,sourceSha256,signal)};
}

export async function viewportBindingSource(doc){
  const {dir,key}=await location(doc);
  return {file:path.join(dir,'model.glb'),bindingKey:key,
    sourceSha256:doc.source.files[doc.source.reviewSource],glbSource:doc.source.format==='glb'};
}
