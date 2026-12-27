import {imagePlacement,quadPoints} from './image-warp.mjs';
import {drawingLayerPlan} from './image-layer-batch.mjs';

export const imageCombineLabels={
  applyMask:'应用图层蒙版',applyMaskCopy:'应用到副本',
  rasterize:'栅格化图层',mergeDown:'向下合并',mergeSelected:'合并所选图层',stampVisible:'盖印可见图层'
};

function applyLayers(layers,entries,name,raster){
  return entries.map(entry=>{
    if(typeof entry==='number')return layers[entry];
    const {index,clear,patch,baked}=entry;
    const layer=index===undefined?{name}:{...layers[index]};
    for(const key of clear??[])delete layer[key];
    Object.assign(layer,patch);
    if(entry.copyName)layer.name=String.fromCharCode(...entry.copyName);
    if(baked)layer[entry.placed?'asset':'raster']=raster;
    return layer;
  });
}

export function planImageCombine(layers,action,layerIds,{image,sourceAssets,...options}={}){
  const mask=action==='applyMask'||action==='applyMaskCopy';
  const highResolution=Math.max(image?.width??4096,image?.height??4096)>4096;
  const plan=drawingLayerPlan('combine',layers,layerIds,{action,highResolution,...options});
  if(plan.lockOwner!==undefined)
    throw Object.assign(Error('「'+layers[plan.lockOwner].name+'」已锁定'),{status:423});

  const bottom=layers[plan.bottom],name=bottom?.name??imageCombineLabels.stampVisible;
  if(action==='applyMask'&&bottom.kind==='image'){
    if(bottom.text||bottom.embedded||bottom.renderLink)
      throw Error('应用后会丢失文字或源稿关联，请应用到副本保留原件');
    const placement=imagePlacement(bottom,sourceAssets??{});
    if(!placement||bottom.warp||placement.toCanvasPoints(quadPoints).flat().some(x=>x< -1e-8||x>1+1e-8))
      throw Error('变形或超出编辑区的内容可能被裁切，请应用到副本保留原件');
  }
  if(mask&&bottom.writeChannel)throw Error('单通道依赖下方合成，请使用盖印可见图层');
  const render=applyLayers(layers,plan.render);
  if(action==='rasterize'&&bottom?.writeChannel){
    // Bake only the plane ink. Its write mask stays on the saved pixel layer.
    for(let i=0;i<render.length;i++)if(render[i].id===bottom.id){
      const {writeChannel,...ink}=render[i];
      render[i]=ink;
    }
  }else if(action!=='stampVisible'&&render.some(layer=>layer.writeChannel)){
    throw Error('单通道依赖下方合成结果，请使用盖印可见图层');
  }
  return {
    // All high-resolution bakes use the same uncropped 16-bit route as masks.
    ...(mask||highResolution?{maskGrid:highResolution?8192:4096}:{}),
    bottom:bottom?.id,
    name,
    render,
    saved:plan.saved,
    assets:plan.assets
  };
}

export function applyImageCombine(layers,plan,raster){
  return applyLayers(layers,plan.saved,plan.name,raster);
}
