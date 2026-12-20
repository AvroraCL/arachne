import {materialMaskMetadata,planMaterialLayers} from './material-layer-plan.mjs';
import {materialMaskPresent,materialStackSchema,planLayerStack} from './uv-selection-geometry.mjs';

export const layerParent=layer=>layer.parentId??null;
export const layerChildren=(layers,parentId)=>layers.filter(layer=>layerParent(layer)===parentId);
export const materialMaskFields=materialStackSchema().maskFields;
export const hasMaterialMask=layer=>!!layer&&materialMaskPresent(materialMaskMetadata(layer));

// Paint order is bottom to top within each folder. A layer ID survives renames.
export function paintAnchorSources(layers,target){
  return planMaterialLayers('materialAnchors',layers,{targetId:target.id}).map(index=>layers[index]);
}

export function layerTreeOrder(layers,parentId=null){
  const properties=layers.map(({id,kind,parentId})=>({id,kind,parentId}));
  return planLayerStack({operation:'layerTreeOrder',layers:properties,targetId:parentId,treeView:{material:false}})
    .map(index=>layers[index]);
}

function presentRows(layers,{query='',collapsed=new Set(),filter=null,revealId=null}={},material){
  // Keep the browser's locale-sensitive case mapping for layer names.
  const normalize=name=>name.trim().normalize('NFKC').toLocaleLowerCase();
  const needle=normalize(query);
  const properties=layers.map(({id,kind,parentId,name,visible,locked})=>
    ({id,kind,parentId,title:needle?normalize(name):undefined,visible:!!visible,locked:!!locked}));
  return planLayerStack({operation:'layerTreeRows',layers:properties,treeView:{
    material,query:needle,collapsed:[...collapsed],filter:filter?layers.map(layer=>!!filter(layer)):undefined,revealId}})
    .map(({index,lockOwner,...row})=>({...row,layer:layers[index],lockOwner:layers[lockOwner]??null}));
}
export const layerTreeRows=(layers,options)=>presentRows(layers,options,false);
export const materialLayerRows=(layers,options)=>presentRows(layers,options,true);

export function layerIsVisible(layers,layer){
  if(!layer?.visible)return false;
  for(let parent=layerParent(layer);parent!==null;){
    const folder=layers.find(item=>item.id===parent);
    if(!folder?.visible)return false;
    parent=layerParent(folder);
  }
  return true;
}

export function layerLockOwner(layers,layer,field='locked'){
  let owner=null;
  for(let item=layer;item;){
    if(item[field])owner=item;
    const parent=layerParent(item);
    item=parent===null?null:layers.find(candidate=>candidate.id===parent);
  }
  return owner;
}
