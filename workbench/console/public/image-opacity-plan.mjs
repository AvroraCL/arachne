import {planImageOpacity} from './uv-selection-geometry.mjs';

export function imageOpacityPlan(image,layerId){
  if(!image||typeof layerId!=='string')return null;
  const {colorSpace,width,height,frame,layers}=image;
  // Keep painting history, masks and source pixels outside the planner.
  return planImageOpacity({layerId,colorSpace,width,height,frame,layers:layers.map(layer=>{
    const {id,parentId,kind,blend,visible,opacity,clipped,maskEnabled}=layer;
    const item={id,parentId,kind,blend,visible,opacity,clipped,maskEnabled,
      blendIf:Boolean(layer.blendIf),embedded:Boolean(layer.embedded)};
    if(kind==='adjustment'){
      item.adjustmentType=layer.adjustment?.type;
      item.edgeDecontaminate=Boolean(layer.edgeDecontaminate);
    }
    if(kind==='group'||id===layerId)item.styles=layer.styles;
    if(id===layerId){
      const {rotation,scale,x,y,stretch,shape}=layer;
      Object.assign(item,{rotation,scale,x,y,stretch,shape,warp:Boolean(layer.warp)});
    }
    return item;
  })});
}
