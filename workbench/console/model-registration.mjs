import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {ROOT,DATA,atomic,forkProject,commit} from './store.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {freezeOriginalBinding} from './paint-surface-bindings.mjs';
import {copyProjectAssets} from './file-fingerprint.mjs';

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

export async function registerGlb(input,scratch){
  const staging=path.join(scratch,'registration');
  const config=path.join(scratch,'input.json');
  await fs.mkdir(staging);
  atomic(config,{input,out:staging});
  await runGlbRegistration('glb-register',config);
  return {staging};
}
export async function importModelProject(input,scratch,format,{name,preserveTextures,...options}){
  const id=randomUUID(),folder=path.join(DATA,'model-sources',id),config=path.join(scratch,'import.json');
  const staging=path.join(scratch,'registration');
  atomic(config,{input,scratch,folder,id,format,textureLayer:preserveTextures?randomUUID():undefined,...options});
  const {stdout}=await execute(paintToolsExecutable(),['prepare-model-import',config,'--owned'],{
    cwd:ROOT,windowsHide:true,timeout:format==='glb'?180000:360000
  }).catch(error=>{throw Error(error.stderr?.trim()||'模型导入失败，请检查文件格式');});
  const doc=JSON.parse(stdout);
  if(doc.error)throw Object.assign(Error(doc.error),doc.status?{status:doc.status}:{});
  const files=Object.values(doc.paint.assets).map(({file,sha256})=>({file,sha256,changed:'复制源贴图时素材指纹变化'}));
  const prepareAssets=files.length?destination=>copyProjectAssets(path.join(scratch,'paint-maps'),destination,files):undefined;
  return installPreparedRegistration(staging,folder,()=>forkProject(doc.id,doc,name,{prepareAssets}));
}

export async function updateProjectGlb(doc,revision,input,scratch){
  if(doc.revision!==revision)throw Object.assign(Error('工程已改变，请重新选择模型'),{status:409});
  const folder=path.join(DATA,'model-sources',randomUUID());
  const staging=path.join(scratch,'registration'),config=path.join(scratch,'update.json');
  const {id,workflowType,source,modeling,paint}=doc;
  const {sourceMaterials,surfaceBindings}=paint??{};
  atomic(config,{id,workflowType,source,modeling,sourceMaterials,surfaceBindings,input,staging,folder});
  const {oldSha,source:registered,modeling:rebound}=await runGlbRegistration('prepare-glb-update',config);
  return installPreparedRegistration(staging,folder,()=>commit(id,revision,next=>{
    freezeOriginalBinding(next.paint,oldSha);
    next.source=registered;
    if(rebound)next.modeling=rebound;
    return next;
  },'更新工程模型'));
}
export async function describeGlbRegistration(folder,id,files=folder,executable=paintToolsExecutable()){
  const {stdout}=await execute(executable,['describe-glb-project',folder,files,id],{windowsHide:true,maxBuffer:Infinity});
  const doc=JSON.parse(stdout);
  if(doc.error)throw Object.assign(Error(doc.error),doc.code?{code:doc.code}:{});
  return doc;
}

async function installPreparedRegistration(staging,folder,create){
  await fs.mkdir(path.dirname(folder),{recursive:true});
  await fs.rename(staging,folder);
  try{return await create();}
  catch(error){await fs.rm(folder,{recursive:true,force:true});throw error;}
}

export async function installGlbRegistration(staging,create){
  const id=randomUUID(),folder=path.join(DATA,'model-sources',id);
  const doc=await describeGlbRegistration(folder,id,staging);
  return installPreparedRegistration(staging,folder,()=>create(doc));
}
