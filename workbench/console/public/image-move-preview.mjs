// Prepare the moving layer and the exposed background once per selection.
// The saved canvas supplies the background outside the original layer bounds.
import {createTransformGPU} from './image-transform-gpu.mjs';
import {imagePlacement,imagePlacementDimensions} from './image-warp.mjs';
import {placedImageBounds} from './image-layout.mjs';
import {brushGridScale,documentFrame,editingSide} from './image-document-size.mjs';
import {workingColorCurve} from './image-display-rgb.mjs';
import {hasImageStyle} from './image-text-style.mjs';
import {imagePlacementGeometry,mapImageSpaceGeometry,mapLayoutPoints,warpPreviewTriangles,createMoveFramePlan,planImageMoveSource,summarizeMoveStrokes} from './uv-selection-geometry.mjs';
import {blendMoveStack,blendOverlayBand,moveHasPaintedPixels,moveKernelReady,movePaintedBounds,prepareMoveKernel} from './image-move-kernel.mjs';

const overlaps=(a,b)=>a[0]<b[2]&&b[0]<a[2]&&a[1]<b[3]&&b[1]<a[3];

// Document-space integer boxes, with exclusive right and bottom edges.
function intersection(a,b){
  if(!a||!b||!overlaps(a,b))return null;
  return [Math.max(a[0],b[0]),Math.max(a[1],b[1]),Math.min(a[2],b[2]),Math.min(a[3],b[3])];
}
function outside(box,cut){
  const inner=intersection(box,cut);
  if(!inner)return [box];
  const [l,t,r,b]=box,[x,y,end,bottom]=inner;
  const strips=[];
  if(t<y)strips.push([l,t,r,y]);
  if(bottom<b)strips.push([l,bottom,r,b]);
  if(l<x)strips.push([l,y,x,bottom]);
  if(end<r)strips.push([end,y,r,bottom]);
  return strips;
}

// Find one solid interior from the actual RGBA samples. Feathered edges,
// holes and multicolored artwork remain in the exact redraw.
function solidInterior(sprite){
  const {width,height,data}=sprite;
  const words=new Uint32Array(data.buffer,data.byteOffset,width*height);
  const midX=width>>>1,midY=height>>>1,row=midY*width,color=words[row+midX];
  let left=midX,right=midX+1,top=midY,bottom=midY+1;
  while(left>0&&words[row+left-1]===color)left--;
  while(right<width&&words[row+right]===color)right++;
  if(right-left<2)return null;
  function solidRow(y){
    for(let i=y*width+left,end=y*width+right;i<end;i++)if(words[i]!==color)return false;
    return true;
  }
  while(top>0&&solidRow(top-1))top--;
  while(bottom<height&&solidRow(bottom))bottom++;
  return [left,top,right,bottom];
}

function positionSurface(surface,image,x,y){
  surface.style.width=100*surface.width/image.width+'%';
  surface.style.height=100*surface.height/image.height+'%';
  surface.style.transform='translate3d('+100*x/surface.width+'%,'+100*y/surface.height+'%,0)';
}

// The stationary surface includes the entire peer, including transparent holes.
function createPeerSurface(ctx,image,[l,t,r,b],ox,oy,isolated){
  const canvas=ctx.canvas.ownerDocument.createElement('canvas');
  const width=r-l,height=b-t;
  canvas.width=width;canvas.height=height;
  const target=canvas.getContext('2d',{colorSpace:ctx.getContextAttributes().colorSpace,willReadFrequently:true});
  const saved=isolated?new ImageData(new Uint8ClampedArray(isolated.buffer,isolated.byteOffset,isolated.byteLength),
    width,height,{colorSpace:image.colorSpace}):target.createImageData(width,height,{colorSpace:image.colorSpace});
  if(!isolated)for(let row=0;row<height;row++){
    const start=4*((t-oy+row)*image.width+l-ox);
    saved.data.set(image.data.subarray(start,start+4*width),4*row*width);
  }
  target.putImageData(saved,0,0);
  positionSurface(canvas,image,l-ox,t-oy);
  return {canvas,target,saved,left:l,top:t,x:l-ox,y:t-oy};
}
function updatePeerSurface(pair,part,x,y,mix,front,transfer,backdrop){
  const {saved,target,left,top}=pair;
  if(pair.mix)for(const [l,t,r,b] of outside(pair.mix,mix))
    target.putImageData(saved,0,0,l-left,t-top,r-l,b-t);
  const interior=part.solidInterior;
  const solid=interior&&intersection(mix,[x+interior[0],y+interior[1],x+interior[2],y+interior[3]]);
  if(mix)for(const [l,t,r,b] of outside(mix,intersection(pair.solid,solid))){
    const w=r-l,h=b-t;
    const patch=pair.patch?.width===w&&pair.patch.height===h?pair.patch:
      (pair.patch=target.createImageData(w,h,{colorSpace:saved.colorSpace}));
    blendMoveStack(part.sprite,patch,x,y,l,t,front,null,transfer,{...backdrop,checkOpaque:false});
    target.putImageData(patch,l-left,t-top);
  }
  pair.mix=mix;pair.solid=solid;
}

