import {applyMaterialLayers,planLayerStack} from './uv-selection-geometry.mjs';

function checkMaterialLock(plan,layers){
  if(plan?.lockOwner!==undefined)
    throw Object.assign(Error('「'+layers[plan.lockOwner].name+'」已锁定'),{status:423});
  return plan;
}

export function planMaterialLayers(operation,layers,fields){
  const anchors=operation==='materialValidate'||operation==='materialAnchors';
  const references=operation==='materialValidate'||operation==='materialCopy'||operation==='materialPresetAnchors';
  const masks=operation==='materialTransferMask'||operation==='materialRemoveMask';
  const strokes=operation==='materialTransformUv'||operation==='materialClearUv';
  const names=operation==='materialCopy';
  const drawingBindingTarget=operation==='materialBindDrawing'?fields?.targetId:undefined;
  const plan=planLayerStack({operation,layers:materialLayerMetadata(layers,{anchors,references,masks,strokes,names,drawingBindingTarget}),...fields});
  return checkMaterialLock(plan,layers);
}

export function editMaterialProperties(operation,layers,fields,patch,current){
  return checkMaterialLock(applyMaterialLayers({properties:{
    plan:{operation,layers:materialLayerMetadata(layers),...fields},patch,
    current:current?{image:current.image}:undefined,hasText:!!current?.text
  }}),layers);
}

export function materialMaskMetadata(layer){
  return {image:!!layer.mask,base:typeof layer.maskBase==='number'?layer.maskBase:undefined,
    strokes:layer.maskStrokes?.length??0,effects:layer.maskEffects?.length??0,
    explicit:typeof layer.maskEnabled==='boolean'};
}

export function materialLayerMetadata(layers,{anchors=false,references=false,masks=false,strokes=false,names=false,drawingBindingTarget}={}){
  return layers.map(layer=>{
    const {id,kind,parentId,locked}=layer;
    const item={id,kind,parentId,locked:!!locked};
    if(anchors)item.anchorPoint=!!layer.anchorPoint;
    if(references&&Array.isArray(layer.maskEffects))
      item.anchorSources=layer.maskEffects.map(effect=>effect?.kind==='anchor'&&typeof effect.source==='string'?effect.source:null);
    if(masks)item.materialMask=materialMaskMetadata(layer);
    if(drawingBindingTarget===id)item.drawingBinding={documentMaps:layer.documentMaps,channels:layer.channels,maps:layer.maps};
    if(strokes)item.hasStrokes=!!layer.strokes?.length;
    if(names&&typeof layer.name==='string')
      item.name=Array.from({length:Math.min(layer.name.length,100)},(_,index)=>layer.name.charCodeAt(index));
    return item;
  });
}

export function applyMaterialLayerArrangement(layers,plan){
  for(const index of plan.selected)layers[index].parentId=plan.parentId;
  return plan.order.map(index=>layers[index]);
}
