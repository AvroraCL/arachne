import {planLayerStack} from './uv-selection-geometry.mjs';

export function planMaterialLayers(operation,layers,fields){
  const anchors=operation==='materialValidate'||operation==='materialAnchors';
  const references=operation==='materialValidate'||operation==='materialCopy'||operation==='materialPresetAnchors';
  const plan=planLayerStack({operation,layers:materialLayerMetadata(layers,{anchors,references}),...fields});
  if(plan?.lockOwner!==undefined)
    throw Object.assign(Error('「'+layers[plan.lockOwner].name+'」已锁定'),{status:423});
  return plan;
}

export function materialLayerMetadata(layers,{anchors=false,references=false}={}){
  return layers.map(layer=>{
    const {id,kind,parentId,locked}=layer;
    const item={id,kind,parentId,locked:!!locked};
    if(anchors)item.anchorPoint=!!layer.anchorPoint;
    if(references&&Array.isArray(layer.maskEffects))
      item.anchorSources=layer.maskEffects.map(effect=>effect?.kind==='anchor'&&typeof effect.source==='string'?effect.source:null);
    return item;
  });
}

export function applyMaterialLayerArrangement(layers,plan){
  for(const index of plan.selected)layers[index].parentId=plan.parentId;
  return plan.order.map(index=>layers[index]);
}