function excludeOverlap(surface,x,y,mix){
  if(!mix)return '';
  const l=100*(mix[0]-x)/surface.width+'%',r=100*(mix[2]-x)/surface.width+'%';
  const t=100*(mix[1]-y)/surface.height+'%',b=100*(mix[3]-y)/surface.height+'%';
  return `polygon(evenodd,0 0,100% 0,100% 100%,0 100%,0 0,${l} ${t},${l} ${b},${r} ${b},${r} ${t},${l} ${t},0 0)`;
}

// Read RGBA bytes where they already live; no canvas readback or WASM copy.
// Transparent samples carry no color. A mixed color with soft alpha needs
// the working-space compositor, so the scan can stop as soon as both occur.
function inkProfile(bytes,stride,left,top,right,bottom){
  let rgb=null,binary=true;
  for(let y=top;y<bottom;y++){
    const end=4*(y*stride+right);
    for(let i=4*(y*stride+left);i<end;i+=4){
      const alpha=bytes[i+3];
      if(!alpha)continue;
      if(alpha!==255)binary=false;
      const color=bytes[i]<<16|bytes[i+1]<<8|bytes[i+2];
      if(rgb===null)rgb=color;
      else if(rgb!==color)rgb=-1;
      if(rgb===-1&&!binary)return {rgb,binary};
    }
  }
  return {rgb,binary};
}

const layerFootprints=new WeakMap(),blockSpans=new Map();
function blockSpan(block){
  if(block.bindings?.length||block.inverted)return null;
  const key=block.strokeBlock,cached=blockSpans.get(key);
  if(cached&&cached.count===block.count)return cached.span;
  const span=summarizeMoveStrokes(block);
  // Old blocks survive revision changes, even though document objects don't.
  // Bound both the number and size of encoded strings retained across edits.
  if(key.length<=65536){
    if(blockSpans.size>=32)blockSpans.delete(blockSpans.keys().next().value);
    blockSpans.set(key,{count:block.count,span});
  }
  return span;
}

function rectStrokeBounds(strokes){
  if(layerFootprints.has(strokes))return layerFootprints.get(strokes);
  const result=summarizeFootprint(strokes);
  layerFootprints.set(strokes,result);
  return result;
}
function summarizeFootprint(strokes){
  if(strokes.some(s=>!s.rect&&!s.transformUV&&!s.strokeBlock))return null;
  const bounds=[];
  let dx=0,dy=0,moved=false;
  for(let start=0;start<strokes.length;){
    let end=start+1;
    const block=strokes[start].strokeBlock;
    if(!block)while(end<strokes.length&&!strokes[end].strokeBlock)end++;
    const span=block?blockSpan(strokes[start]):summarizeMoveStrokes(strokes.slice(start,end));
    if(!span?.rects||moved&&span.rects.length)return null;
    for(const rect of span.rects)bounds.push(rect);
    dx+=span.offset[0];dy+=span.offset[1];moved||=span.moved;
    start=end;
  }
  return moved?bounds.map(([l,t,r,b])=>[l+dx,t+dy,r+dx,b+dy]):bounds;
}

