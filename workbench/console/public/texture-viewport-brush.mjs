import {planPath,drawPath,stampOverlay} from './material-path.mjs';
import {textureInk,textureLabel} from './paint-channels.mjs';
import {bindGesture,recordedGesture,playingGestures} from './ui-gesture.mjs';
import {Matrix4,Vector3,Vector4,DoubleSide,BackSide} from 'three';
import {projectUdimStroke} from './uv-selection-geometry.mjs';
import {maxTileEdits,tileSize,textureLayout} from './texture-layout.mjs';
import {repairOverlay} from './texture-repair.mjs';
import {appendStroke,pageCanvas,strokeSources} from './texture-layers.mjs';

// Pack only faces overlapping the stroke rectangle. Keep non-target geometry
// for occlusion and keep clip w for perspective-correct interpolation in Rust.
export function projectedFaces({root,camera,visible},slot,canvas,box){
  root.updateWorldMatrix(true,true);
  camera.updateMatrixWorld();
  const vp=new Matrix4().multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
  const matrix=new Matrix4(),point=new Vector3(),clip=new Vector4();
  let buffer=new Float32Array(19*512),end=0;
  root.traverseVisible(mesh=>{
    if(!mesh.isMesh||!visible(mesh))return;
    const {index,attributes:{position,uv},groups,drawRange}=mesh.geometry;
    if(!position)return;
    matrix.multiplyMatrices(vp,mesh.matrixWorld);
    const mirrored=mesh.matrixWorld.determinant()<0;
    const vertices=new Float32Array(position.count*6);
    for(let i=0,j=0;i<position.count;i++){
      mesh.getVertexPosition(i,point);
      clip.set(point.x,point.y,point.z,1).applyMatrix4(matrix);
      vertices[j++]=(clip.x+clip.w)*canvas.width/2-box.x*clip.w;
      vertices[j++]=(clip.w-clip.y)*canvas.height/2-box.y*clip.w;
      vertices[j++]=clip.z;vertices[j++]=clip.w;
      vertices[j++]=uv?.getX(i)??0;vertices[j++]=uv?.getY(i)??0;
    }
    const materials=mesh.userData.viewportOriginalMaterials??[mesh.material].flat();
    const length=index?.count??position.count;
    const ranges=materials.length>1?groups:[{start:0,count:length,materialIndex:0}];
    for(const group of ranges){
      const mat=materials[group.materialIndex];
      if(!mat?.visible)continue;
      const target=uv&&(mat.userData.sourceMaterial||mat.name)===slot;
      const stop=Math.min(group.start+group.count,drawRange.start+drawRange.count,length);
      const offset=i=>(index?index.getX(i):i)*6;
      for(let i=Math.max(group.start,drawRange.start);i+2<stop;i+=3){
        const a=offset(i),b=offset(i+1),c=offset(i+2),v=vertices;
        const aw=v[a+3],bw=v[b+3],cw=v[c+3];
        if(v[a]<0&&v[b]<0&&v[c]<0||v[a+1]<0&&v[b+1]<0&&v[c+1]<0||
           v[a]>aw*box.width&&v[b]>bw*box.width&&v[c]>cw*box.width||
           v[a+1]>aw*box.height&&v[b+1]>bw*box.height&&v[c+1]>cw*box.height)continue;
        if(mat.side!==DoubleSide){
          const winding=v[a]*(v[b+1]*cw-bw*v[c+1])-v[a+1]*(v[b]*cw-bw*v[c])+aw*(v[b]*v[c+1]-v[b+1]*v[c]);
          if((winding>0)!==(mirrored!==(mat.side===BackSide)))continue;
        }
        if(end===buffer.length){
          if(end>=19*524288)throw Error('笔触覆盖的面过多，请放大后绘制');
          const next=new Float32Array(end*2);next.set(buffer);buffer=next;
        }
        buffer[end++]=target?1:0;
        for(const k of [a,b,c])for(let n=0;n<6;n++)buffer[end++]=v[k+n];
      }
    }
  });
  return buffer.subarray(0,end);
}

