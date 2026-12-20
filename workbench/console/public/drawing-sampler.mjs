import {canvasCoordinates} from './image-canvas-coordinates.mjs';
import {documentClip,editingSide,previewDimensions} from './image-document-size.mjs';
import {sampleImagePixel} from './uv-selection-geometry.mjs';

export function drawingSampler({canvas,stage,parameters,signal,choice,settings,changed,context,notice,commit}){
  const bar=document.createElement('div'),ring=document.createElement('div');
  ring.className='drawing-color-ring';ring.hidden=true;ring.setAttribute('aria-hidden','true');
  stage.append(ring);
  const source=choice('取样来源',[['merged','可见合成'],['layer','当前图层']],settings?.layer?'layer':'merged',update);
  const size=choice('取样大小',[['0','单点'],['1','3 × 3 平均'],['2','5 × 5 平均']],String([1,2].includes(settings?.radius)?settings.radius:0),update);
  bar.className='editor-toolbar';bar.hidden=true;bar.append(source,size);parameters.append(bar);
  const state=()=>({layer:source.value==='layer',radius:Number(size.value)});
  let request,timer;
  function cancel(){
    request?.abort();request=null;clearTimeout(timer);ring.hidden=true;
  }
  function update(){cancel();notice();changed();}
  signal.addEventListener('abort',cancel,{once:true});
  function show(hit,before,color){
    if(!color){notice('此处没有可取样的颜色');return false;}
    const [x,y]=canvasCoordinates(canvas).toLocal(stage.getBoundingClientRect())([hit.u,hit.v]);
    ring.style.left=x+'px';ring.style.top=y+'px';
    ring.style.setProperty('--after',color);ring.style.setProperty('--before',before);
    ring.hidden=false;timer=setTimeout(()=>{ring.hidden=true;},850);
    notice();commit(color);return true;
  }
  async function readLayer(hit,origin,info,radius){
    const {layerId,before,doc}=info;
    if(!layerId){notice('请先选择图层');return;}
    const controller=request=new AbortController();
    const [left,top,right,bottom]=documentClip(doc).map(v=>v*editingSide);
    const bounds=(coord,start,end)=>{
      const center=Math.min(Math.ceil(end)-1,Math.floor(coord*editingSide));
      const first=Math.max(0,Math.floor(start),center-radius);
      return [first,Math.max(1,Math.min(Math.ceil(end),center+radius+1)-first)];
    };
    const [x,w]=bounds(hit.u,left,right),[y,h]=bounds(hit.v,top,bottom),window=[x,y,w,h];
    notice('正在取样…');
    try{
      const response=await fetch('/api/projects/'+origin.id+'/paint/image-live',{method:'POST',signal:controller.signal,
        headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:origin.revision,documentId:origin.imageDocumentId,
          resolution:256,isolatedImageLayer:layerId,window,windowOnly:true})});
      if(!response.ok)throw Error((await response.json()).error);
      if(response.headers.get('X-Paint-Window')!==window.join(','))throw Error('图层已变化，请重新取样');
      const pixels=new Uint8Array(await response.arrayBuffer()),current=context();
      if(request!==controller)return;
      if(current.layerId!==layerId||current.id!==origin.id||current.revision!==origin.revision||
         current.imageDocumentId!==origin.imageDocumentId||current.before!==before){notice();return;}
      if(pixels.length!==w*h*4)throw Error('无法读取当前图层');
      show(hit,before,sampleImagePixel(pixels,[w,h],[x,y,x+w,y+h],hit.u*editingSide,hit.v*editingSide,radius));
    }catch(error){if(request===controller)notice(error.message);}
    finally{if(request===controller)request=null;}
  }
  function sample(hit,origin){
    cancel();
    if(origin.maskTarget)return false;
    const info=context(),{layer,radius}=state();
    if(layer){void readLayer(hit,origin,info,radius);return true;}
    const frame=info.frame;
    if(!frame){notice('等待当前图像预览',true);return false;}
    const {pixels,request:{size,imageGeometry}}=frame;
    const detail=info.nativeDetail.sample(hit.u,hit.v,radius);
    const color=detail===undefined?sampleImagePixel(pixels,previewDimensions(imageGeometry,size),documentClip(imageGeometry),hit.u,hit.v,radius):detail;
    return show(hit,info.before,color);
  }
  return {sample,state,cancel,activate(active){bar.hidden=!active;}};
}