export function moveSource(image,ids,assets){
  const {width,height,colorSpace}=image;
  const selected=ids.length===1&&image.layers.find(layer=>layer.id===ids[0]);
  const placement=selected&&['image','shape'].includes(selected.kind)&&imagePlacement(selected,assets);
  const plan=planImageMoveSource({width,height,colorSpace,frame:documentFrame(image),ids,
    layers:image.layers.map(layer=>{
      const shown=Boolean(layer.visible&&layer.opacity),strokes=layer.strokes??[];
      const strokeBounds=shown&&layer.kind==='pixel'&&!layer.raster?rectStrokeBounds(strokes):null;
      // A solid color overlay is already baked into the isolated ink and
      // preserves its exact alpha footprint. Shadows and outlines can extend it.
      const styled=layer===selected&&layer.kind==='image'
        ?Object.entries(layer.styles??{}).some(([name,effect])=>name!=='overlay'&&effect.enabled)
        :hasImageStyle(layer);
      return {id:layer.id,kind:layer.kind,blend:layer.blend,shown,locked:Boolean(layer.locked),
        parented:Boolean(layer.parentId),clipped:Boolean(layer.clipped),adjustedBlend:Boolean(layer.blendIf||layer.edgeDecontaminate),
        detachedMask:Boolean(layer.maskEnabled&&layer.maskLinked===false),styled,
        warped:Boolean(layer.warp&&(layer!==selected||layer.warp.mode==='smooth')||(ids.includes(layer.id)&&layer.kind==='pixel'&&!strokeBounds&&
          strokes.some(s=>s.transformUV||s.strokeBlock&&blockSpan(s)?.moved!==false))),softGradient:Boolean(layer.gradient?.feather),embedded:Boolean(layer.embedded),
        raster:Boolean(layer.raster),invert:layer.adjustment?.type==='invert',
        bounds:shown?placedImageBounds(layer,assets):null,strokeBounds};
    })});
  if(!plan)return;
  const {front,...layout}=plan;
  // Only the moving ink and recomposited foreground use the drag shader's
  // transfer curve. Its backdrop was already composed by the Rust renderer.
  // A mixed stack needs the regular renderer's per-layer transfer functions.
  const operands=new Set([...ids,...front.map(item=>item.id)]);
  const encoded=colorSpace==='srgb'&&image.layers.some(l=>operands.has(l.id)&&l.blendSpace==='srgb');
  if(encoded&&image.layers.some(l=>operands.has(l.id)&&l.blendSpace!=='srgb'))return;
  const transferSpace=encoded?'linear':colorSpace;
  const placed=placement&&!selected.maskEnabled?{
    matrix:placement.matrix,size:imagePlacementDimensions(selected,assets),scale:selected.scale
  }:null;
  return {...layout,transferSpace,placement:placement?.parameters,placed,warp:selected?.warp,
    pixels:selected?.kind==='pixel'&&!selected.maskEnabled,ids:new Set(ids),front:new Map(front.map(layer=>[layer.id,layer]))};
}

export function isMoveSelection(source,tr){
  return source&&tr&&tr.scale===1&&!tr.angle&&tr.layerIds.length===source.ids.size&&tr.layerIds.every(id=>source.ids.has(id));
}

// Positions on both sides of the transform stay in document UV space.
function quadVertices(bounds,target){
  const [l,t,r,b]=bounds.map(n=>n/editingSide);
  const source=[[l,t],[r,t],[r,b],[l,b]];
  const dest=typeof target==='function'?target(source):Array.isArray(target)?
    source.map(([x,y])=>[x+target[0],y+target[1]]):mapLayoutPoints(source,target);
  const vertices=new Float32Array(30);
  let i=0;
  for(const j of [0,1,2,0,2,3]){
    vertices.set(dest[j],i);vertices.set(source[j],i+2);vertices[i+4]=1;i+=5;
  }
  return vertices;
}
function boundsOf(vertices){
  let l=Infinity,t=Infinity,r=-Infinity,b=-Infinity;
  for(let i=0;i<vertices.length;i+=5){
    const x=vertices[i]*editingSide,y=vertices[i+1]*editingSide;
    l=Math.min(l,x);t=Math.min(t,y);r=Math.max(r,x);b=Math.max(b,y);
  }
  return [Math.floor(l),Math.floor(t),Math.ceil(r),Math.ceil(b)];
}
function isWarpPreview(operation){
  return operation?.action==='updateLayer'&&operation.patch&&Object.keys(operation.patch).length===1&&
    Object.hasOwn(operation.patch,'warp');
}

export function isTransformPreview(op){
  if(op?.action==='layoutLayers'||op?.action==='transform'||isWarpPreview(op))return true;
  const p=op?.action==='updateLayer'&&op.patch;
  return !!p&&Object.keys(p).length===4&&Array.isArray(p.stretch)&&
    [p.x,p.y,p.rotation,...p.stretch].every(Number.isFinite);
}

// The free-transform tool stores independent axis scales in the layer's
// local coordinates. A rectangular pixel selection can share this path if
// all ink is inside it. Partial cuts and copied/feathered masks need replay.
function freeVertices(source,bounds,op){
  if(op.action==='updateLayer'&&source.placed){
    const {size,scale,matrix}=source.placed;
    const next=imagePlacementGeometry(size,{...op.patch,scale});
    return quadVertices(bounds,points=>mapImageSpaceGeometry(points,matrix,next.matrix));
  }
  const tr=op.transform;
  if(!source.pixels||!tr?.rect||!tr.offset||!tr.scale||tr.copy||tr.feather||tr.coverage||tr.polygon||tr.regions)return;
  const [l,t,r,b]=tr.rect;
  if(bounds[0]<l*editingSide||bounds[1]<t*editingSide||bounds[2]>r*editingSide||bounds[3]>b*editingSide)return;
  const pivot=[(l+r)/2,(t+b)/2];
  return quadVertices(bounds,points=>{
    const scaled=points.map(p=>p.map((v,i)=>pivot[i]+(v-pivot[i])*tr.scale[i]));
    return mapLayoutPoints(scaled,{pivot,scale:1,offset:tr.offset,angle:tr.angle});
  });
}

