// Only consume plans normalized by the Rust AEP policy, never raw plugin payloads.
import {previewLayerChanges,runPaintCommands} from './paint.mjs';
import {renderSceneObjects} from './render-scene-objects.mjs';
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

export async function pluginContext(doc,permissions){
  const context={};
  if(permissions.includes('model.read'))context.model=await modelObjects(doc);
  if(permissions.includes('paint.read'))context.paint=paintTargets(doc);
  return context;
}

export async function executeAction({kind,details},ctx){
  const {doc,preview,current,notify}=ctx;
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
