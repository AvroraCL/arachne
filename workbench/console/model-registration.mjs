import {animationVertices,checkAnimationWelds,transferAnimationVertices} from './model-animation-transfer.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {inflateSync} from 'node:zlib';
import {promisify,isDeepStrictEqual} from 'node:util';
import {strokeCount} from './public/stroke-blocks.mjs';
import {paintStackChannels,compileMaterialGraph} from './public/material-graph.mjs';
import {ROOT,DATA,atomic,forkProject,commit} from './store.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {freezeOriginalBinding,pinSurfaceInputs} from './paint-surface-bindings.mjs';
import {copyTileOrigins} from './uv-tile-transfer.mjs';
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

export async function importModelProject(input,scratch,format,{name,preserveTextures,workingColorSpace,initialize,receipt,stagedAssets,...options}){
  const working=checkedProjectColorSpace(workingColorSpace);
  const config=path.join(scratch,'import.json');
  atomic(config,{input,scratch,data:DATA,format,preserveTextures:!!preserveTextures,...options});
  const {stdout}=await execute(paintToolsExecutable(),['import-model-registration',config,'--owned'],{
    cwd:ROOT,windowsHide:true,maxBuffer:Infinity,timeout:format==='glb'?180000:360000
  }).catch(error=>{throw Error(error.stderr?.trim()||'模型导入失败，请检查文件格式');});
  const result=JSON.parse(stdout);
  if(result.error)throw Object.assign(Error(result.error),result.status?{status:result.status}:{});
  const {folder,value:doc}=result;
  if(working)doc.paint.workingColorSpace=working;
  const paintAssetsSource=preserveTextures||stagedAssets?path.join(scratch,'paint-maps'):undefined;
  return publishWithRegistration(folder,async()=>{
    if(initialize)await initialize(doc);
    if(!receipt)return forkProject(doc.id,doc,name,{paintAssetsSource});
    const metadata=JSON.parse(await fs.readFile(path.join(folder,'metadata.json'),'utf8'));
    const project=await forkProject(doc.id,doc,name,{paintAssetsSource});
    return {id:project.id,name:project.name,revision:project.revision,source:{material:project.source.material},
      meshes:metadata.mesh_count,generatedUV:!!metadata.generatedUV};
  });
}

export async function updateProjectGlb(doc,revision,input,scratch,editPaint,materialForks,migration){
  return updateRegistration(doc,revision,input,scratch,{editPaint,materialForks,migration});
}

// External model updates and local UV edits compress the same f32 corner
// stream with different encoders. A zlib trailer can rule out equality but
// never proves it. Keep unrecognized history separate, without approximating UVs.
function sameCorners(left,right){
  if(left===right)return true;
  if(typeof left!=='string'||typeof right!=='string')return false;
  const trailer=value=>Buffer.from(value.slice(-12),'base64').subarray(-4);
  if(!trailer(left).equals(trailer(right)))return false;
  try{
    // Match the native paint decoder's expansion limit.
    const first=inflateSync(Buffer.from(left,'base64'),{maxOutputLength:128<<20});
    return !!first.length&&first.length%24===0&&first.equals(
      inflateSync(Buffer.from(right,'base64'),{maxOutputLength:first.length}));
  }catch{return false;}
}

// The absence of a channel is meaningful. A new map added to an existing
// fill after this edit is already in the new UV space. Legacy records without
// map_sources keep their original layer-wide mapping.
function uvMapSources({maps,documentMaps}){
  const sources=Object.fromEntries(Object.entries(maps??{}).filter(([,id])=>id));
  for(const [key,value] of Object.entries(documentMaps??{}))if(value)sources[key]='@'+value;
  return sources;
}

function uvLayerBoundary(layer){
  const {id,mask,strokes,maskStrokes,kind}=layer;
  const record={id,mask:mask??null,paint:strokeCount(strokes),strokes:strokeCount(maskStrokes)};
  if(kind==='fill')record.map_sources=uvMapSources(layer);
  return record;
}

