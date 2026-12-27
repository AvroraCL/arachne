import {planPath,drawPath,stampOverlay} from './material-path.mjs';
import {textureInk,textureLabel} from './paint-channels.mjs';
import {bindGesture,recordedGesture,playingGestures} from './ui-gesture.mjs';
import {projectedFaces} from './texture-projection.mjs';
import {blendUdimTip,projectUdimStroke} from './uv-selection-geometry.mjs';
import {maxTileEdits,tileSize,textureLayout} from './texture-layout.mjs';
import {repairOverlay} from './texture-repair.mjs';
import {cloneSource} from './texture-clone-source.mjs';
import {textureBrushCursor} from './texture-brush-cursor.mjs';
import {appendStroke,pageCanvas,strokeSources,strokeSurfaces,updateStroke} from './texture-layers.mjs';
import {penPressure} from './studio-runtime.mjs';

const pressureAxes={size:1,opacity:2,both:3};
const contactRadius=(s,p)=>s.axes&1 ? Math.max(.5,s.radius*Math.max(.05,p)) : s.radius;

function paintOverlay(size,ink,{runs},allocate){
  let x0=size,y0=size,x1=0,y1=0;
  if(size>=1024){
    for(let i=0;i<runs.byteLength;i+=7){
      const y=runs.getUint16(i,true);
      x0=Math.min(x0,runs.getUint16(i+2,true));x1=Math.max(x1,runs.getUint16(i+4,true));
      y0=Math.min(y0,y);y1=Math.max(y1,y+1);
    }
  }
  const layer=allocate(size,x0,y0,x1-x0,y1-y0);
  const ctx=layer.surface.getContext('2d',{willReadFrequently:size>=2048});
  ctx.fillStyle=ink;
  for(let i=0;i<runs.byteLength;i+=7){
    const y=runs.getUint16(i,true),x=runs.getUint16(i+2,true),end=runs.getUint16(i+4,true);
    ctx.globalAlpha=runs.getUint8(i+6)/255;
    ctx.fillRect(x-layer.left,y-layer.top,end-x,1);
  }
  return layer;
}

function softSegment(s,x,y,ink,pressure){
  const {ctx,canvas,hardness,axes}=s,a=s.last??{x,y,pressure};
  const radius=Math.max(contactRadius(s,a.pressure),contactRadius(s,pressure));
  const low=(u,v)=>Math.max(0,Math.floor(Math.min(u,v)-radius-.5));
  const high=(u,v,limit)=>Math.min(limit,Math.ceil(Math.max(u,v)+radius+.5));
  const right=high(a.x,x,canvas.width),bottom=high(a.y,y,canvas.height);
  // Limit the temporary readback even if a tablet jumps across the view.
  for(let top=low(a.y,y);top<bottom;top+=1024){
    for(let left=low(a.x,x);left<right;left+=1024){
      const mask=ctx.getImageData(left,top,Math.min(right-left,1024),Math.min(bottom-top,1024));
      blendUdimTip(mask,a.x-left,a.y-top,x-left,y-top,s.radius,hardness,ink,axes,a.pressure,pressure);
      ctx.putImageData(mask,left,top);
    }
  }
}

