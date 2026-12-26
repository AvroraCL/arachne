import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {read,commit,projectDir,atomic} from './store.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {publishProjectPreparedAssets} from './project-transaction.mjs';
import {validateProjectPaint} from './paint.mjs';
import {registerMeshEdit} from './model-registration.mjs';
import {collectionObjectIds} from './public/scene-collections.mjs';
import {unpack,worldMatrix,nodeParents} from './mesh-glb.mjs';

const hash=b=>createHash('sha256').update(b).digest('hex');
const binding=d=>d.source.files[d.source.reviewSource];
const slots=d=>[d.source.material,...Object.keys(d.paint.textureSets??{})];
const stack=(d,name)=>name===d.source.material?d.paint:
  Object.hasOwn(d.paint.textureSets??{},name)?d.paint.textureSets[name]:null;
const material=({base,baseChannels,layers,materialGraph})=>structuredClone({base,baseChannels,layers,materialGraph});
const fingerprint=s=>hash(JSON.stringify(material(s)));
const current=(d,rev)=>{
  if(d.revision!==rev)throw Object.assign(Error('工程修订已变化，请重新打开引用面板'),{status:409});
};
function readSource(doc,id){
  if(typeof id!=='string'||id===doc.id)throw Error('请选择其他工程');
  const source=read(id);
  if(!source?.paint||source.source.format!=='glb')throw Error('请选择已登记 GLB 的涂装工程');
  return source;
}
async function geometry(source){
  if(source.modeling)throw Error('请先应用源工程的建模修改');
  const bytes=await fs.readFile(source.source.reviewSource);
  if(hash(bytes)!==binding(source))throw Error('模型文件与登记版本不符');
  const {doc}=unpack(bytes);
  const objects=doc.nodes.flatMap((n,id)=>n.mesh==null?[]:[{id,label:n.name||'Node '+id}]);
  return {doc,objects};
}
async function linkStack(doc,source,record,stage){
  const {key,target}=record,from=stack(source,key),to=stack(doc,target);
  if(!from||!to)throw Error('引用的材质槽已移除');
  if(record.digest&&record.digest!==fingerprint(to))throw Error('本地材质已修改，请先解除引用，保留当前副本');
  if(source.paint.workingColorSpace!==doc.paint.workingColorSpace)throw Error('引用前请统一工程工作空间');
  const copy=material(from),files=[],assets={};
  if(copy.layers.some(l=>l.instanceId||l.documentMaps||l.materialId||l.projector||l.surfaceBinding)||
    source.paint.textureLayout?.[key]||source.paint.uvTransfers?.some(t=>t.material===key))
    throw Error('该材质依赖源场景、图像文档或瓦片，请先烘焙为普通图层');
  const text=JSON.stringify(copy);
  for(const [id,entry] of Object.entries(source.paint.assets)){
    if(!text.includes(id)||Object.hasOwn(doc.paint.assets,id))continue;
    if(!/^[a-f0-9]{64}$/.test(id)||entry.file!=='paint-'+id+'.png')throw Error('素材登记无效');
    const data=await fs.readFile(path.join(projectDir(source.id),'assets',entry.file));
    if(hash(data)!==id)throw Error('引用贴图校验失败');
    await fs.writeFile(path.join(stage,entry.file),data);
    files.push([id,entry.file,false]);assets[id]=entry;
  }
  // Keep shared node identities local to the source project.
  for(const n of copy.materialGraph?.nodes??[])if(n.ui?.group?.startsWith('shared_'))n.ui.group=hash(record.id+n.ui.group);
  current(read(source.id),source.revision);
  return commit(doc.id,doc.revision,next=>{
    const dst=stack(next,target);
    for(const k of Object.keys(copy))if(copy[k]===undefined)delete dst[k];else dst[k]=copy[k];
    Object.assign(next.paint.assets,assets);
    record.digest=fingerprint(dst);
    saveRecord(next,record);
    if(files.length&&!publishProjectPreparedAssets(projectDir(doc.id),path.basename(stage),files))throw Error('引用素材安装失败');
    return next;
  },'引用工程材质');
}
function saveRecord(next,record){
  next.paint.assetLinks=[...(next.paint.assetLinks??[]).filter(r=>r.id!==record.id),record];
  validateProjectPaint(next);
}
async function linkMesh(doc,source,record,stage,refresh){
  if(doc.source.format!=='glb'||doc.modeling)throw Error('请使用已应用建模修改的 GLB 工程');
  const {doc:model,objects}=await geometry(source);
  const selected=record.kind==='model'?objects.map(o=>o.id):collectionObjectIds(source.paint.sceneCollections,record.key,objects);
  const parents=nodeParents(model);
  const parts=selected.map(index=>({index,matrix:worldMatrix(model,index,parents).toArray(),name:model.nodes[index].name||'Node '+index}));
  if(!parts.length)throw Error('源集合没有可引用的网格');
  const names=parts.map(p=>p.name).sort();
  if(refresh&&(binding(doc)!==record.digest||JSON.stringify(names)!==JSON.stringify(record.names)))
    throw Error('本地几何或源成员列表已改变，请保留副本并重新引用');
  const output=path.join(stage,'linked.glb'),config=path.join(stage,'link.json');
  const prefix='L'+record.id.slice(0,8)+'_';
  atomic(config,{source:source.source.reviewSource,target:doc.source.reviewSource,output,prefix,parts,refresh});
  await promisify(execFile)(paintToolsExecutable(),['link-geometry',config],{windowsHide:true})
    .catch(e=>{throw Error(e.stderr?.trim()||'引用模型失败');});
  if(refresh&&hash(await fs.readFile(output))===binding(doc)){
    current(read(source.id),source.revision);
    return commit(doc.id,doc.revision,next=>{saveRecord(next,record);return next;},'刷新工程引用');
  }
  return registerMeshEdit(doc,doc.revision,output,stage,undefined,null,[],[],
    ()=>current(read(source.id),source.revision),(next,registered)=>{
      const scene=next.paint.sceneCollections??={collections:[],members:{}};
      if(!refresh)scene.collections.push({id:record.id,name:record.label.slice(0,100),parentId:null});
      for(const name of names)scene.members[prefix+name]=record.id;
      for(const link of next.paint.assetLinks??[])if(link.kind!=='material'&&link.digest===binding(doc))link.digest=binding({source:registered});
      saveRecord(next,{...record,names,digest:binding({source:registered})});
    });
}

