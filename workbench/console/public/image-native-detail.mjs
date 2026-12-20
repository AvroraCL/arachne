import {canvasCoordinates} from './image-canvas-coordinates.mjs';
import {documentFrame,editingSide} from './image-document-size.mjs';
import {imageDisplaySpace,needsDisplayRGB,preferredDisplaySpace,writeDisplayRGB} from './image-display-rgb.mjs';
import {sampleImagePixel} from './uv-selection-geometry.mjs';

// The canvas uses top-down editing-grid coordinates, including when mirrored.
// Only request integral output pixels intersecting the visible document.
export function detailRegions(doc,[[u0,u1],[v0,v1]],limit=1280){
  const [ox,oy,w,h]=documentFrame(doc);
  if(w*2!==doc.width||h*2!==doc.height||!Number.isInteger(2*ox)||!Number.isInteger(2*oy))return [];
  const left=Math.max(0,Math.floor((u0-ox)*2)),top=Math.max(0,Math.floor((v0-oy)*2));
  const right=Math.min(doc.width,Math.ceil((u1-ox)*2)),bottom=Math.min(doc.height,Math.ceil((v1-oy)*2));
  if(right<=left||bottom<=top||(right-left)*(bottom-top)>8*1024*1024)return [];
  const tiles=[];
  for(let y=top;y<bottom;y+=limit)for(let x=left;x<right;x+=limit)
    tiles.push([x,y,Math.min(limit,right-x),Math.min(limit,bottom-y)]);
  return tiles;
}

export function createNativeDetail(canvas,stage,changed){
  let controller,timer,key='',overlay,tiles=[];
  function clear(){
    clearTimeout(timer);controller?.abort();controller=null;key='';
    if(overlay){
      overlay.remove();overlay=null;tiles=[];
      delete stage.dataset.nativeDetail;
      changed();
    }
  }
  async function load(state,regions,signal){
    const doc=state.imageGeometry,space=state.inspectMask?null:state.colorSpace;
    const [ox,oy]=documentFrame(doc),scale=parseFloat(canvas.style.width)/doc.width;
    const group=document.createElement('div'),loaded=[];
    group.className='document-native-detail';
    group.setAttribute('aria-hidden','true');
    Object.assign(group.style,{width:canvas.style.width,height:canvas.style.height,transform:canvas.style.transform});
    for(const region of regions){
      const [x,y,w,h]=region;
      const response=await fetch('/api/projects/'+state.id+'/paint/image-live',{
        method:'POST',signal,headers:{'Content-Type':'application/json'},
        body:JSON.stringify({revision:state.revision,documentId:state.documentId,inspectMask:state.inspectMask,nativeRegion:region})
      });
      if(response.status===204)return;
      if(!response.ok||response.headers.get('X-Paint-Revision')!==String(state.revision)||
         response.headers.get('X-Paint-Native-Region')!==region.join(','))throw Error('局部预览未确认');
      const pixels=new Uint8ClampedArray(await response.arrayBuffer());
      if(signal.aborted)return;
      if(pixels.length!==w*h*4)throw Error('局部预览尺寸无效');
      const tile=document.createElement('canvas');
      tile.width=w;tile.height=h;
      Object.assign(tile.style,{left:x/doc.width*100+'%',top:y/doc.height*100+'%',width:w/doc.width*100+'%',
        height:h/doc.height*100+'%',backgroundPosition:(-x*scale)+'px '+(-y*scale)+'px'});
      const ctx=tile.getContext('2d',{colorSpace:preferredDisplaySpace()});
      const colorSpace=imageDisplaySpace(space,ctx.getContextAttributes?.().colorSpace??'srgb');
      const data=needsDisplayRGB(space,state.gamutWarning,colorSpace)?new Uint8ClampedArray(pixels.length):pixels;
      if(data!==pixels)writeDisplayRGB(data,pixels,space,state.gamutWarning,colorSpace);
      ctx.putImageData(new ImageData(data,w,h,{colorSpace}),0,0);
      group.append(tile);
      const left=(ox+x/2)/editingSide,top=(oy+y/2)/editingSide;
      loaded.push({pixels,w,h,clip:[left,top,left+w/(2*editingSide),top+h/(2*editingSide)]});
    }
    if(signal.aborted)return;
    tiles=loaded;overlay=group;
    canvas.after(group);
    stage.dataset.nativeDetail=String(state.revision);
    changed();
  }
  function update(state){
    const doc=state?.imageGeometry;
    if(!doc||!state.detail||state.channel!=='color'||state.displayScale<1||
       Math.max(doc.width,doc.height)<=editingSide)return clear();
    const rect=stage.getBoundingClientRect();
    const next=JSON.stringify([state.key,state.gamutWarning,rect.width,rect.height,canvas.style.cssText]);
    if(next===key)return;
    clear();key=next;
    timer=setTimeout(()=>{
      const regions=detailRegions(doc,canvasCoordinates(canvas).visiblePixels(stage.getBoundingClientRect()),state.detailTile);
      if(!regions.length)return;
      controller=new AbortController();
      const {signal}=controller;
      void load(state,regions,signal).catch(error=>{
        if(!signal.aborted){key='';console.warn('保留基础预览',error);}
      });
    },160);
  }
  function sample(u,v,radius=0){
    const tile=tiles.find(({clip:[left,top,right,bottom]})=>u>=left&&u<right&&v>=top&&v<bottom);
    return tile?sampleImagePixel(tile.pixels,[tile.w,tile.h],tile.clip,u,v,radius):undefined;
  }
  return {update,clear,sample};
}
