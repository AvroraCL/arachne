import {width,height} from './wt-assist-core.mjs';

// Fast display only. The worker always computes the final RGBA atlas from the original.
export function previewTransform({xy,art,shade,valid},out,{zoom,rotation,offsetX,offsetY}){
  const {width:w,height:h,data}=art;
  const a=rotation*Math.PI/180,c=Math.cos(a)*zoom*w/100,s=Math.sin(a)*zoom*w/100;
  const tx=w*(.5-offsetX/100),ty=h*(.5-offsetY/100);
  for(let i=0;i<valid.length;i++){
    if(!(valid[i]&1))continue;
    const x=xy[2*i],y=xy[2*i+1];
    const u=Math.floor(c*x+s*y+tx),v=Math.floor(c*y-s*x+ty);
    const k=(v*w+u)*4,f=u>=0&&u<w&&v>=0&&v<h?data[k+3]/255:0;
    const light=.32+shade[i]/275,risk=valid[i]&2;
    for(let j=0;j<3;j++){
      const bg=j===0?143:j===1?148:156;
      const col=(bg+(f?f*(data[k+j]-bg):0))*light;
      out[i*4+j]=risk?col*.37+(j===0?255:j===1?62:90)*.63:col;
    }
  }
}
export function bindTransform({canvas,signal,get,params,zoom,rotation,offsetX,offsetY,begin,commit}){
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
      previewTransform(base.drag,base.rgba,params());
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
    const {xy,art,valid}=base.drag;
    const i=Math.floor(drag.y)*width+Math.floor(drag.x),j=Math.floor(y)*width+Math.floor(x);
    const chart=valid[i]&valid[j]&1;
    const dx=chart?xy[j*2]-xy[i*2]:(x-drag.x)/width;
    const dy=chart?xy[j*2+1]-xy[i*2+1]:(y-drag.y)/height*art.height/art.width;
    const a=drag.rotation*Math.PI/180,c=Math.cos(a),s=Math.sin(a);
    value(offsetX,drag.offsetX+(dx*c+dy*s)*drag.zoom);
    value(offsetY,drag.offsetY+(dy*c-dx*s)*drag.zoom*art.width/art.height);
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
