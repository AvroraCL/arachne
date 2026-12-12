import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify,isDeepStrictEqual} from 'node:util';
import {strokeCount} from './public/stroke-blocks.mjs';
import {ROOT,DATA,atomic,forkProject,commit} from './store.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {freezeOriginalBinding,pinSurfaceInputs} from './paint-surface-bindings.mjs';
import {checkedProjectColorSpace} from './public/image-color-spaces.mjs';

const execute=promisify(execFile);

export async function seedGlbSlotMaps(input,folder,slots){
  const file=path.join(folder,'slot-maps.json');
  atomic(file,{input,out:folder,slots});
  const {stdout}=await execute(paintToolsExecutable(),['glb-slot-maps',file],{windowsHide:true,timeout:120000})
    .catch(error=>{throw Error(error.stderr?.trim()||'源材质贴图读取失败');});
  return JSON.parse(stdout);
}

async function runGlbRegistration(command,config){
  try{
    const {stdout}=await execute(paintToolsExecutable(),[command,config,'--owned'],
      {cwd:ROOT,windowsHide:true,timeout:180000,maxBuffer:Infinity});
    return JSON.parse(stdout);
  }catch(error){
    const reason=error.stderr?.trim();
    if(reason&&!/[\r\n]/.test(reason))throw Error(reason.slice(0,400));
    throw Error('GLB 登记失败，请检查文件格式和原 UV');
  }
}

export async function importModelProject(input,scratch,format,{name,preserveTextures,workingColorSpace,...options}){
  const working=checkedProjectColorSpace(workingColorSpace);
  const config=path.join(scratch,'import.json');
  atomic(config,{input,scratch,data:DATA,format,preserveTextures:!!preserveTextures,...options});
  const {stdout}=await execute(paintToolsExecutable(),['import-model-registration',config,'--owned'],{
    cwd:ROOT,windowsHide:true,timeout:format==='glb'?180000:360000
  }).catch(error=>{throw Error(error.stderr?.trim()||'模型导入失败，请检查文件格式');});
  const result=JSON.parse(stdout);
  if(result.error)throw Object.assign(Error(result.error),result.status?{status:result.status}:{});
  const {folder,value:doc}=result;
  if(working)doc.paint.workingColorSpace=working;
  const paintAssetsSource=preserveTextures?path.join(scratch,'paint-maps'):undefined;
  return publishWithRegistration(folder,()=>forkProject(doc.id,doc,name,{paintAssetsSource}));
}

export async function updateProjectGlb(doc,revision,input,scratch,editPaint,materialForks){
  return updateRegistration(doc,revision,input,scratch,{editPaint,materialForks});
}

export function bindUVLayout(doc,{material,from,to}){
  const stack=material===doc.source.material?doc.paint:doc.paint.textureSets?.[material];
  if(!stack?.layers?.length)return;
  const layers=stack.layers.map(l=>({id:l.id,mask:l.mask??null,paint:strokeCount(l.strokes),strokes:strokeCount(l.maskStrokes)}));
  const records=doc.paint.uvTransfers??=[];
  const last=records.findLast(item=>item.material===material);
  if(last?.to===from&&isDeepStrictEqual(last.layers,layers)){
    // Repacking the same layers should never resample the last preview.
    last.to=to;
  }else records.push({material,from,to,layers});
}

export async function registerMeshEdit(doc,revision,input,scratch,weldStart,transfer){
  return updateRegistration(doc,revision,input,scratch,{authoredTopology:true,weldStart,
    editPaint:transfer?next=>bindUVLayout(next,transfer):undefined});
}
async function updateRegistration(doc,revision,input,scratch,{editPaint,materialForks,authoredTopology=false,weldStart}){
  if(doc.revision!==revision)throw Object.assign(Error('工程已改变，请重新选择模型'),{status:409});
  const config=path.join(scratch,'update.json');
  const snapshot=authoredTopology?structuredClone(doc):doc;
  if(authoredTopology)pinSurfaceInputs(snapshot);
  const {id,workflowType,source,modeling,paint}=snapshot;
  const {sourceMaterials,surfaceBindings}=paint??{};
  atomic(config,{workflowType,source,modeling:authoredTopology?undefined:modeling,sourceMaterials,surfaceBindings,input,scratch,materialForks,authoredTopology,data:DATA});
  const {folder,value:{oldSha,source:registered,modeling:rebound}}=await runGlbRegistration('update-model-registration',config);
  return publishWithRegistration(folder,()=>commit(id,revision,next=>{
    if(authoredTopology){pinSurfaceInputs(next);delete next.modeling;}
    freezeOriginalBinding(next.paint,oldSha);
    editPaint?.(next);
    next.source=registered;
    if(rebound)next.modeling=rebound;
    return next;
  },authoredTopology?'编辑网格':'更新工程模型',weldStart));
}
export async function publishWithRegistration(folder,create){
  try{return await create();}
  catch(error){await fs.rm(folder,{recursive:true,force:true});throw error;}
}

export async function installGlbRegistration(staging,create){
  const {stdout}=await execute(paintToolsExecutable(),['install-glb-registration',DATA,staging],
    {windowsHide:true,maxBuffer:Infinity}).catch(error=>{throw Error(error.stderr?.trim()||'GLB 登记失败');});
  const {folder,value:doc}=JSON.parse(stdout);
  return publishWithRegistration(folder,()=>create(doc));
}