// Display scale is per native pixel. The preview texture is per editing pixel.
function transformDensity(state){
  return (state.displayScale??1)*(globalThis.devicePixelRatio||1)/brushGridScale(state.imageGeometry);
}

export function createMovePreview(onReady,onLoss){
  let cache=null,next=null,floating=null,gpu,warmup;
  function releaseGPU(){clearTimeout(warmup);warmup=null;gpu?.clear();}
  function hideFloating(){
    floating?.remove();floating=null;
  }
  function release(entry){
    if(!entry)return;
    if(cache===entry)releaseGPU();
    entry.controller?.abort();entry.plan.close();
  }
  function releasePreparation(){
    release(cache);release(next);
    cache=next=null;
  }
  function clear(){
    hideFloating();releasePreparation();
  }
  function prepare(state,upcoming=false){
    const source=state?.moveSource;
    // Selection owns the prepared inputs. The live frame owns the displayed
    // sprite until its replacement is drawn, even after the selection clears.
    if(!source){if(!upcoming)releasePreparation();return;}
    if(cache?.key===state.key&&cache.source===source)return cache.loaded;
    if(next?.key===state.key&&next.source===source){
      if(upcoming)return next.loaded;
      release(cache);
      cache=next;next=null;
      return cache.loaded;
    }
    if(upcoming){release(next);next=null;}
    else releasePreparation();
    const entry={key:state.key,source,plan:createMoveFramePlan(source),front:new Map(),parts:source.parts.map(part=>({source:part}))};
    function setFront(id,plane){entry.front.set(id,plane);entry.plan.ready(id);}
    // Only selected layers moved. The stationary foreground for the next
    // revision is the very same isolated ink in the same native window.
    if(upcoming)for(const layer of source.front.values()){
      const plane=cache?.front.get(layer.id);
      if(plane&&plane.window.join(',')===layer.window.join(','))setFront(layer.id,plane);
    }
    if(upcoming)next=entry;else cache=entry;
    if(!moveKernelReady())void prepareMoveKernel().then(()=>{if(entry===cache&&moveKernelReady())onReady();});
    const valid=()=>entry===cache||entry===next;
    if([...source.front.values()].every(layer=>layer.from_saved)&&source.parts.every(p=>p.separate))return;
    const controller=entry.controller=new AbortController();
    async function read(window,fields){
      const response=await fetch('/api/projects/'+state.id+'/paint/image-live',{method:'POST',signal:controller.signal,
        headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:state.revision,documentId:state.documentId,resolution:256,window,...fields})});
      if(!response.ok||response.headers.get('X-Paint-Revision')!==String(state.revision)||response.headers.get('X-Paint-Window')!==window.join(',')){
        await response.body?.cancel();return null;
      }
      const pixels=new Uint8Array(await response.arrayBuffer());
      return pixels.length===window[2]*(window[3]??window[2])*4?pixels:null;
    }
    async function readMoveTiles(){
      const response=await fetch('/api/projects/'+state.id+'/paint/image-live',{method:'POST',signal:controller.signal,
        headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:state.revision,documentId:state.documentId,moveTiles:source.moveTiles})});
      if(!response.ok||response.headers.get('X-Paint-Revision')!==String(state.revision)){
        await response.body?.cancel();return false;
      }
      const pixels=new Uint8Array(await response.arrayBuffer());
      const offsets=source.moveTileOffsets;
      if(pixels.length!==offsets.at(-1)[2]||!valid())return false;
      for(const [index,part] of entry.parts.entries()){
        const [start,middle,end]=offsets[index];
        part.back=pixels.subarray(start,middle);
        part.ink=pixels.subarray(middle,end);
      }
      return true;
    }
    // A layer over transparent pixels can be lifted directly from the saved canvas.
    // Only request an isolated copy when something is actually underneath it.
    async function load(){
      const prepared=source.moveTiles&&await readMoveTiles();
      if(!valid())return;
      for(const part of prepared?[]:entry.parts){
        const {id,window,bounds,separate,front}=part.source;
        if(separate)continue;
        const members=part.source.members;
        const hidden=source.interleaved?[...source.ids]:members;
        const back=await read(window,hidden?{movePlane:{ids:hidden,plane:'background'}}:
          {operation:{op:'image',documentId:state.documentId,action:'updateLayer',layerId:id,patch:{visible:false}}});
        if(!back||!valid())return;
        const [tx,ty,side]=window,canLift=!source.interleaved&&!front.some(layer=>overlaps(layer.bounds,bounds));
        if(canLift&&!moveKernelReady()){
          await prepareMoveKernel();
          if(!valid()||!moveKernelReady())return;
        }
        const clear=canLift&&!moveHasPaintedPixels(back,side,tx,ty,bounds);
        const ink=clear?null:await read(window,members?{movePlane:{ids:members,plane:'content'}}:{isolatedImageLayer:id});
        if(!valid()||!clear&&!ink)return;
        Object.assign(part,{back,ink});
      }
      if(entry===cache&&source.parts.some(p=>!p.separate))onReady();
      for(const layer of source.front.values()){
        if(entry.front.has(layer.id)||layer.from_saved)continue;
        const windowOnly=layer.window.length===4;
        let underlay;
        if(layer.blend==='overlay'){
          underlay=await read(layer.window,{movePlane:{ids:[...source.ids],plane:'underlay'},windowOnly});
          if(!underlay||!valid())return;
        }
        const ink=await read(layer.window,{isolatedImageLayer:layer.id,windowOnly});
        if(!valid())return;
        if(ink)setFront(layer.id,{ink,underlay,blend:layer.blend,window:layer.window});
      }
    }
    entry.loading=true;
    entry.loaded=load().catch(error=>{if(!controller.signal.aborted)console.warn('无法预备移动图层像素',error);}).finally(()=>{
      entry.loading=false;
      if(entry===cache)onReady();
    });
    return entry.loaded;
  }

  function preparePixels(state,ctx,image,base){
    if(!moveKernelReady()||!cache||cache.source!==state.moveSource||cache.key!==state.key)return false;
    if(cache.parts.some(part=>!part.source.separate&&!part.back))return false;
    const [ox,oy]=documentFrame(state.imageGeometry);
    for(const layer of cache.source.front.values()){
      if(!layer.from_saved||cache.front.has(layer.id))continue;
      const [x,y,width,height]=layer.window;
      const ink=new Uint8Array(width*height*4);
      for(let row=0;row<height;row++){
        const start=((y-oy+row)*image.width+x-ox)*4;
        ink.set(base.subarray(start,start+width*4),row*width*4);
      }
      cache.front.set(layer.id,{ink,blend:layer.blend,window:layer.window});
      cache.plan.ready(layer.id);
    }
    for(const [index,part] of cache.parts.entries()){
      if(part.sprite||part.painted===null)continue;
      const ink=part.ink??base,[ix,iy,stride]=part.ink?part.source.window:[ox,oy,image.width];
      part.painted=movePaintedBounds(ink,stride,ix,iy,part.source.bounds)??null;
      if(!part.painted)continue;
      part.uvBounds=part.painted.map(value=>value/editingSide);
      cache.plan.painted(index,part.painted);
      const [l,t,r,b]=part.painted;
      const sprite=ctx.createImageData(r-l,b-t,{colorSpace:image.colorSpace});
      for(let y=t;y<b;y++){
        const offset=((y-iy)*stride+l-ix)*4;
        sprite.data.set(ink.subarray(offset,offset+(r-l)*4),(y-t)*(r-l)*4);
      }
      part.sprite=sprite;
      part.isolated=cache.source.obstacles?.length===0;
      if(cache.source.ids.size===1&&cache.parts.length===1&&!part.isolated){
        const profile=inkProfile(sprite.data,sprite.width,0,0,sprite.width,sprite.height);
        part.binaryAlpha=profile.binary;
        const peer=cache.source.peerBounds;
        if(peer&&profile.rgb!==null&&profile.rgb>=0){
          const other=inkProfile(base,image.width,Math.max(0,peer[0]-ox),Math.max(0,peer[1]-oy),
            Math.min(image.width,peer[2]-ox),Math.min(image.height,peer[3]-oy));
          part.sameColor=other.rgb===profile.rgb;
          if(part.sameColor&&part.back){
            // The saved frame can hide a different color under opaque ink.
            const side=part.source.window[2];
            const back=inkProfile(part.back,side,0,0,side,side);
            part.sameColor=back.rgb===null||back.rgb===profile.rgb;
          }
        }
        if(peer&&part.source.separate&&!part.sameColor&&!part.binaryAlpha){
          const bounds=intersection(peer,[ox,oy,ox+image.width,oy+image.height]);
          // Bound the extra native surface and its saved bytes to 16 MiB each.
          if(bounds&&!overlaps(bounds,part.painted)&&(bounds[2]-bounds[0])*(bounds[3]-bounds[1])<=2048*2048){
            const front=part.source.front[0];
            const isolated=front?.from_saved&&image.data.buffer===base.buffer?cache.front.get(front.id)?.ink:null;
            part.pair=createPeerSurface(ctx,image,bounds,ox,oy,isolated);
            part.solidInterior=solidInterior(sprite);
          }
        }
      }
      if(cache.source.ids.size===1&&cache.parts.length===1){
        if(part.source.separate)displaySurface(part,ctx);
        if(ctx.canvas?.ownerDocument&&(part.back||state.warpMode)){
          // Compile and exercise the actual shader once while the pointer is
          // idle. Never overwrite an active drag or build a context for an
          // isolated bitmap translation.
          const entry=cache;
          warmup=setTimeout(()=>{
            warmup=null;
            if(cache!==entry||floating)return;
            const view=entry.plan.frame([0,0],[ox,oy,image.width,image.height])?.[0];
            if(!view?.visible)return;
            const front=view.front.map(id=>entry.front.get(id));
            gpu??=createTransformGPU(ctx.canvas.ownerDocument,onLoss);
            gpu.render({part,view,front,vertices:quadVertices(part.painted,[0,0]),space:entry.source.transferSpace??state.colorSpace,
              image,ox,oy,scale:transformDensity(state),moving:false});
          },0);
        }
      }
    }
    return true;
  }
  function displaySurface(part,ctx){
    if(!part.surface){
      const {width,height}=part.sprite;
      const surface=ctx.canvas.ownerDocument.createElement('canvas');
      surface.width=width;surface.height=height;
      surface.getContext('2d',{colorSpace:ctx.getContextAttributes().colorSpace,willReadFrequently:true}).putImageData(part.sprite,0,0);
      part.surface=surface;
    }
    return part.surface;
  }
  function draw(state,op,ctx,image,base,beforeDraw){
    const tr=op?.action==='layoutLayers'&&op.transforms.length===1&&op.transforms[0];
    const source=state.moveSource;
    // A one-pixel nudge on an 8K board is half a preview texel. Integer sprite
    // blits would snap it to zero or two. Use the existing affine sampler.
    const translate=isMoveSelection(source,tr)&&
      !(brushGridScale(state.imageGeometry)<1&&
        tr.offset.some(value=>!Number.isInteger(value*editingSide)));
    const warp=isWarpPreview(op);
    if(!moveKernelReady()||!source||!isTransformPreview(op))return;
    if(!translate){
      const id=tr?tr.layerIds.length===1&&tr.layerIds[0]:op.layerId;
      if(source.ids.size!==1||!source.ids.has(id)||(warp&&!source.placement))return;
    }
    prepare(state);
    if(!preparePixels(state,ctx,image,base))return;
    const [ox,oy]=documentFrame(state.imageGeometry);
    const viewport=[ox,oy,image.width,image.height];
    const primary=cache.parts[0];
    let vertices;
    if(!translate){
      if(!primary?.painted)return;
      vertices=warp?warpPreviewTriangles(source.placement,source.warp,op.patch.warp):
        tr?quadVertices(primary.painted,tr):freeVertices(source,primary.painted,op);
      if(!vertices)return;
    }
    const frame=translate?cache.plan.frame(tr.offset,viewport):cache.plan.transformed(boundsOf(vertices),viewport);
    if(!frame)return;
    const moving=frame.map(view=>{
      const part=cache.parts[view.part];
      return {...view,part,front:view.front.map(id=>cache.front.get(id))};
    });
    const single=cache.source.ids.size===1&&cache.parts.length===1&&moving.length===1;
    function uncover(){
      // Remove all selected items before drawing any of their destinations.
      for(const {part,original:[left,top,width,height]} of moving){
        if(!part.back)ctx.clearRect(left,top,width,height);
        else{
          const [tx,ty,side]=part.source.window;
          const background=part.background??=new ImageData(new Uint8ClampedArray(part.back.buffer,part.back.byteOffset,part.back.byteLength),side,side);
          ctx.putImageData(background,tx-ox,ty-oy,left+ox-tx,top+oy-ty,width,height);
        }
      }
    }
    function present(surface,view,x,y,pair){
      const canvas=ctx.canvas,continuing=floating?.firstChild===surface;
      beforeDraw(continuing);
      if(floating?.firstChild!==surface){
        hideFloating();
        if(!pair&&!op.copyIds)uncover();
        floating=canvas.ownerDocument.createElement('div');
        floating.className='document-move-plane';floating.setAttribute('aria-hidden','true');
        Object.assign(floating.style,{width:canvas.style.width,height:canvas.style.height,transform:canvas.style.transform});
        floating.append(surface);canvas.after(floating);
      }
      if(!surface.dataset.preview)positionSurface(surface,image,x-ox,y-oy);
      floating.classList.toggle('document-move-pair',Boolean(pair));
      if(!pair){
        surface.style.clipPath='';
        floating.children[1]?.remove();
      }else if(pair.canvas.parentElement!==floating)floating.append(pair.canvas);
      return [{original:view.original,destination:view.damage,empty:view.empty,floating:true,x:x-ox,y:y-oy,pair}];
    }
    if(op.copyIds){
      // A topmost normal sprite can ride over the unchanged canvas directly.
      // Interleaved and occluded copies need the authoritative stack compositor.
      if(!single||!translate||moving[0].front.length||!ctx.canvas?.ownerDocument)return;
      const view=moving[0],surface=displaySurface(view.part,ctx);
      return present(surface,view,...view.destination.slice(0,2));
    }
    if(single){
      const view=moving[0],{part,front,empty,visible}=view;
      // Keep direct transfers and the two-layer incremental shortcut. Only
      // composite the area occupied by the current transformed image.
      const composite=!empty&&!part.pair&&!part.sameColor&&(!part.binaryAlpha||front.length);
      if(visible&&(!translate||composite)&&ctx.canvas?.ownerDocument){
        gpu??=createTransformGPU(ctx.canvas.ownerDocument,onLoss);
        const [l,t,r,b]=visible;
        const mesh=vertices??quadVertices(part.painted,[(view.destination[0]-part.painted[0])/editingSide,
          (view.destination[1]-part.painted[1])/editingSide]);
        const scale=transformDensity(state);
        const surface=gpu.render({part,view,front,vertices:mesh,image,ox,oy,space:source.transferSpace??state.colorSpace,scale,moving:!!translate});
        if(surface){
          const regions=present(surface,view,l,t);
          const px=100/image.width,py=100/image.height;
          surface.style.width=(r-l)*px+'%';surface.style.height=(b-t)*py+'%';
          surface.style.transform='translate3d('+(l-ox)*100/(r-l)+'%,'+(t-oy)*100/(b-t)+'%,0)';
          // Replace the backdrop instead of blending its alpha twice.
          floating.classList.toggle('document-move-pair',!empty);
          floating.style.clipPath=empty?'':'inset('+[(t-oy)*py,100-(r-ox)*px,100-(b-oy)*py,(l-ox)*px].join('% ')+'%)';
          regions[0].gpu=true;
          return regions;
        }
      }
    }
    if(!translate)return;
    if(!single){beforeDraw();uncover();}
    const planes=moving.map(({part})=>{
      const bounds=part.painted;
      if(!part.back)return {bounds,clear:true};
      const [x,y,stride]=part.source.window;
      return {bytes:part.back,bounds,origin:[x,y],stride};
    });
    const backdrop={bytes:base,origin:[ox,oy],stride:image.width,planes,checkOpaque:single};
    const stack=cache.source.stack?.map(id=>{
      const item=moving.find(m=>m.part.source.id===id);
      if(item)return {bytes:item.part.sprite.data,bounds:item.destination,stride:item.part.sprite.width,blend:'normal',order:moving.indexOf(item)};
      const layer=cache.front.get(id);
      if(layer){
        const [x,y,width,height=width]=layer.window;
        return {bytes:layer.ink,bounds:[x,y,x+width,y+height],stride:width,blend:layer.blend};
      }
    }).filter(Boolean);
    for(const [order,{part,destination,visible,front,empty}] of moving.entries()){
      const [x,y]=destination;
      // Binary alpha selects exactly one color. Equal RGB in two normal layers
      // makes source-over independent of order and of the transfer curve.
      if(single&&part.pair){
        const mix=intersection(visible,cache.source.peerBounds);
        updatePeerSurface(part.pair,part,x,y,mix,front,workingColorCurve(source.transferSpace??state.colorSpace),backdrop);
        const surface=displaySurface(part,ctx);
        surface.style.clipPath=excludeOverlap(surface,x,y,mix);
        return present(surface,moving[order],x,y,part.pair);
      }
      if(empty||single&&(part.sameColor||part.binaryAlpha&&!front.length)){
        if(single)return present(displaySurface(part,ctx),moving[order],x,y);
        ctx.putImageData(part.sprite,x-ox,y-oy);continue;
      }
      if(!visible){
        if(single){beforeDraw();uncover();}
        continue;
      }
      const [left,top,right,bottom]=visible;
      const width=right-left,height=bottom-top;
      const patch=part.patch?.width===width&&part.patch.height===height?part.patch:
        (part.patch=ctx.createImageData(width,height,{colorSpace:image.colorSpace}));
      // Reuse saved pixels for stationary artwork. Inside a vacated area use
      // the backdrop with that item hidden, even when it belongs to a sibling.
      const overlays=front.filter(layer=>layer.underlay);
      // Higher selected sprites are drawn in their own pass.
      const layers=overlays.length?stack.filter(l=>l.order===undefined||l.order<=order):null;
      const transfer=workingColorCurve(source.transferSpace??state.colorSpace);
      const opaque=front.length===1&&layers?.length===2
        ?blendOverlayBand(part.sprite,patch,x,y,left,top,front[0],transfer,backdrop)
        :blendMoveStack(part.sprite,patch,x,y,left,top,front,layers,transfer,backdrop);
      // The exact Rust composite can cover an arbitrary background when every
      // output pixel is opaque. Translucent output needs replacement on canvas.
      if(opaque){
        const surface=part.compositeSurface??=ctx.canvas.ownerDocument.createElement('canvas');
        if(surface.width!==width)surface.width=width;
        if(surface.height!==height)surface.height=height;
        surface.getContext('2d',{colorSpace:ctx.getContextAttributes().colorSpace}).putImageData(patch,0,0);
        return present(surface,moving[order],left,top);
      }
      if(single){beforeDraw();uncover();}
      ctx.putImageData(patch,left-ox,top-oy);
      // A higher moving sprite must see the pixels of a lower one at the
      // destination, including any stationary layers between them.
      if(cache.source.interleaved)planes.push({bytes:patch.data,bounds:[left,top,right,bottom],stride:width});
    }
    return frame.map(({original,damage,empty})=>({original,destination:damage,empty}));
  }
  function readyForRepeat(source){
    return cache?.source===source&&cache.parts.every(p=>p.source.separate||p.back)&&
      cache.plan.readyForRepeat();
  }
  function singleBounds(key,id){
    if(cache?.key===key&&cache.source.ids.size===1&&cache.source.ids.has(id))return cache.parts[0]?.uvBounds;
  }
  function waitingForMovePixels(state,operation){
    const source=state.moveSource,tr=operation?.transforms?.length===1&&operation.transforms[0];
    if(!source?.moveTiles||cache?.source!==source||!cache.loading||!isMoveSelection(source,tr))return false;
    return cache.parts.some(part=>!part.source.separate&&!part.back)||cache.plan.waitingForFront(tr.offset);
  }
  // Only a translation between two clear areas can reuse the saved RGBA
  // verbatim. The sprite owns a separate copy, so overlapping moves are safe.
  function commitTranslation(source,region,offset,ctx,image){
    const part=cache?.parts[0];
    if(cache?.source!==source||cache.parts.length!==1||!part.source.separate||
       !region?.empty||region.pair||!region.floating||floating?.firstChild!==part.surface)return false;
    const [left,top,width,height]=region.original,[x,y]=region.destination;
    const {sprite}=part;
    if(width!==sprite.width||height!==sprite.height||x<0||y<0||x+width>image.width||y+height>image.height||
       offset[0]*editingSide!==x-left||offset[1]*editingSide!==y-top)return false;
    const stride=image.width*4,length=width*4;
    for(let row=0,start=top*stride+left*4;row<height;row++,start+=stride)
      image.data.fill(0,start,start+length);
    for(let row=0,start=y*stride+x*4;row<height;row++,start+=stride)
      image.data.set(sprite.data.subarray(row*length,(row+1)*length),start);
    // present() already uncovered the old area when the drag began.
    ctx.drawImage(part.surface,x,y);
    hideFloating();
    return true;
  }
  function flatten(ctx,region){
    if(!floating||!region?.floating||region.gpu)return;
    if(region.pair)ctx.clearRect(...region.original);
    ctx.drawImage(floating.firstChild,region.x,region.y);
    if(region.pair){
      const {canvas,x,y}=region.pair;
      ctx.clearRect(x,y,canvas.width,canvas.height);
      ctx.drawImage(canvas,x,y);
    }
    region.floating=false;hideFloating();
  }
  return {prepare,preparePixels,draw,clear,dispose:()=>{clear();gpu?.dispose();},hideFloating,flatten,commitTranslation,readyForRepeat,waitingForMovePixels,singleBounds};
}
