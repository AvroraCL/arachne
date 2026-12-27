import {applyMaterialWindow,applySparseMaterial,bandRows,readFrameBytes,readMaterialBands,readMaterialPages,pbrStride,validMaterialStride} from './material-frame.mjs';
import {requestMaterial} from './material-preview-requests.mjs';
import {createImageOpacityPreview} from './image-opacity-preview.mjs';
import {brushInputBuffer} from './image-move-kernel.mjs';
import {matchesLayerPatch} from './image-layout.mjs';
import {createMovePreview,isMoveSelection,isTransformPreview} from './image-move-preview.mjs';
import {hasWideGamut,imageDisplaySpace,needsDisplayRGB,preferredDisplaySpace,writeDisplayRGB} from './image-display-rgb.mjs';
import {previewDimensions,documentFrame} from './image-document-size.mjs';
import {liveStride} from './paint-channels.mjs';
import {reduceMaterial,previewRGBAChannel} from './uv-selection-geometry.mjs';
import {renderChannel,renderUVGuide} from './paint-live-raster.mjs';
import {canDisplayLiveFrame,classifyLiveFrameReply,createLivePreviewTransport,liveBoundedWindow,liveMoveWindow,liveStrokeWindow,liveTileRows,planImageFrameHandoff,planLiveFrameRequest,preferredLivePreviewSize,sampleLiveMaterialValues,validLiveFrameBytes} from './uv-selection-geometry.mjs';
const workingSize=256,detailSize=4096;

export async function readDetailPixels(stream,length,progress,target=detailSize,source=detailSize){
  if(target>=source){
    const pixels=new Uint8Array(length);
    await readFrameBytes(stream,length,(chunk,offset)=>pixels.set(chunk,offset),progress);
    return pixels;
  }
  const stride=length/(source*source);
  const pixels=new Uint8Array(target*target*stride);
  let offset=0;
  await readMaterialBands(stream,source,stride,band=>{
    const reduced=reduceMaterial(band,source,target,bandRows);
    pixels.set(reduced,offset);
    offset+=reduced.length;
  },progress);
  return pixels;
}

export function detailProgressText(preview){
  if(preview.progress===100)return '正在显示 4K…';
  if(preview.progress!=null)return (preview.cached?'读取 4K 缓存 ':'接收 4K ')+preview.progress+'%';
  return '正在合成 4K…';
}
const defaultRetryDelays=[150,300,600,1200,2400,4000,4000,4000];
const wrapRGBA=(pixels,width,height,colorSpace)=>new ImageData(
  new Uint8ClampedArray(pixels.buffer,pixels.byteOffset,pixels.byteLength),width,height,{colorSpace});

export function sampleMaterialFrame(frame,u,v){
  if(!frame||frame.request.operation||frame.request.inspectMask||!Number.isFinite(u)||!Number.isFinite(v))return null;
  const {pixels,request:{size}}=frame,stride=liveStride(pixels,size);
  if(!Number.isInteger(size)||size<1||!validMaterialStride(stride))return null;
  return sampleLiveMaterialValues(pixels,size,stride,u,v);
}

function draftWindow(edits,state,kind){
  if(kind==='stroke')
    return liveStrokeWindow(edits,state.visiblePixels??(state.nativeCanvas&&state.draftBounds?[[0,detailSize],[0,detailSize]]:null),state.strokeBleed);
  // At high zoom the visible region can be smaller than the affected layer.
  if(kind!=='bounds')return;
  const bounds=!state.inspectMask&&edits.length===1&&state.draftBounds?.(edits[0]);
  if(!bounds&&!state.visiblePixels)return;
  return liveBoundedWindow(bounds,documentFrame(state.imageGeometry),state.visiblePixels,state.nativeCanvas?2048:(state.fastSize??256));
}

// Derive damage from the last patch actually drawn, never a pending request.
// The worker still receives the full stroke (pressure, spacing and overlap).
function filteredTail(state,edits,previous){
  if(!state.filteredStroke||!state.nativeCanvas||edits.length!==1||previous?.key!==state.key||
     state.inspectMask||hasWideGamut(state.colorSpace))return;
  const edit=edits[0],prior=previous.operation,stroke=edit.stroke,old=prior?.stroke;
  if(edit.layerId!==prior?.layerId||edit.target!=='pixels'||prior?.target!=='pixels'||
     !stroke?.[brushInputBuffer]||stroke[brushInputBuffer]!==old?.[brushInputBuffer]||stroke.clone||stroke.symmetry||stroke.brushBlend)return;
  const count=old.stamps.length;
  if(!count||count>=stroke.stamps.length||stroke.stamps[0]!==old.stamps[0]||
     stroke.stamps[count-1]!==old.stamps[count-1])return;
  // A draft can clip the output to the viewport: Rust independently
  // expands the input for every filter. A pan invalidates the old prefix,
  // and saved receipts must still include every off-screen stamp.
  const visible=state.visiblePixels,priorView=previous.visiblePixels;
  if(visible||priorView){
    if(!visible||!priorView||visible.some(([a,b],i)=>a!==priorView[i][0]||b!==priorView[i][1]))return;
  }
  return liveStrokeWindow(edits,visible??[[0,detailSize],[0,detailSize]],state.strokeBleed,count);
}

function frameIdentity({id,revision,documentId,inspectMask,colorSpace,imageGeometry,size}){
  return {id,revision,documentId,inspectMask,colorSpace,imageGeometry,size};
}

