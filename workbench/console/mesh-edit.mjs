import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {DATA} from './store.mjs';
import {registeredViewportModel} from './viewport.mjs';
import {writeModelGlb} from './paint.mjs';
import {registerMeshEdit} from './model-registration.mjs';

const run=promisify(execFile);
export async function editProjectMesh(doc,request){
  if(request.revision!==doc.revision)throw Object.assign(Error('工程修订已变化，请重新选择'),{status:409});
  if(doc.source?.format!=='glb'||doc.source.preservedSurface)throw Error('网格编辑需要原生 GLB 涂装工程');
  const {weldStart}=request;
  if(weldStart!=null&&(request.operation?.type!=='weld'||!Number.isSafeInteger(weldStart)||weldStart<0||
    (request.index==null?weldStart!==doc.revision:weldStart>=doc.revision)))throw Error('焊接会话与当前操作不一致');
  const dir=await fs.mkdtemp(path.join(DATA,'.mesh-edit-'));
  try{
    const signal=AbortSignal.timeout(120000);
    const {file}=await registeredViewportModel(doc,{signal});
    const baked=doc.modeling?.steps?.length&&!request.history?await writeModelGlb(doc,{revision:doc.revision},dir,signal):null;
    const config=path.join(dir,'operation.json'),output=path.join(dir,'edited.glb');
    await fs.writeFile(config,JSON.stringify(request));
    const {stdout}=await run(process.execPath,[path.join(import.meta.dirname,'mesh-edit-worker.mjs'),file,config,output,...(baked?[baked]:[])],
      {env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},windowsHide:true,timeout:120000,maxBuffer:64*1024*1024})
      .catch(e=>{throw Error(e.stderr?.trim().slice(0,400)||'网格求值失败或超时');});
    const result=JSON.parse(request.preview&&!request.history?await fs.readFile(output,'utf8'):stdout);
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
    const saved=await registerMeshEdit(doc,doc.revision,output,dir,weldStart);
    return {...saved,meshSelection:result.selection,mergedCount:result.mergedCount,meshStepIndex:result.index};
  }finally{await fs.rm(dir,{recursive:true,force:true});}
}
