import {capacity,recommendedCapacity} from './public/uv-selection-geometry.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import {spawn} from 'node:child_process';
import {scratchRoot} from './workbench-scratch.mjs';
import {registeredViewportModel} from './viewport.mjs';
import {writeModelGlb} from './paint.mjs';
import {applyRigBindings,surfaceRigSteps,triangleRigSteps,regionRigSteps} from './mesh-rig-bindings.mjs';
import {advanceSharedUVEndpoint,registerMeshEdit} from './model-registration.mjs';
import {textureLayout} from './public/texture-layout.mjs';
import {tileTransferPlan,withTileTransfer} from './uv-tile-transfer.mjs';

const WORKER_SCRIPT=path.join(import.meta.dirname,'mesh-edit-worker.mjs');
const WORKER_TIMEOUT=120000;
let worker=null,nextId=1,queue=Promise.resolve();

function startMeshWorker(){
  // Jobs are serial. Recycle only between jobs so a settings change never kills a running edit.
  const policy=process.env.ARACHNE_CAPACITY;
  if(worker?.policy!==policy)worker?.stop();
  if(worker)return worker;
  // Match the Rust budget (250k faces per GiB of heap). This sets a ceiling,
  // it does not reserve that memory. The workbench itself retains its normal heap.
  const raised=capacity.faces>recommendedCapacity.faces;
  const args=raised?['--max-old-space-size='+Math.ceil(capacity.faces*1024/250000)]:[];
  const child=spawn(process.execPath,[...args,WORKER_SCRIPT,'--persistent'],{
    env:{...process.env,ELECTRON_RUN_AS_NODE:'1',ARACHNE_RAISED_MESH:raised?'1':'0'},
    stdio:['pipe','pipe','pipe','ipc'],serialization:'advanced',
    windowsHide:true
  });
  let current=null,stderr='';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-1200);});
  const setActiveRef=active=>{
    const method=active?'ref':'unref';
    child.channel?.[method]?.();child[method]?.();child.stdin?.[method]?.();child.stdout?.[method]?.();child.stderr?.[method]?.();
  };
  setActiveRef(false);
  const failAll=message=>{
    if(worker?.child===child)worker=null;
    setActiveRef(false);
    if(current){
      const pending=current;current=null;
      clearTimeout(pending.timer);
      pending.reject(Error(message||stderr.trim().slice(0,400)||'网格求值失败或超时'));
    }
  };
  const lines=readline.createInterface({input:child.stdout,crlfDelay:Infinity});
  function receive(reply){
    if(!current)return;
    if(reply.id!==current.id)return;
    const pending=current;current=null;
    clearTimeout(pending.timer);
    setActiveRef(false);
    if(reply.ok)pending.resolve(reply.result);
    else pending.reject(Error(reply.error||'网格求值失败'));
  }
  child.on('message',receive);
  lines.on('line',line=>{try{receive(JSON.parse(line));}catch{failAll('网格回执无效');child.kill();}});
  child.on('error',error=>failAll(error.message));
  child.on('exit',()=>failAll());
  worker={
    child,policy,
    run(job){
      return new Promise((resolve,reject)=>{
        const id=nextId++;
        const timer=setTimeout(()=>{
          if(current?.id!==id)return;
          child.kill();
          failAll('网格求值失败或超时');
        },Math.max(WORKER_TIMEOUT,Math.ceil(capacity.faces/4)));
        current={id,resolve,reject,timer};
        setActiveRef(true);
        try{child.stdin.write(JSON.stringify({id,...job})+'\n');}
        catch(error){failAll(error.message);}
      });
    },
    stop(){
      if(worker?.child===child)worker=null;
      lines.close();
      child.kill();
    }
  };
  return worker;
}

export function stopMeshWorker(){
  worker?.stop();
}
process.once('beforeExit',stopMeshWorker);
process.once('exit',stopMeshWorker);

function runMeshJob(job){
  const task=queue.then(async()=>{
    const {file,request,baked,output}=job;
    if(!worker&&!baked&&!output&&request.preview&&request.gpuInstances===true&&
       request.previewEncoding==='binary32'&&['mirror','array'].includes(request.operation?.type)){
      // The service already owns the Rust kernel. Avoid booting another one
      // and cloning all GLB buffers over IPC for the first simple preview.
      const limit=32*1024*1024;
      if((await fs.stat(file)).size<=limit){
        const [bytes,{directCopyPreview}]=await Promise.all([fs.readFile(file),import('./hard-surface.mjs')]);
        const preview=bytes.length<=limit&&directCopyPreview(bytes,request);
        if(preview)return preview;
      }
    }
    return startMeshWorker().run(job);
  });
  queue=task.catch(()=>{});
  return task;
}

