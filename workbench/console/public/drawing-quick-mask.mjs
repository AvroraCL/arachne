import {drawingOverlay} from './drawing-overlay.mjs';
import {documentClip,brushGridScale} from './image-document-size.mjs';

// The native stencil uses a radius of 0.8 times the supplied grid units.
// Keep both the cursor and the overlay on the quantized brush footprint.
export function quickMaskTip(doc,value){
  const scale=brushGridScale(doc);
  const maximum=Math.max(1,Math.min(256,Math.round(512*.8/scale)));
  const radius=Math.max(1,Math.min(maximum,Math.round(value)));
  const gridRadius=Math.min(512,Math.max(1,Math.round(radius*scale/.8)));
  return {radius,maximum,gridRadius};
}

export function quickMask(options){
  const {selection,origin,doc,brush}=options;
  const original=selection.snapshot(),strokes=[],redo=[];
  const ui=drawingOverlay({...options,title:'快速蒙版',finishKey:'q',apply:async()=>{
    if(!strokes.length)return;
    if(!await selection.paintMask(strokes))throw Error('快速蒙版未应用，请检查选区或工程状态');
  }});
  const {surface,point,bar,info,dialog,button,confirm,life}=ui;
  const overlay=document.createElement('canvas'),base=document.createElement('canvas'),cursor=document.createElement('i');
  const [l,t,r,b]=documentClip(doc),scale=Math.min(1,2048/Math.max(doc.width,doc.height));
  overlay.width=base.width=Math.max(1,Math.round(doc.width*scale));
  overlay.height=base.height=Math.max(1,Math.round(doc.height*scale));
  overlay.className='drawing-mask-tint';cursor.className='drawing-mask-tip';cursor.hidden=true;
  surface.append(overlay,cursor);
  const ctx=overlay.getContext('2d'),initial=base.getContext('2d');
  // Preview segments overlap at joins. Keep finished strokes as full paths so
  // cancellation and history restore identical antialiased edges.
  const committed=base.cloneNode().getContext('2d');
  const red='#d12a31';
  let protect=!!original,settings=quickMaskTip(doc,brush.uvRadius),active=null;
  const select=button('选入',()=>setProtect(false)),exclude=button('保护',()=>setProtect(true));
  const undo=button('撤销',()=>travel(strokes,redo)),again=button('重做',()=>travel(redo,strokes));
  const label=document.createElement('label'),size=document.createElement('input');
  Object.assign(size,{type:'number',min:1,max:settings.maximum,value:settings.radius});
  size.setAttribute('aria-label','蒙版半径');
  size.onchange=()=>{settings=quickMaskTip(doc,size.valueAsNumber||settings.radius);size.value=settings.radius;};
  label.append('半径 ',size,' px');bar.append(select,exclude,label,undo,again);
  function update(){
    undo.disabled=!!active||!strokes.length;again.disabled=!!active||!redo.length;
    confirm.disabled=!!active;
    info.textContent=active?'Esc 取消当前笔触':'红色为保护区域，X 切换';
  }
  function setProtect(value){
    protect=value;select.setAttribute('aria-pressed',String(!value));exclude.setAttribute('aria-pressed',String(value));
  }
  function local([x,y]){return [(x-l)/(r-l)*overlay.width,(y-t)/(b-t)*overlay.height];}
  const tipWidth=gridRadius=>gridRadius*1.6*overlay.width/((r-l)*4096);
  function draw(ctx,stroke,points=stroke.points){
    ctx.save();ctx.globalCompositeOperation=stroke.protect?'source-over':'destination-out';
    ctx.strokeStyle=ctx.fillStyle=red;ctx.lineCap=ctx.lineJoin='round';
    const width=tipWidth(stroke.radius);
    ctx.lineWidth=width;
    ctx.beginPath();
    if(points.length===1){ctx.arc(...local(points[0]),width/2,0,Math.PI*2);ctx.fill();}
    else{ctx.moveTo(...local(points[0]));for(let i=1;i<points.length;i++)ctx.lineTo(...local(points[i]));ctx.stroke();}
    ctx.restore();
  }
  function restore(){
    ctx.globalCompositeOperation='copy';ctx.drawImage(committed.canvas,0,0);
    update();
  }
  function redraw(){
    committed.globalCompositeOperation='copy';committed.drawImage(base,0,0);
    for(const stroke of strokes)draw(committed,stroke);
    restore();
  }
  function travel(from,to){
    if(!active&&from.length){to.push(from.pop());redraw();dialog.focus({preventScroll:true});}
  }
  function tip(e){
    const [x,y]=local(point(e)),diameter=tipWidth(active?.stroke.radius??settings.gridRadius);
    Object.assign(cursor.style,{left:x/overlay.width*100+'%',top:y/overlay.height*100+'%',width:diameter/overlay.width*100+'%',height:diameter/overlay.height*100+'%'});
    cursor.hidden=false;
  }
  surface.onpointerdown=e=>{
    if(e.button!==0||active||confirm.disabled)return;
    const stroke={radius:settings.gridRadius,
      points:[point(e)],opacity:255,protect:protect!==e.altKey};
    active={id:e.pointerId,stroke};surface.setPointerCapture(e.pointerId);
    draw(ctx,stroke);tip(e);update();e.preventDefault();
  };
  surface.onpointermove=e=>{
    tip(e);
    if(active?.id!==e.pointerId)return;
    const p=point(e),{stroke}=active,last=stroke.points.at(-1);
    if(Math.hypot(p[0]-last[0],p[1]-last[1])*4096<.5)return;
    if(stroke.points.length>=8192)stroke.points=stroke.points.filter((_,i)=>i%2===0);
    stroke.points.push(p);draw(ctx,stroke,[last,p]);
  };
  surface.onpointerleave=()=>{cursor.hidden=true;};
  surface.onpointerup=e=>{
    if(active?.id!==e.pointerId)return;
    surface.onpointermove(e);draw(committed,active.stroke);
    strokes.push(active.stroke);active=null;redo.length=0;restore();
  };
  function cancelStroke(){
    if(!active)return;
    const {id}=active;active=null;
    if(surface.hasPointerCapture(id))surface.releasePointerCapture(id);
    cursor.hidden=true;restore();
  }
  surface.onlostpointercapture=surface.onpointercancel=e=>{if(active?.id===e.pointerId)cancelStroke();};
  window.addEventListener('blur',cancelStroke,{signal:life});
  dialog.addEventListener('keydown',e=>{
    const key=e.key.toLowerCase();
    if(active&&(key==='escape'||(e.metaKey||e.ctrlKey)&&key==='z')){
      e.preventDefault();e.stopPropagation();cancelStroke();return;
    }
    if(active&&(key==='q'||key==='enter')){e.preventDefault();return;}
    if(e.target===size||e.altKey)return;
    if((e.metaKey||e.ctrlKey)&&key==='z'){e.preventDefault();(e.shiftKey?again:undo).click();}
    else if(e.metaKey||e.ctrlKey)return;
    else if(['x','b','e'].includes(key))setProtect(key==='x'?!protect:key==='e');
    else if(['[',']'].includes(key)){size.value=settings.radius*(key==='['?.85:1.15);size.onchange();}
  });
  initial.fillStyle=red;initial.fillRect(0,0,base.width,base.height);
  setProtect(protect);update();confirm.disabled=!!original;
  ui.show();
  if(!original){redraw();return;}
  info.textContent='正在读取选区…';
  const {outline,...region}=original;
  void (async()=>{
    const response=await fetch('/api/projects/'+origin.id+'/paint/image-edge-view',{method:'POST',signal:life,
      headers:{'Content-Type':'application/json'},body:JSON.stringify({documentId:origin.documentId,revision:origin.revision,view:'coverage',selection:region})});
    if(!response.ok)throw Error((await response.json()).error);
    const image=await createImageBitmap(await response.blob());
    if(life.aborted){image.close();return;}
    // The shared coverage preview maps full selection to 58% alpha.
    initial.clearRect(0,0,base.width,base.height);initial.drawImage(image,0,0,base.width,base.height);image.close();
    const pixels=initial.getImageData(0,0,base.width,base.height);
    for(let i=0;i<pixels.data.length;i+=4){
      const data=pixels.data;data[i]=209;data[i+1]=42;data[i+2]=49;data[i+3]=255-data[i+3]/.58;
    }
    initial.putImageData(pixels,0,0);redraw();
  })().catch(error=>{if(!life.aborted)info.textContent=error.message;});
}