// An older project may lack the channel IDs. Record what the layer was using
// immediately before this edit so the new source starts in today's layout.
// No read-time changes, no guesses about any earlier source switches.
export function rememberUVMapSources(doc,layer,material=doc.source?.material){
  if(!material||layer?.kind!=='fill'||!doc.paint.uvTransfers)return;
  for(let i=doc.paint.uvTransfers.length-1;i>=0;i--){
    const change=doc.paint.uvTransfers[i];
    if(change.material!==material)continue;
    const record=change.layers.find(item=>item.id===layer.id&&!item.mask_only);
    if(!record)continue;
    record.map_sources??=uvMapSources(layer);
    return;
  }
}

function sameUVBoundary(previous,current){
  if(!Array.isArray(previous)||previous.length!==current.length)return false;
  return previous.every((entry,index)=>{
    const next=current[index];
    if(!entry)return false;
    // Legacy lookups apply to every existing channel. A real replacement
    // pins the earlier sources before editing, so that case stays separate.
    const comparable=entry.map_sources===undefined&&next.map_sources!==undefined?
      {...entry,map_sources:next.map_sources}:entry;
    return isDeepStrictEqual(comparable,next);
  });
}

// A verified move inside a secondary UDIM page cannot affect the shared
// 1001 image. Its corners are still present in the material-wide stream.
// Carry the exact endpoint forward so the next 1001 edit can compose with
// the previous one. Never advance across an unrecognized topology change.
export function advanceSharedUVEndpoint(doc,material,{from,to}){
  const last=doc.paint.uvTransfers?.findLast(item=>item.material===material);
  if(last&&sameCorners(last.to,from))last.to=to;
}

export function bindUVLayout(doc,{material,from,to}){
  const stack=material===doc.source.material?doc.paint:doc.paint.textureSets?.[material];
  if(!stack?.layers?.length||sameCorners(from,to))return;
  const layers=stack.layers.map(uvLayerBoundary);
  const records=doc.paint.uvTransfers??=[];
  const index=records.findLastIndex(item=>item.material===material);
  const last=records[index];
  if(last&&sameUVBoundary(last.layers,layers)&&sameCorners(last.to,from)){
    // An identity lookup still samples texels and clips empty UV margins.
    // Drop only an exact undo with no intervening stroke or mask boundary.
    if(sameCorners(last.from,to)){
      records.splice(index,1);
      if(!records.length)delete doc.paint.uvTransfers;
    }else{last.to=to;last.layers=layers;}
  }else records.push({material,from,to,layers});
}

function copyGeometryMasks({source,paint},copies){
  if(!copies?.length)return;
  const bySource=new Map();
  for(const copy of copies){
    if(!bySource.has(copy.from))bySource.set(copy.from,[]);
    bySource.get(copy.from).push(copy);
  }
  for(const [slot,stack] of [[source.material,paint],...Object.entries(paint.textureSets??{})]){
    for(const {geometryMask:mask} of stack.layers){
      if(!mask?.objects.some(id=>bySource.has(id)))continue;
      // Include and exclude masks both inherit membership, even if disabled.
      const next=new Set();
      for(const id of mask.objects){
        const parts=bySource.get(id);
        if(!parts?.[0].keptSlots||parts[0].keptSlots.includes(slot))next.add(id);
        for(const part of parts??[])if(!part.slots||part.slots.includes(slot))next.add(part.node);
      }
      if(next.size>65536)throw Error('复制后几何蒙版的部件数量超过工程格式上限');
      mask.objects=[...next];
    }
  }
}

