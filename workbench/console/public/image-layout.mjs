import {drawingLayerPlan} from './image-layer-batch.mjs';
import {documentClip,documentFrame,previewDimensions,editingSide} from './image-document-size.mjs';
import {layerTreeOrder} from './paint-layer-tree.mjs';
import {identityImageSpace,imagePlacement,imagePlacementDimensions,quadPoints} from './image-warp.mjs';
import {findSavedLayoutChange,imageLayoutProperties,layoutBoundsCenter,layoutAxes,mapLayoutBounds,mapLayoutClip,mapLayoutPoints,planImageAlignment,planImageLayoutDamage,planImageLivePatch,
  unionLayoutBounds} from './uv-selection-geometry.mjs';

// Project updates replace the document snapshot. Avoid sending layer metadata on each pointer move.
const livePatchPlans=new WeakMap();
export function imageLivePatchPlan(image){
  let plan=livePatchPlans.get(image);
  if(!plan){
    const {layers}=image,frame=documentFrame(image);
    // Dirty rectangles index the saved preview bytes, not the export pixels.
    const [width,height]=previewDimensions(image,editingSide);
    const {patchable,localEdits,bleed,detailTile}=planImageLivePatch({width,height,frame,
      layers:layers.map(layer=>({id:layer.id,kind:layer.kind,parentId:layer.parentId,
        needsStack:Boolean(layer.clipped||layer.edgeDecontaminate||layer.warp&&!layer.maskWarpSteps?.length||
          layer.maskWarpSteps?.some(step=>!step.space||!step.placement)||
          (layer.maskTransform||layer.maskWarpSteps?.length)&&layer.maskGradient?.clip),
        adjustment:layer.kind==='adjustment'?{
          type:layer.adjustment?.type,radius:layer.adjustment?.radius,count:layer.adjustment?.count,
          offsetX:layer.adjustment?.offsetX,offsetY:layer.adjustment?.offsetY
        }:undefined,
        maskFeather:layer.maskFeather,styles:layer.styles}))});
    // An adjustment above the pen must be evaluated with the live pixels.
    // The independent brush planes cannot represent that dependency.
    const lastAdjustment=layers.findLastIndex(layer=>layer.kind==='adjustment');
    plan={patchable,localEdits,detailTile,layers:new Map(layers.map((layer,index)=>[layer.id,
      {layer,bleed:bleed[index],...(index<lastAdjustment?{adjusted:true}:{})}]))};
    livePatchPlans.set(image,plan);
  }
  return plan;
}

export const layoutKinds=['image','shape','pixel','gradient'];
export const boundsCenter=layoutBoundsCenter;
export const unionImageBounds=unionLayoutBounds;
export const layoutBounds=mapLayoutBounds;
// The bitmap rectangle is in the original mask coordinate system. Paint,
// gradients and non-affine warps may extend beyond that footprint, so use
// the visible board there instead of pretending the bitmap bounds are exact.
export function maskLayoutBounds(layer,image){
  if(layer.maskRaster&&!layer.maskStrokes?.length&&!layer.maskGradient&&!layer.maskWarpSteps?.length)
    return mapLayoutClip(layer.maskRaster.rect,layer.maskTransform??identityImageSpace);
  return documentClip(image);
}
// Off-canvas bitmap centers and custom pivots are valid in the tool. The
// mask command expects a point on the editing grid. Map an equivalent one.
export function maskLayoutTransform(edit){
  const {pivot,offset,scale,angle}=edit;
  const transform={pivot,offset,scale:layoutAxes(scale),angle};
  if(pivot.every(v=>v>=0&&v<=1))return transform;
  const anchor=pivot.map(v=>Math.max(0,Math.min(1,v)));
  const [moved]=mapLayoutPoints([anchor],transform);
  return {...transform,pivot:anchor,offset:moved.map((v,i)=>v-anchor[i])};
}
export function placedImageBounds(layer,assets){
  if(layer.kind==='gradient'){
    if(!layer.gradient.clip)return [0,0,1,1];
    return mapLayoutClip(layer.gradient.clip,layer.gradientTransform??identityImageSpace);
  }
  if(!['shape','image'].includes(layer.kind))return null;
  const placement=imagePlacement(layer,assets);
  return placement&&unionLayoutBounds(placement.toCanvasPoints(layer.warp?.points??quadPoints),true);
}
const placementFields=imageLayoutProperties();
const layoutSummary=layer=>({id:layer.id,embedded:!!layer.embedded,
  layout:['shape','image'].includes(layer.kind)?Object.fromEntries(placementFields.map(key=>[key,layer[key]])):null});

