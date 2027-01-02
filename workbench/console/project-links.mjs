import {linkMotion} from './linked-motion.mjs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash,randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {read,commit,projectDir,atomic} from './store.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {publishProjectPreparedAssets,publishProjectFont} from './project-transaction.mjs';
import {validateProjectPaint,prepareLinkedMaterialFiles} from './paint.mjs';
import {referencedFonts} from './smart-material.mjs';
import {projectWorkingSpace} from './public/image-color-spaces.mjs';
import {registerMeshEdit} from './model-registration.mjs';
import {renderSceneObjects} from './render-scene-objects.mjs';
import {remapGeometryMasks} from './public/uv-selection-geometry.mjs';
import {collectionObjectIds} from './public/scene-collections.mjs';
import {unpack,worldMatrix} from './mesh-glb.mjs';

const hash=b=>createHash('sha256').update(b).digest('hex');
const binding=d=>d.source.files[d.source.reviewSource];
const slots=d=>[d.source.material,...Object.keys(d.paint.textureSets??{})];
const stack=(d,name)=>name===d.source.material?d.paint:
  Object.hasOwn(d.paint.textureSets??{},name)?d.paint.textureSets[name]:null;
const material=({base,baseChannels,layers,materialGraph})=>structuredClone({base,baseChannels,layers,materialGraph});
const fingerprint=s=>hash(JSON.stringify(material(s)));
const fields=['base','baseChannels','layers','materialGraph','textureLayout'];
const linkedStack=(d,key)=>({...material(stack(d,key)),textureLayout:d.paint.textureLayout?.[key]});
const signatures=s=>Object.fromEntries(fields.map(k=>[k,hash(JSON.stringify(s[k]??null))]));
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
  // Match the registered scene, including its hierarchy, without bringing in
  // unused meshes or objects belonging to alternative scenes.
  const roots=doc.scenes?.[doc.scene??0]?.nodes;
  if(!Array.isArray(roots))throw Error('引用工程缺少有效场景');
  const parents=new Map(),pending=roots.map(id=>[id,null]);
  while(pending.length){
    const [id,parent]=pending.pop(),node=doc.nodes[id];
    if(!node||parents.has(id))throw Error('引用工程的物体层级无效');
    parents.set(id,parent);
    for(const child of node.children??[])pending.push([child,id]);
  }
  const objects=doc.nodes.flatMap((n,id)=>n.mesh==null||!parents.has(id)?[]:[{id,label:n.name||'Node '+id}]);
  return {doc,objects,parents};
}
async function linkGeometryMasks(source,doc,key,target,layers){
  const masks=layers.map(l=>l.geometryMask).filter(m=>m?.objects.length);
  if(!masks.length)return;
  const objects=[...new Set(masks.flatMap(m=>m.objects))];
  const members=async(project,slot)=>(await renderSceneObjects(project)).objectSlots
    .filter(o=>o.slots.includes(slot)).map(o=>[o.nodeIndex,o.name]);
  // Compare the original GLB names, never project-specific display labels or
  // indices that happen to have the same value in another file.
  const sameModel=doc.source.format==='glb'&&!!binding(source)&&binding(source)===binding(doc);
  const [from,to]=await Promise.all([members(source,key),members(doc,target)]);
  const mapped=remapGeometryMasks({source:from,target:to,sameModel,objects});
  const index=new Map(objects.map((id,i)=>[id,mapped[i]]));
  for(const mask of masks)mask.objects=mask.objects.map(id=>index.get(id));
}
async function linkStack(doc,source,record,stage,filesOnly){
  const {key,target}=record,from=stack(source,key),to=stack(doc,target);
  if(!from||!to)throw Error('引用的材质槽已移除');
  const keep=record.keep??[];
  const localLayout=doc.paint.textureLayout?.[target],sourceLayout=source.paint.textureLayout?.[key];
  const localStack=linkedStack(doc,target);
  // Old references never owned any tiles. Leave those local layouts alone.
  if(!keep.includes('textureLayout')&&!record.sections?.textureLayout&&localLayout){
    if(!record.digest&&sourceLayout&&JSON.stringify(localLayout)!==JSON.stringify(sourceLayout))
      throw Error('目标材质已有独立瓦片，请先选择空材质或备份后清除瓦片');
    if(!sourceLayout||record.digest)record.keep=[...new Set([...keep,'textureLayout'])];
  }
  const retainTiles=record.keep?.includes('textureLayout');
  if(!retainTiles&&record.sections?.textureLayout&&record.sections.textureLayout!==signatures(localStack).textureLayout)
    throw Error('本地瓦片已修改，请在局部覆盖中保留 UDIM 瓦片');
  if(!retainTiles&&doc.paint.uvTransfers?.some(t=>t.tileMaterial===target))
    throw Error('目标瓦片存在 UV 转移历史，请先解除绑定或保留本地瓦片');
  if(record.digest&&record.digest!==fingerprint(to)){
    const local=signatures(localStack);
    if(fields.some(k=>k!=='textureLayout'&&!keep.includes(k)&&record.sections?.[k]!==local[k]))
      throw Error('本地材质已修改，请在局部覆盖中选择要保留的部分');
  }
  if(projectWorkingSpace(source.paint)!==projectWorkingSpace(doc.paint))throw Error('引用前请统一工程工作空间');
  const copy=material(from),assets={};
  if(!retainTiles&&sourceLayout)copy.textureLayout=structuredClone(sourceLayout);
  if(!keep.includes('layers')&&copy.layers.some(l=>l.instanceId||l.documentMaps||l.materialId||l.projector||l.surfaceBinding)||
    source.paint.uvTransfers?.some(t=>t.material===key&&!t.tileMaterial))
    throw Error('该材质依赖源场景、图像文档或瓦片，请先烘焙为普通图层');
  if(!keep.includes('layers')&&copy.layers.some(l=>l.geometryMask?.objects.length)){
    await linkGeometryMasks(source,doc,key,target,copy.layers);
    // A target-only reindex can change the binding even at the same source revision.
    if(filesOnly&&hash(JSON.stringify(copy.layers))!==record.sections?.layers)filesOnly=false;
  }
  const text=JSON.stringify(Object.fromEntries(fields.filter(k=>!keep.includes(k)).map(k=>[k,copy[k]])));
  for(const [id,entry] of Object.entries(source.paint.assets)){
    if(!text.includes(id))continue;
    if(!/^[a-f0-9]{64}$/.test(id)||entry.file!=='paint-'+id+'.png')throw Error('素材登记无效');
    if(entry.id!==id)throw Error('引用贴图登记无效');
    assets[id]=entry;
  }
  const textFonts=keep.includes('layers')?{}:referencedFonts(source.paint,[copy]);
  const fonts=Object.entries(textFonts).map(([id,source])=>({id,source,destination:doc.paint.textFonts?.[id]}));
  const staging=path.basename(stage),folder=projectDir(doc.id);
  const staged=await prepareLinkedMaterialFiles(source,stage,Object.values(assets),fonts,path.join(folder,'assets'));
  current(read(source.id),source.revision);
  const publish=()=>{
    const files=Object.values(assets).filter(entry=>staged.has(entry.file))
      .map(({id,file})=>[id,file,Object.hasOwn(doc.paint.assets,id)]);
    if(files.length&&!publishProjectPreparedAssets(folder,staging,files))throw Error('引用素材安装失败');
    for(const {id,source,destination} of fonts){
      const file=(destination??source).file;
      if(staged.has(file)&&!publishProjectFont(folder,{staging,id,source:file,destination:file,existing:!!destination}))
        throw Error('引用字体安装失败');
    }
  };
  if(filesOnly){
    // Repair content-addressed resources without adding a history entry.
    current(read(doc.id),doc.revision);
    publish();
    return doc;
  }
  // Keep shared node identities local to the source project.
  for(const n of copy.materialGraph?.nodes??[])if(n.ui?.group?.startsWith('shared_'))n.ui.group=hash(record.id+n.ui.group);
  for(const k of keep)if(k!=='textureLayout')copy[k]=structuredClone(to[k]);
  const layout=copy.textureLayout;
  delete copy.textureLayout;
  return commit(doc.id,doc.revision,next=>{
    const dst=stack(next,target);
    if(!retainTiles){
      if(layout)next.paint.textureLayout={...next.paint.textureLayout,[target]:layout};
      else if(next.paint.textureLayout){
        delete next.paint.textureLayout[target];
        if(!Object.keys(next.paint.textureLayout).length)delete next.paint.textureLayout;
      }
    }
    for(const k of Object.keys(copy))if(copy[k]===undefined)delete dst[k];else dst[k]=copy[k];
    for(const [id,entry] of Object.entries(assets))next.paint.assets[id]??=entry;
    if(fonts.length)next.paint.textFonts={...textFonts,...next.paint.textFonts};
    record.digest=fingerprint(dst);record.sections=signatures(linkedStack(next,target));
    saveRecord(next,record);
    publish();
    return next;
  },'引用工程材质');
}
function saveRecord(next,record){
  next.paint.assetLinks=[...(next.paint.assetLinks??[]).filter(r=>r.id!==record.id),record];
  validateProjectPaint(next);
}
function meshSlots(model,selected){
  const ids=new Set();
  for(const i of selected)for(const p of model.meshes[model.nodes[i].mesh].primitives)
    if(p.material!=null)ids.add(p.material);
  return [...ids].map(index=>({index,name:model.materials[index]?.name||'Material '+index}));
}
async function linkMesh(doc,source,record,stage,refresh){
  if(doc.source.format!=='glb'||doc.modeling)throw Error('请使用已应用建模修改的 GLB 工程');
  const {doc:model,objects,parents}=await geometry(source);
  const selected=record.kind==='model'?objects.map(o=>o.id):collectionObjectIds(source.paint.sceneCollections,record.key,objects);
  const parts=selected.map(index=>({index,matrix:worldMatrix(model,index,parents).toArray(),name:model.nodes[index].name||'Node '+index}));
  if(!parts.length)throw Error('源集合没有可引用的网格');
  const names=parts.map(p=>p.name).sort();
  if(refresh&&(binding(doc)!==record.digest||JSON.stringify(names)!==JSON.stringify(record.names)))
    throw Error('本地几何或源成员列表已改变，请保留副本并重新引用');
  const output=path.join(stage,'linked.glb'),config=path.join(stage,'link.json');
  const prefix='L'+record.id.slice(0,8)+'_';
  const overrides=record.overrides??{},materials=meshSlots(model,selected);
  for(const [key,value] of Object.entries(overrides)){
    const slot=materials.find(m=>String(m.index)===key);
    if(!slot||slot.name!==record.materials?.find(m=>m.index===slot.index)?.name||!slots(doc).includes(value))
      throw Error('覆盖所用的源材质或本地材质已变化，请检查引用');
  }
  record.materials=materials;
  const clip=doc.paint.animation;
  for(const p of parts){
    const name=prefix+p.name;
    p.bound=!!(clip?.bones?.some(b=>b.object===name||Object.hasOwn(b.bindings??{},name))||
      clip?.shapes?.some(s=>s.object===name));
  }
  const meshKey=hash(JSON.stringify([binding(source),selected,overrides]));
  const motionOnly=refresh&&record.meshKey===meshKey;
  record.meshKey=meshKey;
  if(!motionOnly){
    atomic(config,{source:source.source.reviewSource,target:doc.source.reviewSource,output,prefix,parts,refresh,overrides});
    await promisify(execFile)(paintToolsExecutable(),['link-geometry',config],{windowsHide:true})
      .catch(e=>{throw Error(e.stderr?.trim()||'引用模型失败');});
  }
  if(motionOnly||refresh&&hash(await fs.readFile(output))===binding(doc)){
    current(read(source.id),source.revision);
    return commit(doc.id,doc.revision,next=>{linkMotion(next.paint,source.paint.animation,record,names);saveRecord(next,record);return next;},'刷新工程引用');
  }
  return registerMeshEdit(doc,doc.revision,output,stage,undefined,null,[],[],
    ()=>current(read(source.id),source.revision),(next,registered)=>{
      const scene=next.paint.sceneCollections??={collections:[],members:{}};
      if(!refresh)scene.collections.push({id:record.id,name:record.label.slice(0,100),parentId:null});
      for(const name of names)scene.members[prefix+name]=record.id;
      for(const link of next.paint.assetLinks??[])if(link.kind!=='material'&&link.digest===binding(doc))link.digest=binding({source:registered});
      linkMotion(next.paint,source.paint.animation,record,names);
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
  if(b.action==='options'&&previous){
    let materials=previous.materials;
    if(!materials&&previous.kind!=='material'){
      const {doc:model,objects}=await geometry(source);
      materials=meshSlots(model,previous.kind==='model'?objects.map(o=>o.id):collectionObjectIds(source.paint.sceneCollections,previous.key,objects));
    }
    return {revision:source.revision,targets:slots(doc),materials};
  }
  const override=b.action==='override';
  if(!['link','refresh','override'].includes(b.action)||!!previous!==(b.action!=='link'))throw Error('工程引用不存在');
  current(source,b.sourceRevision);
  const record=previous?structuredClone(previous):{id:randomUUID(),source:source.id,kind:b.kind,key:b.key,target:b.target};
  const {kind,key,target}=record;
  if(override){
    if(kind==='material'){
      if(!Array.isArray(b.keep)||b.keep.some(k=>!fields.includes(k)))throw Error('未知的材质覆盖字段');
      record.keep=[...new Set(b.keep)];
      // Deselecting a local field explicitly restores that field from source.
      for(const k of previous.keep??[])if(!record.keep.includes(k)&&record.sections)
        record.sections[k]=signatures(linkedStack(doc,target))[k];
    }else{
      if(!b.overrides||Array.isArray(b.overrides)||typeof b.overrides!=='object')throw Error('材质覆盖参数无效');
      record.overrides=b.overrides;
      if(typeof b.keepMotion==='boolean')record.keepMotion=b.keepMotion;
      if(!record.materials)record.materials=(await projectLinks(doc,{...b,action:'options'})).materials;
    }
  }
  if(!['model','collection','material'].includes(kind)||!/^[-a-f0-9]{36}$/.test(record.id))throw Error('引用类型或标识无效');
  if(kind==='material'&&(typeof key!=='string'||typeof target!=='string'))throw Error('请选择源材质和目标材质');
  if(kind==='material'&&links.some(r=>r.kind==='material'&&r.target===target&&r.id!==record.id))throw Error('该材质已有引用');
  const collection=source.paint.sceneCollections?.collections.find(c=>c.id===key);
  if(kind==='collection'&&!collection)throw Error('源集合已移除');
  record.label=source.name+' / '+(kind==='model'?'模型':kind==='collection'?collection.name:key+' → '+target);
  const unchanged=previous&&!override&&previous.revision===source.revision;
  if(unchanged&&kind!=='material'){
    if(record.digest!==binding(doc))throw Error('本地几何已修改，请先解除引用，保留当前副本');
    return doc;
  }
  record.revision=source.revision;
  const stage=await fs.mkdtemp(path.join(projectDir(doc.id),'.file-import-'));
  try{return await (kind==='material'?linkStack(doc,source,record,stage,unchanged):linkMesh(doc,source,record,stage,!!previous));}
  finally{await fs.rm(stage,{recursive:true,force:true});}
}
