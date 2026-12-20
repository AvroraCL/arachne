import {canvasCoordinates} from './image-canvas-coordinates.mjs';
import {documentClip,thumbnailDimensions} from './image-document-size.mjs';
import {navigatorPolygon} from './uv-selection-geometry.mjs';
import {chromeButton} from './area-chrome.mjs';
import {preferredDisplaySpace} from './image-display-rgb.mjs';

export function drawingNavigator({dock,el,button,stage,canvas,signal,read,center,zoom,fit}){
  const panel=dock.add('navigator','画布导航器','viewNorth',()=>refresh(true));
  const map=el('div','drawing-map'),preview=el('canvas');
  const ctx=preview.getContext('2d',{colorSpace:preferredDisplaySpace()});
  const svg=tag=>document.createElementNS('http://www.w3.org/2000/svg',tag);
  const frame=svg('svg'),box=svg('polygon');
  frame.setAttribute('viewBox','0 0 1 1');frame.setAttribute('preserveAspectRatio','none');
  box.setAttribute('vector-effect','non-scaling-stroke');
  frame.append(box);map.append(preview,frame);
  map.title='点击定位，拖动视野框，滚轮缩放';
  map.tabIndex=0;map.setAttribute('role','group');map.setAttribute('aria-label',map.title);
  const controls=el('div','drawing-map-controls');
  const out=button('−',()=>zoom(.8),'导航器缩小'),percent=el('span'),plus=button('＋',()=>zoom(1.25),'导航器放大');
  const reset=chromeButton(button('导航器适应画布',fit),'fit');
  controls.append(out,percent,plus,reset);panel.append(map,controls);
  let raf=null,dirty=true,drag=null;
  function pose(){
    const {doc,scale}=read(),[u,v,right,bottom]=documentClip(doc);
    const {fromClient,offset}=canvasCoordinates(canvas);
    const normalized=(x,y)=>{
      const [a,b]=fromClient(x,y);
      return [(a-u)/(right-u),(b-v)/(bottom-v)];
    };
    const r=stage.getBoundingClientRect();
    const middle=normalized(r.left+r.width/2,r.top+r.height/2);
    function move(x,y){
      const [dx,dy]=offset([u+x*(right-u),v+y*(bottom-v)]);
      center([-dx,-dy]);
    }
    return {doc,scale,r,normalized,middle,move};
  }
  function draw(){
    raf=null;
    if(panel.hidden||!stage.clientWidth)return;
    const empty=canvas.hidden||!read().doc;
    map.hidden=empty;
    for(const b of [out,plus,reset])b.disabled=empty;
    if(empty){percent.textContent='暂无图像';return;}
    const {doc,scale,r,normalized}=pose();
    if(dirty){
      const [w,h]=thumbnailDimensions(doc,400);
      if(preview.width!==w)preview.width=w;
      if(preview.height!==h)preview.height=h;
      map.style.width=Math.min(200,158*doc.width/doc.height)+'px';
      ctx.clearRect(0,0,w,h);
      ctx.imageSmoothingQuality='high';
      // Use the existing composited canvas. Panning only updates the SVG.
      ctx.drawImage(canvas,0,0,w,h);
      dirty=false;
    }
    const polygon=navigatorPolygon([
      normalized(r.left,r.top),normalized(r.right,r.top),
      normalized(r.right,r.bottom),normalized(r.left,r.bottom)
    ]);
    box.setAttribute('points',polygon.join(' '));
    percent.textContent=(scale*100).toFixed(1)+'%';
  }
  function refresh(image=false){
    dirty||=image;
    if(!panel.hidden&&raf===null)raf=requestAnimationFrame(draw);
  }
  const clamp=x=>Math.min(1,Math.max(0,x));
  function locate(e){
    const r=map.getBoundingClientRect();
    return [(e.clientX-r.left)/r.width,(e.clientY-r.top)/r.height];
  }
  map.onpointerdown=e=>{
    if(e.button!==0||drag)return;
    const [x,y]=locate(e),{middle,move}=pose();
    const grabbed=e.target===box;
    drag={id:e.pointerId,x:grabbed?middle[0]-x:0,y:grabbed?middle[1]-y:0};
    map.setPointerCapture(drag.id);
    if(!grabbed)move(clamp(x),clamp(y));
  };
  map.onpointermove=e=>{
    if(e.pointerId!==drag?.id)return;
    const [x,y]=locate(e);
    pose().move(clamp(x+drag.x),clamp(y+drag.y));
  };
  map.onlostpointercapture=()=>{drag=null;};
  map.onwheel=e=>{
    e.preventDefault();e.stopPropagation();
    if(e.deltaY)zoom(e.deltaY>0?.8:1.25);
  };
  map.onkeydown=e=>{
    const d={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if(!d)return;
    e.preventDefault();e.stopPropagation();
    const {middle,move}=pose(),step=e.shiftKey?.1:.01;
    move(clamp(middle[0]+d[0]*step),clamp(middle[1]+d[1]*step));
  };
  signal.addEventListener('abort',()=>{if(raf!==null)cancelAnimationFrame(raf);},{once:true});
  return {refresh};
}
