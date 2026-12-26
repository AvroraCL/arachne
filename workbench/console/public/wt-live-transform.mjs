import {width,height} from './wt-assist-core.mjs';

// Inscribe the rotated image in the clear rectangle in unfolded chart space.
// The nearest outside sample also bounds a curved chart that doubles back.
export function fitClearance({xy,art,valid,aspect},rect,rotation,subject,currentZoom=100){
  if(!rect||rect.w<4||rect.h<4)return null;
  const {x,y,w,h}=rect,mid=(y+Math.floor(h/2))*width+x+Math.floor(w/2);
  if(valid[mid]!==1)return null;
  const cx=xy[mid*2],cy=xy[mid*2+1],ratio=aspect??art.width/art.height;
  const [left,top,right,bottom]=subject??[0,0,1,1];
  const a=rotation*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
  let radius=Infinity;
  for(let i=0;i<valid.length;i++){
    if(!valid[i])continue;
    const u=i%width,v=Math.floor(i/width);
    if(u>x&&u<x+w-1&&v>y&&v<y+h-1)continue;
    const dx=xy[i*2]-cx,dy=xy[i*2+1]-cy;
    radius=Math.min(radius,Math.max(Math.abs(c*dx+s*dy)/(right-left),Math.abs(c*dy-s*dx)*ratio/(bottom-top)));
  }
  // Zoom is inverse image size. Preserve the approved composition when
  // moving a face, shrinking only when the marked area would not fit.
  const zoom=Math.max(10,subject?currentZoom:10,Math.ceil(51/radius));
  if(!Number.isFinite(radius)||!(zoom<=6400))return null;
  return {zoom,offsetX:+((c*cx+s*cy)*zoom+50*(1-left-right)).toFixed(1),
    offsetY:+((c*cy-s*cx)*ratio*zoom+50*(1-top-bottom)).toFixed(1)};
}

// Draw the actual projected contour, even on a curved or multi-panel chart.
// Neither the source artwork nor the atlas contains this preview marking.
export function outlineSubject({xy,valid,art,aspect},rgba,{subject,rotation,zoom,offsetX,offsetY}){
  if(!subject)return;
  const [left,top,right,bottom]=subject,a=rotation*Math.PI/180;
  const c=Math.cos(a)*zoom/100,s=Math.sin(a)*zoom/100,ratio=aspect??art.width/art.height;
  const inside=new Uint8Array(valid.length);
  for(let i=0;i<valid.length;i++){
    if(!valid[i])continue;
    const x=xy[2*i],y=xy[2*i+1],u=c*x+s*y+.5-offsetX/100,v=(c*y-s*x)*ratio+.5-offsetY/100;
    if(u>=left&&u<=right&&v>=top&&v<=bottom)inside[i]=1;
  }
  for(let i=0;i<inside.length;i++){
    if(!inside[i]||inside[i-2]&&inside[i+2]&&inside[i-2*width]&&inside[i+2*width])continue;
    const k=4*i;
    rgba[k]=60;rgba[k+1]=245;rgba[k+2]=233;
  }
}

