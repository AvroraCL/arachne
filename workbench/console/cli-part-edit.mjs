import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {DATA} from './store.mjs';
import {paintToolsExecutable} from './paint-tools.mjs';
import {layerChannelBlend} from './public/paint-channels.mjs';
import {copyMaterialUsers,updateProjectGlb} from './model-registration.mjs';
const execute=promisify(execFile);

// Check complete parent-local frames, including position changes caused by
// an offset rotation pivot. Do not silently clip a requested numeric edit.
async function checkLocks(receipt,locks){
  if(!locks.size)return;
  const frames=new Map((receipt.lockFrames??[]).map(([id,before,after])=>[id,{before,after}]));
  const [{Matrix4},{protectItemTransform}]=await Promise.all([import('three'),import('./public/model-item-transform.mjs')]);
  for(const [index,id] of receipt.nodeIds.entries()){
    if(!locks.has(id))continue;
    const frame=frames.get(id);
    if(!frame)throw Error('无法核对物体变换锁，请更新原生工作台工具');
    const before=new Matrix4().set(...frame.before.flat()),after=new Matrix4().set(...frame.after.flat());
    // As in a fresh viewport, CLI edits use the default XYZ inspector order.
    const clipped=protectItemTransform(before,after.clone(),locks.get(id),'XYZ');
    if(clipped.elements.some((v,i)=>!Number.isFinite(v)||Math.abs(v-after.elements[i])>1e-10*Math.max(1,Math.abs(v))))
      throw Error('物体「'+receipt.selected[index]+'」的变换轴已锁定。请调整变换或在建模侧栏解除对应轴锁定');
  }
}

// A material fork changes GLB factors, never the user's paint. Point to an
// editable opaque base coat only when its coverage is unambiguous.
function coveringFill(stack,request){
  const fill=stack?.layers?.[0];
  if(stack?.materialGraph||fill?.kind!=='fill'||fill.visible===false||fill.locked||
     fill.opacity!==1||fill.parentId||fill.mask||fill.maskEnabled||fill.maskStrokes?.length||
     fill.maskEffects?.length||fill.layerEffects?.length||fill.materialId||fill.instanceId||
     fill.geometryMask||fill.surfaceBinding)return;
  const channels=['color','roughness','metallic'].filter(key=>request[key]!=null&&
    fill.channels?.[key]&&!fill.maps?.[key]&&!fill.documentMaps?.[key]&&
    (fill.channelOpacity?.[key]??1)===1&&layerChannelBlend(fill,key)==='normal'&&
    fill.values?.[key]!=null&&String(fill.values[key]).toLowerCase()!==String(request[key]).toLowerCase());
  if(channels.length)return {layerId:fill.id,channels};
}

// The native command accepts paths only from the registered document and
// this server-owned staging directory. Requests contain names and PBR values.
export async function editRegisteredParts(doc,request,onCommit){
  if(!doc.source?.reviewSource||doc.source.format!=='glb')throw Error('请选择已登记的 GLB 工程');
  if(request.action==='resize'&&doc.modeling?.steps?.length)throw Error('请先应用或撤销待处理的建模编辑');
  const scratch=await fs.mkdtemp(path.join(DATA,'.edit-parts-'));
  try{
    const output=path.join(scratch,'edited.glb');
    const tool=execute(paintToolsExecutable(),['edit-project-parts',doc.source.reviewSource,output],{maxBuffer:64*1024*1024});
    tool.child.stdin.on('error',()=>{}); // execFile reports the process error below.
    const locks=new Map();
    if(request.action==='translate'||request.action==='rotate'){
      const prefix=doc.source.files[doc.source.reviewSource]+':';
      for(const [key,mask] of Object.entries(doc.paint?.sceneCollections?.transformLocks??{})){
        if(key.startsWith(prefix))locks.set(Number(key.slice(prefix.length)),mask);
      }
    }
    tool.child.stdin.end(JSON.stringify(locks.size?{...request,locks:[...locks.keys()]}:request));
    const {stdout}=await tool.catch(e=>{throw Error(e.stderr?.trim()||e.message)});
    const receipt=JSON.parse(stdout);
    if(request.action==='list'||request.action==='design')return {...receipt,project:doc.id,revision:doc.revision};
    await checkLocks(receipt,locks);
    const saved=await updateProjectGlb(doc,doc.revision,output,scratch,(next)=>{
      copyMaterialUsers(next,receipt.derived??[],{skipBlankPrimary:true});
      const paint=next.paint;
      const patch=Object.fromEntries(['color','metallic','roughness'].filter(k=>request[k]!=null).map(k=>[k,request[k]]));
      for(const {source,name} of receipt.derived??[]){
        const primary=source===doc.source.material;
        const copy=paint.textureSets?.[name];
        if(copy)Object.assign(copy.base,patch);
        const overrides=paint.sourceMaterials?.[source];
        if(overrides||primary){
          paint.sourceMaterials={...paint.sourceMaterials,[name]:{...(primary?Object.fromEntries(['color','metallic','roughness'].filter(k=>paint.base[k]!=null).map(k=>[k,paint.base[k]])):{}),...structuredClone(overrides),...patch}};
        }
      }
    },receipt.derived?.map(({source,name},i)=>({
      source,name,nodes:receipt.forkUsers?receipt.forkUsers[i].map(index=>request.names[index]):request.names,
    })));
    // The workbench follows the exact GLB nodes resolved by Rust. Keep their
    // numeric IDs internal so the CLI receipt stays compact.
    const {nodeIds,lockFrames,forkUsers,...fields}=receipt;
    for(const fork of fields.derived??[]){
      const fill=coveringFill(saved.paint.textureSets?.[fork.name],request);
      if(!fill)continue;
      fork.coveringFill=fill;
      fields.hint='底层填充覆盖了材质参数。可在打开的工程中用 material set --slot 槽名 --layer-id 图层ID --draft --if-revision 当前修订号 修改涂装。';
    }
    onCommit?.({revision:saved.revision,nodeIds});
    return {...fields,project:saved.id,revision:saved.revision};
  }finally{await fs.rm(scratch,{recursive:true,force:true})}
}
