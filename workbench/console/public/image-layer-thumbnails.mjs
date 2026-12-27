import {thumbnailIdentity} from './drawing-receipt.mjs';
import {imageDisplaySpace,preferredDisplaySpace,writeDisplayRGB} from './image-display-rgb.mjs';
import {imageThumbnailLayer,imageThumbnailSize as size} from './image-layer-tree.mjs';
import {thumbnailDimensions} from './image-document-size.mjs';
import {processThumbnailPreview} from './uv-selection-geometry.mjs';
const pixelsByKey=new Map();
const canvases=new WeakMap();
let tail=Promise.resolve();

function cachedPixels(slot,key){
  if(processThumbnailPreview({lookup:{slot,key}}))return pixelsByKey.get(key);
}

function draw(canvas,state,key,pixels){
  if(canvas.width!==pixels.width||canvas.height!==pixels.height){canvas.width=pixels.width;canvas.height=pixels.height;}
  canvas.getContext('2d').putImageData(pixels,0,0);
  state.shown=key;
}

export function pauseImageThumbnail(canvas){
  const state=canvases.get(canvas),request=state?.request;
  if(!request)return;
  state.request=null;
  request.controller.abort();
  clearTimeout(request.timer);
}

export function updateImageThumbnail(canvas,{projectId,revision,documentId,colorSpace,geometry},layer,mask=false){
  const ctx=canvas.getContext('2d',{colorSpace:preferredDisplaySpace()});
  const displaySpace=imageDisplaySpace(mask?null:colorSpace,ctx.getContextAttributes?.().colorSpace);
  const {slot,key}=processThumbnailPreview({plan:{projectId,revision,documentId,colorSpace,displaySpace,geometry,
    layerId:layer.id,layer:thumbnailIdentity(mask?layer:imageThumbnailLayer(layer)),mask}});
  const [width,height]=thumbnailDimensions(geometry,size);
  let state=canvases.get(canvas);
  if(!state){state={shown:null,request:null};canvases.set(canvas,state);}
  if(state.request?.key===key){state.request.revision=revision;return;}
  pauseImageThumbnail(canvas);
  if(state.shown===key)return;
  const pixels=cachedPixels(slot,key);
  if(pixels){
    draw(canvas,state,key,pixels);
    return;
  }
  const request={key,revision,controller:new AbortController(),timer:null};
  state.request=request;
  const current=()=>canvas.isConnected&&state.request===request;
  function queue(attempt=0){
    tail=tail.catch(()=>{}).then(async()=>{
      if(!current())return;
      let deferred=false;
      try{
        const cached=cachedPixels(slot,key);
        if(cached){draw(canvas,state,key,cached);return;}
        const sentRevision=request.revision;
        const response=await fetch('/api/projects/'+projectId+'/paint/image-live',{
          method:'POST',
          signal:request.controller.signal,
          headers:{'Content-Type':'application/json'},
          body:JSON.stringify({
            revision:sentRevision,documentId,isolatedImageLayer:layer.id,resolution:size,documentView:true,
            ...(mask?{inspectMask:layer.id}:{})
          })
        });
        if(!current())return;
        switch(processThumbnailPreview({response:{status:response.status,revisionChanged:request.revision!==sentRevision}})){
          case 'resubmit': deferred=true;queue(attempt);return;
          case 'retry': deferred=retry(attempt);return;
          case 'drop': return;
        }
        const bytes=await response.arrayBuffer();
        if(!current()||bytes.byteLength!==width*height*4)return;
        const pixels=new ImageData(new Uint8ClampedArray(bytes),width,height,{colorSpace:displaySpace});
        if(!mask)writeDisplayRGB(pixels.data,pixels.data,colorSpace,false,displaySpace);
        const retired=processThumbnailPreview({store:{slot,key}});
        if(retired)pixelsByKey.delete(retired);
        pixelsByKey.set(key,pixels);
        draw(canvas,state,key,pixels);
      }catch(error){
        if(error.name==='TypeError')deferred=retry(attempt);
      }finally{
        if(current()&&!deferred)state.request=null;
      }
    });
  }
  function retry(attempt){
    if(!current())return false;
    const delay=processThumbnailPreview({retry:{attempt,jitter:Math.random()}});
    if(delay===null)return false;
    request.timer=setTimeout(()=>{
      request.timer=null;
      queue(attempt+1);
    },delay);
    return true;
  }
  queue();
}
