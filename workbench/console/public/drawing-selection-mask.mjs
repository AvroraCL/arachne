// A cursor selection stays on the common editing grid. Retain the original
// raster alongside this specific selection so a new mask can restore its
// native samples. Identical 4K coverage hashes need not mean identical 8K
// pixels. Nothing extra is serialized into clips or history.
import {documentClip,editingSide} from './image-document-size.mjs';
import {placedImageBounds} from './image-layout.mjs';
import {imagePlacement} from './image-warp.mjs';
import {mapLayoutClip} from './uv-selection-geometry.mjs';
import {uvShapePayload} from './uv-selection-region.mjs';

const sources=new WeakMap();
const same=(a,b)=>a.every((v,i)=>v===b[i]);

function sourceRaster(layer,source,assets){
  if(source==='mask'){
    // A disabled mask or hidden layer is still an editable selection source.
    // Only affine placement can be replayed without baking a new raster.
    if(!layer?.maskRaster||layer.maskGradient||layer.maskStrokes?.length||
       layer.maskWarpSteps?.length||layer.maskFeather||(layer.maskDensity??1)!==1)return;
    return {...layer.maskRaster,base:layer.maskBase??1,transform:layer.maskTransform?.slice()};
  }
  if(source!=='alpha'||layer?.kind!=='image'||layer.embedded||layer.warp||
     layer.blendIf||layer.writeChannel||
     Object.values(layer.styles??{}).some(effect=>effect?.enabled))return;
  const raster={asset:layer.asset,channel:'alpha',base:0};
  if(layer.rotation===0&&layer.stretch.every(v=>v>0))
    return {...raster,rect:placedImageBounds(layer,assets)};
  // Keep local texels instead of stretching the raster into its rotated
  // bounding box. Placement and mask editing use the same Rust affine basis.
  const pose=imagePlacement(layer,assets);
  if(pose)return {...raster,rect:[0,0,1,1],transform:pose.matrix};
}

function sourceReference(request,board,assets){
  const highDepth=board.bitDepth===16;
  if(!highDepth&&Math.max(board.width,board.height)<=editingSide)return;
  const layer=request.nativeMask?{...request.nativeMask,maskBase:0}:board.layers.find(l=>l.id===request.layerId);
  const raster=sourceRaster(layer,request.source,assets),source=raster&&assets[raster.asset];
  if(!source)return;
  const {width,height}=source,{rect,transform}=raster,frame=documentClip(board);
  if(!rect||rect.some(v=>!Number.isFinite(v)||Math.abs(v)>32)||rect[2]<=rect[0]||rect[3]<=rect[1])return;
  const [a,b,c,d]=transform??[1,0,0,1];
  if(transform&&(transform.some(v=>!Number.isFinite(v)||Math.abs(v)>editingSide)||Math.abs(a*d-b*c)<=1e-12))return;
  const [x0,y0,x1,y1]=transform?mapLayoutClip(rect,transform):rect;
  // Outside samples must not reappear after moving the resulting mask.
  const epsilon=Number.EPSILON*8;
  if(x1<=frame[0]||y1<=frame[1]||x0>=frame[2]||y0>=frame[3])return;
  const clipped=x0<frame[0]-epsilon||y0<frame[1]-epsilon||x1>frame[2]+epsilon||y1>frame[3]+epsilon;
  // A rotated or mirrored grid may land between canvas pixels even if
  // the source itself is smaller than the 4K selection grid.
  if(!highDepth&&!transform&&!clipped&&width<=(rect[2]-rect[0])*editingSide&&height<=(rect[3]-rect[1])*editingSide)return;
  // A layer initially contained in the frame can acquire transparent
  // overhangs while nudging. Its original silhouette remains safe to move.
  return {...raster,width,height,highDepth,clipped,moved:!!request.nativeMask,rect:rect.slice(),frame};
}

function maskPatch(ref,reveal){
  const maskRaster={asset:ref.asset,rect:ref.rect.slice(),...(ref.channel&&{channel:ref.channel})};
  if(!!ref.inverted!==!reveal)maskRaster.inverted=true;
  return {maskEnabled:true,maskBase:reveal?ref.base:1-ref.base,maskRaster,
    ...(ref.transform&&{maskTransform:ref.transform.slice()})};
}

