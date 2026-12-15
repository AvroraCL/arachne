// Only consume plans normalized by the Rust AEP policy, never raw plugin payloads.
import {previewLayerChanges,runPaintCommands} from './paint.mjs';
import {renderSceneObjects} from './render-scene-objects.mjs';
import {blankClip,putKey} from './public/animation-keys.mjs';
import {layerLockOwner} from './public/paint-layer-tree.mjs';
import {editProjectMesh} from './mesh-edit.mjs';

async function modelObjects(doc){
  const {objectSlots}=await renderSceneObjects(doc);
  return objectSlots.map(({nodeIndex,name})=>({node:nodeIndex,name}));
}

function paintTargets(doc){
  const p=doc.paint;
  const layers=stack=>stack.layers.map(({id,name,kind,locked})=>({id,name,kind,locked:!!locked}));
  const slots=[{name:doc.source.material,layers:layers(p)},...Object.entries(p.textureSets??{}).map(([name,s])=>({name,layers:layers(s)}))];
  const images=Object.entries(p.imageDocuments??{}).map(([id,s])=>({id,name:s.name,layers:layers(s)}));
  return {slots,images};
}

async function edit({doc,preview,current,notify,signal},operation,describe){
  const operations=[operation],next=await previewLayerChanges(doc,operations);
  current();
  const changes=[describe(next)];
  if(preview)return {changes};
  const request={revision:doc.revision,operations};
  const result=await runPaintCommands(doc,request,{receipt:true,signal});
  notify(doc.id,request,result,doc.source.material);
  const created=result.createdLayers.map(({name,id})=>({name,id}));
  return {result,changes,data:{created}};
}

function animationInfo(doc){
  const {start,end,fps,tracks}=doc.paint.animation??blankClip();
  return {start,end,fps,tracks:tracks.map(({kind,target,locked,keys})=>({
    kind,target,locked:!!locked,keys:keys.map(({frame,values,interpolation,channels})=>({frame,values,interpolation,channels}))
  }))};
}

async function insertKeys(ctx,{kind,target,keys}){
  const {doc,current}=ctx;
  const clip=structuredClone(doc.paint.animation??blankClip());
  if(kind==='object'&&target!=='*'){
    const matches=(await modelObjects(doc)).filter(o=>o.name===target);
    current();
    if(matches.length!==1)throw Error('物体不存在或重名');
  }
  if(kind==='opacity'){
    const {layers}=doc.paint,layer=layers.find(l=>l.id===target);
    if(!layer||layerLockOwner(layers,layer))throw Error('图层不存在或已锁定');
  }
  let track=clip.tracks.find(t=>t.kind===kind&&t.target===target);
  if(!track){track={kind,target,keys:[]};clip.tracks.push(track);}
  if(track.locked)throw Error('轨道已锁定');
  for(const key of keys){
    if(key.frame<clip.start||key.frame>clip.end)throw Error('请在当前动画范围内插帧');
    putKey(track,key);
  }
  return edit(ctx,{op:'animation',clip},()=>({kind:'animation.insert',track:kind,target,keys}));
}

export async function pluginContext(doc,permissions){
  const context={};
  if(permissions.includes('model.read'))context.model=await modelObjects(doc);
  if(permissions.includes('paint.read'))context.paint=paintTargets(doc);
  if(permissions.includes('animation.read'))context.animation=animationInfo(doc);
  return context;
}

export async function executeAction({kind,details},ctx){
  const {doc,preview,current,notify}=ctx;
  if(kind==='animation.list')return {data:animationInfo(doc)};
  if(kind==='animation.insert')return insertKeys(ctx,details);
  if(kind==='paint.list')return {data:paintTargets(doc)};
  if(kind.startsWith('paint.')){
    const {operation}=details;
    if(operation.op==='textureSet'&&operation.name!==doc.source.material&&!Object.hasOwn(doc.paint.textureSets??{},operation.name))
      throw Error('请选择已有纹理集');
    return edit(ctx,operation,()=>({kind,operation}));
  }
  if(kind==='model.list'){
    const objects=await modelObjects(doc);
    current();
    return {data:{objects}};
  }
  if(kind.startsWith('model.')){
    const {operation}=details;
    const request={revision:doc.revision,preview,operation};
    const mesh=await editProjectMesh(doc,request,current);
    if(preview){
      current();
      return {changes:[{operation,faceCount:mesh.faceCount,affected:mesh.parts.map(({node,primitive})=>({node,primitive}))}]};
    }
    const result={revision:mesh.revision,meshSelection:mesh.meshSelection};
    notify(doc.id,request,result,undefined,'mesh');
    return {result,changes:[{operation}]};
  }
  throw Error('插件操作未开放');
}
