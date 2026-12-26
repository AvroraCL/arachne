import {layerChildren,layerParent} from './paint-layer-tree.mjs';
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
  const [index,...children]=drawingLayerPlan('isolate',layers,undefined,{targetId:id});
  if(index===undefined)return [];
  const root={...layers[index],clipped:false};
  delete root.parentId;
  return [root,...children.map(index=>layers[index])];
}

export function imageLayersBeforeAdjustment(layers,id){
  const range=drawingLayerPlan('beforeAdjustment',layers,undefined,{targetId:id});
  return range===null?null:applySourceRange(layers,range);
}

export function previewImageLayers(layers,preview){
  return drawingLayerPlan('preview',layers,undefined,{preview}).map(entry=>applyPreviewLayer(layers,entry));
}

// The stack preview and its cache describe the layer's content, independently
// of its eye and opacity controls. Leave masks, sampling and compositing alone.
export const imageThumbnailSize=64;
export function imageThumbnailLayer(layer){
  return layer.visible&&layer.opacity===1?layer:{...layer,visible:true,opacity:1};
}

export function prepareImagePreview(layers,previewInput){
  if(previewInput.view&&previewInput.isolated&&previewInput.resolution===imageThumbnailSize&&!previewInput.inspect){
    const index=layers.findIndex(layer=>layer.id===previewInput.isolated);
    if(index>=0){
      const source=imageThumbnailLayer(layers[index]);
      if(source!==layers[index]){layers=layers.slice();layers[index]=source;}
    }
  }
  const {entries,maskFields,...plan}=drawingLayerPlan('previewInput',layers,undefined,{previewInput});
  const selected=entries.map(entry=>maskFields?applyMaskFields(layers[entry.index],maskFields):applyPreviewLayer(layers,entry));
  return {...plan,layers:selected};
}

function applyMaskFields(source,fields){
  const mask={};
  for(const key of fields.always)mask[key]=source[key];
  for(const key of fields.defined)if(source[key]!==undefined)mask[key]=source[key];
  for(const key of fields.enabled)if(source[key])mask[key]=source[key];
  return mask;
}

export function prepareImageMoveTiles(layers,moveTiles){
  const {jobs,assets}=drawingLayerPlan('previewMoveTiles',layers,undefined,{moveTiles});
  return {assets,jobs:jobs.map(({window,planes})=>({window,planes:planes.map(({entries,assets})=>({
    assets,layers:entries.map(entry=>applyPreviewLayer(layers,entry))
  }))}))};
}

export function prepareImageSample(layers,previewSample){
  const {entries,raw,lockOwner,...plan}=drawingLayerPlan('previewSample',layers,undefined,{previewSample});
  if(lockOwner!==undefined)
    throw Object.assign(Error('「'+layers[lockOwner].name+'」已锁定'),{status:423});
  return {...plan,layers:entries.map(entry=>{
    const source=layers[entry.index];
    if(!raw)return applyPreviewLayer(layers,entry);
    return {...raw.patch,...Object.fromEntries(raw.fields.map(name=>[name,source[name]]))};
  })};
}

function applyPreviewLayer(layers,{index,detach,unclip}){
  if(!detach)return layers[index];
  const layer={...layers[index]};
  delete layer.parentId;
  if(unclip)layer.clipped=false;
  return layer;
}

export function prepareImageSelection(layers,source,target,view){
  const {layers:selected,base,ancestors,maskFields,...plan}=drawingLayerPlan('sampling',layers,undefined,
    {sampling:{source,target,targetSpecified:target!==undefined,view}});
  const apply=({entries,patch,clear})=>entries.map(entry=>{
    if(maskFields)return applyMaskFields(layers[entry.index],maskFields);
    const layer=applyPreviewLayer(layers,entry);
    if(entry.detach){
      Object.assign(layer,patch);
      for(const key of clear??[])delete layer[key];
    }
    return layer;
  });
  return {...plan,layers:apply(selected),base:base?apply(base):undefined,
    ancestors:ancestors?.map(index=>layers[index])};
}

function applySourceRange(layers,range){
  return range.map(([index,detach])=>{
    if(!detach)return layers[index];
    const root={...layers[index]};
    delete root.parentId;
    return root;
  });
}

// Keep the real group/clipping structure when sampling from the canvas down
// to the active layer, including siblings under each ancestor of the target.
export function imageLayersThrough(layers,id){
  return drawingLayerPlan('through',layers,undefined,{targetId:id}).map(index=>layers[index]);
}
