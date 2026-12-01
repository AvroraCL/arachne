import {spawnBlenderWorker,spawnOwnedWorker,stopOwnedWorker} from './owned-worker.mjs';
import {rmSync} from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {ROOT,atomic,projectDir,read} from './store.mjs';
import {paintInput,paintBakeFingerprint,verifyPaint,bakeExpectation} from './paint.mjs';
import {preparePaintGeometry} from './project-model.mjs';
import {createGeometryQueue} from './geometry-queue.mjs';
import {cyclesResource} from './cycles-resource.mjs';
import {minCyclesViewportDimension,cyclesViewportLimits as profiles,renderOptionsCatalog} from './public/cycles-limits.mjs';
import {processRenderOptions} from './public/uv-selection-geometry.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';

const activeRequests=new Map(),queue=createGeometryQueue(),cache=new Map();
const limit=4,cacheLimit=3;
let directory=null,closing=false;
const cancelled=()=>Object.assign(Error('Cycles 视口渲染已取消'),{name:'AbortError'});
const ensureRunning=signal=>{if(signal.aborted)throw cancelled();};

export function cyclesViewRequest({quality,settings,hiddenObjects}){
  return processRenderOptions({operation:'viewport',raw:{quality,settings,hiddenObjects},minDimension:minCyclesViewportDimension,
    catalog:renderOptionsCatalog,profiles});
}

function run(start,signal,{binary=false}={}){
  ensureRunning(signal);
  return new Promise((resolve,reject)=>{
    const child=start({...process.env,PYTHONUTF8:'1',OPENBLAS_NUM_THREADS:'1'});
    let detail='',error=null;
    const diagnostics=bytes=>{detail=(detail+bytes.toString()).slice(-2400);};
    const chunks=[];
    child.stderr.on('data',diagnostics);
    child.stdout.on('data',binary?bytes=>chunks.push(bytes):diagnostics);
    function stop(reason){
      if(error)return;
      error=reason;stopOwnedWorker(child);
    }
    const abort=()=>stop(cancelled()),timer=setTimeout(()=>stop(Error('Cycles 视口更新超时，请重试')),90000).unref();
    signal.addEventListener('abort',abort,{once:true});
    child.once('error',failure=>{error??=failure.code==='ENOENT'?Error('未找到 Blender 或贴图合成工具，请检查本机运行环境'):failure;});
    child.once('close',code=>{
      clearTimeout(timer);signal.removeEventListener('abort',abort);
      if(error||code!==0)reject(error||Error(detail.split(/\r?\n/).findLast(line=>/^\w+Error: |^无法运行工作进程：/.test(line))?.replace(/^\w+Error: /,'')||'Cycles 视口渲染失败，请重试'));
      else resolve(binary?Buffer.concat(chunks):undefined);
    });
  });
}

const runTool=(exe,args,signal)=>run(env=>spawnOwnedWorker(exe,args,{cwd:ROOT,env}),signal);

async function stageDocument(doc,quality,signal,listBakes){
  const fingerprint=paintBakeFingerprint(doc),key=doc.id+':'+fingerprint+':'+quality,prior=cache.get(key);
  if(prior){cache.delete(key);cache.set(key,prior);return prior;}
  const binding=await verifyPaint(doc,{signal}),geometry=await preparePaintGeometry(doc,{signal,legacyScene:true});
  ensureRunning(signal);
  const owned=await fs.mkdtemp(path.join(directory,'material-'));
  try{
    const draft=quality==='draft',input=path.join(owned,'input.json');
    const compose={...paintInput(doc,binding),source:geometry.source,surfaceSources:geometry.surfaceSources,
      out:path.join(owned,'paint'),draft,renderView:true,bakeFingerprint:fingerprint};
    atomic(input,{compose,expected:bakeExpectation(doc,draft,binding,fingerprint),
      jobsRoot:path.join(projectDir(doc.id),'jobs'),jobIds:draft?[]:(listBakes?.()||[]).map(({id})=>id),
      textureSet:doc.textureSetName,sourceHash:geometry.report?.modelSha256||doc.source.files[doc.source.reviewSource],
      roundId:key});
    await runTool(paintToolsExecutable(),['stage-cycles-material',input],signal);
    ensureRunning(signal);
    const stage={owned,...JSON.parse(await fs.readFile(path.join(owned,'stage.json'),{encoding:'utf8',signal}))};
    cache.set(key,stage);
    await trimCache(key);
    return stage;
  }catch(error){
    await fs.rm(owned,{recursive:true,force:true});
    throw error;
  }
}

async function trimCache(exclude){
  while(cache.size>cacheLimit){
    const entry=[...cache.entries()].find(([key,value])=>key!==exclude&&!value.users);
    if(!entry)return;
    const [key,value]=entry;cache.delete(key);
    if(value.owned)await fs.rm(value.owned,{recursive:true,force:true});
  }
}

export function leaseCyclesViewMaterial(doc,quality,{signal,listBakes}){
  return queue.submit(()=>cyclesResource.run('preview',async()=>{
    directory??=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-cycles-view-'));
    const stage=await stageDocument(doc,quality,signal,listBakes);
    stage.users=(stage.users||0)+1;
    return {stage,release(){stage.users--;}};
  },{signal}),signal,{priority:1});
}

async function render(doc,{settings,hiddenObjects,quality},signal,listBakes){
  ensureRunning(signal);
  if(read(doc.id).revision!==doc.revision)return null;
  directory??=await fs.mkdtemp(path.join(os.tmpdir(),'arachne-cycles-view-'));
  const staged=await stageDocument(doc,quality,signal,listBakes);ensureRunning(signal);
  if(read(doc.id).revision!==doc.revision)return null;
  const {source,sourceHash,color,channels,nodeMaterial,texture}=staged;
  const {renderAppearance=null,renderLighting=null,renderOptics=null,renderVisibility=null}=doc.paint;
  const request={source,sourceSha256:sourceHash,color,channels,nodeMaterial,revision:doc.revision,settings,
    renderAppearance,renderLighting,renderVisibility,renderOptics,texture,hiddenObjects};
  const payload=await run(env=>spawnBlenderWorker('cycles-frame',[directory],{env,request}),signal,{binary:true});
  ensureRunning(signal);
  const separator=payload.indexOf(10);
  if(separator<0||separator===payload.length-1)throw Error('Cycles 视口未返回画面');
  return {...JSON.parse(payload.toString('utf8',0,separator)),image:payload.subarray(separator+1),
    textureResolution:profiles[quality].size};
}

export async function renderCyclesView(doc,request,{signal,listBakes}={}){
  if(closing||signal?.aborted)throw cancelled();
  if(activeRequests.size>=limit)throw Object.assign(Error('Cycles 视口忙，请稍后重试'),{status:503});
  const controller=new AbortController(),abort=()=>controller.abort();
  signal?.addEventListener('abort',abort,{once:true});
  const task=queue.submit(()=>cyclesResource.run('preview',()=>render(doc,request,controller.signal,listBakes),{signal:controller.signal}),
    controller.signal,{priority:request.quality==='draft'?1:0});
  activeRequests.set(controller,task);
  try{return await task;}
  finally{activeRequests.delete(controller);signal?.removeEventListener('abort',abort);}
}

export function stopPaintCyclesView(){
  closing=true;queue.close();
  for(const controller of activeRequests.keys())controller.abort();
  return Promise.allSettled(activeRequests.values());
}

process.on('exit',()=>{
  if(directory){try{rmSync(directory,{recursive:true,force:true});}catch{}}
});
