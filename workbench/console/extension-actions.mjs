// Only consume plans normalized by the Rust AEP policy, never raw plugin payloads.
import {renderSceneObjects} from './render-scene-objects.mjs';
import {editProjectMesh} from './mesh-edit.mjs';

async function modelObjects(doc){
  const {objectSlots}=await renderSceneObjects(doc);
  return objectSlots.map(({nodeIndex,name})=>({node:nodeIndex,name}));
}

export async function pluginContext(doc,permissions){
  const context={};
  if(permissions.includes('model.read'))context.model=await modelObjects(doc);
  return context;
}

export async function executeAction({kind,details},{doc,preview,current,notify,signal}){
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