// Keep a short description, never a sequence of resampled mask assets.
// An invert applies to the result of its step, not just that step's input.
function stackWithInversion(stack,invert){
  if(!invert)return stack;
  const last=stack.at(-1);
  return [...stack.slice(0,-1),{...last,invert:!last.invert}];
}

function boardStack(ref,board,{snapshot=false}={}){
  const wide=board&&Math.max(board.width,board.height)>editingSide;
  const side=wide?editingSide*2:editingSide;
  if(!ref||!board||!same(ref.frame,documentClip(board))||!ref.frame.every(v=>Number.isInteger(v*side))||
    ![board.width,board.height].every((n,i)=>n===(ref.frame[i+2]-ref.frame[i])*side)||
    !wide&&(!snapshot||!ref.highDepth||board.bitDepth!==16))return;
  return ref.stack?stackWithInversion(ref.stack,ref.inverted):
    [{operation:'replace',invert:false,mask:maskPatch(ref,true)}];
}

export function nativeSelectionStack(previous,request,board,assets){
  if(!['add','subtract','intersect'].includes(request.operation)||
    !['alpha','mask'].includes(request.source))return;
  const stack=boardStack(original(previous),board);
  if(!stack)return;
  const next=sourceReference(request,board,assets);
  if(next)return [...stack,{operation:request.operation,invert:false,mask:maskPatch(next,true)}];
}

// Saving a named selection freezes its raw coverage once, not a list of
// layer IDs. Keep feather editable and apply it only on the final mask.
export function savedSelectionStack(region,board){
  return boardStack(original(region,true),board,{snapshot:true});
}

export function savedSelectionMask(saved,board,assets){
  const snapshot=saved?.outline?.nativeMask;
  if(snapshot===undefined)return;
  const {asset,frame,coverage}=snapshot??{};
  const entry=typeof asset==='string'&&/^[a-f0-9]{64}$/.test(asset)&&assets?.[asset];
  if(!entry||entry.id!==asset||entry.sha256!==asset||!saved.coverage||coverage!==saved.coverage)
    throw Error('找不到已存选区的原精度蒙版');
  if(!Array.isArray(frame)||frame.length!==4||!same(frame,documentClip(board))||
    entry.width!==board.width||entry.height!==board.height)
    throw Error('画布尺寸或位置已改变，请先恢复原画布再载入选区');
  return {maskRaster:{asset,channel:'gray',rect:frame.slice()}};
}

export function rememberSelectionAlpha(region,request,board,assets){
  if(!region?.outline||!region.coverage||!board)return;
  const ref=request.nativeStack?{stack:request.nativeStack,frame:documentClip(board),base:0}:
    request.operation==='replace'?sourceReference(request,board,assets):null;
  if(ref)sources.set(region.outline,{...ref,coverage:region.coverage,nativeSize:region.nativeSize,nativeOrigin:region.nativeOrigin});
}

function original(region,forMask=false){
  const ref=sources.get(region?.outline);
  if(!ref||ref.coverage!==region.coverage)return;
  if(!region.feather||forMask&&(ref.nativeSize||ref.direct?.nativeSize||ref.highDepth))return ref;
}

// A recovered hairline can be narrower than one editing cell. Report the
// measured 8K footprint only while canvas pixels match those samples 1:1.
export function nativeSelectionSize(region,{canvasRect,canvasSize}){
  const ref=original(region);
  if(!ref?.nativeSize||!canvasRect||!canvasSize||!same(ref.frame,canvasRect))return;
  const side=editingSide*2;
  if(canvasRect.every(v=>Number.isInteger(v*side))&&
    canvasSize.every((v,i)=>v===(canvasRect[i+2]-canvasRect[i])*side))return ref.nativeSize;
}

// Use measured bounds for edge clamping. A first pixel in column 1 can
// still travel left by 1, although the 4K proxy already touches column 0.
export function nativeSelectionBounds(region,state){
  const size=nativeSelectionSize(region,state);
  const origin=size&&original(region).nativeOrigin;
  if(origin)return [...origin,origin[0]+size[0],origin[1]+size[1]].map(v=>v/(editingSide*2));
}
export function nativeSelectionDelta(region,state,dx,dy){
  if(!nativeSelectionSize(region,state))return;
  const ref=original(region);
  if(ref.direct)return;
  const side=editingSide*2;
  return [dx,dy].map(v=>Math.sign(v)*Math.round(Math.abs(v)*side)/side);
}

