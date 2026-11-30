import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {ROOT,DATA,atomic,forkProject,commit} from './store.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {verifyModelStepTargets} from './model-binding.mjs';
import {freezeOriginalBinding} from './paint-surface-bindings.mjs';
import {channelSpecs} from './public/paint-channels.mjs';
import {prepareModelUpdateGeometry} from './public/uv-selection-geometry.mjs';

const execute=promisify(execFile);
const coreRegistrationFiles=['model.glb','base.png','metadata.json','registration.json'];
// A frozen projection owns its registration cameras as well as its mesh. Rebuild
// its derived UV caches from these same inputs after a portable project restore.
export function historicalSource(source,sha){
  if(sha===source.files[source.reviewSource])return source;
  if(!source.history?.includes(sha))throw Error('缺少投放时的历史 GLB');
  const folder=path.join(path.dirname(source.reviewSource),'history',sha);
  const file=name=>path.join(folder,name);
  return {...source,history:undefined,reviewSource:file('model.glb'),baseImage:file('base.png'),
    cacheRun:file('surface/cache'),bundle:file('surface/guides'),
    files:Object.fromEntries(coreRegistrationFiles.map(name=>[file(name),source.files[file(name)]]))};
}

export async function extractGlbTextureMaps(folder,input,name,out,{allChannels,overrides,basePath,executable}={}){
  const file=path.join(folder,'glb-maps.json');
  atomic(file,{input,name,out,allChannels,overrides,basePath});
  const {stdout}=await execute(executable??paintToolsExecutable(),['glb-maps',file],{windowsHide:true,timeout:120000})
    .catch(error=>{throw Error(error.stderr?.trim()||'源材质贴图读取失败');});
  return JSON.parse(stdout);
}

