// A cursor selection stays on the common editing grid. Retain the original
// raster alongside this specific selection so a new mask can restore its
// native samples. Identical 4K coverage hashes need not mean identical 8K
// pixels. Nothing extra is serialized into clips or history.
import {documentClip,editingSide} from './image-document-size.mjs';
import {placedImageBounds} from './image-layout.mjs';
import {uvShapePayload} from './uv-selection-region.mjs';

const sources=new WeakMap();
const same=(a,b)=>a.every((v,i)=>v===b[i]);

function sourceRaster(layer,source,assets){
  if(source==='mask'){
    // A disabled mask or hidden layer is still an editable selection source.
    // Refinements and transforms need the compositor's actual coverage.
    if(!layer?.maskRaster||layer.maskTransform||layer.maskGradient||layer.maskStrokes?.length||
       layer.maskWarpSteps?.length||layer.maskFeather||(layer.maskDensity??1)!==1)return;
    return {...layer.maskRaster,base:layer.maskBase??1};
  }
  if(source!=='alpha'||layer?.kind!=='image'||layer.embedded||layer.warp||layer.rotation!==0||
     layer.stretch.some(v=>v<=0)||layer.blendIf||layer.writeChannel||
     Object.values(layer.styles??{}).some(effect=>effect?.enabled))return;
  return {asset:layer.asset,channel:'alpha',rect:placedImageBounds(layer,assets),base:0};
}

export function rememberSelectionAlpha(region,request,board,assets){
  if(!region?.outline||!region.coverage||request.operation!=='replace'||!board)return;
  const highDepth=board.bitDepth===16;
  if(!highDepth&&Math.max(board.width,board.height)<=editingSide)return;
  const layer=board.layers.find(l=>l.id===request.layerId);
  const raster=sourceRaster(layer,request.source,assets),source=raster&&assets[raster.asset];
  if(!source)return;
  const {width,height}=source,{rect}=raster,frame=documentClip(board);
  // Outside samples must not reappear after moving the resulting mask.
  if(!rect||rect[0]<frame[0]||rect[1]<frame[1]||rect[2]>frame[2]||rect[3]>frame[3]||
     rect.some(v=>!Number.isFinite(v)||Math.abs(v)>32)||rect[2]<=rect[0]||rect[3]<=rect[1])return;
  // A standard byte selection retains all samples unless downscaled.
  if(!highDepth&&width<=(rect[2]-rect[0])*editingSide&&height<=(rect[3]-rect[1])*editingSide)return;
  sources.set(region.outline,{...raster,width,height,rect:rect.slice(),frame,coverage:region.coverage});
}

function original(region){
  const ref=sources.get(region?.outline);
  if(ref&&!region.feather&&ref.coverage===region.coverage)return ref;
}

// Inverting only complements the existing values. All other refinements,
// transforms and resampling produce an unrelated outline and use coverage.
export function rememberInverseSelection(region,previous){
  const ref=original(previous);
  if(ref&&region?.outline&&region.coverage){
    sources.set(region.outline,{...ref,coverage:region.coverage,base:1-ref.base,inverted:!ref.inverted});
  }
}

export function selectionMask(region,reveal,board,assets){
  const ref=original(region),image=ref&&assets[ref.asset];
  if(image&&image.width===ref.width&&image.height===ref.height&&same(ref.frame,documentClip(board))){
    const maskRaster={asset:ref.asset,rect:ref.rect.slice(),...(ref.channel&&{channel:ref.channel})};
    if(!!ref.inverted!==!reveal)maskRaster.inverted=true;
    return {action:'updateLayer',patch:{maskEnabled:true,maskBase:reveal?ref.base:1-ref.base,maskRaster}};
  }
  return {action:'createMask',reveal,...(region&&{rect:region.rect,...uvShapePayload(region)})};
}
