// A cursor selection stays on the common editing grid. When a new mask
// could use the original alpha directly, keep its immutable source beside
// the *specific* selection result. Identical 4K coverage hashes do not imply
// identical 8K pixels. Nothing extra is serialized into clips or history.
import {documentClip,editingSide} from './image-document-size.mjs';
import {placedImageBounds} from './image-layout.mjs';
import {uvShapePayload} from './uv-selection-region.mjs';

const sources=new WeakMap();
const same=(a,b)=>a.every((v,i)=>v===b[i]);

export function rememberSelectionAlpha(region,request,board,assets){
  if(!region?.outline||!region.coverage||request.operation!=='replace'||request.source!=='alpha'||
    !board||Math.max(board.width,board.height)<=editingSide)return;
  const layer=board.layers.find(l=>l.id===request.layerId);
  // A raster backing can represent a positive, axis-aligned rectangle.
  // Never substitute the asset for a rendered effect or a warped image.
  if(layer?.kind!=='image'||layer.embedded||layer.warp||layer.rotation!==0||
     layer.stretch.some(v=>v<=0)||layer.blendIf||layer.writeChannel||
     Object.values(layer.styles??{}).some(effect=>effect?.enabled))return;
  const source=assets[layer.asset];
  if(!source)return;
  const {width,height}=source,rect=placedImageBounds(layer,assets),frame=documentClip(board);
  // Outside samples must not reappear after moving the resulting mask.
  if(!rect||rect[0]<frame[0]||rect[1]<frame[1]||rect[2]>frame[2]||rect[3]>frame[3]||
     rect.some(v=>!Number.isFinite(v)||Math.abs(v)>32)||rect[2]<=rect[0]||rect[3]<=rect[1])return;
  // Keep the regular selection when the original contains no finer data.
  if(width<=(rect[2]-rect[0])*editingSide&&height<=(rect[3]-rect[1])*editingSide)return;
  // snapshot() preserves the immutable outline object, while a refine,
  // transform or resample creates another. Save the placement now, not
  // when the user eventually chooses the destination layer.
  sources.set(region.outline,{asset:layer.asset,width,height,rect,frame,coverage:region.coverage});
}

export function selectionMask(region,reveal,board,assets){
  const ref=sources.get(region?.outline),image=ref&&assets[ref.asset];
  if(image&&image.width===ref.width&&image.height===ref.height&&ref.coverage===region.coverage&&
     !region.feather&&same(ref.frame,documentClip(board))){
    const maskRaster={asset:ref.asset,rect:ref.rect.slice(),channel:'alpha',...(!reveal&&{inverted:true})};
    return {action:'updateLayer',patch:{maskEnabled:true,maskBase:reveal?0:1,maskRaster}};
  }
  return {action:'createMask',reveal,...(region&&{rect:region.rect,...uvShapePayload(region)})};
}
