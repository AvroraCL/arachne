import {planImageOpacity} from './uv-selection-geometry.mjs';
import {imagePlacementDimensions} from './image-warp.mjs';

export function imageOpacityPlan(image,layerId,assets){
  if(!image||typeof layerId!=='string')return null;
  const {colorSpace,width,height,frame,layers}=image;
  // Keep painting history, masks and source pixels outside the planner.
  const includeBounds=assets!==undefined;
  return planImageOpacity({layerId,colorSpace,width,height,frame,includeBounds,layers:layers.map(layer=>{
    const {id,parentId,kind,blend,visible,opacity,clipped,maskEnabled}=layer;
    const item={id,parentId,kind,blend,visible,opacity,clipped,maskEnabled,
      blendIf:Boolean(layer.blendIf),embedded:Boolean(layer.embedded)};
    if(kind==='adjustment'){
      item.adjustmentType=layer.adjustment?.type;
      item.edgeDecontaminate=Boolean(layer.edgeDecontaminate);
    }
    if(kind==='group'||id===layerId||includeBounds)item.styles=layer.styles;
    if(id===layerId)item.shape=layer.shape;
    if(id===layerId||includeBounds){
      const {rotation,scale,x,y,stretch}=layer;
      Object.assign(item,{rotation,scale,x,y,stretch,warp:Boolean(layer.warp)});
    }
    if(includeBounds&&id!==layerId){
      if(kind==='image'||kind==='shape'){
        const dimensions=imagePlacementDimensions(layer,assets);
        if(dimensions)item.pixelSize=[dimensions.width,dimensions.height];
      }else if(kind==='gradient'){
        item.gradientClip=layer.gradient?.clip;
        item.gradientTransform=layer.gradientTransform;
      }
    }
    return item;
  })});
}