export function createLiveView({viewport,canvas,guide,nativeDetail,context:readContext,localBrush,opacityPreview=false,onStatus,onFrame=()=>{},onInterim,renderCanvas=true,rgba=false,retryDelays=defaultRetryDelays,readSavedSlot,loadSlot}){
  // The image editor draws CPU-generated patches. Prefer a CPU-backed canvas
  // so each putImageData doesn't queue an upload on software GPU renderers.
  const ctx=canvas.getContext('2d',{alpha:rgba,...(rgba?{colorSpace:preferredDisplaySpace(),willReadFrequently:true}:{})});
  const canvasSpace=ctx.getContextAttributes?.().colorSpace??'srgb';
  const guideContext=guide.getContext('2d');
  // The scheduler tracks the native request size. Editors only see the
  // retained pixels, including when a saved frame is reused after undo.
  const visibleFrame=f=>f?.retainedSize?{...f,request:{...f.request,size:f.retainedSize}}:f;
  const page=canvas.ownerDocument;
  const lanes=createLivePreviewTransport();
  let intent=null,baseFrame=null,frame=null,drawn=null,reverse=null;
  let image=null,imageSpace=null,imageUsesPixels=false,guideFrame=null,detailTimer=null,retryTimer=null,retrying=null;
  let savedInk=null,localInk=null,moveDirty=null,brushConfirmation=null,scaledInk=null;
  const moves=rgba&&createMovePreview(()=>{
    const state=context();
    warmMovePixels(state);
    if(!state||intent?.key!==state.key)return;
    if(drawMove(state,intent.operation)){intent.waitingMove=false;return;}
    if(intent.waitingMove&&!moves.waitingForMovePixels(state,intent.operation))
      requestFrame(state,intent.operation);
  },()=>{
    // A lost context must not leave a blank floating canvas over the document.
    const state=context(),op=intent?.operation;
    if(!moveDirty?.regions[0]?.gpu)return;
    restoreMove();
    if(state&&intent?.key===state.key&&op)requestFrame(state,op);
  });
  function warmMovePixels(state){
    if(state?.moveSource&&state.moveSource.ids.size===1&&state.moveSource.parts.length===1&&
       image&&frame===baseFrame&&baseFrame?.request.key===state.key&&baseFrame.request.size===detailSize)
      moves.preparePixels(state,ctx,image,baseFrame.pixels);
  }
  function restoreMove(next,keepFloating=false){
    if(!moveDirty)return;
    if(!keepFloating)moves.hideFloating();
    for(const {original,destination,empty,floating} of moveDirty.regions){
      if(moveDirty.source!==next)ctx.putImageData(image,0,0,...original);
      if(floating)continue;
      if(empty&&moveDirty.source===next)ctx.clearRect(...destination);
      else ctx.putImageData(image,0,0,...destination);
    }
    moveDirty=null;
  }
  let detailFailure=null,fastFailure=null,visible=true,disposed=false,patched=null;
  const context=()=>visible&&!disposed&&!page?.hidden?readContext():null;
  const opacity=opacityPreview?createImageOpacityPreview(canvas,()=>{
    const state=context();
    if(state&&intent?.key===state.key&&opacity.render(state,intent.operation,!!frame?.pixels)){
      intent.localOpacity=true;lanes.retireFast();
    }
  }):null;
  function warmOpacity(state){
    if(state&&opacity&&baseFrame?.request.size===detailSize&&baseFrame.request.id===state.id&&
       baseFrame.request.documentId===state.documentId)
      opacity.sync(state);
  }

  const configuredFastSize=state=>Number.isInteger(state?.fastSize)?state.fastSize:undefined;
  const fastSize=state=>preferredLivePreviewSize(Boolean(rgba||state?.textureSet||state?.sizedMaterial),configuredFastSize(state)??0);

  function planFrame(state,edits,size,savedWindow){
    const previous=frame?.request,edit=edits.at(-1);
    const draft=edit?{op:edit.op,action:edit.action,documentId:edit.documentId,
      layerId:edit.layerId??edit.id??edit.textDraft?.layerId,target:edit.target,
      transforms:edit.transforms?.map(transform=>transform.layerIds),patchKeys:edit.patch&&Object.keys(edit.patch)}:undefined;
    return planLiveFrameRequest({current:frameIdentity(state),previous:previous?frameIdentity(previous):undefined,
      sameFrameKey:previous?.key===state.key,previousDraft:Boolean(previous?.operation),
      currentIntentTarget:intent?.key===state.key?intent.target:undefined,draft,
      edits:edits.map(edit=>({op:edit?.op,action:edit?.action,stamps:Boolean(edit?.stroke?.stamps),text:Boolean(edit?.textDraft)})),
      rgba,nativeCanvas:Boolean(state.nativeCanvas),textureSet:Boolean(state.textureSet||state.sizedMaterial),fastSize:configuredFastSize(state),
      size,savedWindow:Boolean(savedWindow)});
  }

  function cancelRetry(){if(retryTimer!==null)clearTimeout(retryTimer);retryTimer=null;retrying=null;}
  function cancelPending(){
    clearTimeout(brushConfirmation);brushConfirmation=null;
    lanes.retireFast();
    lanes.detail?.controller.abort();
    cancelRetry();intent=null;detailFailure=null;fastFailure=null;
    clearTimeout(detailTimer);detailTimer=null;
  }
  async function transport(action){try{return await action();}catch(error){if(error?.name==='TypeError')throw Object.assign(Error(error.message),{retryableTransport:true,cause:error});throw error;}}

  function drawGuide(project,pixels,size){
    if(guideFrame?.project===project&&guideFrame.size>=size)return;
    guide.width=guide.height=size;
    const guideImage=guideContext.createImageData(size,size);
    renderUVGuide(pixels,size,guideImage.data);
    guideContext.putImageData(guideImage,0,0);
    guideFrame={project,size};
  }

  function status(phase,message,failedSize,failed=false){
    const state=context();
    if(!state)return;
    const request=frame?.request;
    const size=request?.size||0,revision=request?.revision;
    if(!phase&&detailFailure?.key===state.key){
      phase='error';message=detailFailure.message;failedSize=detailSize;
    }else if(!phase&&retrying?.request===intent){
      phase='retrying';message=retrying.message;failedSize=intent.size;
    }
    const detail=lanes.detail;
    const refining=detail?.key===state.key&&detail.group===intent?.group&&!detail.controller.signal.aborted;
    phase??=size===detailSize&&request?.key===state.key?'ready':refining?'refining':'fast';
    if(nativeDetail)nativeDetail.update(phase==='ready'&&!intent?.operation&&!request?.operation?state:null);
    const transfer=phase==='refining'&&refining?detail:request;
    const progress=transfer?.progress==null?{}:{progress:transfer.progress,cached:transfer.cached};
    onStatus(failed?message:request?'实时材质 · r'+revision:'正在准备实时预览…',failed,{size:frame?.retainedSize??size,revision,phase,message,...progress,...(rgba&&hasWideGamut(request?.colorSpace)&&!request.inspectMask?{displaySpace:imageSpace}:{}),...(failedSize?{failedSize}:{})});
  }

  function retryTransient(request,error){
    const attempt=request.retries??0;if((error.status!==503&&!error.retryableTransport)||attempt>=retryDelays.length)return false;
    request.retries=attempt+1;retrying={request,message:error.message};
    const delay=Math.max(1,Math.round(retryDelays[attempt]*(.8+Math.random()*.4)));
    retryTimer=setTimeout(()=>{
      retryTimer=null;retrying=null;const state=context();
      if(intent!==request||state?.key!==request.key||(request.size===detailSize&&!state.detail&&!request.manualDetail))return;
      send(request);
    },delay);
    status('retrying',error.message,request.size);return true;
  }

  function bindImagePixels(pixels,width,height,space,warnGamut,displaySpace){
    if(needsDisplayRGB(space,warnGamut,displaySpace)){
      // Gamut proofing can change while the frame remains current. Keep its
      // original pixels intact for sampling, local updates and later redraws.
      if(!image||imageUsesPixels||image.width!==width||image.height!==height||imageSpace!==displaySpace)
        image=ctx.createImageData(width,height,{colorSpace:displaySpace});
      writeDisplayRGB(image.data,pixels,space,warnGamut,displaySpace);
      imageUsesPixels=false;
    }else{
      image=wrapRGBA(pixels,width,height,displaySpace);
      imageUsesPixels=true;
    }
    imageSpace=displaySpace;
  }

  function patchImage(pixels,width,space,warnGamut,displaySpace,height=width){
    if(!needsDisplayRGB(space,warnGamut,displaySpace))return wrapRGBA(pixels,width,height,displaySpace);
    const tile=ctx.createImageData(width,height,{colorSpace:displaySpace});
    writeDisplayRGB(tile.data,pixels,space,warnGamut,displaySpace);
    return tile;
  }

  function draw(){
    const state=context();
    if(!state||frame?.request.key!==state.key)return;
    if(!renderCanvas){status();return;}
    if(moveDirty){
      if(frame===baseFrame&&isTransformPreview(intent?.operation))return;
      moves.hideFloating();moveDirty=null;drawn=null;
    }
    const {pixels,request}=frame,{size}=request;
    const channel=state.inspectMask?'color':state.channel;
    const solo=!!(state.inspectMask||state.solo);
    const {preview3D}=state;
    if(localInk){
      if(intent?.operation&&request!==intent || localInk.holdKey===state.key&&size!==detailSize&&!request.operation&&state.detail&&!detailFailure)return;
      localInk=null;drawn=null;
    }
    if(patched&&size!==detailSize&&!request.operation&&state.detail&&!detailFailure&&
       patched.holdKey===request.key){
      status('refining');return;
    }
    if(intent?.localOpacity)return;
    opacity?.hide();
    if(drawn?.pixels===pixels&&drawn.channel===channel&&drawn.solo===solo&&drawn.preview3D===preview3D&&
       (!patched||intent?.operation&&intent.key===request.key))return;
    const [width,height]=previewDimensions(request.imageGeometry,size);
    const space=request.inspectMask?null:request.colorSpace,displaySpace=imageDisplaySpace(space,canvasSpace);
    if(canvas.width!==width)canvas.width=width;
    if(canvas.height!==height)canvas.height=height;
    if(rgba&&channel&&channel!=='color'){
      if(!image||imageUsesPixels||image.width!==width||image.height!==height||imageSpace!=='srgb')
        image=ctx.createImageData(width,height,{colorSpace:'srgb'});
      imageSpace='srgb';imageUsesPixels=false;
      previewRGBAChannel(pixels,image.data,channel);
    }else if(rgba)bindImagePixels(pixels,width,height,space,state.gamutWarning,displaySpace);
    else{
      if(!image||image.width!==width||image.height!==height)
        image=ctx.createImageData(width,height,{colorSpace:displaySpace});
      renderChannel(pixels,size,channel,image.data);
    }
    ctx.putImageData(image,0,0);
    patched=null;
    if(!rgba)drawGuide(state.id,pixels,size);
    if(preview3D){
      viewport.showLivePaint(pixels,size,solo?image.data:null,{revision:request.revision,draft:!!request.operation});
      if(!drawn?.preview3D||drawn.solo!==solo)viewport.setUnlit(solo);
    }
    drawn={pixels,channel,solo,preview3D,colorSpace:request.inspectMask?null:request.colorSpace};
    status();
  }

  function drawPatch({request,pixels,window:[x,y,side]},warnGamut){
    const [ox,oy]=documentFrame(request.imageGeometry);
    const space=request.inspectMask?null:request.colorSpace;
    const displaySpace=imageDisplaySpace(space,canvasSpace);
    ctx.putImageData(patchImage(pixels,side,space,warnGamut,displaySpace),x-ox,y-oy);
  }

  function flush(){
    const task=lanes.take();
    if(task)void load(task.request,task.id);
  }

  function send(request){
    const detail=request.size===detailSize&&!request.operation;
    const id=lanes.submit(request,detail);
    if(!id)return;
    if(detail)void load(request,id);else flush();
  }

  // An interim result belongs only to this viewport request. Never publish
  // it as a saved frame, a sampling source, or a base for the next edit.
  function interimPreview(url,request,isCurrent){
    const controller=new AbortController(),signal=controller.signal;
    const {revision,textureSet}=request;
    let restore;
    const timer=setTimeout(async()=>{
      if(!isCurrent())return;
      try{
        const response=await requestMaterial(url,{method:'POST',signal,headers:{'Content-Type':'application/json'},
          body:JSON.stringify({revision,textureSet,uvGuide:true,resolution:512,format:'pbr8'})});
        if(!response.ok||response.status===204||
           classifyLiveFrameReply(response.headers,512,revision)!=='full')return;
        const pixels=new Uint8Array(await response.arrayBuffer());
        if(!signal.aborted&&isCurrent()&&pixels.length===512*512*pbrStride)
          restore=onInterim(pixels,revision);
      }catch{/* The authoritative request owns error reporting. */}
    },45);
    return ()=>{clearTimeout(timer);controller.abort();restore?.();};
  }

  async function load(request,taskId){
    let stopInterim;
    request.controller=new AbortController();
    delete request.progress;
    delete request.cached;
    if(request.size===detailSize&&!request.operation)status('refining');
    const {id,revision,inspectMask,isolatedLayer,operation,key,size,window}=request;
    const isCurrent=()=>{
      if(request.controller.signal.aborted||context()?.key!==key||intent?.group!==request.group)return false;
      const displayed=frame?.request;
      const savedSize=displayed?.group===request.group&&!displayed.operation?displayed.size:0;
      return canDisplayLiveFrame(Boolean(operation),Boolean(intent.localOpacity),Boolean(localInk&&request!==intent),savedSize,size);
    };
    try{
      if(context()?.modeling&&frame?.request.revision!==revision)onStatus('正在更新建模后的材质与表面…');
      const draft=operation?.textDraft?{textDraft:operation.textDraft,documentId:operation.documentId}:
        Array.isArray(operation)?{operations:operation}:{operation};
      const resolution=request.savedWindow?workingSize:size,expectedWindow=window?.join(',');
      const incremental=!rgba&&!renderCanvas&&request.materialLayers&&size===detailSize&&request.textureLimit===detailSize;
      const prior=incremental&&baseFrame===frame&&baseFrame?.request.detailKey?baseFrame:null;
      const retained=prior&&reverse?.from===prior.request.detailKey?reverse:null;
      // Use the read-only GLB base preview for a UV editor following an
      // unpainted material. Never create a layer as a side effect of selection.
      if(!rgba&&request.tileBase&&!operation)draft.tileBase=true;
      const body=JSON.stringify(rgba?{revision,...draft,documentId:request.documentId,inspectMask:request.inspectMask,resolution,window,...(window&&request.nativeCanvas?{windowOnly:true}:{}),...(request.imageGeometry?{documentView:true}:{})}:{revision,...draft,textureSet:request.textureSet,inspectMask,isolatedLayer,uvGuide:true,resolution:size,format:'pbr8',...(incremental?{materialDelta:true,xorMaterial:true,retainedDetail:retained?.token,sparseMaterial:!!prior?.pixels.pages,detailBase:prior?.request.detailKey}:{})});
      const url='/api/projects/'+id+'/paint/'+(rgba?'image-live':'live');
      if(prior&&onInterim&&request.eagerViewportDetail&&!operation&&
         request.materialLayers.some(l=>l.maskEffects?.some(e=>e.kind==='blur')||l.layerEffects?.some(e=>e.kind==='blur')))
        stopInterim=interimPreview(url,request,isCurrent);
      async function receive(signal,shared=false){
        const init={method:'POST',headers:{'Content-Type':'application/json'},signal,body};
        const response=await transport(()=>rgba||size===detailSize?fetch(url,init):
          requestMaterial(url,init,operation?2:request.textureSet?0:1));
        // A superseded response can still have megabytes left to deliver.
        // For a split view the last subscriber owns cancellation instead.
        if(!shared&&!isCurrent()){request.controller.abort();return;}
        if(response.status===204){
          if(size===detailSize&&context()?.key===key)throw Error('修订已更新，正在等待同步');
          return;
        }
        if(!response.ok){
          let message='实时预览请求失败（'+response.status+'）';
          try{const result=await response.json();if(typeof result?.error==='string')message=result.error;}catch{}
          throw Object.assign(Error(message),{status:response.status});
        }
        const reply=classifyLiveFrameReply(response.headers,resolution,revision,window,expectedWindow,
          request.savedWindow,operation,request.nativeCanvas);
        if(reply==='invalid')throw Error('实时贴图修订或尺寸不一致');
        // Only small saved material slots share a body. Full-resolution
        // textures continue to stream progressively into each editor.
        const bytes=shared?await transport(()=>response.arrayBuffer()):undefined;
        return {response,reply,bytes};
      }
      const packet=await (loadSlot?loadSlot(request,receive):receive(request.controller.signal));
      if(!packet)return;
      const {response,reply,bytes}=packet;
      if(reply==='saved'){
        request.controller.abort();requestFrame(context(),null,detailSize);return;
      }
      if(reply==='draft'){
        // A filter may need pixels outside the requested tile. Keep the native
        // canvas intact and render only the latest draft with the full compositor.
        request.controller.abort();
        if(intent?.group===request.group&&intent.window?.join(',')===expectedWindow)requestFrame(context(),intent.operation,detailSize);
        return;
      }
      const length=!rgba&&size===detailSize?Number(response.headers.get('X-Paint-Frame-Bytes')):0;
      let next,retainedSize;
      const box=incremental&&response.headers.get('X-Paint-Material-Window');
      if(incremental)request.detailKey=response.headers.get('X-Paint-Detail-Key');
      if(box){
        if(!prior||!request.detailKey)throw Error('缺少材质更新底图');
        const patch=box==='reuse'?null:new Uint8Array(await transport(()=>response.arrayBuffer()));
        if(!isCurrent()||prior!==baseFrame)return;
        request.previousDetailKey=prior.request.detailKey;
        request.cached=response.headers.get('X-Paint-Cache')==='hit';
        if(box==='reuse'){
          if(!retained||retained.token!==request.detailKey)throw Error('材质缓存版本不一致');
          request.materialWindow=retained.window;
          next=retained.pixels;
        }else if(box==='AP01'||box==='AX01'){
          const update=applySparseMaterial(prior.pixels,patch,size,box==='AX01');
          request.materialWindow=update.window;
          next=update.pixels;
        }else{
          request.materialWindow=box.split(',').map(Number);
          next=applyMaterialWindow(prior.pixels,patch,request.materialWindow,size);
        }
      }else if(length&&response.body?.getReader&&validLiveFrameBytes(length,size,size,false)){
        request.cached=response.headers.get('X-Paint-Cache')==='hit';
        if(!renderCanvas&&[512,1024,2048].includes(request.textureLimit))retainedSize=request.textureLimit;
        const progress=percent=>{
          if(!isCurrent())return;
          request.progress=percent;
          status('refining');
        };
        next=await transport(()=>incremental&&length===size*size*pbrStride?
          readMaterialPages(response.body,size,progress):readDetailPixels(response.body,length,progress,retainedSize));
      }else next=new Uint8Array(bytes??await transport(()=>response.arrayBuffer()));
      // Keep responding from the previous selection while its saved pixels and
      // the next drag's planes load in parallel. Superseded receipts never draw.
      if(request.movePreparation){
        await request.movePreparation;
        if(!isCurrent())return;
      }
      if(reply==='tile'){
        if(!isCurrent())return;
        const [,,tileWidth,tileHeight=tileWidth]=window;
        const [ox,oy]=documentFrame(request.imageGeometry);
        const [width,height]=previewDimensions(request.imageGeometry,detailSize);
        if(!validLiveFrameBytes(next.length,tileWidth,tileHeight,true)||canvas.width!==width||canvas.height!==height||!image)throw Error('局部预览尺寸无效');
        if(request.savedWindow){
          // The receipt advances exactly one saved edit. Keep the untouched
          // document pixels and replace the display bytes when held separately.
          const space=request.inspectMask?null:request.colorSpace;
          const tile=patchImage(next,tileWidth,space,context().gamutWarning,imageSpace,tileHeight);
          const [source,destination,length,rows,sourceStride,destinationStride]=liveTileRows(window,[ox,oy,width,height]);
          const updateDisplay=image.data.buffer!==baseFrame.pixels.buffer;
          for(let row=0,start=source,offset=destination;row<rows;row++,start+=sourceStride,offset+=destinationStride){
            baseFrame.pixels.set(next.subarray(start,start+length),offset);
            if(updateDisplay)image.data.set(tile.data.subarray(start,start+length),offset);
          }
          ctx.putImageData(tile,window[0]-ox,window[1]-oy);
          frame=baseFrame={request,pixels:baseFrame.pixels};
          if(moveDirty)moves.hideFloating();
          patched=localInk=moveDirty=null;detailFailure=null;
          warmMovePixels(context());onFrame({request,pixels:next,window});status();return;
        }
        if(patched&&patched.request.key===key&&!request.appendPatch&&
           (patched.request.appendPatch||patched.window.join(',')!==window.join(','))){
          const [left,top,side]=patched.window;
          if(patched.request.appendPatch)ctx.putImageData(image,0,0);
          else ctx.putImageData(image,0,0,left-ox,top-oy,side,side);
        }
        const patch={window,request,pixels:next};
        restoreMove();
        drawPatch(patch,context().gamutWarning);
        localInk=null;
        patched=!request.inspectMask&&hasWideGamut(request.colorSpace)?patch:{window,request};
        onFrame({request,pixels:next,window});
        return;
      }
      const [width,height]=rgba?previewDimensions(request.imageGeometry,size):[size,size];
      if(!validLiveFrameBytes(next.length,retainedSize??width,retainedSize??height,rgba))throw Error('实时贴图尺寸无效');
      if(!isCurrent())return;
      if(size===detailSize)detailFailure=null;
      const candidate={request,pixels:next,...(retainedSize?{retainedSize}:{})},previousFrame=frame,previousDrawn=drawn;onFrame(visibleFrame(candidate));
      if(!isCurrent())return;
      frame=candidate;
      try{draw();}catch(error){frame=previousFrame;drawn=previousDrawn;throw error;}
      if(!operation){
        reverse=(box==='AX01'||box==='reuse')&&prior.pixels.retainedBytes(next)<=32*1024*1024?
          {from:request.detailKey,token:prior.request.detailKey,pixels:prior.pixels,window:request.materialWindow}:null;
        baseFrame=candidate;
        warmMovePixels(context());
        warmOpacity(context());
        if(size===detailSize){
          // A late fast response for this revision must not replace this frame.
          lanes.retireFast(request.group);
        }
      }
    }catch(error){
      if(error.name==='AbortError'||request.controller.signal.aborted||intent!==request||context()?.key!==key)return;
      if(retryTransient(request,error))return;
      if(size===detailSize&&!operation){
        detailFailure={key,message:error.message};
        if(patched)draw();
        status('error',error.message,size);
      }else if(error.status!==409){fastFailure={key,request,message:error.message};status('error',error.message,size,true);}
    }finally{
      stopInterim?.();
      if(!disposed){
        lanes.finish(taskId);flush();scheduleDetail();
      }
    }
  }

  function drawMove(state,operation){
    if(!isTransformPreview(operation)||!state.moveSource||!moves||localInk||
       baseFrame?.request.key!==state.key||baseFrame.request.size!==detailSize||!image)return false;
    const reenter=frame!==baseFrame||!!patched;
    const prior=(patched?.request??frame?.request)?.operation;
    if(reenter&&!isTransformPreview(prior))return false;
    const pixels=baseFrame.pixels;
    if(!reenter&&drawn?.pixels!==pixels)return false;
    // A worker draft may already be visible when selection preparation finishes.
    // Lift sprites from the saved native revision and replace the draft in one
    // canvas update, only after every member is ready.
    let saved=image;
    if(frame!==baseFrame){
      const [width,height]=previewDimensions(state.imageGeometry,detailSize);
      saved=wrapRGBA(pixels,width,height,'srgb');
    }
    const moved=moves.draw(state,operation,ctx,saved,pixels,keepFloating=>{
      if(!reenter){restoreMove(state.moveSource,keepFloating);return;}
      moves.hideFloating();
      if(canvas.width!==saved.width||canvas.height!==saved.height){canvas.width=saved.width;canvas.height=saved.height;}
      if(image!==saved){image=saved;imageSpace='srgb';imageUsesPixels=true;}
      ctx.putImageData(image,0,0);frame=baseFrame;patched=null;
      drawn={...drawn,pixels};moveDirty=null;
    });
    if(moved){
      moveDirty={source:state.moveSource,regions:moved};
      lanes.retireFast();if(reenter)status();return true;
    }
    return false;
  }

  function drawBrush(state,strokes){
    const sameCanvas=frame?.request.id===state.id&&frame.request.documentId===state.documentId&&frame.request.inspectMask===state.inspectMask;
    const displayed=localInk?.request??patched?.request;
    const [width,height]=previewDimensions(state.imageGeometry,detailSize);
    const keepPixels=displayed?.key===state.key&&canvas.width===width&&canvas.height===height;
    const patch=localBrush(strokes,keepPixels?displayed.operation:null);
    if(patch&&(sameCanvas||patch.empty)){
      restoreMove();
      const [ox,oy]=documentFrame(state.imageGeometry),[x,y,w,h]=patch.box;
      if(!sameCanvas&&!keepPixels){canvas.width=width;canvas.height=height;}
      else if(canvas.width!==width||canvas.height!==height){
        const previous=page.createElement('canvas');
        previous.width=canvas.width;previous.height=canvas.height;
        previous.getContext('2d',{colorSpace:canvasSpace}).drawImage(canvas,0,0);
        canvas.width=width;canvas.height=height;
        ctx.drawImage(previous,0,0,width,height);
      }
      const space=state.inspectMask?null:state.colorSpace,displaySpace=imageDisplaySpace(space,canvasSpace);
      const dirty=new ImageData(patch.pixels,w,h,{colorSpace:displaySpace});
      if(space&&space!=='srgb'&&space!=='linear')writeDisplayRGB(dirty.data,patch.pixels,space,state.gamutWarning,displaySpace);
      if(patch.resample){
        // Odd-sized crops and resized images can straddle grid pixels. Keep
        // this draft separate from saved bytes until native confirmation.
        const [,,fw,fh]=documentFrame(state.imageGeometry);
        scaledInk??=page.createElement('canvas');
        if(scaledInk.width<w)scaledInk.width=w;
        if(scaledInk.height<h)scaledInk.height=h;
        scaledInk.getContext('2d',{colorSpace:canvasSpace}).putImageData(dirty,0,0);
        const dx=(x-ox)*width/fw,dy=(y-oy)*height/fh,dw=w*width/fw,dh=h*height/fh;
        ctx.save();
        ctx.beginPath();ctx.rect(Math.round(dx),Math.round(dy),Math.round(dx+dw)-Math.round(dx),Math.round(dy+dh)-Math.round(dy));
        ctx.clip();ctx.globalCompositeOperation='copy';
        ctx.drawImage(scaledInk,0,0,w,h,dx,dy,dw,dh);
        ctx.restore();
      }else ctx.putImageData(dirty,x-ox,y-oy);
      localInk={request:intent,complete:patch.complete===true};
      return patch.complete===true;
    }
  }

  function requestFrame(state,operation,size,savedWindow,movePreparation){
    nativeDetail?.clear();
    clearTimeout(brushConfirmation);brushConfirmation=null;
    cancelRetry();fastFailure=null;
    // Consecutive moves in one gesture can display intermediate frames. A
    // cancel, revision change or source switch invalidates the whole gesture.
    const strokes=Array.isArray(operation)?operation:operation?[operation]:[];
    const plan=planFrame(state,strokes,size,savedWindow);
    const {target,continued,windowKind}=plan;
    size=plan.size;
    if(!continued||size===detailSize){
      clearTimeout(detailTimer);
      detailTimer=null;
    }
    if(!continued)lanes.fast?.controller.abort();
    lanes.detail?.controller.abort();
    if(size!==detailSize)detailFailure=null;
    const tail=plan.tryWindow&&windowKind==='stroke'&&patched&&!localInk?
      filteredTail(state,strokes,patched.request):undefined;
    const window=savedWindow??tail??(plan.tryWindow?draftWindow(strokes,state,windowKind):undefined);
    if(plan.fullWithoutWindow&&!window)size=detailSize;
    intent={...state,operation,target,size,window,windowKind,savedWindow,appendPatch:!!tail,movePreparation,manualDetail:size===detailSize&&!state.detail,group:continued?intent.group:lanes.group()};
    if(moveDirty&&!operation&&baseFrame?.request.key===state.key)restoreMove();
    if(operation){
      warmOpacity(state);
      if(opacity?.render(state,operation,!!frame?.pixels)){
        intent.localOpacity=true;lanes.retireFast();return;
      }
      opacity?.hide();
    }else if(baseFrame?.request.key!==state.key){
      opacity?.restore(state);
    }
    if(drawMove(state,operation))return;
    if(moves&&operation?.action==='layoutLayers'&&baseFrame?.request.key===state.key&&baseFrame.request.size===detailSize&&
       !localInk&&moves.waitingForMovePixels(state,operation)){
      // The exact foreground is already queued. Obsolete transform drafts
      // would make that same worker finish a render before it can supply it.
      intent.waitingMove=true;lanes.retireFast();return;
    }
    if(operation&&localBrush&&drawBrush(state,strokes)){
      // Exact local pixels are visible. Give subsequent input and tile reads
      // priority; confirm the most recent stationary draft with the worker.
      const request=intent;
      lanes.dropPending();
      brushConfirmation=setTimeout(()=>{
        brushConfirmation=null;
        if(intent===request&&context()?.key===request.key)send(request);
      },50);
      return;
    }
    if(!operation&&!baseFrame&&state.textureSet&&readSavedSlot){
      const pixels=readSavedSlot(intent);
      if(pixels)baseFrame={request:intent,pixels};
    }
    if(!operation&&baseFrame&&baseFrame.request.textureLimit===state.textureLimit&&baseFrame.request.size>=size&&
       (baseFrame.request.key===state.key||baseFrame.request.key===state.reuseKey)){
      lanes.dropPending();
      intent={...intent,size:baseFrame.request.size};
      const restored={...baseFrame,request:intent},previousFrame=frame,previousDrawn=drawn;
      try{
        onFrame(visibleFrame(restored));if(context()?.key!==state.key||intent!==restored.request)return;
        frame=restored;draw();baseFrame=restored;
      }catch(error){
        frame=previousFrame;drawn=previousDrawn;if(context()?.key!==state.key||intent!==restored.request)return;
        fastFailure={key:state.key,request:intent,message:error.message};status('error',error.message,restored.request.size,true);return;
      }
      status();
      scheduleDetail();
      return;
    }
    send(intent);
    scheduleDetail();
  }

  function adoptTranslation(saved,state,offset,steps){
    if(!offset||!saved.local)return false;
    const source=saved.state.moveSource,before=saved.state.imageDocument,after=state.imageDocument;
    if(source?.ids.size!==1||!before||!after||!imageUsesPixels||
       image?.data.buffer!==baseFrame.pixels.buffer||moveDirty?.source!==source||
       !offset.every(n=>Number.isInteger(n*detailSize)))return false;
    const index=before.layers.findIndex(layer=>source.ids.has(layer.id));
    const old=before.layers[index],next=after.layers[index];
    if(!old||!next||old.maskEnabled||old.warp||old.embedded||old.raster)return false;
    const region=moveDirty.regions[0];
    if(!region?.floating||!region.empty||region.pair)return false;
    let patch;
    if(old.kind==='image'){
      if(Math.abs(next.x-old.x-offset[0])>1e-12||Math.abs(next.y-old.y-offset[1])>1e-12)return false;
      patch={x:next.x,y:next.y};
    }else if(old.kind==='pixel'){
      // Compaction, resampling or a partial selection must go back to the compositor.
      const start=old.strokes?.length;
      if(!start||next.strokes?.length!==start+steps)return false;
      const [left,top,width,height]=region.original;
      const appended=next.strokes.slice(start);
      let dx=0,dy=0;
      for(const stroke of appended){
        const tr=stroke.transformUV;
        if(!tr||tr.angle!==0||tr.rect.join()!=='0,0,1,1'||tr.scale.join()!=='1,1'||
           !tr.offset.every(n=>Number.isInteger(n*detailSize)))return false;
        dx+=tr.offset[0];dy+=tr.offset[1];
        // An earlier release may have cropped ink even if the last one
        // brings its bounds back inside the document.
        const x=left+dx*detailSize,y=top+dy*detailSize;
        if(x<0||y<0||x+width>image.width||y+height>image.height)return false;
      }
      if(dx!==offset[0]||dy!==offset[1])return false;
      patch={strokes:[...old.strokes,...appended]};
    }else return false;
    if(!matchesLayerPatch(before,after,index,patch)||
       !moves.commitTranslation(source,region,offset,ctx,image))return false;
    cancelPending();
    moveDirty=null;
    intent={...state,operation:null,size:detailSize,group:lanes.group()};
    frame=baseFrame={request:intent,pixels:baseFrame.pixels};
    onFrame(frame);status();
    return true;
  }

  function requestSaved(state){
    const shown=frame?.request,edit=shown?.operation,before=baseFrame?.request;
    // Keep the GPU result visible until the authoritative full-size image
    // arrives. A reduced draft here would visibly blur a confirmed transform.
    if(moveDirty?.regions[0]?.gpu&&state.nativeCanvas&&before?.id===state.id&&
       before.documentId===state.documentId&&before.revision+1===state.revision)
      return requestFrame(state,null,detailSize);
    const draft=state.nativeCanvas&&edit?.action==='updateLayer'&&state.imageDocument&&
      !localInk&&!patched&&!moveDirty&&drawn?.pixels===frame.pixels?frameIdentity(shown):undefined;
    const base=state.nativeCanvas&&state.savedBounds&&!localInk&&!moveDirty&&frame===baseFrame&&before?
      frameIdentity(before):undefined;
    const handoff=(draft||base)?planImageFrameHandoff({action:'saved',current:frameIdentity(state),draft,base}):null;
    // A whole native draft already includes every pixel. Adopt it only when
    // the saved stack exactly matches the edit that produced those pixels.
    if(handoff?.adoptDraft&&
       matchesLayerPatch(shown.imageDocument,state.imageDocument,state.imageDocument.layers.findIndex(l=>l.id===edit.layerId),edit.patch)){
      baseFrame={request:{...shown,key:state.key},pixels:frame.pixels};
      return requestFrame(state,null,detailSize);
    }
    if(handoff?.patchBase){
      const bounds=state.savedBounds(before.imageDocument);
      if(bounds){
        const box=liveBoundedWindow(bounds,documentFrame(state.imageGeometry),undefined,2048);
        if(box&&(!patched||patched.window.every((n,i)=>n===box[i])))return requestFrame(state,null,detailSize,box);
      }
    }
    // A committed layer toggle is discrete. Avoid dropping a sharp frame to
    // 256px and waiting for the continuous-brush idle timer in this case.
    if(!rgba&&state.detail&&state.materialLayers&&before?.materialLayers&&frame===baseFrame&&
       before.id===state.id&&before.size===detailSize&&state.textureLimit===detailSize&&
       state.materialLayers.length===before.materialLayers.length&&
       state.materialLayers.some((l,i)=>l.id===before.materialLayers[i].id&&l.visible!==before.materialLayers[i].visible))
      return requestFrame(state,null,detailSize);
    requestFrame(state,null);
  }

  function scheduleDetail(){
    const state=context();
    if(detailTimer!==null||!state?.detail||intent?.key!==state.key||intent.operation||intent.size===detailSize||
       detailFailure?.key===state.key||baseFrame?.request.key===state.key&&baseFrame.request.size>=detailSize)return;
    // On opening a viewport, start detail alongside the first quick preview.
    // Once a frame exists, keep the user's idle delay after edits.
    const opening=state.eagerViewportDetail&&!frame&&!baseFrame;
    const group=intent.group;
    detailTimer=setTimeout(()=>{
      detailTimer=null;
      const latest=context();
      if(latest?.key===state.key&&latest.detail&&intent?.group===group)requestFrame(latest,null,detailSize);
    },opening?0:state.detailDelay??900);
  }

  function syncDetail(){
    if(!nativeDetail)return;
    const state=context();
    nativeDetail.update(state&&baseFrame?.request.key===state.key&&frame===baseFrame&&
      frame?.request.size===detailSize&&!intent?.operation?state:null);
  }
  function suspend(){
    nativeDetail?.clear();
    cancelPending();opacity?.clear();
    if(frame&&!frame.request.operation)intent=frame.request;
  }
  function onPageVisibility(){
    if(page.hidden)suspend();
    else view.refresh();
  }
  const view={getFrame:()=>visibleFrame(frame),
    // Read by the status monitor on demand. Several views can share the
    // same backing buffer, including ImageData and the saved frame.
    pixelBuffers:()=>[baseFrame?.pixels,frame?.pixels,drawn?.pixels,image?.data,patched?.pixels,reverse?.pixels],
    pendingFrame:()=>visible&&!!(lanes.pending||lanes.fast||lanes.detail||detailTimer!==null||retryTimer!==null),
    setVisible(next){
      if(visible===next)return;
      visible=next;
      if(!visible){suspend();moves&&moves.clear();}
    },
    refresh(){
      const state=context();
      if(!state)return;
      moves&&moves.prepare(state);warmMovePixels(state);warmOpacity(state);
      if(intent?.key!==state.key)requestSaved(state);
      else if(brushConfirmation===null&&retryTimer===null&&fastFailure?.request!==intent&&detailFailure?.key!==state.key&&frame?.request!==intent&&patched?.request!==intent&&!intent?.localOpacity&&!lanes.pending&&!lanes.fast&&!lanes.detail&&!moveDirty)requestFrame(state,intent.operation);
      draw();
      syncDetail();
      if(!lanes.fast&&!lanes.pending){
        if(retryTimer!==null&&retrying?.request===intent)status('retrying',retrying.message,intent.size);
        else if(fastFailure?.request===intent)status('error',fastFailure.message,intent.size,true);
        else if(detailFailure?.key===state.key)status('error',detailFailure.message,detailSize);
        else if(intent?.size===detailSize&&frame?.request.size!==detailSize)status('refining');
      }
      scheduleDetail();
    },
    displayChanged(){
      syncDetail();
      const state=context();
      if(!rgba||!hasWideGamut(drawn?.colorSpace)||!image||!state||drawn.channel!=='color')return;
      bindImagePixels(drawn.pixels,image.width,image.height,drawn.colorSpace,state.gamutWarning,imageSpace);
      ctx.putImageData(image,0,0);
      if(patched?.pixels)drawPatch(patched,state.gamutWarning);
    },
    interactionResolutionChanged(){
      syncDetail();
      const state=context();
      if(!state||intent?.key!==state.key)return;
      if(intent.localOpacity){opacity?.render(state,intent.operation,true);return;}
      if(moveDirty?.regions[0]?.gpu&&intent.operation&&state.displayScale!==intent.displayScale){
        requestFrame(state,intent.operation);return;
      }
      opacity?.restore(state);
      const edits=Array.isArray(intent.operation)?intent.operation:[intent.operation];
      const moved=frame?.request.size===detailSize&&intent.operation&&state.visiblePixels&&intent.window?.join(',')!==draftWindow(edits,state,intent.windowKind)?.join(',');
      if(moved||intent.size<fastSize(state))requestFrame(state,intent.operation);
    },
    preferencesChanged(){
      syncDetail();
      detailFailure=null;
      clearTimeout(detailTimer);detailTimer=null;
      const detail=lanes.detail;
      if(!context()?.detail){
        if(retrying?.request.size===detailSize&&!retrying.request.manualDetail){const request=retrying.request;cancelRetry();if(intent===request)intent={...intent,size:workingSize,group:lanes.group()};}
        if(detail&&!detail.manualDetail&&!detail.controller.signal.aborted){
          detail.controller.abort();
          if(intent===detail){
            const fast=lanes.pending??lanes.fast;
            intent=fast?.group===intent.group?fast:{...intent,size:fastSize(context())};
          }
        }
        if(frame)status();
      }else{
        if(intent?.size===detailSize&&frame?.request.size!==detailSize&&(!detail||detail.controller.signal.aborted))
          intent={...intent,size:workingSize};
        scheduleDetail();
      }
    },
    retryDetail(){
      const state=context(),detail=lanes.detail;
      if(!state||lanes.fast||lanes.pending||(detail&&!detail.controller.signal.aborted))return;
      if(retryTimer!==null&&retrying?.request===intent){const request=retrying.request;requestFrame(state,request.operation,request.size);}
      else if(fastFailure?.request===intent)requestFrame(state,intent.operation,intent.size);
      else if(!intent?.operation){detailFailure=null;requestFrame(state,null,detailSize);}
    },
    sampleMaterial(u,v){
      const state=context();
      return state&&!state.inspectMask&&frame?.request.key===state.key?sampleMaterialFrame(frame,u,v):null;
    },
    preparedPixelBounds(origin){
      const frame=baseFrame?.request;
      if(frame&&frame.id===origin?.id&&frame.revision===origin.revision&&frame.documentId===origin.documentId)
        return moves.singleBounds(frame.key,origin.layerId);
    },
    moveSaveWindow(operation){
      const state=context(),source=state?.moveSource,tr=operation?.transforms?.[0];
      const region=moveDirty?.regions[0];
      const pixelId=region&&source?.ids.size===1&&state.imageDocument?.layers.find(layer=>source.ids.has(layer.id)&&layer.kind==='pixel')?.id;
      if(!state?.nativeCanvas||!source||operation?.action!=='layoutLayers'||operation.transforms.length!==1||
         !isMoveSelection(source,tr)||
         baseFrame?.request.key!==state.key||baseFrame.request.size!==detailSize||frame!==baseFrame||
         drawn?.pixels!==baseFrame.pixels||patched||localInk){
        if(region)moves.flatten(ctx,region);
        return;
      }
      const window=liveMoveWindow(source.bounds,tr.offset);
      const local=!!moveDirty&&moves.readyForRepeat(source);
      if(local&&pixelId){
        // Keep the displayed sprite attached between gestures. Pixel layers
        // have ink bounds in the saved frame rather than placement coordinates.
        return {state,frame:baseFrame,local,window,pixelBounds:moves.singleBounds(state.key,pixelId)};
      }
      if(region&&!local)moves.flatten(ctx,region);
      if(window)return {state,frame:baseFrame,local,window};
      if(moveDirty)return {state,frame:baseFrame,local};
    },
    continueMove(saved,operation){
      if(baseFrame!==saved.frame||frame!==baseFrame)return false;
      if(!drawMove(saved.state,operation))return false;
      cancelPending();
      const {target,windowKind}=planFrame(saved.state,[operation],detailSize);
      intent={...saved.state,operation,target,windowKind,size:detailSize,group:lanes.group()};
      return true;
    },
    finishMove(saved,revision,steps=1,offset){
      const state=context(),before=saved?.frame.request;
      if(!before||baseFrame!==saved.frame||!state||
         frame!==baseFrame||drawn?.pixels!==baseFrame.pixels)return false;
      const handoff=planImageFrameHandoff({action:'move',current:frameIdentity(state),previous:frameIdentity(before),
        receiptRevision:revision,steps,pixelMove:!!saved.pixelBounds,selection:saved.local?[...saved.state.moveSource.ids]:undefined,
        nextSelection:saved.local&&state.moveSource?[...state.moveSource.ids]:undefined});
      if(!handoff)return false;
      if(adoptTranslation(saved,state,offset,steps))return true;
      const preparation=handoff.prepare&&moves.prepare(state,true);
      requestFrame(state,null,detailSize,handoff.window?saved.window:undefined,preparation);
      return true;
    },
    brushTileReady(){
      const state=context(),operation=intent?.operation;
      if(state&&operation&&intent.key===state.key&&localBrush)
        drawBrush(state,Array.isArray(operation)?operation:[operation]);
    },
    update(operation,committedStroke){
      const state=context();
      if(!state)return;
      // Keep exact pixels through their own save. Later edits must show their
      // fast frame even when a previous patch is still waiting for detail.
      const strokeBase=state.nativeCanvas&&image&&baseFrame&&drawn?.pixels===baseFrame.pixels?baseFrame.request:null;
      // A new gesture can start before the preceding save is visible. Only
      // combine receipts that form an unbroken chain from the displayed bytes.
      if(savedInk&&(savedInk.base!==strokeBase||savedInk.layer!==state.patchLayer||
         savedInk.last.revision+(committedStroke?1:0)!==state.revision))savedInk=null;
      if(committedStroke&&(localInk||patched||strokeBase)){
        const {stroke,layerId,target}=committedStroke;
        const receipt=planImageFrameHandoff({action:'stroke',current:frameIdentity(state),
          ink:localInk?frameIdentity(localInk.request):undefined,patch:patched?frameIdentity(patched.request):undefined,
          base:savedInk?.last??(strokeBase?frameIdentity(strokeBase):undefined),
          window:strokeBase?{layerId,patchLayer:state.patchLayer,hasStamps:!!stroke?.stamps,clone:!!(stroke?.clone||stroke?.symmetry),
            mask:target==='mask',maskEnabled:!!intent?.maskEnabled}:undefined});
        if(receipt.window&&strokeBase){
          savedInk??={base:strokeBase,layer:state.patchLayer,edits:[]};
          savedInk.edits.push(committedStroke);
          savedInk.last=frameIdentity({...state,size:detailSize});
          if(savedInk.edits.length>32)savedInk=null;
        }else savedInk=null;
        if(operation){requestFrame(state,operation);return;}
        if(receipt.checkInk||receipt.checkPatch){
          const saved=JSON.stringify(committedStroke);
          // A clipped tile, or ink drawn over an older revision, still needs
          // the fast saved frame to fill the pixels outside this stroke.
          if(receipt.checkInk&&localInk.complete&&baseFrame?.request.key===localInk.request.key&&
             JSON.stringify(localInk.request.operation)===saved)localInk.holdKey=state.key;
          if(receipt.checkPatch&&JSON.stringify(patched.request.operation)===saved)patched.holdKey=state.key;
        }
        if(savedInk){
          // Use the whole stroke, including off-screen stamps and mask feather.
          const strip=!!state.imageGeometry&&!state.inspectMask;
          const box=liveStrokeWindow(savedInk.edits,[[0,detailSize],[0,detailSize]],state.strokeBleed,0,strip);
          if(box){requestFrame(state,null,detailSize,box);return;}
        }
      }
      // Several saves can overtake the native frame while their local tiles
      // cover different areas. Show the latest saved composite while the
      // detail lane catches up, even if the pen has already been released.
      if(!operation&&committedStroke&&state.nativeCanvas&&state.detail&&
         baseFrame?.request.id===state.id&&baseFrame.request.documentId===state.documentId&&
         baseFrame.request.revision<state.revision-1&&localInk?.holdKey!==state.key&&patched?.holdKey!==state.key){
        requestFrame(state,null,fastSize(state));return;
      }
      if(!operation&&intent?.key===state.key&&!intent.operation&&
         (lanes.detail===intent&&!intent.controller.signal.aborted||frame?.request===intent&&!moveDirty))return;
      if(operation)requestFrame(state,operation);else requestSaved(state);
    },
    clear(){
      nativeDetail?.clear();
      savedInk=scaledInk=null;moveDirty=null;moves&&moves.clear();opacity?.clear();
      cancelPending();reverse=null;baseFrame=null;frame=null;drawn=null;patched=null;localInk=null;
      if(imageUsesPixels){image=null;imageSpace=null;imageUsesPixels=false;}
      onStatus('',false,{size:0,phase:'hidden'});
      guideFrame=null;
      viewport.showLivePaint(null);
      ctx.clearRect(0,0,canvas.width,canvas.height);
      guideContext.clearRect(0,0,guide.width,guide.height);
    },
    dispose(){
      if(disposed)return;
      disposed=true;
      page?.removeEventListener('visibilitychange',onPageVisibility);
      view.clear();moves?.dispose?.();opacity?.dispose();lanes.close();
    }
  };
  page?.addEventListener('visibilitychange',onPageVisibility);
  return view;
}