function retainObjectSettings(paint,before,after,copies=[]){
  const collections=paint.sceneCollections,locks=collections?.transformLocks;
  // Ordinary updates validate existing node IDs and topology edits only append nodes.
  // Locks use the model digest, which changes on every mesh commit.
  if(locks&&before!==after){
    for(const [key,mask] of Object.entries(locks))if(key.startsWith(before+':')){
      locks[after+key.slice(before.length)]=mask;delete locks[key];
    }
  }
  if(!copies?.length)return;
  const names=new Set(Object.values(paint.objectNames??{}));
  for(const {from,node,name,sourceName} of copies){
    const map=paint.objectNames;
    if(map&&Object.hasOwn(map,sourceName)){
      const prefix=map[sourceName].replace(/\.\d{3,}$/,'').slice(0,193).replace(/[\ud800-\udbff]$/,'');
      let index=1,label;
      do{label=prefix+'.'+String(index++).padStart(3,'0');}while(names.has(label));
      names.add(label);map[name]=label;
    }
    for(const fields of [collections?.members,paint.renderVisibility])
      if(fields&&Object.hasOwn(fields,sourceName))fields[name]=fields[sourceName];
    for(const list of [collections?.holdout,collections?.unselectable])
      if(list?.includes(sourceName)&&!list.includes(name))list.push(name);
    if(paint.objectShading?.[from])paint.objectShading[node]=structuredClone(paint.objectShading[from]);
    if(locks?.[after+':'+from])locks[after+':'+node]=locks[after+':'+from];
  }
}

// Texture stacks are scoped by slot. Keep immutable media references, but
// snapshot editable layer, node and UV history state for each new user.
export function copyMaterialUsers(doc,copies=[],{skipBlankPrimary=false}={}){
  const {paint}=doc;
  for(const {source,name} of copies){
    if(name===doc.source.material||Object.hasOwn(paint.textureSets??{},name)||Object.hasOwn(paint.sourceMaterials??{},name)||
      Object.hasOwn(paint.textureLayout??{},name))
      throw Error('独立材质名称已占用，请先检查现有材质');
    const stack=source===doc.source.material?paint:paint.textureSets?.[source];
    // A factor-only CLI material has no paint stack to bake. Secondary
    // stacks, even without layers, may have a separately authored base.
    const blank=skipBlankPrimary&&stack===paint&&!stack.layers?.length&&!stack.materialGraph&&!stack.baseChannels;
    if(stack?.layers&&!blank){
      const {base,layers,materialGraph,baseChannels}=stack;
      paint.textureSets??={};
      const copy=structuredClone({base,layers,...materialGraph&&{materialGraph},...baseChannels&&{baseChannels}});
      // Keep assets and library references. Cross-slot instance membership,
      // however, would send edits on this independent copy back to the source.
      for(const layer of copy.layers)delete layer.instanceId;
      paint.textureSets[name]=copy;
      for(const layout of (paint.uvTransfers??[]).filter(item=>item.material===source))
        paint.uvTransfers.push({...structuredClone(layout),material:name});
    }
    if(Object.hasOwn(paint.textureLayout??{},source)){
      paint.textureLayout[name]=structuredClone(paint.textureLayout[source]);
      copyTileOrigins(paint,source,name);
    }
    if(Object.hasOwn(paint.sourceMaterials??{},source))paint.sourceMaterials[name]=structuredClone(paint.sourceMaterials[source]);
  }
}

