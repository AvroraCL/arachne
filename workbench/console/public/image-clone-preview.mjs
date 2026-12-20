import {canvasCoordinates,canvasMatrix} from './image-canvas-coordinates.mjs';

// Keep only the active source proxy. Never sample the display canvas, which
// includes guides, other layers and the in-progress destination stroke.
async function proxy(state,asset,signal){
  const root='/api/projects/'+state.id+'/paint/';
  const resolution=1024;
  const response=asset?await fetch(root+'clone-preview/'+asset,{signal}):
    await fetch(root+'image-live',{method:'POST',signal,headers:{'Content-Type':'application/json'},
      body:JSON.stringify({revision:state.revision,documentId:state.imageDocumentId,
        resolution,isolatedImageLayer:state.layer.id})});
  if(!response.ok)throw Error('仿制源预览暂不可用');
  if(asset)return createImageBitmap(await response.blob(),{resizeWidth:resolution,resizeHeight:resolution});
  const pixels=new Uint8ClampedArray(await response.arrayBuffer());
  return createImageBitmap(new ImageData(pixels,resolution,resolution));
}

export function clonePreview(stage,canvas,refresh){
  const view=document.createElement('canvas');
  view.className='document-clone-preview';
  view.hidden=true;view.setAttribute('aria-hidden','true');stage.append(view);
  let job=null;
  function clear(){
    job?.controller.abort();job?.bitmap?.close();job=null;view.hidden=true;
  }
  function draw(state,sample,target,offset,{angle,scale,opacity}){
    const key=sample.asset??JSON.stringify([sample.key,state.revision]);
    if(key!==job?.key){
      clear();
      const task=job={key,controller:new AbortController()};
      proxy(state,sample.asset,task.controller.signal).then(bitmap=>{
        if(job!==task){bitmap.close();return;}
        task.bitmap=bitmap;refresh();
      }).catch(()=>{if(job===task){task.failed=true;refresh();}});
    }
    if(!job.bitmap)return !job.failed;
    const coords=canvasCoordinates(canvas),project=coords.toLocal(stage.getBoundingClientRect());
    const [x,y]=project(target);
    const size=Math.max(2,Math.round(state.brushRadius*coords.width*2)),side=Math.min(768,size);
    if(view.width!==side)view.width=view.height=side;
    Object.assign(view.style,{left:x+'px',top:y+'px',opacity:opacity/100,width:size+'px',height:size+'px'});
    const g=view.getContext('2d');
    g.resetTransform();g.clearRect(0,0,side,side);
    g.scale(side/size,side/size);g.translate(size/2-x,size/2-y);
    g.transform(...canvasMatrix(project));
    const [u,v]=sample.point;
    g.translate(offset?u-offset[0]:target[0],offset?v-offset[1]:target[1]);
    g.rotate(angle*Math.PI/180);g.scale(scale,scale);g.translate(-u,-v);
    g.drawImage(job.bitmap,0,0,1,1);
    view.hidden=false;
    return true;
  }
  return {draw,clear,hide(){view.hidden=true;}};
}
