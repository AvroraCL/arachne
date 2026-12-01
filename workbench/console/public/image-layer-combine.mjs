import {drawingLayerPlan} from './image-layer-batch.mjs';

export const imageCombineLabels={
  rasterize:'栅格化图层',mergeDown:'向下合并',mergeSelected:'合并所选图层',stampVisible:'盖印可见图层'
};

function applyLayers(layers,entries,name,raster){
  return entries.map(entry=>{
    if(typeof entry==='number')return layers[entry];
    const {index,clear,patch,baked}=entry;
    const layer=index===undefined?{name}:{...layers[index]};
    for(const key of clear??[])delete layer[key];
    Object.assign(layer,patch);
    if(baked)layer.raster=raster;
    return layer;
  });
}

export function planImageCombine(layers,action,layerIds,options){
  const plan=drawingLayerPlan('combine',layers,layerIds,{action,...options});
  if(plan.lockOwner!==undefined)
    throw Object.assign(Error('「'+layers[plan.lockOwner].name+'」已锁定'),{status:423});

  const bottom=layers[plan.bottom],name=bottom?.name??imageCombineLabels.stampVisible;
  return {
    bottom:bottom?.id,
    name,
    render:applyLayers(layers,plan.render),
    saved:plan.saved,
    assets:plan.assets
  };
}

export function applyImageCombine(layers,plan,raster){
  return applyLayers(layers,plan.saved,plan.name,raster);
}