// Only patch a saved canvas when the two authoritative stacks establish that
// every other input is identical. This also works for undo and remote updates.
export function savedLayerDamage(before,after,assets){
  if(!before)return null;
  const change=findSavedLayoutChange(before.layers.map(layoutSummary),after.layers.map(layoutSummary));
  if(!change)return null;
  const [index,keys]=change,layer=after.layers[index];
  const patch=Object.fromEntries(keys.map(key=>[key,layer[key]]));
  if(!matchesLayerPatch(before,after,index,patch))return null;
  return layoutDamage(before.layers,assets,{action:'updateLayer',layerId:layer.id,patch});
}

export function matchesLayerPatch(before,after,index,patch){
  if(!before||index<0||before.layers.length!==after.layers.length||after.layers.some(l=>l.embedded))return false;
  // Compare serialized layer contents here to keep saved brush and mask history
  // out of the WASM heap. The layout planner receives only placement metadata.
  return after.layers.every((next,i)=>{
    const old=before.layers[i];
    return (i!==index&&old===next)||JSON.stringify(i===index?{...old,...patch}:old)===JSON.stringify(next);
  });
}
// Exterior pixels are unchanged when moving independently composited placed layers.
export function layoutDamage(layers,assets,operation){
  if(operation?.copyIds)return null;
  const placement=layer=>{
    const dimensions=imagePlacementDimensions(layer,assets);
    if(!dimensions)return null;
    const {x,y,scale,stretch,rotation}=layer,{width,height}=dimensions;
    return {x,y,scale,stretch,rotation,width,height};
  };
  const {action}=operation??{};
  let edit;
  if(action==='updateLayer'){
    const {layerId,patch}=operation;
    const layer=layers.find(item=>item.id===layerId);
    if(!layer||!['shape','image'].includes(layer.kind))return null;
    edit={action,layerId,next:placement({...layer,...patch}),properties:Object.keys(patch)};
  }else if(action==='layoutLayers')edit={action,transforms:operation.transforms};
  else return null;
  return planImageLayoutDamage({edit,layers:layers.map(layer=>({id:layer.id,kind:layer.kind,
    parented:Boolean(layer.parentId),clipped:Boolean(layer.clipped),warped:Boolean(layer.warp),
    styled:Object.values(layer.styles??{}).some(effect=>effect.enabled),
    placement:['shape','image'].includes(layer.kind)?placement(layer):null}))});
}
function layoutLayers(layers,{targets,roots,masks}){
  const layer=index=>layers[index];
  return {targets:targets.map(layer),roots:roots.map(layer),masks:masks.map(layer)};
}
export function imageLayoutTargets(layers,ids){
  return layoutLayers(layers,drawingLayerPlan('layout',layers,ids));
}
export function rootLayoutBounds(layers,root,boundsFor){
  const items=root.kind==='group'?layerTreeOrder(layers,root.id):[root];
  const bounded=items.filter(layer=>layer.kind!=='gradient'||layer.gradient.clip).map(boundsFor).filter(Boolean);
  // A full-canvas gradient follows its group without forcing the group's
  // transform pivot and alignment bounds to the center of the document.
  return unionImageBounds(bounded.length?bounded:items.map(boundsFor).filter(Boolean));
}
export const alignImageBounds=planImageAlignment;