export async function editProjectMesh(doc,request,beforeCommit){
  if(request.revision!==doc.revision)throw Object.assign(Error('工程修订已变化，请重新选择'),{status:409});
  if(doc.source?.format!=='glb'||doc.source.preservedSurface)throw Error('网格编辑需要原生 GLB 涂装工程');
  const {weldStart}=request;
  if(weldStart!=null&&(request.operation?.type!=='weld'||!Number.isSafeInteger(weldStart)||weldStart<0||
    (request.index==null?weldStart!==doc.revision:weldStart>=doc.revision)))throw Error('焊接会话与当前操作不一致');
  const needsDir=!request.history&&(!request.preview||!!doc.modeling?.steps?.length);
  const dir=needsDir?await fs.mkdtemp(path.join(scratchRoot(),'.mesh-edit-')):null;
  try{
    const signal=AbortSignal.timeout(WORKER_TIMEOUT);
    const {file}=await registeredViewportModel(doc,{signal});
    const readUV=request.preview&&typeof request.uvMaterial==='string';
    const baked=doc.modeling?.steps?.length&&!request.history&&(!readUV||request.uvInspect===true)?await writeModelGlb(doc,{revision:doc.revision},dir,signal):null;
    const output=dir&&!request.preview&&!request.history?path.join(dir,'edited.glb'):null;
    const clip=doc.paint?.animation;
    // A multires stroke changes positions only. Remap on level switches.
    const sculpt=request.operation;
    const switchLevel=sculpt?.type==='multires'&&!sculpt.finish&&!sculpt.targets&&!sculpt.vertices&&
      !sculpt.clearLevel&&!sculpt.deleteHigher;
    const remap=switchLevel||triangleRigSteps.has(request.operation?.type)||regionRigSteps.has(request.operation?.type)||
      ['array','mirror','solidify','subdivide','setOrigin','applyTransform','joinObjects','separateMaterial','separateLoose',
      'separateFaces','duplicateFaces','duplicateObjects','assignMaterial','uvAtlas','uvCopy','uvEdit','uvRelax'].includes(request.operation?.type)||['link','duplicate'].includes(request.stack?.action);
    const rigOwners=(output||sculpt?.type==='voxel')&&clip&&(remap||surfaceRigSteps.has(sculpt?.type))?[...new Set([
      ...(clip.bones??[]).flatMap(b=>[b.object,...Object.keys(b.bindings??{})]),
      ...(clip.shapes??[]).map(s=>s.object)
    ])]:undefined;
    const tilePlan=tileTransferPlan(doc,request.operation);
    if(readUV&&request.uvInspect===true){
      const layout=textureLayout(doc,request.uvMaterial);
      // Measure against the project's declared pages, ignoring any stale client snapshot.
      const uvTiles=layout.tiles.filter(t=>t.number!==1001).map(t=>[t.number,t.size??layout.size]);
      request={...request,uvTiles};
    }
    const result=await runMeshJob({file,request,output,baked,rigOwners});
    if(request.preview&&tilePlan?.warning)result.tileWarning=tilePlan.warning;
    if(readUV||request.preview&&['uvAtlas','uvRelax'].includes(request.operation?.type))return result;
    if(request.preview){
      const layers=new Set();
      for(const {materialName} of result.parts){
        const stack=materialName===doc.source.material?doc.paint.layers:doc.paint.textureSets?.[materialName]?.layers;
        for(const layer of stack??[])if(layer.kind==='decal'||layer.strokes?.length||layer.maskStrokes?.length)layers.add(layer.name||layer.id);
        if(doc.paint.sourceMaterials?.[materialName]?.mark)layers.add(materialName+' · 表面标记');
      }
      return {...result,paintLayers:[...layers]};
    }
    if(request.history)return result;
    if(weldStart!=null&&!result.selection)return {revision:doc.revision,mergedCount:0};
    if(weldStart!=null&&request.index!=null&&result.index!==request.index)throw Error('只能调整最后一次焊接');
    const independent=tilePlan?.tile>1001||!!tilePlan?.destinationTile;
    const shared=independent?undefined:result.transfer;
    const save=install=>registerMeshEdit(doc,doc.revision,output,dir,weldStart,
      shared&&{...shared,material:request.operation.material},result.copies,result.materialCopies,beforeCommit,
      next=>{
        result.rig?.forEach(plan=>applyRigBindings(next.paint.animation,plan));
        install?.(next);
        if(independent)advanceSharedUVEndpoint(next,request.operation.material,result.transfer);
      });
    const saved=tilePlan?
      await withTileTransfer(doc,request.operation.material,tilePlan,result.transfer,signal,save):await save();
    return {...saved,...tilePlan?.warning&&{tileWarning:tilePlan.warning},isolatedUV:result.isolatedUV,temporaryUV:result.temporaryUV,meshSelection:result.selection,mergedCount:result.mergedCount,meshStepIndex:result.index};
  }finally{if(dir)await fs.rm(dir,{recursive:true,force:true});}
}
