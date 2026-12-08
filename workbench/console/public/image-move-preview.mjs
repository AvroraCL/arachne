// Prepare the moving layer and the exposed background once per selection.
// The saved canvas supplies the background outside the original layer bounds.
import {placedImageBounds} from './image-layout.mjs';
import {documentFrame,editingSide} from './image-document-size.mjs';
import {workingColorCurve} from './image-display-rgb.mjs';
import {hasImageStyle} from './image-text-style.mjs';
import {createMoveFramePlan,planImageMoveSource} from './uv-selection-geometry.mjs';
import {blendMoveStack,blendOverlayBand,moveHasPaintedPixels,moveKernelReady,movePaintedBounds,prepareMoveKernel} from './image-move-kernel.mjs';

const overlaps=(a,b)=>a[0]<b[2]&&b[0]<a[2]&&a[1]<b[3]&&b[1]<a[3];

export function moveSource(image,ids,assets){
  const {width,height,colorSpace}=image;
  const plan=planImageMoveSource({width,height,colorSpace,frame:documentFrame(image),ids,
    layers:image.layers.map(layer=>{
      const shown=Boolean(layer.visible&&layer.opacity),strokes=layer.strokes??[];
      const strokeBounds=shown&&layer.kind==='pixel'&&!layer.raster&&
        strokes.every(stroke=>stroke.rect&&!stroke.feather)?strokes.map(stroke=>stroke.rect):null;
      return {id:layer.id,kind:layer.kind,blend:layer.blend,shown,locked:Boolean(layer.locked),
        parented:Boolean(layer.parentId),clipped:Boolean(layer.clipped),adjustedBlend:Boolean(layer.blendIf||layer.edgeDecontaminate),
        detachedMask:Boolean(layer.maskEnabled&&layer.maskLinked===false),styled:hasImageStyle(layer),
        warped:Boolean(layer.warp||(ids.includes(layer.id)&&layer.kind==='pixel'&&strokes.some(s=>s.transformUV))),softGradient:Boolean(layer.gradient?.feather),embedded:Boolean(layer.embedded),
        raster:Boolean(layer.raster),invert:layer.adjustment?.type==='invert',
        bounds:shown?placedImageBounds(layer,assets):null,strokeBounds};
    })});
  if(!plan)return;
  const {front,...layout}=plan;
  return {...layout,ids:new Set(ids),front:new Map(front.map(layer=>[layer.id,layer]))};
}

export function isMoveSelection(source,tr){
  return source&&tr&&tr.scale===1&&!tr.angle&&tr.layerIds.length===source.ids.size&&tr.layerIds.every(id=>source.ids.has(id));
}

export function createMovePreview(onReady){
  let cache=null,next=null,floating=null;
  function hideFloating(){
    floating?.remove();floating=null;
  }
  function release(entry){
    if(!entry)return;
    entry.controller?.abort();entry.plan.close();
  }
  function clear(){
    hideFloating();
    release(cache);release(next);
    cache=next=null;
  }
  function prepare(state,upcoming=false){
    const source=state?.moveSource;
    if(!source){if(!upcoming)clear();return;}
    if(cache?.key===state.key&&cache.source===source)return cache.loaded;
    if(next?.key===state.key&&next.source===source){
      if(upcoming)return next.loaded;
      release(cache);
      cache=next;next=null;
      return cache.loaded;
    }
    if(upcoming){release(next);next=null;}
    else clear();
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
    if(!source.front.size&&source.parts.every(p=>p.separate))return;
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
        if(entry.front.has(layer.id))continue;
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
      if(cache.source.ids.size===1&&cache.parts.length===1&&part.source.separate)displaySurface(part,ctx);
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
    if(!isMoveSelection(state.moveSource,tr)||!moveKernelReady())return;
    prepare(state);
    if(!preparePixels(state,ctx,image,base))return;
    const [ox,oy]=documentFrame(state.imageGeometry);
    const frame=cache.plan.frame(tr.offset,[ox,oy,image.width,image.height]);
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
    function present(surface,view,x,y){
      const canvas=ctx.canvas,continuing=floating?.firstChild===surface;
      beforeDraw(continuing);
      if(floating?.firstChild!==surface){
        hideFloating();uncover();
        floating=canvas.ownerDocument.createElement('div');
        floating.className='document-move-plane';floating.setAttribute('aria-hidden','true');
        Object.assign(floating.style,{width:canvas.style.width,height:canvas.style.height,transform:canvas.style.transform});
        floating.append(surface);canvas.after(floating);
      }
      surface.style.width=100*surface.width/image.width+'%';
      surface.style.height=100*surface.height/image.height+'%';
      surface.style.transform='translate3d('+100*(x-ox)/surface.width+'%,'+100*(y-oy)/surface.height+'%,0)';
      return [{original:view.original,destination:view.damage,empty:view.empty,floating:true,x:x-ox,y:y-oy}];
    }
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
      if(empty){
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
      const transfer=workingColorCurve(state.colorSpace);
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
  function flatten(ctx,region){
    if(!floating||!region?.floating)return;
    ctx.drawImage(floating.firstChild,region.x,region.y);
    region.floating=false;hideFloating();
  }
  return {prepare,preparePixels,draw,clear,hideFloating,flatten,readyForRepeat,waitingForMovePixels,singleBounds};
}
