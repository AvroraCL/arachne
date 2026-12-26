import {rigBindings,traceClipping,traceSubdivision} from './mesh-rig-bindings.mjs';
import {profileModifiers} from './modifier-profile.mjs';
import {inspectObject} from './mesh-inspection.mjs';
import fs from 'node:fs/promises';
import readline from 'node:readline';
import {evaluateMesh,meshHistory} from './hard-surface.mjs';
import {previewGeometry} from './mesh-preview.mjs';
import {readUVLayout,analyzeUVLayout} from './mesh-uv.mjs';
import {unpack} from './mesh-glb.mjs';

const fileCache=new Map();
// Same lifetime and invalidation as readCachedFile. Avoid re-hashing the entire
// GLB every time the stack is reopened. Only the IPC copy leaves this worker.
const histories=new WeakMap();
// Only immutable input buffers owned by this worker can reuse a checkpoint.
let lastInput,session;
async function readCachedFile(file){
  const stat=await fs.stat(file,{bigint:true});
  const key=`${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  const hit=fileCache.get(file);
  if(hit?.key===key)return hit.bytes;
  const bytes=await fs.readFile(file);
  if(fileCache.size>=4)fileCache.delete(fileCache.keys().next().value);
  fileCache.set(file,{key,bytes});
  return bytes;
}

async function handleJob({file,request,output,baked,rigOwners}){
  const binary=request.preview&&request.previewEncoding==='binary32'&&!!process.send;
  if(!binary&&request.previewEncoding==='binary32')request.previewEncoding='indexed32';
  const bytes=await readCachedFile(file);
  if(request.preview&&typeof request.uvMaterial==='string'){
    if(request.uvInspect===true)return analyzeUVLayout(unpack(baked?await fs.readFile(baked):bytes),request.uvMaterial,request.uvSet,request.uvSize);
    return readUVLayout(unpack(bytes),request.uvMaterial,request.uvSet);
  }
  if(request.history){
    if(request.profileNode!=null)
      return profileModifiers(bytes,request.profileNode,lastInput===bytes?session:null);
    if(histories.has(bytes))return histories.get(bytes);
    const steps=meshHistory(bytes);
    if(steps.length<1024&&steps.every(s=>JSON.stringify(s).length<4096))histories.set(bytes,steps);
    return steps;
  }
  const bakedBytes=baked?await fs.readFile(baked):null;
  if(request.preview&&request.operation?.type==='inspectTopology')
    return {parts:[],audit:inspectObject(bakedBytes??bytes,request.operation.node,request.operation.issue)};
  if(lastInput!==bytes){
    lastInput=bytes;session={};
  }
  const trace=rigOwners?.length&&request.operation?.type==='mirror'&&request.operation.clip&&request.index==null
    ?traceClipping(bytes,request.operation.node,rigOwners):undefined;
  const cage=rigOwners?.length&&(['subdivide','multires'].includes(request.operation?.type)||request.stack)
    ?traceSubdivision(bytes,request,rigOwners):undefined;
  const result=await evaluateMesh(bytes,request,bakedBytes,session,trace??cage);
  if(request.preview&&request.operation?.type==='uvAtlas')return result;
  if(request.preview){
    const parts=result.visibleParts.map(({node,primitive,mesh,packed,materialName,replaceNode})=>({
      node,primitive,materialName,replaceNode,...(packed??previewGeometry(mesh,binary||request.previewEncoding==='indexed32',binary))
    }));
    return {parts,bevelMm:result.bevelMm,faceCount:result.faceCount,isolatedUV:result.isolatedUV,temporaryUV:result.temporaryUV,mergedCount:result.mergedCount};
  }
  const rig=rigOwners?.length&&output?rigBindings(bytes,result.bytes,request,result.steps,rigOwners,result.bindingFrames,trace,result.materialFragments,cage?.cages):undefined;
  if(result.bytes&&output)await fs.writeFile(output,result.bytes);
  return {rig,selection:result.selection,copies:result.copies,materialCopies:result.materialCopies,transfer:result.transfer,isolatedUV:result.isolatedUV,temporaryUV:result.temporaryUV,mergedCount:result.mergedCount,index:result.steps ? result.steps.length-1 : undefined};
}

if(process.argv[2]==='--persistent'){
  const lines=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
  (async()=>{
    for await(const line of lines){
      if(!line.trim())continue;
      let id;
      try{
        const job=JSON.parse(line);
        id=job.id;
        const result=await handleJob(job);
        if(process.send&&(result.rig||job.request.previewEncoding==='binary32'&&job.request.preview&&result.parts))
          process.send({id,ok:true,result});
        else process.stdout.write(JSON.stringify({id,ok:true,result})+'\n');
      }catch(error){
        process.stdout.write(JSON.stringify({id,ok:false,error:error?.message||'网格求值失败'})+'\n');
      }
    }
  })().catch(error=>{console.error(error?.message||String(error));process.exitCode=1;});
}else{
  try{
    const [input,config,output,baked]=process.argv.slice(2);
    const request=JSON.parse(await fs.readFile(config,'utf8'));
    const result=await handleJob({file:input,request,output,baked});
    if(request.preview&&!request.history)await fs.writeFile(output,JSON.stringify(result));
    else console.log(JSON.stringify(result));
  }catch(error){console.error(error.message);process.exitCode=1;}
}
