import {blenderExecutable,blenderScriptArgs} from './blender-runtime.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
import {ROOT,DATA,hash,atomic} from './store.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {listJobs} from './jobs.mjs';
import {legacyViewportCacheKeys} from './public/uv-selection-geometry.mjs';

const work=new Map();
const exporter=path.join(ROOT,'viewport_export.py');
const topologyExporter=path.join(ROOT,'model_topology.py');
const fingerprintCache=new Map();
function fingerprint(file){const st=fs.statSync(file),key=file+':'+st.size+':'+st.mtimeMs;if(!fingerprintCache.has(key))fingerprintCache.set(key,hash(file));return fingerprintCache.get(key);}
function readyViewport(dir){
  return fs.existsSync(path.join(dir,'metadata.json'))&&fs.existsSync(path.join(dir,'model.glb'));
}
function location(doc){
  if(doc.source.format==='glb'){
    const dir=path.dirname(doc.source.reviewSource);
    return {dir,key:doc.source.files[doc.source.reviewSource].slice(0,32)};
  }
  const keys=legacyViewportCacheKeys(fingerprint(doc.source.reviewSource),doc.source.material);
  const bound=doc.modeling?.binding;
  if(keys.includes(bound))keys.unshift(keys.splice(keys.indexOf(bound),1)[0]);
  const locations=keys.map(key=>({key,dir:path.join(DATA,'viewport',key)}));
  return locations.find(({dir})=>readyViewport(dir))??locations[0];
}
export function viewportManifest(doc){
  const {key,dir}=location(doc);const state=work.get(key);
  const metadataFile=path.join(dir,'metadata.json');
  const ready=readyViewport(dir);
  const baked=listJobs(doc.id).find(j=>j.status==='completed'&&j.colorUrl);
  let topUp=[0,0,-1];
  try{const u=JSON.parse(fs.readFileSync(path.join(doc.source.bundle,'cameras.json'),'utf8')).views.top.up;const flip=JSON.parse(fs.readFileSync(path.join(doc.source.bundle,'resolved_config.json'),'utf8')).designs.top.flip_v?-1:1;topUp=[u[0]*flip,u[2]*flip,-u[1]*flip];}catch{}
  const textureUrl=baked?.colorUrl??(doc.source.format==='glb'?null:`/api/projects/${doc.id}/viewport/base`);
  return {status:ready?'ready':state?.status||'idle',error:state?.error,projectId:doc.id,revision:doc.revision,key,modelUrl:`/api/projects/${doc.id}/viewport/files/model.glb?key=${key}`,modelSha256:ready?fingerprint(path.join(dir,'model.glb')):null,metadata:ready?JSON.parse(fs.readFileSync(metadataFile,'utf8')):null,targetMaterial:doc.source.material,topUp,materialUrls:baked?.materialUrls||null,activeChannels:baked?.paintReport?.activeChannels,textureUrl,textureRevision:baked?.revision??null,textureLabel:baked?`已烘焙贴图 · r${baked.revision}`:'原始 UV 贴图',textureCurrent:Boolean(baked&&baked.revision===doc.revision)};
}
function launch(key,commands,logFile,ready,failure,temporary){
  let stopped=false;
  const state={status:'running',error:null,child:null,stop(){stopped=true;state.child?.kill();}};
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
    if(temporary)fs.rm(temporary,{recursive:true,force:true},error=>{
      if(error)console.error('无法清理旧模型的临时文件',error.message);
    });
  }
  function start(index){
    const [executable,args]=commands[index];
    let child;
    try{child=spawn(executable,args,{cwd:ROOT,windowsHide:true,stdio:['ignore','pipe','pipe']});}
    catch(error){state.error=error.message;finish(false);return;}
    state.child=child;
    child.stdout.pipe(log,{end:false});child.stderr.pipe(log,{end:false});
    child.once('error',error=>{state.error=error.message;});
    child.once('close',code=>{
      child.stdout.unpipe(log);child.stderr.unpipe(log);
      const ok=code===0&&!stopped&&!state.error;
      if(ok&&index+1<commands.length)start(index+1);
      else finish(ok);
    });
  }
  start(0);
}
export function startViewport(doc){
  const manifest=viewportManifest(doc);if(['ready','running'].includes(manifest.status))return manifest;
  if(doc.source.format==='glb')throw Error('已登记的 GLB 文件缺失');
  if(doc.workflowType==='pbr_paint'&&/\.blend$/i.test(doc.source.reviewSource))
    return {...manifest,status:'migration-required',error:'旧工程没有视口 GLB。请使用「文件 → 迁移为 GLB 工程」继续。'};
  const blender=blenderExecutable(),executable=paintToolsExecutable();
  const {key,dir}=location(doc);fs.mkdirSync(dir,{recursive:true});
  const scratch=fs.mkdtempSync(path.join(dir,'.legacy-viewport-'));
  try{
    const config=path.join(scratch,'input.json'),source=doc.source.reviewSource;
    atomic(config,{source,sourceSha256:fingerprint(source),material:doc.source.material,out:scratch,destination:dir});
    launch(key,[
      [blender,blenderScriptArgs(exporter,[config],{factory:false})],
      [executable,['legacy-viewport',config]]
    ],path.join(dir,'export.log'),()=>readyViewport(dir),'三维模型准备失败，请查看本地导出日志',scratch);
  }catch(error){fs.rmSync(scratch,{recursive:true,force:true});throw error;}
  return {...manifest,status:'running'};
}
function topologyLocation(doc){
  const {key,dir}=location(doc);
  const baseline=path.join(dir,'model.glb');
  if(!fs.existsSync(baseline)||!fs.existsSync(path.join(dir,'metadata.json')))return null;
  const modelSha256=fingerprint(baseline);
  if(doc.source.format==='glb')return {key:key+'/topology',dir,tag:'topology',baseline,modelSha256,out:path.join(dir,'topology.json')};
  const version=crypto.createHash('sha256').update(JSON.stringify([modelSha256,fingerprint(topologyExporter)])).digest('hex').slice(0,20);
  const tag='topology-'+version;
  return {key:key+'/'+tag,dir,tag,baseline,modelSha256,out:path.join(dir,tag+'.json')};
}
export function viewportTopology(doc,start=false){
  const item=topologyLocation(doc);
  if(!item)return {status:'waiting'};
  const {key,dir,tag,baseline,modelSha256,out}=item;
  if(fs.existsSync(out))return {status:'ready',url:'/api/projects/'+doc.id+'/viewport/topology/file'};
  const state=work.get(key);
  if(!start||state?.status==='running')return {status:state?.status||'idle',error:state?.error};
  const native=doc.source.format==='glb';
  const log=path.join(dir,tag+'.log'),ready=()=>fs.existsSync(out),failure='原拓扑准备失败，请查看本地日志';
  if(native){
    launch(key,[[paintToolsExecutable(),['build-topology',baseline,modelSha256,out]]],log,ready,failure);
  }else{
    const executable=paintToolsExecutable(),blender=blenderExecutable();
    const scratch=fs.mkdtempSync(path.join(dir,'.legacy-topology-'));
    try{
      const config=path.join(scratch,'input.json'),annotated=path.join(scratch,'annotated.glb');
      const source=doc.source.reviewSource;
      atomic(config,{source,sourceSha256:doc.source.files[source],baseline,modelSha256,annotated,out});
      launch(key,[
        [blender,blenderScriptArgs(topologyExporter,[config],{factory:false})],
        [executable,['legacy-topology',config]]
      ],log,ready,failure,scratch);
    }catch(error){fs.rmSync(scratch,{recursive:true,force:true});throw error;}
  }
  return {status:'running'};
}
export function viewportTopologyFile(doc){
  const item=topologyLocation(doc);
  if(!item||!fs.existsSync(item.out))throw Object.assign(Error('原拓扑尚未准备'),{status:404});
  return item.out;
}
export function stopViewport(){for(const state of work.values())if(state.status==='running')state.stop();}
export function viewportFile(doc,name,expectedKey){
  if(!['model.glb','metadata.json'].includes(name))throw Error('三维文件不存在');
  const {dir,key}=location(doc);
  if(expectedKey&&expectedKey!==key)throw Object.assign(Error('视口模型版本已改变'),{status:409});
  return path.join(dir,name);
}

export function registeredViewportModel(doc){
  const {dir}=location(doc);
  const file=path.join(dir,'model.glb'),metadata=path.join(dir,'metadata.json');
  if(!fs.existsSync(file)||!fs.existsSync(metadata))throw Error('请先打开三维视口，准备登记模型');
  const meta=JSON.parse(fs.readFileSync(metadata,'utf8'));
  if(meta.source_sha256!==doc.source.files[doc.source.reviewSource]||meta.uv_unchanged!==true||
     !/^[a-f0-9]{64}$/.test(meta.uv_before)||meta.uv_before!==meta.uv_after)
    throw Error('三维模型与登记的原 UV 不一致');
  return {file,sha256:hash(file),uvSha256:meta.uv_before,metadata:meta};
}
