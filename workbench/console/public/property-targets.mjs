import {processPropertyTarget} from './uv-selection-geometry.mjs';

// A pin records an identity, never a mutable project object or a revision snapshot.
export function validPropertyTarget(category,target){
  return processPropertyTarget({action:'validate',category,target:target??null})===true;
}

export function capturePropertyTarget(category,project,materialSelection){
  const doc=project.document;
  if(!doc||typeof category!=='string')return null;
  let selection=null;
  if(category==='object'){
    const scene=project.scene;
    if(scene?.projectId===doc.id&&scene.activeId!=null&&scene.binding){
      const info=scene.inspectObject?.(scene.activeId);
      if(info)selection={id:info.id,binding:info.binding,label:info.label};
    }
  }else if(category==='material'){
    const {kind,layerId,target,binding,name,objectName,resourceId}=materialSelection?.()||{layerId:project.layerId};
    selection={kind,layerId,target,binding,name,objectName,resourceId};
  }else if(category==='drawing'&&project.imageContext){
    const {documentId,layerId,target}=project.imageContext;
    selection={documentId,layerId,target};
  }
  return processPropertyTarget({action:'capture',category,projectId:doc.id,selection:selection??null});
}

export function propertyTargetStatus(category,project,target,inspectSource){
  const doc=project.document,scene=category==='object'?project.scene:null;
  const plan=processPropertyTarget({action:'status',category,target:target??null,
    project:doc?{id:doc.id,name:doc.name,sourceBinding:doc.source?.files?.[doc.source.reviewSource]}:null,
    scene:scene?{projectId:scene.projectId,binding:scene.binding}:null});
  if(!plan.lookup)return plan;
  const {type,missing}=plan;
  switch(plan.lookup){
    case 'object': {
      const info=scene.inspectObject?.(target.id);
      if(info)return {available:true,type,name:info.label,info};
      if(scene.sceneItems?.some(item=>item.id===target.id))return {available:false,reason:'请切换到物体模式以查看此物体'};
      break;
    }
    case 'source':
      if(inspectSource?.(target))return {available:true,type,name:target.name};
      break;
    case 'resource': {
      const resource=doc.paint.materials?.[target.resourceId];
      if(resource)return {available:true,type,name:resource.name,resource};
      break;
    }
    case 'material': {
      const layer=doc.paint.layers.find(item=>item.id===target.layerId);
      if(layer)return {available:true,type,name:layer.name,layer};
      break;
    }
    case 'drawing': {
      const image=doc.paint.imageDocuments?.[target.documentId];
      const layer=target.layerId==null?null:image?.layers.find(item=>item.id===target.layerId);
      if(image&&(target.layerId==null||layer))return {available:true,type,name:layer?.name||image.name,image,layer};
      break;
    }
  }
  return {available:false,reason:missing};
}