function paintOverlay(size,ink,{runs}){
    const canvas=pageCanvas(size),ctx=canvas.getContext('2d');
    ctx.fillStyle=ink;
    for(let i=0;i<runs.byteLength;i+=7){
      const y=runs.getUint16(i,true),x=runs.getUint16(i+2,true),end=runs.getUint16(i+4,true);
      ctx.globalAlpha=runs.getUint8(i+6)/255;
      ctx.fillRect(x,y,end-x,1);
    }
    return canvas;
}

export function viewportBrush({bridge,button,diameter,status,read,run}){
  let stroke,pending,controller,workspace;
  let source;
  const queue=[];
  const brush={pointer,disarm};
  const active=()=>bridge.textureSetBrush===brush;
  function cancel(){
    const s=stroke;stroke=null;
    if(!s)return;
    if(s.view.hasPointerCapture(s.pointer))s.view.releasePointerCapture(s.pointer);
    s.canvas.remove();status.textContent='已取消笔触';
  }
  function escape(event){
    if(event.key!=='Escape'||!active()||playingGestures||recordedGesture)return;
    event.preventDefault();event.stopImmediatePropagation();
    if(stroke)cancel();else disarm(false);
  }
  function disarm(abort=true){
    source=null;cancel();if(abort)controller?.abort();
    if(!active())return;
    bridge.textureSetBrush=null;button.setAttribute('aria-pressed','false');
    workspace?.removeAttribute('data-texture-brush');workspace=null;
    window.removeEventListener('keydown',escape,true);
    window.removeEventListener('blur',cancel);
    status.textContent='';
  }
  button.onclick=()=>{
    if(active()){disarm();return;}
    bridge.textureSetBrush?.disarm();
    bridge.textureSetBrush=brush;button.setAttribute('aria-pressed','true');
    // Keep the cursor in sync without observing every mutation in the workspace via :has().
    workspace=button.closest('#workspace');workspace?.setAttribute('data-texture-brush','');
    window.addEventListener('keydown',escape,true);
    window.addEventListener('blur',cancel);
    status.textContent=read().mode==='clone'?'Alt 单击取样，拖动仿制':'在三维视口拖动绘制，Esc 退出';
  };
  function append(s,e){
    appendPoint(s,e.clientX-s.rect.left,e.clientY-s.rect.top);
  }
  function appendPoint(s,x,y){
    const {ctx,last,radius}=s;
    if(last&&x===last.x&&y===last.y)return;
    if(s.path&&s.path.length<=8192)s.path.push([s.path.length?Math.round(performance.now()-s.started):0,
      x/s.canvas.width,y/s.canvas.height]);
    if(s.pattern){
      if(last&&Math.hypot(x-last.x,y-last.y)<1)return;
      if(s.points.length>=8192){s.tooLong=true;return;}
      s.points.push([x,y]);s.last={x,y};
      if(!s.frame)s.frame=requestAnimationFrame(()=>{
        s.frame=0;
        if(stroke===s)try{previewPath(s);}catch(e){status.textContent=e.message;}
      });
      return;
    }
    if(s.mode==='smear'){
      if(!last){s.last={x,y};return;}
      const d=Math.hypot(x-last.x,y-last.y);
      // Store the local drag direction in red/green for curved strokes.
      ctx.strokeStyle='rgb('+Math.round(128+127*(last.x-x)/d)+','+Math.round(128+127*(last.y-y)/d)+',128)';
    }
    ctx.beginPath();
    if(!last){ctx.arc(x,y,radius,0,Math.PI*2);ctx.fill();}
    else{ctx.moveTo(last.x,last.y);ctx.lineTo(x,y);ctx.stroke();}
    s.last={x,y};
    s.left=Math.min(s.left,Math.floor(x-radius));s.top=Math.min(s.top,Math.floor(y-radius));
    s.right=Math.max(s.right,Math.ceil(x+radius));s.bottom=Math.max(s.bottom,Math.ceil(y+radius));
  }
  function previewPath(s){
    const stamps=planPath(s.points,2*s.radius,s.pattern);
    drawPath(s.ctx,stamps,2*s.radius,s.pattern,s.channel,s.ink);
    s.stamps=stamps;
  }
  function pointer(e,view,viewport){
    if(!active())return false;
    if(e.type==='pointerdown'){
      if(e.button!==0||e.target.tagName!=='CANVAS')return false;
      const {mode,channels,pattern}=read();
      if(pattern&&Array.from(button.closest('.texture-pages').querySelectorAll('[data-path] input')).some(n=>!n.closest('[hidden]')&&!n.reportValidity()))return true;
      if(e.altKey){
        if(mode!=='clone')return false;
        const rect=view.getBoundingClientRect();
        source={view,x:e.clientX-rect.left,y:e.clientY-rect.top};
        status.textContent='已设定仿制起点，保持视角并拖动绘制';
        return true;
      }
      if(mode==='clone'&&source?.view!==view){status.textContent='请先按 Alt 单击取样';return true;}
      if(mode!=='paint'&&recordedGesture){status.textContent='录制期间仅支持绘制笔刷';return true;}
      // Pointer capture prevents the browser's normal focus transfer. Leave
      // numeric controls before painting so undo targets the project.
      if(!view.hasAttribute('tabindex'))view.tabIndex=-1;
      view.focus({preventScroll:true});
      const {doc,slot,channel,color,locked}=read();
      if(stroke||!pending&&(locked||bridge.busy())||!diameter.reportValidity())return true;
      if(queue.length>=8){status.textContent='请等待前面的笔触保存';return true;}
      const rect=view.getBoundingClientRect(),canvas=document.createElement('canvas');
      canvas.width=Math.round(rect.width);canvas.height=Math.round(rect.height);
      const ctx=canvas.getContext('2d',{willReadFrequently:true});
      const ink=textureInk(channel,color);
      const radius=diameter.valueAsNumber/2;
      ctx.strokeStyle=ctx.fillStyle=ink;ctx.lineWidth=2*radius;ctx.lineCap='round';
      canvas.className='udim-stroke-preview';view.append(canvas);
      view.setPointerCapture(e.pointerId);
      const offset=mode==='clone'?[source.x-e.clientX+rect.left,source.y-e.clientY+rect.top]:undefined;
      stroke={view,viewport,mode,offset,channels,pattern,points:[],pointer:e.pointerId,doc,slot,channel,ink:pattern?color:ink,rect,canvas,ctx,radius,
        left:canvas.width,top:canvas.height,right:0,bottom:0};
      status.textContent=slot+' · '+textureLabel(channel)+' · Esc 取消笔触';
      if(recordedGesture){stroke.path=[];stroke.started=performance.now();}
      append(stroke,e);return true;
    }
    if(!stroke||stroke.view!==view||stroke.pointer!==e.pointerId)return false;
    if(e.type==='pointercancel'||e.type==='lostpointercapture'){cancel();return true;}
    for(const point of e.getCoalescedEvents?.()??[])append(stroke,point);
    append(stroke,e);
    if(e.type==='pointerup'){
      const done=stroke;stroke=null;
      try{
        if(done.pattern){
          if(done.tooLong)throw Error('路径过长，请分段绘制');
          previewPath(done);
          for(const [x,y,,scale] of done.stamps){
            const r=done.radius*scale*1.5+2;
            done.left=Math.min(done.left,x-r);done.right=Math.max(done.right,x+r);
            done.top=Math.min(done.top,y-r);done.bottom=Math.max(done.bottom,y+r);
          }
        }
        const tiles=projectStroke(done);
        if(!tiles.length)throw Error('请在「'+done.slot+'」的可见 UV 表面绘制');
        if(done.path)recordedGesture?.({op:'stroke',target:'texture.brush',writes:1,value:{
          slot:done.slot,channel:done.channel,ink:done.ink,diameter:2*done.radius,
          width:done.canvas.width,height:done.canvas.height,path:done.path,
          scale:done.viewport.udimSurface().camera.projectionMatrix.elements[0]
        }});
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
    return projectUdimStroke(layout.size,triangles,mask,{offset:s.offset,smear,stamp:!!s.pattern,tileSizes});
  }
  async function drain(first,signal){
    let revision=first.revision;
    while(queue.length){
      const {doc,slot}=read(),item=queue[0];
      if(slot!==item.slot||doc?.id!==first.id||doc.revision!==revision)
        throw Error('工程已更新，未写入剩余笔触');
      await finish(doc,item,signal);
      queue.shift().canvas.remove();
      revision++;
      if(stroke?.doc.revision===revision-1)stroke.doc=read().doc;
    }
  }
  async function finish(doc,item,signal){
    const {slot,channel,tiles,ink,mode='paint',channels,pattern}=item;
    const layout=textureLayout(doc,slot);
    if(new Set([...layout.tiles,...tiles].map(t=>t.number)).size>100)throw Error('最多 100 个瓦片');
    const files=[],edits=[],targets=mode==='paint'?[channel]:channels;
    if(targets.length*tiles.length>maxTileEdits)
      throw Error('本笔覆盖 '+tiles.length+' 块瓦片和 '+targets.length+' 个通道，请减少同步通道或分笔绘制');
    for(const key of targets){
      const sources=strokeSources(doc,slot,key,files,signal);
      let image;
      if(pattern){
        const [x,y,w,h]=item.crop;
        const buffer=pageCanvas(w);buffer.height=h;
        const ctx=buffer.getContext('2d');
        drawPath(ctx,item.stamps.map(([u,v,...rest])=>[u-x,v-y,...rest]),item.radius*2,pattern,key,ink);
        image=ctx.getImageData(0,0,w,h);buffer.width=1;
      }
      for(const tile of tiles){
        signal.throwIfAborted();
        status.textContent='正在绘制 '+tile.number+' '+textureLabel(key)+'　'+(edits.length+1)+' / '+(tiles.length*targets.length);
        const overlay=pattern?stampOverlay(tileSize(layout,tile.number),tile,image):mode==='paint'?paintOverlay(tileSize(layout,tile.number),ink,tile)
          :await repairOverlay(doc,slot,key,tile,mode,signal,sources);
        edits.push(await appendStroke(doc,slot,key,tile.number,overlay,pattern?'paint':mode,files,signal,sources));
      }
    }
    signal.throwIfAborted();
    if(read().slot!==slot||read().doc?.id!==doc.id)throw Error('绘制目标已切换');
    await bridge.importProjectMaps(files,{id:doc.id,revision:doc.revision},{slot,channel,edits});
    if(!signal.aborted)status.textContent='已绘制 '+targets.map(textureLabel).join('、')+'　'+
      (tiles.length<=4?tiles.map(t=>t.number).join('、'):tiles.length+' 块瓦片');
  }
  bindGesture(button,'texture.brush',async(value,play,signal,issue,editor)=>{
    const {doc,slot,channel,locked}=read();
    if(!editor||locked||pending||stroke||slot!==value.slot||channel!==value.channel)
      throw Error('请确认当前纹理集、通道和三维视口');
    const {width,height,path,diameter,ink,scale}=value;
    const viewport=editor.viewport,view=editor.flowSurface;
    const canvas=document.createElement('canvas');
    canvas.width=width;canvas.height=height;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    ctx.strokeStyle=ctx.fillStyle=ink;ctx.lineWidth=diameter;ctx.lineCap='round';
    const saved={slot,doc,viewport,scale,canvas,ctx,radius:diameter/2,left:width,top:height,right:0,bottom:0};
    let next=0;
    function advance(index){
      while(next<=index){
        const [,u,v]=path[next++];
        appendPoint(saved,u*width,v*height);
      }
      const r=view.getBoundingClientRect(),[,u,v]=path[index];
      return [r.left+r.width*(.5+(u-.5)*viewport.udimSurface().camera.projectionMatrix.elements[0]/scale),r.top+r.height*v];
    }
    try{
      canvas.className='udim-stroke-preview';
      canvas.style.transform='scaleX('+viewport.udimSurface().camera.projectionMatrix.elements[0]/scale+')';
      view.append(canvas);
      await play(advance);
      signal.throwIfAborted();
      advance(path.length-1);
      const tiles=projectStroke(saved);
      if(!tiles.length)throw Error('回放笔触没有覆盖目标材质');
      if(read().doc?.revision!==doc.revision)throw Error('工程已变化');
      issue();
      if(!await run(()=>finish(doc,{slot,channel,tiles,ink},signal)))throw Error('回放笔触未保存');
    }finally{canvas.remove();}
  });
  return {disarm,isEditing:()=>!!pending||!!stroke,async flush(){
    if(stroke)throw Error('请先结束当前笔触');
    if(pending&&!await pending)throw Error('笔触未保存，未切换历史记录');
  }};
}