export async function projectLinks(doc,b){
  current(doc,b.revision);
  const links=doc.paint.assetLinks??[],previous=links.find(l=>l.id===b.id);
  if(b.action==='detach'&&previous)return commit(doc.id,b.revision,next=>{
    next.paint.assetLinks=links.filter(l=>l.id!==previous.id);
    if(!next.paint.assetLinks.length)delete next.paint.assetLinks;
    return next;
  },'解除工程引用');
  const source=readSource(doc,previous?.source??b.source);
  if(b.action==='catalog')return {revision:source.revision,slots:slots(source),targets:slots(doc),
    collections:(source.paint.sceneCollections?.collections??[]).map(({id,name})=>({id,name}))};
  if(!['link','refresh'].includes(b.action)||!!previous!==(b.action==='refresh'))throw Error('工程引用不存在');
  current(source,b.sourceRevision);
  const record=previous?structuredClone(previous):{id:randomUUID(),source:source.id,kind:b.kind,key:b.key,target:b.target};
  const {kind,key,target}=record;
  if(!['model','collection','material'].includes(kind)||!/^[-a-f0-9]{36}$/.test(record.id))throw Error('引用类型或标识无效');
  if(kind==='material'&&(typeof key!=='string'||typeof target!=='string'))throw Error('请选择源材质和目标材质');
  if(kind==='material'&&links.some(r=>r.kind==='material'&&r.target===target&&r.id!==record.id))throw Error('该材质已有引用');
  const collection=source.paint.sceneCollections?.collections.find(c=>c.id===key);
  if(kind==='collection'&&!collection)throw Error('源集合已移除');
  record.label=source.name+' / '+(kind==='model'?'模型':kind==='collection'?collection.name:key+' → '+target);
  if(previous&&previous.revision===source.revision){
    if(kind==='material'&&(!stack(doc,target)||fingerprint(stack(doc,target))!==record.digest))throw Error('本地材质已修改，请先解除引用，保留当前副本');
    if(kind!=='material'&&record.digest!==binding(doc))throw Error('本地几何已修改，请先解除引用，保留当前副本');
    return doc;
  }
  record.revision=source.revision;
  const stage=await fs.mkdtemp(path.join(projectDir(doc.id),'.file-import-'));
  try{return await (kind==='material'?linkStack(doc,source,record,stage):linkMesh(doc,source,record,stage,!!previous));}
  finally{await fs.rm(stage,{recursive:true,force:true});}
}