export function viewportBrush({bridge,patches,button,diameter,opacity,hardness,status,read,run,onDisarm}){
  let stroke,pending,controller,workspace;
  let source,cursor;
  function clearSource(){source?.dispose();source=null;}
  const queue=[];
  const brush={pointer,disarm};
  const active=()=>bridge.textureSetBrush===brush;
  function cancel(){
    cursor?.hide();
    const s=stroke;stroke=null;
    if(!s)return;
    if(s.offset)source?.locate();
    if(s.view.hasPointerCapture(s.pointer))s.view.releasePointerCapture(s.pointer);
    s.canvas.remove();status.textContent='已取消笔触';
  }
  function escape(event){
    if(event.key!=='Escape'||!active()||playingGestures||recordedGesture)return;
    event.preventDefault();event.stopImmediatePropagation();
    if(stroke)cancel();else disarm(false);
  }
  function disarm(abort=true){
    cursor?.dispose();cursor=null;
    clearSource();cancel();if(abort)controller?.abort();
    if(!active())return;
    bridge.textureSetBrush=null;button.setAttribute('aria-pressed','false');
    workspace?.removeAttribute('data-texture-brush');workspace=null;
    window.removeEventListener('keydown',escape,true);
    window.removeEventListener('blur',cancel);
    status.textContent='';
    onDisarm?.();
  }
  function arm(){
    if(active())return;
    bridge.textureSetBrush?.disarm();
    bridge.textureSetBrush=brush;button.setAttribute('aria-pressed','true');
    cursor=textureBrushCursor(diameter,()=>!!stroke,hardness);
    // Keep the cursor in sync without observing every mutation in the workspace via :has().
    workspace=button.closest('#workspace');workspace?.setAttribute('data-texture-brush','');
    window.addEventListener('keydown',escape,true);
    window.addEventListener('blur',cancel);
    const {maskTarget,mode}=read();
    status.textContent=maskTarget?'在模型上拖动修改蒙版，Esc 退出':
      mode==='clone'?'Alt 单击取样，拖动仿制':'在三维视口拖动绘制，Esc 退出';
  }
  button.onclick=()=>active()?disarm(false):arm();
  function append(s,e){
    // A release reports zero even on a hard stroke. Keep the last contact
    // value, and record calibrated samples so another tablet can replay them.
    const pressure=s.axes?(e.type==='pointerup'?s.last?.pressure:penPressure(e.pressure)):undefined;
    appendPoint(s,e.clientX-s.rect.left,e.clientY-s.rect.top,pressure);
    if(s.offset)source?.place(s.last.x+s.offset[0],s.last.y+s.offset[1]);
  }
  function appendPoint(s,x,y,pressure){
    const {ctx,last,radius}=s;
    const stationary=last&&x===last.x&&y===last.y;
    if(stationary&&last.pressure===pressure)return;
    if(s.path&&s.path.length<=8192){
      const sample=[s.path.length?Math.round(performance.now()-s.started):0,x/s.canvas.width,y/s.canvas.height];
      if(s.axes)sample.push(pressure);
      s.path.push(sample);
    }
    if(s.pattern){
      if(last&&Math.hypot(x-last.x,y-last.y)<1)return;
      if(s.points.length>=8192){s.tooLong=true;return;}
      s.points.push([x,y]);s.last={x,y};
      if(!s.playback&&!s.frame)s.frame=requestAnimationFrame(()=>{
        s.frame=0;
        if(stroke===s)try{previewPath(s);}catch(e){status.textContent=e.message;}
      });
      return;
    }
    const pad=contactRadius(s,pressure)+(s.hardness<100||s.axes ? .5 : 0);
    s.left=Math.min(s.left,Math.floor(x-pad));s.top=Math.min(s.top,Math.floor(y-pad));
    s.right=Math.max(s.right,Math.ceil(x+pad));s.bottom=Math.max(s.bottom,Math.ceil(y+pad));
    let ink;
    if(s.mode==='smear'){
      if(!last||stationary){s.last={x,y,pressure};return;}
      const d=Math.hypot(x-last.x,y-last.y);
      // Store the local drag direction in red/green for curved strokes.
      const r=Math.round(128+127*(last.x-x)/d),g=Math.round(128+127*(last.y-y)/d);
      ctx.strokeStyle='rgb('+r+','+g+',128)';
      ink=(r<<16)|(g<<8)|128;
    }
    if(s.hardness<100||s.axes)softSegment(s,x,y,ink??parseInt(s.ink.slice(1),16),pressure);
    else{
      ctx.beginPath();
      if(!last){ctx.arc(x,y,radius,0,Math.PI*2);ctx.fill();}
      else{ctx.moveTo(last.x,last.y);ctx.lineTo(x,y);ctx.stroke();}
    }
    s.last={x,y,pressure};
  }
  function previewPath(s){
    const stamps=planPath(s.points,2*s.radius,s.pattern);
    drawPath(s.ctx,stamps,2*s.radius,s.pattern,s.channel,s.ink);
    s.stamps=stamps;
  }
  function preparePath(s){
    if(!s.pattern)return;
    if(s.tooLong)throw Error('路径过长，请分段绘制');
    previewPath(s);
    for(const [x,y,,scale] of s.stamps){
      const r=s.radius*scale*1.5+2;
      s.left=Math.min(s.left,x-r);s.right=Math.max(s.right,x+r);
      s.top=Math.min(s.top,y-r);s.bottom=Math.max(s.bottom,y+r);
    }
  }
  function pointer(e,view,viewport){
    if(!active())return false;
    if(e.type==='pointermove'){
      const drawing=stroke?.pointer===e.pointerId&&stroke.view===view;
      cursor.move(e,view,drawing,drawing&&(stroke.axes&1)?penPressure(e.pressure):1);
    }
    if(e.type==='pointerdown'&&e.button!==0)cursor.hide();
    if(e.type==='pointerdown'){
      if(e.button!==0||e.target.tagName!=='CANVAS')return false;
      const {mode,channels,pattern,maskTarget}=read();
      if(pattern&&Array.from(button.closest('.texture-pages').querySelectorAll('[data-path] input')).some(n=>!n.closest('[hidden]')&&!n.reportValidity()))return true;
      if(e.altKey){
        if(mode!=='clone')return false;
        if(stroke)return true;
        clearSource();
        const {doc,slot}=read();
        source=cloneSource(view,viewport,doc.source.material,slot,e.clientX,e.clientY);
        status.textContent=source?'已取样，拖动仿制':'请在「'+slot+'」的可见表面取样';
        return true;
      }
      if(mode==='clone'&&source?.view!==view){status.textContent='请先按 Alt 单击取样';return true;}
      const anchor=mode==='clone'?source.locate():null;
      if(mode==='clone'&&!anchor){status.textContent='取样点已不可见，请转回原视角或按 Alt 重新取样';return true;}
      // Pointer capture prevents the browser's normal focus transfer. Leave
      // numeric controls before painting so undo targets the project.
      if(!view.hasAttribute('tabindex'))view.tabIndex=-1;
      view.focus({preventScroll:true});
      const {doc,slot,channel,color,locked,pressure}=read();
      if(stroke||!pending&&(locked||bridge.busy())||!diameter.reportValidity())return true;
      if(!opacity.reportValidity()||!pattern&&!hardness.reportValidity())return true;
      if(queue.length>=8){status.textContent='请等待前面的笔触保存';return true;}
      const rect=view.getBoundingClientRect(),canvas=document.createElement('canvas');
      canvas.width=Math.round(rect.width);canvas.height=Math.round(rect.height);
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      const ink=maskTarget?(maskTarget.reveal?'#ffffff':'#000000'):textureInk(channel,color);
      const radius=diameter.valueAsNumber/2;
      ctx.strokeStyle=ctx.fillStyle=ink;ctx.lineWidth=2*radius;ctx.lineCap='round';
      canvas.className='udim-stroke-preview';canvas.style.opacity=String(.75*opacity.valueAsNumber/100);view.append(canvas);
      view.setPointerCapture(e.pointerId);
      const offset=anchor?[anchor[0]-e.clientX+rect.left,anchor[1]-e.clientY+rect.top]:undefined;
      const axes=!pattern&&e.pointerType==='pen'?pressureAxes[pressure]:0;
      stroke={view,viewport,mode,offset,channels,pattern,maskTarget,points:[],pointer:e.pointerId,doc,slot,channel,ink:pattern?color:ink,rect,canvas,ctx,radius,
        opacity:opacity.valueAsNumber,hardness:pattern?100:hardness.valueAsNumber,pressure,axes,
        left:canvas.width,top:canvas.height,right:0,bottom:0};
      status.textContent=slot+'　'+textureLabel(channel)+'　Esc 取消笔触';
      if(recordedGesture){stroke.path=[];stroke.started=performance.now();}
      append(stroke,e);
      if(axes&1)cursor.move(e,view,true,stroke.last.pressure);
      return true;
    }
    if(!stroke||stroke.view!==view||stroke.pointer!==e.pointerId)return false;
    if(e.type==='pointercancel'||e.type==='lostpointercapture'){cancel();return true;}
    for(const point of e.getCoalescedEvents?.()??[])append(stroke,point);
    append(stroke,e);
    if(e.type==='pointerup'){
      const done=stroke;stroke=null;
      if(done.axes&1)cursor.move(e,view,true,1);
      if(done.offset)source?.locate(false);
      try{
        preparePath(done);
        const tiles=projectStroke(done);
        if(!tiles.length)throw Error('请在「'+done.slot+'」的可见 UV 表面绘制');
        const gesture=done.path&&{op:'stroke',target:'texture.brush',writes:1,value:{
          slot:done.slot,channel:done.channel,ink:done.ink,diameter:2*done.radius,
          ...(done.maskTarget?{maskTarget:done.maskTarget}:{}),
          ...(done.opacity===100?{}:{opacity:done.opacity}),
          ...(done.hardness===100?{}:{hardness:done.hardness}),
          ...(done.axes?{pressure:done.pressure}:{}),
          ...(done.mode==='paint'?{}:{mode:done.mode,channels:done.channels}),
          ...(done.offset?{offset:done.offset}:{}),
          ...(done.pattern?{pattern:done.pattern}:{}),
          width:done.canvas.width,height:done.canvas.height,path:done.path,
          scale:done.viewport.udimSurface().camera.projectionMatrix.elements[0]
        }};
        if(gesture){
          // Only a changed mask consumes an undo step. Record it on success.
          const capture=recordedGesture;
          if(done.maskTarget)done.record=()=>{if(capture===recordedGesture)capture?.(gesture);};
          else capture?.(gesture);
        }
        queue.push({...done,tiles});
        // Capture projection now, then composite against the previous stroke's
        // saved result. Never reproject a queued stroke after the camera moves.
        if(!pending){
          controller=new AbortController();
          pending=run(()=>drain(done.doc,controller.signal)).finally(()=>{
            for(const item of queue.splice(0))item.canvas.remove();
            pending=null;controller=null;
          });
        }
      }catch(error){done.canvas.remove();status.textContent=error.message;}
    }
    return true;
  }
  function projectStroke(s){
    const {doc,slot,canvas}=s;
    const smear=s.mode==='smear'?s.radius*.75:undefined;
    const [dx,dy]=s.offset??[0,0],pad=smear??0;
    const x=Math.max(0,Math.floor(s.left+Math.min(dx,0)-pad)),y=Math.max(0,Math.floor(s.top+Math.min(dy,0)-pad));
    const width=Math.min(canvas.width,Math.ceil(s.right+Math.max(dx,0)+pad))-x;
    const height=Math.min(canvas.height,Math.ceil(s.bottom+Math.max(dy,0)+pad))-y;
    if(width<=0||height<=0)return [];
    const layout=textureLayout(doc,slot);
    const surface=s.viewport.udimSurface();
    // Render the mask in its original projection even after a panel resize.
    // The display camera stays fitted to the current viewport.
    if(s.scale){
      surface.camera=surface.camera.clone();
      surface.camera.projectionMatrix.elements[0]=s.scale;
    }
    const triangles=projectedFaces(surface,slot,canvas,{x,y,width,height});
    const mask=s.ctx.getImageData(x,y,width,height);
    if(s.pattern)s.crop=[x,y,width,height];
    const tileSizes=layout.tiles.filter(t=>t.size&&t.size!==layout.size).map(t=>[t.number,t.size]);
    const tiles=projectUdimStroke(layout.size,triangles,mask,{offset:s.offset,smear,stamp:!!s.pattern,tileSizes,opacity:s.opacity});
    if(!s.maskTarget)return tiles;
    const hit=tiles.filter(t=>t.number===s.maskTarget.number);
    if(!hit.length)throw Error('请在瓦片 '+s.maskTarget.number+' 对应的模型表面绘制');
    return hit;
  }
  async function drain(first,signal){
    let revision=first.revision;
    while(queue.length){
      const {doc,slot}=read(),item=queue[0];
      if(slot!==item.slot||doc?.id!==first.id||doc.revision!==revision)
        throw Error('工程已更新，未写入剩余笔触');
      const changed=await finish(doc,item,signal);
      queue.shift().canvas.remove();
      if(changed===false)continue;
      item.record?.();
      revision++;
      if(stroke?.doc.revision===revision-1)stroke.doc=read().doc;
    }
  }
  async function finish(doc,item,signal){
    const {slot,channel,tiles,ink,mode='paint',channels,pattern}=item;
    if(item.maskTarget){
      const {number,index,reveal}=item.maskTarget;
      const changed=await updateStroke(doc,slot,channel,number,index,null,bridge,signal,patches,
        {...item.maskTarget,runs:tiles[0].runs});
      if(!signal.aborted)status.textContent=changed?'已'+(reveal?'恢复':'擦除')+'笔触 '+(index+1)+' 的局部':'蒙版无变化';
      return changed;
    }
    const layout=textureLayout(doc,slot);
    if(new Set([...layout.tiles,...tiles].map(t=>t.number)).size>100)throw Error('最多 100 个瓦片');
    const files=[],edits=[],allocate=strokeSurfaces(),targets=mode==='paint'?[channel]:channels;
    if(targets.length*tiles.length>maxTileEdits)
      throw Error('本笔覆盖 '+tiles.length+' 块瓦片和 '+targets.length+' 个通道，请减少同步通道或分笔绘制');
    for(const key of targets){
      const sources=strokeSources(doc,slot,key,files,signal);
      let image;
      if(pattern){
        const [x,y,w,h]=item.crop;
        const buffer=pageCanvas(w,h);
        const ctx=buffer.getContext('2d');
        drawPath(ctx,item.stamps.map(([u,v,...rest])=>[u-x,v-y,...rest]),item.radius*2,pattern,key,ink);
        image=ctx.getImageData(0,0,w,h);buffer.width=1;
      }
      for(const tile of tiles){
        signal.throwIfAborted();
        status.textContent='正在绘制 '+tile.number+' '+textureLabel(key)+'　'+(edits.length+1)+' / '+(tiles.length*targets.length);
        const side=tileSize(layout,tile.number);
        const overlay=pattern?()=>stampOverlay(side,tile,image,allocate,item.opacity)
          :mode==='paint'?()=>paintOverlay(side,ink,tile,allocate)
          :repairOverlay(doc,slot,key,tile,mode,signal,sources,allocate);
        edits.push(await appendStroke(doc,slot,key,tile.number,overlay,pattern?'paint':mode,files,signal,sources));
      }
    }
    signal.throwIfAborted();
    if(read().slot!==slot||read().doc?.id!==doc.id)throw Error('绘制目标已切换');
    const uploaded=await bridge.importProjectMaps(files,{id:doc.id,revision:doc.revision},{slot,channel,edits});
    if(!signal.aborted)patches?.remember(doc.id,layout,edits,files,uploaded);
    if(!signal.aborted)status.textContent='已绘制 '+targets.map(textureLabel).join('、')+'　'+
      (tiles.length<=4?tiles.map(t=>t.number).join('、'):tiles.length+' 块瓦片');
  }
  bindGesture(button,'texture.brush',async(value,play,signal,issue,editor)=>{
    const {doc,slot,channel,locked}=read();
    if(!editor||locked||pending||stroke||slot!==value.slot||channel!==value.channel)
      throw Error('请确认当前纹理集、通道和三维视口');
    const {width,height,path,diameter,ink,scale,channels,offset,pattern,mode='paint',opacity=100,hardness=100}=value;
    const viewport=editor.viewport,view=editor.flowSurface;
    const canvas=document.createElement('canvas');
    canvas.width=width;canvas.height=height;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    ctx.strokeStyle=ctx.fillStyle=ink;ctx.lineWidth=diameter;ctx.lineCap='round';
    const saved={slot,doc,viewport,scale,canvas,ctx,radius:diameter/2,left:width,top:height,right:0,bottom:0,
      channel,ink,mode,channels,maskTarget:value.maskTarget,offset,pattern,opacity,hardness,axes:pressureAxes[value.pressure],points:[],playback:true};
    let next=0;
    const marker=offset?document.createElement('span'):null;
    if(marker){
      marker.className='udim-clone-source';
      marker.setAttribute('aria-hidden','true');
    }
    function advance(index){
      const previous=next;
      while(next<=index){
        const [,u,v,p]=path[next++];
        appendPoint(saved,u*width,v*height,p);
      }
      if(pattern&&next!==previous)previewPath(saved);
      const r=view.getBoundingClientRect(),[,u,v]=path[index];
      const sx=viewport.udimSurface().camera.projectionMatrix.elements[0]/scale;
      const x=r.width*(.5+(u-.5)*sx),y=r.height*v;
      if(marker){
        marker.style.left=(x+r.width*sx*offset[0]/width)+'px';
        marker.style.top=(y+r.height*offset[1]/height)+'px';
      }
      return [r.left+x,r.top+y];
    }
    try{
      canvas.className='udim-stroke-preview';
      canvas.style.opacity=String(.75*opacity/100);
      canvas.style.transform='scaleX('+viewport.udimSurface().camera.projectionMatrix.elements[0]/scale+')';
      view.append(canvas);
      if(marker)view.append(marker);
      await play(advance);
      signal.throwIfAborted();
      advance(path.length-1);
      preparePath(saved);
      const tiles=projectStroke(saved);
      if(!tiles.length)throw Error('回放笔触没有覆盖目标材质');
      if(read().doc?.revision!==doc.revision)throw Error('工程已变化');
      issue();
      if(!await run(async()=>{
        if(await finish(doc,{...saved,tiles},signal)===false)throw Error('回放未改变蒙版');
      }))throw Error(status.textContent||'回放笔触未保存');
    }finally{canvas.remove();marker?.remove();}
  });
  return {arm,disarm,clearSource,isEditing:()=>!!pending||!!stroke,async flush(){
    if(stroke)throw Error('请先结束当前笔触');
    if(pending&&!await pending)throw Error('笔触未保存，未切换历史记录');
  }};
}
