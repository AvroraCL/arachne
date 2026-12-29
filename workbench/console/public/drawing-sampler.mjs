import {canvasCoordinates} from './image-canvas-coordinates.mjs';
import {documentClip,documentFrame,editingSide,previewDimensions} from './image-document-size.mjs';
import {sampleImagePixel} from './uv-selection-geometry.mjs';

// Editing windows use integer grid units. After resizing or a fractional crop,
// a radius in these units no longer represents the user's output pixels.
export function drawingSampleRegion(doc,{u,v},radius){
  const [ox,oy,fw,fh]=documentFrame(doc);
  const native=fw!==doc.width||fh!==doc.height||!Number.isInteger(ox)||!Number.isInteger(oy)||
    Math.max(doc.width,doc.height)>editingSide;
  const [x0,y0]=native?[0,0]:[ox,oy];
  const center=(coord,offset,span,length)=>Math.min(length-1,Math.max(0,Math.floor((coord*editingSide-offset)*length/span)));
  const cx=x0+center(u,ox,fw,doc.width),cy=y0+center(v,oy,fh,doc.height);
  const x=Math.max(x0,cx-radius),y=Math.max(y0,cy-radius);
  const w=Math.min(x0+doc.width,cx+radius+1)-x,h=Math.min(y0+doc.height,cy+radius+1)-y;
  return {native,region:[x,y,w,h],cx,cy};
}

export function drawingSampler({canvas,stage,parameters,signal,choice,settings,changed,context,notice,commit,onPendingChange}){
  const bar=document.createElement('div'),ring=document.createElement('div');
  ring.className='drawing-color-ring';ring.hidden=true;ring.setAttribute('aria-hidden','true');
  stage.append(ring);
  const scopes=[['merged','可见合成'],['layer','当前图层'],['below','当前及下方'],['visibleRaw','可见合成（忽略调整层）'],['belowRaw','当前及下方（忽略调整层）']];
  const source=choice('取样来源',scopes,scopes.some(([id])=>id===settings?.scope)?settings.scope:settings?.layer?'layer':'merged',update);
  const radii=[0,1,2,5,15,25,50];
  const size=choice('取样大小',radii.map(r=>[String(r),r?(2*r+1)+' × '+(2*r+1)+' 平均':'单点']),String(radii.includes(settings?.radius)?settings.radius:0),update);
  bar.className='editor-toolbar';bar.hidden=true;bar.append(source,size);parameters.append(bar);
  const state=()=>({scope:source.value,layer:source.value==='layer',radius:Number(size.value)});
  let request,timer;
  function cancel(){
    clearTimeout(timer);ring.hidden=true;
    if(!request)return false;
    request.abort();request=null;notice();onPendingChange?.();
    return true;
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
  async function readRegion(hit,origin,info,radius,scope){
    const {layerId,before,doc}=info;
    if(!layerId&&(scope==='layer'||scope.startsWith('below'))){notice('请先选择图层');return;}
    const controller=request=new AbortController();
    const {native,region,cx,cy}=drawingSampleRegion(doc,hit,radius);
    const [x,y,w,h]=region;
    const layers=scope==='layer'?{isolatedImageLayer:layerId}:{sampleScope:scope,sampleLayer:layerId};
    notice('正在取样…');onPendingChange?.();
    try{
      const response=await fetch('/api/projects/'+origin.id+'/paint/image-live',{method:'POST',signal:controller.signal,
        headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:origin.revision,documentId:origin.imageDocumentId,
          ...layers,...(native?{nativeRegion:region,exactSample:true}:{resolution:256,window:region,windowOnly:true})})});
      if(!response.ok)throw Error((await response.json()).error);
      if(response.status===204)throw Error('原生像素暂不可用，请检查图层或稍后重试');
      if(response.headers.get(native?'X-Paint-Native-Region':'X-Paint-Window')!==region.join(','))throw Error('取样范围已变化');
      const pixels=new Uint8Array(await response.arrayBuffer()),current=context();
      if(request!==controller)return;
      if(current.layerId!==layerId||current.id!==origin.id||current.revision!==origin.revision||
         current.imageDocumentId!==origin.imageDocumentId||current.before!==before){notice();return;}
      if(pixels.length!==w*h*4)throw Error('无法读取图像像素');
      show(hit,before,sampleImagePixel(pixels,[w,h],[x,y,x+w,y+h],cx+.5,cy+.5,radius));
    }catch(error){if(request===controller)notice(error.message);}
    finally{if(request===controller){request=null;onPendingChange?.();}}
  }
  function sample(hit,origin){
    cancel();
    if(origin.maskTarget)return false;
    const info=context(),{scope,radius}=state(),{doc,frame}=info;
    if(!doc)return false;
    if(scope==='merged'&&frame){
      const {pixels,request:{size,imageGeometry}}=frame;
      const dims=previewDimensions(imageGeometry,size);
      if(dims[0]===doc.width&&dims[1]===doc.height)
        return show(hit,info.before,sampleImagePixel(pixels,dims,documentClip(doc),hit.u,hit.v,radius));
      if(!radius){
        const detail=info.nativeDetail.sample(hit.u,hit.v);
        if(detail!==undefined)return show(hit,info.before,detail);
      }
    }
    void readRegion(hit,origin,info,radius,scope);return true;
  }
  return {sample,state,cancel,pending:()=>!!request,activate(active){bar.hidden=!active;}};
}