export async function registerGlb(input,scratch,{material,textureOutput,previousModel,targetMaterial,positionReplay,markedMaterials,transmissionMaterials,retention,executable}={}){
  const staging=path.join(scratch,'registration');
  const config=path.join(scratch,'input.json');
  await fs.mkdir(staging);
  atomic(config,{input,out:staging,material,previousModel,targetMaterial,positionReplay,markedMaterials,transmissionMaterials,retention});
  try{
    await execute(executable??paintToolsExecutable(),['glb-register',config,'--owned'],
      {cwd:ROOT,windowsHide:true,timeout:180000});
  }catch(error){
    const reason=error.stderr?.trim();
    if(reason&&!/[\r\n]/.test(reason))throw Error(reason.slice(0,400));
    throw Error('GLB 登记失败，请检查文件格式和原 UV');
  }
  if(textureOutput){
    const file=path.join(staging,'metadata.json');
    const metadata=JSON.parse(await fs.readFile(file,'utf8'));
    const importedMaps=await extractGlbTextureMaps(scratch,path.join(staging,'model.glb'),metadata.material,textureOutput,
      {allChannels:true,basePath:path.join(staging,'base.png'),executable});
    if(importedMaps.length)atomic(file,{...metadata,importedMaps});
  }
  return staging;
}
export async function importGltfProject(input,scratch,name,{material,attachments,preserveTextures}){
  const output=path.join(scratch,'converted.glb'),config=path.join(scratch,'gltf.json');
  atomic(config,{input,out:output,attachments});
  try{
    await execute(paintToolsExecutable(),['gltf-embed',config,'--owned'],
      {cwd:ROOT,windowsHide:true,timeout:180000});
  }catch(error){
    const reason=error.stderr?.trim();
    if(reason==='自包含 GLB 超过 128 MiB')throw Object.assign(Error(reason),{status:413});
    if(reason&&!/[\r\n]/.test(reason))throw Error(reason.slice(0,400));
    throw Error('glTF 转换失败，请检查配套文件');
  }
  return importGlbProject(output,scratch,name,material,{preserveTextures});
}
export async function importObjProject(input,scratch,name,{material,attachments,upAxis,preserveTextures}){
  const output=path.join(scratch,'converted.glb'),config=path.join(scratch,'obj.json');
  atomic(config,{obj:input,out:output,material,attachments,upAxis,preserveTextures});
  let converted;
  try{
    const {stdout}=await execute(paintToolsExecutable(),['obj-import',config,'--owned'],
      {cwd:ROOT,windowsHide:true,timeout:180000});
    converted=JSON.parse(stdout);
  }catch(error){
    const reason=error.stderr?.trim();
    if(reason&&!/[\r\n]/.test(reason))throw Error(reason.slice(0,400));
    throw Error('OBJ 转换失败，请检查模型、MTL 和贴图');
  }
  if((await fs.stat(output)).size>128*1024*1024)throw Error('转换后的模型超过 128 MiB');
  return importGlbProject(output,scratch,name,converted.material??undefined,{preserveTextures});
}
export async function importGlbProject(input,scratch,name,material,{preserveTextures=true}={}){
  const textureOutput=preserveTextures?path.join(scratch,'paint-maps'):undefined;
  const staging=await registerGlb(input,scratch,{material,textureOutput});
  const {importedMaps=[]}=JSON.parse(await fs.readFile(path.join(staging,'metadata.json'),'utf8'));
  const maps={},images=new Map();
  for(const channel of importedMaps){
    if(!Object.hasOwn(channelSpecs,channel))throw Error('源贴图通道无效');
    const source=path.join(textureOutput,channel+'.png');
    const stat=await fs.stat(source);
    if(stat.size>64*1024*1024)throw Error('源贴图转换后超过 64 MiB');
    let dimensions;
    const id=await sha256File(source,{inspectHead:bytes=>{dimensions={width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20)};}});
    maps[channel]=id;
    if(!images.has(id))images.set(id,{source,entry:{id,sha256:id,file:'paint-'+id+'.png',
      name:'源材质_'+channelSpecs[channel].name+'.png',...dimensions}});
  }
  return installGlbRegistration(staging,doc=>{
    if(images.size){
      doc.paint.assets=Object.fromEntries([...images].map(([id,item])=>[id,item.entry]));
      doc.paint.layers.push({id:randomUUID(),kind:'fill',name:'源材质贴图',visible:true,opacity:1,blend:'normal',
        channels:{color:false,metallic:false,roughness:false,...Object.fromEntries(importedMaps.map(key=>[key,true]))},
        values:{...doc.paint.base},maps,x:.5,y:.5,scale:1,rotation:0,mask:null});
    }
    return forkProject(doc.id,doc,name,async destination=>{
      for(const {entry,source} of images.values()){
        const file=path.join(destination,entry.file);
        await fs.copyFile(source,file);
        if(await sha256File(file)!==entry.sha256)throw Error('复制源贴图时素材指纹变化');
      }
    });
  });
}
export async function updateProjectGlb(doc,revision,input,scratch){
  if(doc.revision!==revision)throw Object.assign(Error('工程已改变，请重新选择模型'),{status:409});
  if(doc.workflowType!=='pbr_paint'||doc.source.format!=='glb'||doc.source.preservedSurface)
    throw Error('此入口适用于原生 GLB 涂装工程');
  const oldSha=doc.source.files[doc.source.reviewSource];
  const modeling=doc.modeling;
  const materials=Object.entries(doc.paint.sourceMaterials||{}).map(([name,factors])=>
    [name,Boolean(factors.mark),factors.transmission!==undefined]);
  const {replayCount,markedMaterials,transmissionMaterials}=prepareModelUpdateGeometry({oldSha,modeling,materials});
  const positionReplay=replayCount?modeling.steps.slice(0,replayCount):undefined;
  const staging=await registerGlb(input,scratch,{
    previousModel:doc.source.reviewSource,targetMaterial:doc.source.material,positionReplay,
    markedMaterials,transmissionMaterials,
    retention:{oldSha,baseImage:doc.source.baseImage,history:doc.source.history,files:doc.source.files,
      surfaces:Object.entries(doc.paint.surfaceBindings||{}).map(([key,state])=>[key,state?.modelSha256])}
  });
  let rebound;
  if(modeling){
    const {source_sha256:modelSha256}=JSON.parse(await fs.readFile(path.join(staging,'metadata.json'),'utf8'));
    rebound={...modeling,binding:modelSha256.slice(0,32),modelSha256};
    verifyModelStepTargets(path.join(staging,'model.glb'),rebound);
  }
  return installGlbRegistration(staging,registered=>commit(doc.id,revision,next=>{
    freezeOriginalBinding(next.paint,oldSha);
    next.source=registered.source;
    if(rebound)next.modeling=rebound;
    return next;
  },'更新工程模型'));
}
export async function describeGlbRegistration(folder,id,files=folder,executable=paintToolsExecutable()){
  const {stdout}=await execute(executable,['describe-glb-registration',folder,files],{windowsHide:true,maxBuffer:Infinity});
  const {source,base,error,code}=JSON.parse(stdout);
  if(error)throw Object.assign(Error(error),code?{code}:{});
  return {id,schemaVersion:1,workflowType:'pbr_paint',canvas:{width:4096,height:4096},source,
    layers:[],assets:{},fonts:{},guides:{},basecoat:{color:base.color},paint:{base,layers:[],assets:{}}};
}
export async function installGlbRegistration(staging,create){
  const id=randomUUID(),folder=path.join(DATA,'model-sources',id);
  const doc=await describeGlbRegistration(folder,id,staging);
  await fs.mkdir(path.dirname(folder),{recursive:true});
  await fs.rename(staging,folder);
  try{return await create(doc);}
  catch(error){await fs.rm(folder,{recursive:true,force:true});throw error;}
}