// Fast display only. The worker always computes the final RGBA atlas from the original.
export function previewTransform({xy,art,shade,valid,risk,overlay,aspect},out,{zoom,rotation,offsetX,offsetY}){
  let ink=0,danger=0,blocked=0;
  const {width:w,height:h,data}=art;
  const a=rotation*Math.PI/180,c=Math.cos(a)*zoom*w/100,s=Math.sin(a)*zoom*w/100;
  const tx=w*(.5-offsetX/100),ty=h*(.5-offsetY/100),vertical=aspect?aspect*h/w:1;
  for(let i=0;i<valid.length;i++){
    if(!valid[i])continue;
    const x=xy[2*i],y=xy[2*i+1];
    const u=Math.floor(c*x+s*y+tx),v=Math.floor((c*y-s*x)*vertical+ty);
    const k=(v*w+u)*4,f=u>=0&&u<w&&v>=0&&v<h?data[k+3]/255:0;
    const light=.32+shade[i]/275,flags=risk[i];
    if(f>=.5){ink++;if(flags)danger++;if(flags&1)blocked++;}
    if(overlay===4)continue; // Physical UV density is independent of artwork transforms.
    const warning=overlay===3?flags:overlay!==0&&flags&&f>=.5;
    for(let j=0;j<3;j++){
      const bg=valid[i]===2?(j===0?78:j===1?145:220):
        valid[i]===4?(j===0?253:j===1?155:57):(j===0?143:j===1?148:156);
      const col=(bg+(valid[i]===1&&f?f*(data[k+j]-bg):0))*light;
      out[i*4+j]=warning?col*.37+(j===0?255:j===1?62:90)*.63:
        overlay===3?col*.82+(j===0?35:j===1?204:175)*.18:col;
    }
  }
  return {ink,danger,blocked};
}
export function bindTransform({canvas,signal,get,params,zoom,rotation,offsetX,offsetY,begin,feedback,commit}){
  let drag,frame,timer,base;
  const value=(el,n)=>el.value=Math.max(+el.min,Math.min(+el.max,n)).toFixed(el.step==='1'?0:1);
  const coords=e=>{
    const r=canvas.getBoundingClientRect();
    return [(e.clientX-r.left)*width/r.width,(e.clientY-r.top)*height/r.height];
  };
  function paint(){
    if(!base||frame)return;
    frame=requestAnimationFrame(()=>{
      frame=0;
      if(!base)return;
      const p=params(),estimate=previewTransform(base.drag,base.rgba,p);
      outlineSubject(base.drag,base.rgba,p);
      feedback(estimate);
      canvas.getContext('2d').putImageData(new ImageData(base.rgba,width,height),0,0);
    });
  }
  function start(){
    if(!base){base=get();if(!base?.drag){base=null;return false;}begin();}
    clearTimeout(timer);return true;
  }
  function finish(){
    if(!base)return;
    reset();commit();
  }
  function reset(){
    clearTimeout(timer);cancelAnimationFrame(frame);frame=0;base=null;drag=null;
  }
  signal.addEventListener('abort',reset,{once:true});
  canvas.onpointerdown=e=>{
    if(e.button!==0||drag||!start())return;
    canvas.setPointerCapture(e.pointerId);
    const [x,y]=coords(e);
    drag={id:e.pointerId,x,y,...params()};
  };
  canvas.onpointermove=e=>{
    if(!drag||drag.id!==e.pointerId)return;
    const [x,y]=coords(e);
    const {xy,art,valid,aspect}=base.drag,ratio=aspect??art.width/art.height;
    const i=Math.floor(drag.y)*width+Math.floor(drag.x),j=Math.floor(y)*width+Math.floor(x);
    const chart=valid[i]&valid[j]&1;
    const dx=chart?xy[j*2]-xy[i*2]:(x-drag.x)/width;
    const dy=chart?xy[j*2+1]-xy[i*2+1]:(y-drag.y)/height/ratio;
    const a=drag.rotation*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
    value(offsetX,drag.offsetX+(dx*c+dy*s)*drag.zoom);
    value(offsetY,drag.offsetY+(dy*c-dx*s)*drag.zoom*ratio);
    paint();
  };
  canvas.onpointerup=canvas.onpointercancel=canvas.onlostpointercapture=e=>{
    if(drag?.id===e.pointerId)finish();
  };
  canvas.addEventListener('wheel',e=>{
    if(!e.deltaY||drag||!start())return;
    e.preventDefault();e.stopPropagation();
    const d=Math.sign(e.deltaY);
    if(e.shiftKey)value(rotation,+rotation.value-d*2);
    else value(zoom,+zoom.value+d*Math.max(1,Math.round(+zoom.value*.055)));
    paint();timer=setTimeout(finish,170);
  },{passive:false,signal});
  return reset;
}