export function nativeSelectionMove(region,state,[dx,dy]){
  const delta=nativeSelectionDelta(region,state,dx,dy);
  if(!delta)return;
  const ref=original(region);
  if(ref.stack||ref.base!==0||(ref.clipped&&!ref.moved)){
    // Record one cumulative offset on the current result. Cropping the
    // source before replay prevents accidentally revealing hidden pixels.
    const stack=ref.stack??[{operation:'replace',invert:false,mask:maskPatch(ref,true)}];
    const last=stack.at(-1);
    const offset=delta.map((v,i)=>(last.offset?.[i]??0)+Math.round(v*editingSide*2));
    return {source:'mask',operation:'replace',layerId:'nativeSelection',
      nativeStack:[...stack.slice(0,-1),{...last,offset}]};
  }
  const {asset,channel,inverted,rect,transform}=ref;
  const maskRaster={asset,rect:rect.slice(),...(channel&&{channel}),...(inverted&&{inverted})};
  const nativeMask={maskRaster};
  if(transform)nativeMask.maskTransform=transform.map((v,i)=>i<4?v:v+delta[i-4]);
  else maskRaster.rect=rect.map((v,i)=>v+delta[i%2]);
  return {source:'mask',operation:'replace',layerId:'nativeSelection',nativeMask};
}

// For an interior selection the inverse boundary is exactly the same
// runs plus the board edges. The hit-test kernel uses even-odd crossings.
// Leave touching edges and non-integral proxy frames to the compositor.
function invertedPath(region,previous,frame){
  const {path,size}=previous.outline;
  if(!path||size!==region.outline.size||!same(frame,region.rect))return;
  const bounds=frame.map(v=>v*size);
  if(!bounds.every(Number.isInteger))return;
  const [l,t,r,b]=bounds;
  const [x,y,u,v]=previous.rect.map(n=>n*size);
  if(x<l+1||y<t+1||u>r-1||v>b-1)return;
  return `M${l} ${t}H${r}M${l} ${b}H${r}M${l} ${t}V${b}M${r} ${t}V${b}`+path;
}

// Retain one immutable source snapshot. Two inversions restore it only if
// the actual coverage matches, never after a resize or other refinement.
export function rememberInverseSelection(region,previous,canvasRect){
  const ref=original(previous);
  if(!ref||!region?.outline||!region.coverage||canvasRect&&!same(ref.frame,canvasRect))return;
  if(ref.direct){
    if(region.coverage!==ref.direct.coverage)return;
    region.outline={...ref.directOutline};
    sources.set(region.outline,ref.direct);
    return;
  }
  const inverse={...ref,nativeSize:undefined,coverage:region.coverage,base:1-ref.base,inverted:!ref.inverted};
  if(ref.nativeSize){
    inverse.direct=ref;
    inverse.directOutline={...previous.outline};
    const path=invertedPath(region,previous,ref.frame);
    if(path)region.outline={...region.outline,path};
  }
  sources.set(region.outline,inverse);
}

export function selectionMask(region,reveal,board,assets){
  // Keep the pristine native bitmap. Its ordinary editable mask-feather
  // parameter runs once at output density, after compositing or cropping.
  const ref=original(region,true);
  const feather=region?.feather?{maskFeather:region.feather}:{};
  if(ref&&same(ref.frame,documentClip(board))){
    if(ref.stack){
      const nativeStack=stackWithInversion(ref.stack,!!ref.inverted!==!reveal);
      return {action:'captureClippedMask',nativeStack,patch:{...nativeStack[0].mask,...feather}};
    }
    const image=assets[ref.asset];
    if(image&&image.width===ref.width&&image.height===ref.height)
      return {action:ref.clipped?'captureClippedMask':'updateLayer',patch:{...maskPatch(ref,reveal),...feather}};
  }
  return {action:'createMask',reveal,...(region&&{rect:region.rect,...uvShapePayload(region)})};
}