export async function registerMeshEdit(doc,revision,input,scratch,weldStart,transfer,copies,materialCopies,beforeCommit,afterMesh){
  return updateRegistration(doc,revision,input,scratch,{authoredTopology:true,weldStart,beforeCommit,
    editPaint:(next,registered)=>{
      afterMesh?.(next,registered);
      if(transfer)bindUVLayout(next,transfer);
      if(materialCopies?.length)copyMaterialUsers(next,materialCopies);
      copyGeometryMasks(next,copies);
      retainObjectSettings(next.paint,doc.source.files[doc.source.reviewSource],registered.files[registered.reviewSource],copies);
    }});
}
// Default base factors are present even on a color-only project. Report
// actual authored inputs (including hidden layers) rather than those defaults.
function primaryInputs(paint,material){
  const inputs=new Set(paintStackChannels(paint,{includeHidden:true}));
  for(const tile of paint.textureLayout?.[material]?.tiles??[]){
    for(const key of Object.keys(tile.maps??{}))inputs.add(key);
    for(const layer of tile.layers??[])inputs.add(layer.channel);
  }
  if(paint.materialGraph){
    const {nodes}=compileMaterialGraph(paint.materialGraph,paint.assets);
    for(const node of nodes){
      if(!['pbr','principled','glass'].includes(node.type))continue;
      for(const key of Object.keys(node.inputs))inputs.add(key);
      if(node.type==='glass'||node.params.transmission>0)inputs.add('transmission');
    }
  }
  return Array.from(inputs).filter(key=>key&&key!=='color'&&key!=='alpha');
}
async function updateRegistration(doc,revision,input,scratch,{editPaint,materialForks,migration,authoredTopology=false,weldStart,beforeCommit}){
  if(doc.revision!==revision)throw Object.assign(Error('工程已改变，请重新选择模型'),{status:409});
  const config=path.join(scratch,'update.json');
  const snapshot=authoredTopology||migration?structuredClone(doc):doc;
  if(authoredTopology||migration)pinSurfaceInputs(snapshot);
  const {id,workflowType,source,modeling,paint}=snapshot;
  const {sourceMaterials,surfaceBindings}=paint??{};
  // A material can live entirely outside 1001. Restrict registration to
  // the primary slot's actual UDIM pages, independent of transfer mode.
  const targetTiles=paint?.textureLayout?.[source.material]?.tiles?.map(t=>t.number);
  const tiled=migration?Object.keys(paint.textureLayout??{}).filter(name=>paint.textureLayout[name]?.tiles?.length):[];
  const reproject=migration?[...new Set([source.material,...Object.keys(paint.textureSets??{}),...tiled])].filter(name=>
    tiled.includes(name)||(name===source.material?paint:paint.textureSets[name])?.layers?.length):undefined;
  const animated=migration?animationVertices(paint.animation):undefined;
  if(migration&&!reproject.length&&!animated)throw Error('需要有图层、UDIM 瓦片或动画顶点绑定才能迁移');
  // Include base-only and node-only material stacks even when no paint is reprojected.
  const textureSets=authoredTopology?undefined:Object.keys(paint.textureSets??{});
  const primaryChannels=authoredTopology?undefined:primaryInputs(paint,source.material);
  atomic(config,{reproject,tiled,targetTiles,textureSets,primaryChannels,animationVertices:animated,transferPreview:migration==='preview',workflowType,source,modeling:authoredTopology?undefined:modeling,sourceMaterials,surfaceBindings,input,scratch,materialForks,authoredTopology,data:DATA});
  const {folder,value:{oldSha,source:registered,modeling:rebound,transfers=[],unusedTransfers=[],vertexRemap,vertexWelds,remappedObjects,restoredOrder,orderChanges,orderChangeTotal}}=await runGlbRegistration('update-model-registration',config);
  if(migration){
    try{checkAnimationWelds(paint.animation,vertexWelds);}
    catch(error){await fs.rm(folder,{recursive:true,force:true});throw error;}
    const summary=transfers.map(({material,matched,missed,removed,examples,tiled,checks})=>
      ({material,matched,missed,removed,examples,tiled,...checks?.length&&{checks}}));
    const token=registered.files[registered.reviewSource];
    const resolved=new Set([...summary.map(row=>row.material),...unusedTransfers]);
    const complete=resolved.size===summary.length+unusedTransfers.length&&resolved.size===reproject.length&&reproject.every(name=>resolved.has(name));
    if(migration==='preview'||migration!==token||!complete){
      await fs.rm(folder,{recursive:true,force:true});
      if(!complete)throw Error('新模型缺少待迁移材质，请检查材质槽');
      if(migration!=='preview')throw Error('迁移预览已变化，请重新选择文件');
      return {summary,token,...unusedTransfers.length&&{unusedTransfers},...remappedObjects&&{remappedObjects},...restoredOrder&&{restoredOrder,orderChanges,orderChangeTotal}};
    }
  }
  return publishWithRegistration(folder,()=>commit(id,revision,next=>{
    beforeCommit?.();
    if(authoredTopology||migration)pinSurfaceInputs(next);
    if(authoredTopology)delete next.modeling;
    freezeOriginalBinding(next.paint,oldSha);
    transferAnimationVertices(next.paint.animation,vertexRemap);
    for(const transfer of transfers)if(transfer.from!==transfer.to)bindUVLayout(next,transfer);
    // Authored topology handles appended objects alongside their source locks.
    if(!authoredTopology)retainObjectSettings(next.paint,oldSha,registered.files[registered.reviewSource]);
    editPaint?.(next,registered);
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
