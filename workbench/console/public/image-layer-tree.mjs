import {layerChildren,layerParent,layerTreeOrder} from './paint-layer-tree.mjs';
import {applyDrawingLayerCopies,drawingDescendantIds,drawingLayerPlan,imageBatchSelection} from './image-layer-batch.mjs';

const byId=(layers,id)=>layers.find(layer=>layer.id===id);
const sameParent=(a,b)=>layerParent(a)===layerParent(b);
export const imageGroupBlend='passThrough';

export function validateImageLayerTree(layers){
  drawingLayerPlan('validate',layers);
}

export function imageLayerInsertion(layers,selectedId){
  const selected=byId(layers,selectedId);
  if(!selected)return {};
  if(selected.kind==='group')return {parentId:selected.id};
  const index=layers.indexOf(selected)+1;
  return {parentId:layerParent(selected),index};
}

export function imageStackBase(layers,index){
  const item=layers[index];
  if(!item||item.kind==='group')return null;
  for(let i=index-1;i>=0;i--){
    const layer=layers[i];
    if(!sameParent(layer,item)||layer.clipped)continue;
    return ['adjustment','group'].includes(layer.kind)?null:layer;
  }
  return null;
}

export function followingClips(layers,item){
  const siblings=layerChildren(layers,layerParent(item)),following=[];
  for(let i=siblings.indexOf(item)+1;siblings[i]?.clipped;i++)following.push(siblings[i]);
  return following;
}

function applyEdit(layers,edit){
  for(const [index,parent] of edit.parents){
    if(parent===null)delete layers[index].parentId;
    else layers[index].parentId=parent;
  }
  for(const [index,clipped] of edit.clipping){
    if(clipped)layers[index].clipped=true;
    else delete layers[index].clipped;
  }
  return edit.order.map(index=>layers[index]);
}

export function planImageLayerInsertion(layers,{index,parentId,kind}){
  return drawingLayerPlan('insertion',layers,undefined,{index,targetId:parentId,kind});
}

export function groupImageLayers(doc,ids,group){
  const {layers}=doc;
  const edit=drawingLayerPlan('group',layers,ids,{newId:group.id});
  layers.splice(0,layers.length,...applyEdit([...layers,group],edit));
}

export function ungroupImageLayer(doc,group){
  const {layers}=doc;
  doc.layers=applyEdit(layers,drawingLayerPlan('ungroup',layers,undefined,{targetId:group.id}));
}

export function removeImageLayer(doc,layer){
  const {layers}=doc;
  doc.layers=applyEdit(layers,drawingLayerPlan('removeOne',layers,undefined,{targetId:layer.id}));
}

export function duplicateImageLayer(doc,layer,id){
  const {layers}=doc,targets=imageBatchSelection(layers,[layer.id]).affected;
  const descendantIds=drawingDescendantIds(layers,[id],targets.length-1);
  const plan=drawingLayerPlan('copyOne',layers,undefined,{targetId:layer.id,newId:id,descendantIds});
  layers.splice(0,layers.length,...applyDrawingLayerCopies(layers,plan));
}

export function arrangeImageLayer(doc,layer,{anchorId,placement,index}){
  const {layers}=doc;
  const operation=anchorId!==undefined||placement!==undefined?'arrangeOne':'moveOne';
  const edit=drawingLayerPlan(operation,layers,undefined,{targetId:layer.id,anchorId,placement,index});
  layers.splice(0,layers.length,...applyEdit(layers,edit));
}

export function setImageLayerClipping(layers,layer,clipped){
  applyEdit(layers,drawingLayerPlan('setClipping',layers,undefined,{targetId:layer.id,clipped}));
}

export function isolateImageLayer(layers,id){
  const item=byId(layers,id);
  if(!item)return [];
  const root={...item,clipped:false};
  delete root.parentId;
  return [root,...(item.kind==='group'?layerTreeOrder(layers,id):[])];
}

export function imageLayersBefore(layers,item,clippedBase){
  const parent=layerParent(item),group=byId(layers,parent),siblings=layerChildren(layers,parent);
  const previous=siblings.slice(clippedBase?siblings.indexOf(clippedBase):0,siblings.indexOf(item))
    .flatMap(layer=>{
      const root={...layer};
      delete root.parentId;
      return [root,...(layer.kind==='group'?layerTreeOrder(layers,layer.id):[])];
    });
  return !clippedBase&&group?.blend===imageGroupBlend
    ?[...imageLayersBefore(layers,group,null),...previous]:previous;
}

// Keep the real group/clipping structure when sampling from the canvas down
// to the active layer, including siblings under each ancestor of the target.
export function imageLayersThrough(layers,id){
  const path=new Map();
  for(let item=byId(layers,id);item;item=byId(layers,layerParent(item)))path.set(layerParent(item),item);
  if(!path.size)throw Error('仿制目标图层不存在');
  function visit(parent){
    const siblings=layerChildren(layers,parent),last=path.get(parent);
    const included=last?siblings.slice(0,siblings.indexOf(last)+1):siblings;
    return included.flatMap(item=>[item,...(item.kind==='group'?visit(item.id):[])]);
  }
  return visit(null);
}
